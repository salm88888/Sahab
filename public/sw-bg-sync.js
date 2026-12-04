// Service Worker extension for Miyah Al Sahab Driver Background Sync & Notifications
// Imported automatically into the Workbox PWA Service Worker.

const DRIVER_OFFLINE_DB_NAME = 'miyah_al_sahab_driver_offline_v1';
const DRIVER_OFFLINE_DB_VERSION = 2;
const DRIVER_SYNC_TAG = 'miyah-driver-sync';
const DRIVER_PERIODIC_SYNC_TAG = 'miyah-driver-periodic-sync';

function swOpenDriverDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DRIVER_OFFLINE_DB_NAME, DRIVER_OFFLINE_DB_VERSION);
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

function swMarkSynced(db, storeName, ids) {
  if (!ids || ids.length === 0 || !db.objectStoreNames.contains(storeName)) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    for (const id of ids) {
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        if (getReq.result) {
          store.put(Object.assign({}, getReq.result, { synced: 1 }));
        }
      };
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

async function runBackgroundDriverSync() {
  const db = await swOpenDriverDb();
  const [gpsLogs, deliveries, customers, orders] = await Promise.all([
    swReadPending(db, 'gps_queue'),
    swReadPending(db, 'delivery_queue'),
    swReadPending(db, 'customer_queue'),
    swReadPending(db, 'order_queue'),
  ]);

  if (
    gpsLogs.length === 0 &&
    deliveries.length === 0 &&
    customers.length === 0 &&
    orders.length === 0
  ) {
    return { syncedCount: 0 };
  }

  gpsLogs.sort(
    (a, b) => new Date(a.deviceRecordedAt).getTime() - new Date(b.deviceRecordedAt).getTime()
  );

  const response = await fetch('/api/driver/sync', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: JSON.stringify({
      gpsLogs,
      deliveries,
      customers,
      orders,
    }),
  });

  if (!response.ok) {
    throw new Error('Background sync HTTP ' + response.status);
  }

  const data = await response.json();
  await Promise.all([
    swMarkSynced(db, 'gps_queue', data.syncedGpsIds || []),
    swMarkSynced(db, 'delivery_queue', data.syncedDeliveryIds || []),
    swMarkSynced(db, 'customer_queue', data.syncedCustomerIds || []),
    swMarkSynced(db, 'order_queue', data.syncedOrderIds || []),
  ]);

  const syncedCount =
    (data.syncedGpsIds ? data.syncedGpsIds.length : 0) +
    (data.syncedDeliveryIds ? data.syncedDeliveryIds.length : 0) +
    (data.syncedCustomerIds ? data.syncedCustomerIds.length : 0) +
    (data.syncedOrderIds ? data.syncedOrderIds.length : 0);

  // Notify any open Driver tabs to refresh counts & lists
  const allClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of allClients) {
    client.postMessage({
      type: 'MIYAH_BG_SYNC_COMPLETE',
      syncedGpsCount: (data.syncedGpsIds || []).length,
      syncedDeliveryCount: (data.syncedDeliveryIds || []).length,
      syncedCustomerCount: (data.syncedCustomerIds || []).length,
      syncedOrderCount: (data.syncedOrderIds || []).length,
    });
  }

  return { syncedCount };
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
