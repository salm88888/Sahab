const DB_NAME = 'miyah_al_sahab_driver_offline_v1';
const DB_VERSION = 3;

export interface OfflineGpsPoint {
  clientEventId: string;
  tripId: number;
  latitude: number;
  longitude: number;
  speedKmh: number | null;
  accuracyMeters: number | null;
  eventType:
    | 'trip_start'
    | 'track'
    | 'stop_start'
    | 'stop_end'
    | 'gps_off'
    | 'gps_on'
    | 'delivery'
    | 'trip_end';
  stopDurationSeconds?: number | null;
  deviceRecordedAt: string; // Immutable ISO timestamp from device clock
  sequenceNumber: number; // Monotonically increasing per-trip sequence number
  synced: number; // 0 = pending, 1 = synced
}

export type EnqueueGpsPointInput = Omit<OfflineGpsPoint, 'sequenceNumber' | 'synced'> & {
  sequenceNumber?: number;
  synced?: number;
};

export interface OfflineDeliveryRecord {
  clientEventId: string;
  tripId: number;
  orderId: number;
  orderNumber: string;
  deliveredLiters: number;
  cashCollected: number;
  notes: string;
  latitude: number | null;
  longitude: number | null;
  deviceRecordedAt: string; // Immutable ISO timestamp
  synced: number;
}

export interface OfflineDriverCustomer {
  clientEventId: string;
  fullName: string;
  phone: string;
  areaId: number | null;
  areaName: string;
  detailedAddress: string;
  latitude: number | null;
  longitude: number | null;
  tankCapacityLiters: number;
  notes: string;
  deviceRecordedAt: string;
  synced: number;
}

export interface OfflineDriverOrder {
  clientEventId: string;
  customerId: number | null;
  customerClientEventId?: string | null;
  customerName: string;
  areaId: number | null;
  areaName: string;
  requestedLiters: number;
  deliveryAddress: string;
  deliveryLat: number | null;
  deliveryLng: number | null;
  customerNotes: string;
  deviceRecordedAt: string;
  synced: number;
}

export function compareGpsPointsFifo(
  a: Pick<OfflineGpsPoint, 'sequenceNumber' | 'deviceRecordedAt' | 'clientEventId'>,
  b: Pick<OfflineGpsPoint, 'sequenceNumber' | 'deviceRecordedAt' | 'clientEventId'>
): number {
  const seqA =
    typeof a.sequenceNumber === 'number' && Number.isFinite(a.sequenceNumber)
      ? a.sequenceNumber
      : Number.MAX_SAFE_INTEGER;
  const seqB =
    typeof b.sequenceNumber === 'number' && Number.isFinite(b.sequenceNumber)
      ? b.sequenceNumber
      : Number.MAX_SAFE_INTEGER;

  if (seqA !== seqB) return seqA - seqB;

  const timeA = new Date(a.deviceRecordedAt).getTime();
  const timeB = new Date(b.deviceRecordedAt).getTime();
  const safeA = Number.isFinite(timeA) ? timeA : 0;
  const safeB = Number.isFinite(timeB) ? timeB : 0;
  if (safeA !== safeB) return safeA - safeB;

  return a.clientEventId.localeCompare(b.clientEventId);
}

function getSeqLocalStorageKey(tripId: number): string {
  return `miyah_trip_seq_${tripId}`;
}

