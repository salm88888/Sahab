import { getAuthHeaders } from './api.ts';
import {
  compareGpsPointsFifo,
  deleteConfirmedSyncedItems,
  getPendingOfflineData,
} from './offlineDb.ts';

export const FIFO_GPS_BATCH_SIZE = 50;
const FIFO_WEB_LOCK_NAME = 'miyah-driver-fifo-sync';

export interface SyncBatchError {
  clientEventId: string;
  reason?: string;
  error: string;
}

export interface SyncDiagnosticEntry {
  phase: 'backlog_snapshot' | 'new_points' | 'entities';
  tripId: number | null;
  pendingBefore: number;
  oldestSequenceNumber: number | null;
  newestSequenceNumber: number | null;
  sentCount: number;
  confirmedCount: number;
  httpStatus: number;
  rejected: SyncBatchError[];
}

export interface DriverFifoSyncResult {
  skippedBecauseLocked: boolean;
  hadPendingData: boolean;
  syncedGpsIds: string[];
  syncedDeliveryIds: string[];
  syncedCustomerIds: string[];
  syncedOrderIds: string[];
  autoClosedTripIds: number[];
  autoDeliveredOrderIds: number[];
  errors: SyncBatchError[];
  diagnostics: SyncDiagnosticEntry[];
  failedMidDrain: boolean;
  lastError: string | null;
}

interface RawServerSyncResponse {
  syncedGpsIds?: string[];
  syncedDeliveryIds?: string[];
  syncedCustomerIds?: string[];
  syncedOrderIds?: string[];
  autoClosedTripIds?: number[];
  autoDeliveredOrderIds?: number[];
  errors?: SyncBatchError[];
  error?: string;
}

// Per-trip and global in-memory guards (supplement Web Locks API when unavailable)
let inMemoryGlobalLock = false;
const activeTripLocks = new Set<number>();

async function postSyncBatch(payload: {
  gpsLogs: unknown[];
  deliveries: unknown[];
  customers: unknown[];
  orders: unknown[];
}): Promise<{
  ok: boolean;
  httpStatus: number;
  data: RawServerSyncResponse | null;
  networkError: string | null;
}> {
  try {
    const headers = await getAuthHeaders();
    const res = await fetch('/api/driver/sync', {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify(payload),
    });

    const httpStatus = res.status;
    let data: RawServerSyncResponse | null = null;
    try {
      const text = await res.text();
      if (text) {
        data = JSON.parse(text) as RawServerSyncResponse;
      }
    } catch {
      data = null;
    }

    return { ok: res.ok, httpStatus, data, networkError: null };
  } catch (err) {
    return {
      ok: false,
      httpStatus: 0,
      data: null,
      networkError: err instanceof Error ? err.message : 'Network error during FIFO sync',
    };
  }
}

