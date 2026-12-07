// Service Worker extension for Miyah Al Sahab Driver Background FIFO Sync & Notifications
// Imported automatically into the Workbox PWA Service Worker.

const DRIVER_OFFLINE_DB_NAME = 'miyah_al_sahab_driver_offline_v1';
const DRIVER_OFFLINE_DB_VERSION = 3;
const DRIVER_SYNC_TAG = 'miyah-driver-sync';
const DRIVER_PERIODIC_SYNC_TAG = 'miyah-driver-periodic-sync';
const DRIVER_FIFO_LOCK_NAME = 'miyah-driver-fifo-sync';
const MAX_GPS_BATCH_SIZE = 50;

let swInMemorySyncLock = false;
let swOptionalBearerToken = null;

function swCompareGpsFifo(a, b) {
  const seqA =
    typeof a.sequenceNumber === 'number' && Number.isFinite(a.sequenceNumber)
      ? a.sequenceNumber
      : Number.MAX_SAFE_INTEGER;
  const seqB =
    typeof b.sequenceNumber === 'number' && Number.isFinite(b.sequenceNumber)
      ? b.sequenceNumber
      : Number.MAX_SAFE_INTEGER;
  if (seqA !== seqB) return seqA - seqB;

  const tA = new Date(a.deviceRecordedAt).getTime();
  const tB = new Date(b.deviceRecordedAt).getTime();
  const safeA = Number.isFinite(tA) ? tA : 0;
  const safeB = Number.isFinite(tB) ? tB : 0;
  if (safeA !== safeB) return safeA - safeB;

  return String(a.clientEventId || '').localeCompare(String(b.clientEventId || ''));
}

function swOpenDriverDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DRIVER_OFFLINE_DB_NAME, DRIVER_OFFLINE_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const tx = req.transaction;
      if (!db.objectStoreNames.contains('gps_queue')) {
        const store = db.createObjectStore('gps_queue', { keyPath: 'clientEventId' });
        store.createIndex('synced', 'synced', { unique: false });
        store.createIndex('tripId', 'tripId', { unique: false });
        store.createIndex('tripId_sequence', ['tripId', 'sequenceNumber'], { unique: false });
      } else if (tx) {
        const store = tx.objectStore('gps_queue');
        if (!store.indexNames.contains('tripId_sequence')) {
          store.createIndex('tripId_sequence', ['tripId', 'sequenceNumber'], { unique: false });
        }
      }
      if (!db.objectStoreNames.contains('delivery_queue')) {
        const store = db.createObjectStore('delivery_queue', { keyPath: 'clientEventId' });
        store.createIndex('synced', 'synced', { unique: false });
      }
      if (!db.objectStoreNames.contains('customer_queue')) {
        const store = db.createObjectStore('customer_queue', { keyPath: 'clientEventId' });
        store.createIndex('synced', 'synced', { unique: false });
      }
      if (!db.objectStoreNames.contains('order_queue')) {
        const store = db.createObjectStore('order_queue', { keyPath: 'clientEventId' });
        store.createIndex('synced', 'synced', { unique: false });
      }
      if (!db.objectStoreNames.contains('cached_trips')) {
        db.createObjectStore('cached_trips', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('trip_sequences')) {
        db.createObjectStore('trip_sequences', { keyPath: 'tripId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function swReadPending(db, storeName) {
  return new Promise((resolve) => {
    if (!db.objectStoreNames.contains(storeName)) return resolve([]);
    const tx = db.transaction(storeName, 'readonly');
    const idx = tx.objectStore(storeName).index('synced');
    const req = idx.getAll(0);
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => resolve([]);
  });
}

function swDeleteConfirmed(db, storeName, ids) {
  if (!ids || ids.length === 0 || !db.objectStoreNames.contains(storeName)) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    for (const id of ids) {
      if (id) store.delete(id);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function swBuildHeaders() {
  const headers = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'XMLHttpRequest',
  };
  if (swOptionalBearerToken) {
    headers.Authorization = 'Bearer ' + swOptionalBearerToken;
  }
  return headers;
}

async function swPostSyncBatch(payload) {
  const response = await fetch('/api/driver/sync', {
    method: 'POST',
    credentials: 'include',
    headers: swBuildHeaders(),
    body: JSON.stringify(payload),
  });

  const httpStatus = response.status;
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  return { ok: response.ok, httpStatus, data };
}

async function swDrainTripGpsFifo(db, tripId, totals) {
  // Phase 1: Snapshot existing backlog for this trip so newly arriving points are NEVER mixed
  // or sent before the old backlog is completely drained.
  const initialAll = (await swReadPending(db, 'gps_queue'))
    .filter((p) => Number(p.tripId) === tripId)
    .sort(swCompareGpsFifo);

  if (initialAll.length === 0) return true;

  const backlogIds = new Set(initialAll.map((p) => p.clientEventId));
  const pendingBefore = initialAll.length;

  const drainSubset = async (onlySnapshotIds) => {
    while (true) {
      const currentPending = (await swReadPending(db, 'gps_queue'))
        .filter((p) => Number(p.tripId) === tripId && (!onlySnapshotIds || backlogIds.has(p.clientEventId)))
        .sort(swCompareGpsFifo);

      if (currentPending.length === 0) return true;

      const batch = currentPending.slice(0, MAX_GPS_BATCH_SIZE);
      const batchIdSet = new Set(batch.map((p) => p.clientEventId));
      const seqValues = batch
        .map((p) => p.sequenceNumber)
        .filter((s) => typeof s === 'number' && Number.isFinite(s));
      const oldestSequenceNumber = seqValues.length > 0 ? Math.min(...seqValues) : null;
      const newestSequenceNumber = seqValues.length > 0 ? Math.max(...seqValues) : null;

      const { ok, httpStatus, data } = await swPostSyncBatch({
        gpsLogs: batch,
        deliveries: [],
        customers: [],
        orders: [],
      });

      const syncedGpsIds =
        ok && data && Array.isArray(data.syncedGpsIds)
          ? data.syncedGpsIds.filter((id) => batchIdSet.has(id))
          : [];
      const rejected =
        data && Array.isArray(data.errors)
          ? data.errors.filter((e) => batchIdSet.has(e.clientEventId))
          : [];

      console.info('[MIYAH-FIFO-SYNC][SW]', {
        phase: onlySnapshotIds ? 'backlog_snapshot' : 'new_points',
        tripId,
        pendingBefore,
        remainingBeforeBatch: currentPending.length,
        oldestSequenceNumber,
        newestSequenceNumber,
        sentCount: batch.length,
        confirmedCount: syncedGpsIds.length,
        httpStatus,
        rejected,
      });

      if (!ok || !data || !Array.isArray(data.syncedGpsIds)) {
        // Strict FIFO: stop immediately on failure; never skip to newer batches
        return false;
      }

      if (syncedGpsIds.length > 0) {
        await swDeleteConfirmed(db, 'gps_queue', syncedGpsIds);
        totals.gps += syncedGpsIds.length;
      }

      // If any item in this oldest batch was NOT confirmed, stop advancing so newer points
      // are never sent ahead of an unconfirmed older point
      if (syncedGpsIds.length < batch.length) {
        return false;
      }
    }
  };

  // 1. Drain old backlog completely first
  const backlogDrained = await drainSubset(true);
  if (!backlogDrained) return false;

  // 2. Only after old backlog is empty, drain any new points that arrived during Phase 1
  return drainSubset(false);
}

async function runBackgroundDriverSyncLocked() {
  const db = await swOpenDriverDb();
  const totals = { gps: 0, deliveries: 0, customers: 0, orders: 0 };

  const allPendingGps = (await swReadPending(db, 'gps_queue')).sort(swCompareGpsFifo);

  // Order trips by their oldest GPS point first
  const orderedTripIds = [];
  const seenTrips = new Set();
  for (const pt of allPendingGps) {
    const tId = Number(pt.tripId);
    if (Number.isInteger(tId) && tId > 0 && !seenTrips.has(tId)) {
      seenTrips.add(tId);
      orderedTripIds.push(tId);
    }
  }

  for (const tripId of orderedTripIds) {
    const ok = await swDrainTripGpsFifo(db, tripId, totals);
    if (!ok) {
      // Stop on failure and leave remaining points intact for next retry
      throw new Error('Background FIFO GPS sync interrupted for trip ' + tripId);
    }
  }

  // After GPS queues are drained, sync pending customers, orders, and deliveries in FIFO order
  const [deliveries, customers, orders] = await Promise.all([
    swReadPending(db, 'delivery_queue'),
    swReadPending(db, 'customer_queue'),
    swReadPending(db, 'order_queue'),
  ]);

  if (deliveries.length > 0 || customers.length > 0 || orders.length > 0) {
    deliveries.sort(
      (a, b) => new Date(a.deviceRecordedAt).getTime() - new Date(b.deviceRecordedAt).getTime()
    );
    customers.sort(
      (a, b) => new Date(a.deviceRecordedAt).getTime() - new Date(b.deviceRecordedAt).getTime()
    );
    orders.sort(
      (a, b) => new Date(a.deviceRecordedAt).getTime() - new Date(b.deviceRecordedAt).getTime()
    );

    const { ok, httpStatus, data } = await swPostSyncBatch({
      gpsLogs: [],
      deliveries,
      customers,
      orders,
    });

    if (!ok || !data) {
      throw new Error('Background sync HTTP ' + httpStatus);
    }

    const confirmedDel = Array.isArray(data.syncedDeliveryIds) ? data.syncedDeliveryIds : [];
    const confirmedCust = Array.isArray(data.syncedCustomerIds) ? data.syncedCustomerIds : [];
    const confirmedOrd = Array.isArray(data.syncedOrderIds) ? data.syncedOrderIds : [];

    await Promise.all([
      swDeleteConfirmed(db, 'delivery_queue', confirmedDel),
      swDeleteConfirmed(db, 'customer_queue', confirmedCust),
      swDeleteConfirmed(db, 'order_queue', confirmedOrd),
    ]);

    totals.deliveries += confirmedDel.length;
    totals.customers += confirmedCust.length;
    totals.orders += confirmedOrd.length;
  }

  const syncedCount = totals.gps + totals.deliveries + totals.customers + totals.orders;
  if (syncedCount > 0) {
    const allClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of allClients) {
      client.postMessage({
        type: 'MIYAH_BG_SYNC_COMPLETE',
        syncedGpsCount: totals.gps,
        syncedDeliveryCount: totals.deliveries,
        syncedCustomerCount: totals.customers,
        syncedOrderCount: totals.orders,
      });
    }
  }

  return { syncedCount };
}

async function runBackgroundDriverSync() {
  if (self.navigator && self.navigator.locks && typeof self.navigator.locks.request === 'function') {
    return self.navigator.locks.request(
      DRIVER_FIFO_LOCK_NAME,
      { ifAvailable: true },
      async (lock) => {
        if (!lock) {
          console.info('[MIYAH-FIFO-SYNC][SW] Skipped: sync lock already held');
          return { syncedCount: 0, skippedBecauseLocked: true };
        }
        return runBackgroundDriverSyncLocked();
      }
    );
  }

  if (swInMemorySyncLock) {
    console.info('[MIYAH-FIFO-SYNC][SW] Skipped: in-memory sync lock active');
    return { syncedCount: 0, skippedBecauseLocked: true };
  }
  swInMemorySyncLock = true;
  try {
    return await runBackgroundDriverSyncLocked();
  } finally {
    swInMemorySyncLock = false;
  }
}

self.addEventListener('sync', (event) => {
  if (event.tag === DRIVER_SYNC_TAG) {
    event.waitUntil(runBackgroundDriverSync());
  }
});

self.addEventListener('periodicsync', (event) => {
  if (event.tag === DRIVER_PERIODIC_SYNC_TAG) {
    event.waitUntil(runBackgroundDriverSync().catch(() => {}));
  }
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SET_DRIVER_BEARER_TOKEN') {
    swOptionalBearerToken = event.data.token || null;
    return;
  }
  if (event.data && event.data.type === 'TRIGGER_DRIVER_SYNC') {
    event.waitUntil(runBackgroundDriverSync().catch(() => {}));
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow('/');
      }
      return undefined;
    })
  );
});
