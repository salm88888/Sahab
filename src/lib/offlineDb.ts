const DB_NAME = 'miyah_al_sahab_driver_offline_v1';
const DB_VERSION = 2;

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
  synced: number; // 0 = pending, 1 = synced
}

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

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('gps_queue')) {
        const store = db.createObjectStore('gps_queue', { keyPath: 'clientEventId' });
        store.createIndex('synced', 'synced', { unique: false });
        store.createIndex('tripId', 'tripId', { unique: false });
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
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function enqueueGpsPoint(point: OfflineGpsPoint): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('gps_queue', 'readwrite');
    tx.objectStore('gps_queue').put(point);
    tx.oncomplete = () => resolve();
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

export async function getLocalTripGpsPoints(tripId: number): Promise<OfflineGpsPoint[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('gps_queue', 'readonly');
    const idx = tx.objectStore('gps_queue').index('tripId');
    const req = idx.getAll(tripId);
    req.onsuccess = () => {
      const list = (req.result as OfflineGpsPoint[]).sort(
        (a, b) =>
          new Date(a.deviceRecordedAt).getTime() - new Date(b.deviceRecordedAt).getTime()
      );
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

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

  gpsLogs.sort(
    (a, b) => new Date(a.deviceRecordedAt).getTime() - new Date(b.deviceRecordedAt).getTime()
  );

  return { gpsLogs, deliveries, customers, orders };
}

export async function markSyncedItems(
  syncedGpsIds: string[],
  syncedDeliveryIds: string[],
  syncedCustomerIds: string[] = [],
  syncedOrderIds: string[] = []
): Promise<void> {
  const db = await openDB();

  const markStore = async (storeName: string, ids: string[]) => {
    if (ids.length === 0 || !db.objectStoreNames.contains(storeName)) return;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      for (const id of ids) {
        const getReq = store.get(id);
        getReq.onsuccess = () => {
          if (getReq.result) {
            store.put({ ...getReq.result, synced: 1 });
          }
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  };

  await Promise.all([
    markStore('gps_queue', syncedGpsIds),
    markStore('delivery_queue', syncedDeliveryIds),
    markStore('customer_queue', syncedCustomerIds),
    markStore('order_queue', syncedOrderIds),
  ]);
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