async function drainSingleTripGpsFifo(
  tripId: number,
  result: DriverFifoSyncResult
): Promise<boolean> {
  if (activeTripLocks.has(tripId)) {
    console.info('[MIYAH-FIFO-SYNC][CLIENT] Skipped trip: per-trip sync lock active', { tripId });
    return true;
  }
  activeTripLocks.add(tripId);

  try {
    // Snapshot the pre-existing backlog for this trip BEFORE starting any uploads.
    // Any new GPS points recorded while draining this snapshot have higher sequenceNumbers
    // and are strictly held back until the entire old backlog is confirmed and removed.
    const initialPending = (await getPendingOfflineData()).gpsLogs
      .filter((p) => p.tripId === tripId)
      .sort(compareGpsPointsFifo);

    if (initialPending.length === 0) return true;

    const pendingBefore = initialPending.length;
    const backlogIds = new Set(initialPending.map((p) => p.clientEventId));

    const drainSubset = async (phase: 'backlog_snapshot' | 'new_points'): Promise<boolean> => {
      while (true) {
        const currentPending = (await getPendingOfflineData()).gpsLogs
          .filter(
            (p) =>
              p.tripId === tripId &&
              (phase === 'new_points' || backlogIds.has(p.clientEventId))
          )
          .sort(compareGpsPointsFifo);

        if (currentPending.length === 0) {
          return true;
        }

        const batch = currentPending.slice(0, FIFO_GPS_BATCH_SIZE);
        const batchIdSet = new Set(batch.map((p) => p.clientEventId));
        const seqNumbers = batch
          .map((p) => p.sequenceNumber)
          .filter((s): s is number => typeof s === 'number' && Number.isFinite(s));
        const oldestSequenceNumber = seqNumbers.length > 0 ? Math.min(...seqNumbers) : null;
        const newestSequenceNumber = seqNumbers.length > 0 ? Math.max(...seqNumbers) : null;

        const { ok, httpStatus, data, networkError } = await postSyncBatch({
          gpsLogs: batch,
          deliveries: [],
          customers: [],
          orders: [],
        });

        const confirmedIds =
          ok && data && Array.isArray(data.syncedGpsIds)
            ? data.syncedGpsIds.filter((id) => batchIdSet.has(id))
            : [];

        const batchRejected: SyncBatchError[] =
          data && Array.isArray(data.errors)
            ? data.errors.filter((e) => batchIdSet.has(e.clientEventId))
            : [];

        const diag: SyncDiagnosticEntry = {
          phase,
          tripId,
          pendingBefore,
          oldestSequenceNumber,
          newestSequenceNumber,
          sentCount: batch.length,
          confirmedCount: confirmedIds.length,
          httpStatus,
          rejected: batchRejected,
        };
        result.diagnostics.push(diag);

        console.info('[MIYAH-FIFO-SYNC][CLIENT]', {
          ...diag,
          remainingBeforeBatch: currentPending.length,
          networkError,
        });

        if (data?.autoClosedTripIds?.length) {
          for (const id of data.autoClosedTripIds) {
            if (!result.autoClosedTripIds.includes(id)) result.autoClosedTripIds.push(id);
          }
        }
        if (data?.autoDeliveredOrderIds?.length) {
          for (const id of data.autoDeliveredOrderIds) {
            if (!result.autoDeliveredOrderIds.includes(id)) result.autoDeliveredOrderIds.push(id);
          }
        }
        if (batchRejected.length > 0) {
          result.errors.push(...batchRejected);
        }

        // Strict FIFO rule: NEVER delete points unless HTTP 2xx AND explicit syncedGpsIds received.
        if (!ok || !data || !Array.isArray(data.syncedGpsIds)) {
          result.failedMidDrain = true;
          result.lastError =
            networkError ||
            data?.error ||
            `تعذرت مزامنة دفعة GPS (HTTP ${httpStatus}) — تم الاحتفاظ بالنقاط في الطابور`;
          return false;
        }

        // Delete ONLY the exact clientEventIds confirmed by the server
        if (confirmedIds.length > 0) {
          await deleteConfirmedSyncedItems(confirmedIds, [], [], []);
          result.syncedGpsIds.push(...confirmedIds);
        }

        // Strict FIFO rule: If any point in this oldest batch was NOT confirmed (e.g. rejected or skipped),
        // STOP advancing so newer points (e.g. 102) are NEVER sent before older point (101) succeeds!
        if (confirmedIds.length < batch.length) {
          result.failedMidDrain = true;
          if (!result.lastError) {
            result.lastError =
              batchRejected[0]?.error ||
              batchRejected[0]?.reason ||
              'لم يؤكد الخادم حفظ كامل الدفعة؛ تم إيقاف التفريغ حفاظاً على ترتيب FIFO';
          }
          return false;
        }
      }
    };

    // Phase 1: Drain ONLY the pre-existing old backlog (oldest batches of max 50 first)
    const backlogOk = await drainSubset('backlog_snapshot');
    if (!backlogOk) return false;

    // Phase 2: Only after the old backlog is 100% empty, drain any new points that arrived mid-drain
    return drainSubset('new_points');
  } finally {
    activeTripLocks.delete(tripId);
  }
}