function readLocalSeqBackup(tripId: number): number {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 0;
    const raw = window.localStorage.getItem(getSeqLocalStorageKey(tripId));
    const parsed = raw ? Number(raw) : 0;
    return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

function writeLocalSeqBackup(tripId: number, seq: number): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(getSeqLocalStorageKey(tripId), String(seq));
  } catch {
    // ignore storage quota errors
  }
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const tx = req.transaction;

      let gpsStore: IDBObjectStore;
      if (!db.objectStoreNames.contains('gps_queue')) {
        gpsStore = db.createObjectStore('gps_queue', { keyPath: 'clientEventId' });
        gpsStore.createIndex('synced', 'synced', { unique: false });
        gpsStore.createIndex('tripId', 'tripId', { unique: false });
        gpsStore.createIndex('tripId_sequence', ['tripId', 'sequenceNumber'], { unique: false });
      } else if (tx) {
        gpsStore = tx.objectStore('gps_queue');
        if (!gpsStore.indexNames.contains('tripId_sequence')) {
          gpsStore.createIndex('tripId_sequence', ['tripId', 'sequenceNumber'], { unique: false });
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

function getRouteCacheKey(tripId: number): string {
  return `trip_route_cache_${tripId}`;
}

/**
 * Persists a GPS point to the local durable IndexedDB queue BEFORE any network attempt.
 * Atomically assigns a monotonically increasing sequenceNumber per trip and updates the
 * local active-trip route cache so the live map retains the full path even after confirmed
 * points are deleted from gps_queue.
 */
export async function enqueueGpsPoint(input: EnqueueGpsPointInput): Promise<OfflineGpsPoint> {
  const db = await openDB();
  const backupSeq = readLocalSeqBackup(input.tripId);

  return new Promise((resolve, reject) => {
    const tx = db.transaction(['trip_sequences', 'gps_queue', 'cached_trips'], 'readwrite');
    const seqStore = tx.objectStore('trip_sequences');
    const gpsStore = tx.objectStore('gps_queue');
    const cacheStore = tx.objectStore('cached_trips');

    let savedPoint: OfflineGpsPoint | null = null;
    let finalSeq = 1;

    const seqReq = seqStore.get(input.tripId);
    seqReq.onsuccess = () => {
      const existingSeqRow = seqReq.result as { tripId: number; lastSequence?: number } | undefined;
      const currentLast = Math.max(
        typeof existingSeqRow?.lastSequence === 'number' ? existingSeqRow.lastSequence : 0,
        backupSeq
      );

      if (
        typeof input.sequenceNumber === 'number' &&
        Number.isInteger(input.sequenceNumber) &&
        input.sequenceNumber > 0
      ) {
        finalSeq = input.sequenceNumber;
      } else {
        finalSeq = currentLast + 1;
      }

      const nextStoredLast = Math.max(currentLast, finalSeq);
      seqStore.put({
        tripId: input.tripId,
        lastSequence: nextStoredLast,
        updatedAt: new Date().toISOString(),
      });

      savedPoint = {
        clientEventId: input.clientEventId,
        tripId: input.tripId,
        latitude: input.latitude,
        longitude: input.longitude,
        speedKmh: input.speedKmh ?? null,
        accuracyMeters: input.accuracyMeters ?? null,
        eventType: input.eventType,
        stopDurationSeconds: input.stopDurationSeconds ?? null,
        deviceRecordedAt: input.deviceRecordedAt,
        sequenceNumber: finalSeq,
        synced: input.synced ?? 0,
      };

      // Persist in the durable FIFO pending queue first
      gpsStore.put(savedPoint);

      // Keep a local route cache per trip so UI polyline & stop summary remain intact
      // after confirmed synced points are deleted from gps_queue
      const cacheKey = getRouteCacheKey(input.tripId);
      const cacheReq = cacheStore.get(cacheKey);
      cacheReq.onsuccess = () => {
        const row = cacheReq.result as { key: string; points?: OfflineGpsPoint[] } | undefined;
        const existingPts = Array.isArray(row?.points) ? row.points : [];
        const byId = new Map<string, OfflineGpsPoint>();
        for (const pt of existingPts) {
          byId.set(pt.clientEventId, pt);
        }
        if (savedPoint) {
          byId.set(savedPoint.clientEventId, savedPoint);
        }
        const merged = Array.from(byId.values()).sort(compareGpsPointsFifo);
        cacheStore.put({
          key: cacheKey,
          points: merged,
          updatedAt: new Date().toISOString(),
        });
      };
    };

    tx.oncomplete = () => {
      writeLocalSeqBackup(input.tripId, Math.max(backupSeq, finalSeq));
      resolve(savedPoint!);
    };
    tx.onerror = () => reject(tx.error);
  });
}

export async function enqueueDelivery(record: OfflineDeliveryRecord): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('delivery_queue', 'readwrite');
    tx.objectStore('delivery_queue').put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function enqueueDriverCustomer(record: OfflineDriverCustomer): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('customer_queue', 'readwrite');
    tx.objectStore('customer_queue').put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function enqueueDriverOrder(record: OfflineDriverOrder): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('order_queue', 'readwrite');
    tx.objectStore('order_queue').put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Returns the full local route for a trip (combining confirmed route cache + pending gps_queue),
 * strictly ordered by sequenceNumber ASC, deviceRecordedAt ASC.
 */
export async function getLocalTripGpsPoints(tripId: number): Promise<OfflineGpsPoint[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['gps_queue', 'cached_trips'], 'readonly');
    const idx = tx.objectStore('gps_queue').index('tripId');
    const queueReq = idx.getAll(tripId);
    const cacheReq = tx.objectStore('cached_trips').get(getRouteCacheKey(tripId));

    let queuePts: OfflineGpsPoint[] = [];
    let cachedPts: OfflineGpsPoint[] = [];

    queueReq.onsuccess = () => {
      queuePts = (queueReq.result as OfflineGpsPoint[]) || [];
    };
    cacheReq.onsuccess = () => {
      const row = cacheReq.result as { points?: OfflineGpsPoint[] } | undefined;
      cachedPts = Array.isArray(row?.points) ? row.points : [];
    };

    tx.oncomplete = () => {
      const byId = new Map<string, OfflineGpsPoint>();
      for (const p of cachedPts) byId.set(p.clientEventId, p);
      for (const p of queuePts) byId.set(p.clientEventId, p);
      const merged = Array.from(byId.values()).sort(compareGpsPointsFifo);
      resolve(merged);
    };
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Returns all pending (unsynced) offline items.
 * GPS points are strictly ordered by sequenceNumber ASC, then deviceRecordedAt ASC (FIFO).
 */
export async function getPendingOfflineData(): Promise<{
  gpsLogs: OfflineGpsPoint[];
  deliveries: OfflineDeliveryRecord[];
  customers: OfflineDriverCustomer[];
  orders: OfflineDriverOrder[];
}> {
  const db = await openDB();

  const readPending = <T>(storeName: string): Promise<T[]> =>
    new Promise((resolve, reject) => {
      if (!db.objectStoreNames.contains(storeName)) return resolve([]);
      const tx = db.transaction(storeName, 'readonly');
      const idx = tx.objectStore(storeName).index('synced');
      const req = idx.getAll(0);
      req.onsuccess = () => resolve(req.result as T[]);
      req.onerror = () => reject(req.error);
    });

  const [gpsLogs, deliveries, customers, orders] = await Promise.all([
    readPending<OfflineGpsPoint>('gps_queue'),
    readPending<OfflineDeliveryRecord>('delivery_queue'),
    readPending<OfflineDriverCustomer>('customer_queue'),
    readPending<OfflineDriverOrder>('order_queue'),
  ]);

  gpsLogs.sort(compareGpsPointsFifo);
  deliveries.sort(
    (a, b) => new Date(a.deviceRecordedAt).getTime() - new Date(b.deviceRecordedAt).getTime()
  );
  customers.sort(
    (a, b) => new Date(a.deviceRecordedAt).getTime() - new Date(b.deviceRecordedAt).getTime()
  );
  orders.sort(
    (a, b) => new Date(a.deviceRecordedAt).getTime() - new Date(b.deviceRecordedAt).getTime()
  );

  return { gpsLogs, deliveries, customers, orders };
}

/**
 * Deletes ONLY the exact clientEventIds confirmed by the server from the local pending queues.
 * Never removes unconfirmed items.
 */
export async function deleteConfirmedSyncedItems(
  syncedGpsIds: string[],
  syncedDeliveryIds: string[] = [],
  syncedCustomerIds: string[] = [],
  syncedOrderIds: string[] = []
): Promise<void> {
  const db = await openDB();

  const deleteFromStore = async (storeName: string, ids: string[]) => {
    if (ids.length === 0 || !db.objectStoreNames.contains(storeName)) return;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      for (const id of ids) {
        if (id) {
          store.delete(id);
        }
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  };

  await Promise.all([
    deleteFromStore('gps_queue', syncedGpsIds),
    deleteFromStore('delivery_queue', syncedDeliveryIds),
    deleteFromStore('customer_queue', syncedCustomerIds),
    deleteFromStore('order_queue', syncedOrderIds),
  ]);
}

/**
 * Backward-compatible alias that deletes confirmed synced items from the pending queues.
 */
export async function markSyncedItems(
  syncedGpsIds: string[],
  syncedDeliveryIds: string[],
  syncedCustomerIds: string[] = [],
  syncedOrderIds: string[] = []
): Promise<void> {
  await deleteConfirmedSyncedItems(
    syncedGpsIds,
    syncedDeliveryIds,
    syncedCustomerIds,
    syncedOrderIds
  );
}

export async function clearTripRouteCache(tripId: number): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('cached_trips', 'readwrite');
    tx.objectStore('cached_trips').delete(getRouteCacheKey(tripId));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function cacheDriverTrips(trips: unknown[]): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('cached_trips', 'readwrite');
    tx.objectStore('cached_trips').put({
      key: 'latest',
      trips,
      cachedAt: new Date().toISOString(),
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getCachedDriverTrips<T>(): Promise<{
  trips: T[];
  cachedAt: string | null;
}> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('cached_trips', 'readonly');
    const req = tx.objectStore('cached_trips').get('latest');
    req.onsuccess = () => {
      const row = req.result as { trips?: T[]; cachedAt?: string } | undefined;
      resolve({ trips: row?.trips || [], cachedAt: row?.cachedAt || null });
    };
    req.onerror = () => reject(req.error);
  });
}

export async function cacheDriverDirectory(data: {
  customers: unknown[];
  areas: unknown[];
  unifiedPricePerLiter: number | null;
}): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('cached_trips', 'readwrite');
    tx.objectStore('cached_trips').put({
      key: 'driver_directory',
      ...data,
      cachedAt: new Date().toISOString(),
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getCachedDriverDirectory<C, A>(): Promise<{
  customers: C[];
  areas: A[];
  unifiedPricePerLiter: number | null;
}> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('cached_trips', 'readonly');
    const req = tx.objectStore('cached_trips').get('driver_directory');
    req.onsuccess = () => {
      const row = req.result as
        | { customers?: C[]; areas?: A[]; unifiedPricePerLiter?: number | null }
        | undefined;
      resolve({
        customers: row?.customers || [],
        areas: row?.areas || [],
        unifiedPricePerLiter: row?.unifiedPricePerLiter ?? null,
      });
    };
    req.onerror = () => reject(req.error);
  });
}

export interface PersistedActiveTripState {
  tripId: number;
  tripNumber: string;
  startedAt: string;
}

export async function saveActiveTripState(state: PersistedActiveTripState): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('cached_trips', 'readwrite');
    tx.objectStore('cached_trips').put({
      key: 'active_trip_state',
      ...state,
      updatedAt: new Date().toISOString(),
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getActiveTripState(): Promise<PersistedActiveTripState | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('cached_trips', 'readonly');
    const req = tx.objectStore('cached_trips').get('active_trip_state');
    req.onsuccess = () => {
      const row = req.result as
        | { tripId?: number; tripNumber?: string; startedAt?: string }
        | undefined;
      if (row && typeof row.tripId === 'number' && typeof row.tripNumber === 'string') {
        resolve({
          tripId: row.tripId,
          tripNumber: row.tripNumber,
          startedAt: row.startedAt || new Date().toISOString(),
        });
      } else {
        resolve(null);
      }
    };
    req.onerror = () => reject(req.error);
  });
}

export async function clearActiveTripState(): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('cached_trips', 'readwrite');
    tx.objectStore('cached_trips').delete('active_trip_state');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function cacheDriverProfile<T>(mePayload: T): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('cached_trips', 'readwrite');
    tx.objectStore('cached_trips').put({
      key: 'driver_profile_me',
      payload: mePayload,
      cachedAt: new Date().toISOString(),
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getCachedDriverProfile<T>(): Promise<T | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('cached_trips', 'readonly');
    const req = tx.objectStore('cached_trips').get('driver_profile_me');
    req.onsuccess = () => {
      const row = req.result as { payload?: T } | undefined;
      resolve(row?.payload ?? null);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function clearCachedDriverProfile(): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('cached_trips', 'readwrite');
    tx.objectStore('cached_trips').delete('driver_profile_me');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