async function executeLockedDriverFifoSync(): Promise<DriverFifoSyncResult> {
  const result: DriverFifoSyncResult = {
    skippedBecauseLocked: false,
    hadPendingData: false,
    syncedGpsIds: [],
    syncedDeliveryIds: [],
    syncedCustomerIds: [],
    syncedOrderIds: [],
    autoClosedTripIds: [],
    autoDeliveredOrderIds: [],
    errors: [],
    diagnostics: [],
    failedMidDrain: false,
    lastError: null,
  };

  const initialPending = await getPendingOfflineData();
  const totalInitial =
    initialPending.gpsLogs.length +
    initialPending.deliveries.length +
    initialPending.customers.length +
    initialPending.orders.length;

  if (totalInitial === 0) {
    return result;
  }
  result.hadPendingData = true;

  // 1. Drain GPS queues strictly trip-by-trip, oldest trip & oldest sequenceNumber first
  const orderedTripIds: number[] = [];
  const seenTrips = new Set<number>();
  for (const pt of initialPending.gpsLogs) {
    if (Number.isInteger(pt.tripId) && pt.tripId > 0 && !seenTrips.has(pt.tripId)) {
      seenTrips.add(pt.tripId);
      orderedTripIds.push(pt.tripId);
    }
  }

  for (const tripId of orderedTripIds) {
    const tripOk = await drainSingleTripGpsFifo(tripId, result);
    if (!tripOk) {
      // Stop immediately on failure; leave remaining points intact for later retry
      return result;
    }
  }

  // 2. Sync pending customers, orders, and deliveries in chronological FIFO order
  const remaining = await getPendingOfflineData();
  if (
    remaining.customers.length > 0 ||
    remaining.orders.length > 0 ||
    remaining.deliveries.length > 0
  ) {
    const pendingEntityCount =
      remaining.customers.length + remaining.orders.length + remaining.deliveries.length;

    const { ok, httpStatus, data, networkError } = await postSyncBatch({
      gpsLogs: [],
      deliveries: remaining.deliveries,
      customers: remaining.customers,
      orders: remaining.orders,
    });

    const syncedDel = ok && Array.isArray(data?.syncedDeliveryIds) ? data!.syncedDeliveryIds : [];
    const syncedCust =
      ok && Array.isArray(data?.syncedCustomerIds) ? data!.syncedCustomerIds : [];
    const syncedOrd = ok && Array.isArray(data?.syncedOrderIds) ? data!.syncedOrderIds : [];
    const entityErrors = Array.isArray(data?.errors) ? data!.errors : [];

    const diag: SyncDiagnosticEntry = {
      phase: 'entities',
      tripId: null,
      pendingBefore: pendingEntityCount,
      oldestSequenceNumber: null,
      newestSequenceNumber: null,
      sentCount: pendingEntityCount,
      confirmedCount: syncedDel.length + syncedCust.length + syncedOrd.length,
      httpStatus,
      rejected: entityErrors,
    };
    result.diagnostics.push(diag);
    console.info('[MIYAH-FIFO-SYNC][CLIENT]', { ...diag, networkError });

    if (entityErrors.length > 0) {
      result.errors.push(...entityErrors);
    }

    if (!ok || !data) {
      result.failedMidDrain = true;
      result.lastError =
        networkError || data?.error || `تعذرت مزامنة التسليمات والطلبات (HTTP ${httpStatus})`;
      return result;
    }

    await deleteConfirmedSyncedItems([], syncedDel, syncedCust, syncedOrd);
    result.syncedDeliveryIds.push(...syncedDel);
    result.syncedCustomerIds.push(...syncedCust);
    result.syncedOrderIds.push(...syncedOrd);

    if (data.autoClosedTripIds?.length) {
      for (const id of data.autoClosedTripIds) {
        if (!result.autoClosedTripIds.includes(id)) result.autoClosedTripIds.push(id);
      }
    }
    if (data.autoDeliveredOrderIds?.length) {
      for (const id of data.autoDeliveredOrderIds) {
        if (!result.autoDeliveredOrderIds.includes(id)) result.autoDeliveredOrderIds.push(id);
      }
    }
  }

  return result;
}

/**
 * Runs a single concurrency-safe FIFO sync pass across tabs and Service Worker using Web Locks API.
 */
export async function runDriverFifoSync(): Promise<DriverFifoSyncResult> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      skippedBecauseLocked: false,
      hadPendingData: false,
      syncedGpsIds: [],
      syncedDeliveryIds: [],
      syncedCustomerIds: [],
      syncedOrderIds: [],
      autoClosedTripIds: [],
      autoDeliveredOrderIds: [],
      errors: [],
      diagnostics: [],
      failedMidDrain: false,
      lastError: null,
    };
  }

  if (
    typeof navigator !== 'undefined' &&
    'locks' in navigator &&
    typeof navigator.locks?.request === 'function'
  ) {
    return navigator.locks.request(
      FIFO_WEB_LOCK_NAME,
      { ifAvailable: true },
      async (lock) => {
        if (!lock) {
          console.info('[MIYAH-FIFO-SYNC][CLIENT] Skipped: sync lock already held');
          return {
            skippedBecauseLocked: true,
            hadPendingData: false,
            syncedGpsIds: [],
            syncedDeliveryIds: [],
            syncedCustomerIds: [],
            syncedOrderIds: [],
            autoClosedTripIds: [],
            autoDeliveredOrderIds: [],
            errors: [],
            diagnostics: [],
            failedMidDrain: false,
            lastError: null,
          };
        }
        return executeLockedDriverFifoSync();
      }
    );
  }

  if (inMemoryGlobalLock) {
    console.info('[MIYAH-FIFO-SYNC][CLIENT] Skipped: in-memory sync lock active');
    return {
      skippedBecauseLocked: true,
      hadPendingData: false,
      syncedGpsIds: [],
      syncedDeliveryIds: [],
      syncedCustomerIds: [],
      syncedOrderIds: [],
      autoClosedTripIds: [],
      autoDeliveredOrderIds: [],
      errors: [],
      diagnostics: [],
      failedMidDrain: false,
      lastError: null,
    };
  }

  inMemoryGlobalLock = true;
  try {
    return await executeLockedDriverFifoSync();
  } finally {
    inMemoryGlobalLock = false;
  }
}
