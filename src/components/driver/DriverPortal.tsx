import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardPlus,
  CloudUpload,
  Clock,
  LogOut,
  Map as MapIcon,
  MapPin,
  Navigation,
  Phone,
  Play,
  Radio,
  Square,
  Truck,
  UserPlus,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { useNotifications } from '../../context/NotificationToastContext.tsx';
import { apiRequest } from '../../lib/api.ts';
import {
  BRAND_ASSETS,
  FACTORY_COORDS,
  formatDateTime,
  formatDurationAr,
  formatLiters,
  formatYER,
  TRIP_STATUS_META,
} from '../../lib/constants.ts';
import { registerDriverBackgroundSync } from '../../lib/driverBackground.ts';
import { driverGpsEngine, GeofenceEvent, GpsEngineState } from '../../lib/driverGpsEngine.ts';
import {
  CUSTOMER_TANK_GEOFENCE_METERS,
  DEFAULT_DIESEL_LITERS_PER_100KM,
  FACTORY_RETURN_RADIUS_METERS,
} from '../../lib/routeMetrics.ts';
import {
  cacheDriverDirectory,
  cacheDriverTrips,
  enqueueDelivery,
  enqueueDriverCustomer,
  enqueueDriverOrder,
  enqueueGpsPoint,
  getCachedDriverDirectory,
  getCachedDriverTrips,
  getPendingOfflineData,
  markSyncedItems,
} from '../../lib/offlineDb.ts';
import { useOnlineStatus } from '../../lib/pwa.ts';
import { MapPinItem, MiyahMap, MiyahMapLegend } from '../maps/MiyahMap.tsx';
import { AreaChoice } from '../shared/AreaCombobox.tsx';
import { PWAInstallButton } from '../shared/PWAInstallButton.tsx';
import {
  DriverAddCustomerModal,
  DriverAddOrderModal,
  DriverCustomerOption,
} from './DriverAddCustomerOrderModals.tsx';

interface DriverOrderTask {
  tripOrderId: number;
  orderId: number;
  allocatedLiters: number;
  sequenceOrder: number;
  tripOrderStatus: string;
  orderNumber: string;
  requestedLiters: number;
  deliveredLiters: number;
  remainingLiters: number;
  totalAmount: number;
  paidAmount: number;
  remainingDue: number;
  pricePerLiter: number;
  deliveryAddress: string;
  deliveryLat: number | null;
  deliveryLng: number | null;
  customerNotes: string | null;
  orderStatus: string;
  customerName: string;
  customerPhone: string;
  areaName: string;
}

interface DriverTrip {
  id: number;
  tripNumber: string;
  tankerName: string;
  tankerCapacity: number;
  tankerPlate: string;
  driverName: string;
  assignedTotalLiters: number;
  deliveredTotalLiters: number;
  remainingLoadLiters: number;
  status: string;
  approvedAt: string | null;
  startedAt: string | null;
  endedAt: string | null;
  distanceKm?: number;
  dieselLiters?: number;
  dieselRatePer100Km?: number;
  orders: DriverOrderTask[];
}

export const DriverPortal: React.FC<{
  onBackToAdmin?: () => void;
}> = ({ onBackToAdmin }) => {
  const { me, logout } = useAuth();
  const { pushToast } = useNotifications();
  const isOnline = useOnlineStatus();

  const [trips, setTrips] = useState<DriverTrip[]>([]);
  const [customers, setCustomers] = useState<DriverCustomerOption[]>([]);
  const [areas, setAreas] = useState<AreaChoice[]>([]);
  const [unifiedPricePerLiter, setUnifiedPricePerLiter] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [pendingCounts, setPendingCounts] = useState({
    gps: 0,
    deliveries: 0,
    customers: 0,
    orders: 0,
  });
  const [syncing, setSyncing] = useState(false);

  // Live snapshot from persistent global DriverGpsEngine (never stops on component re-render/unmount)
  const [gpsState, setGpsState] = useState<GpsEngineState>(() => driverGpsEngine.getState());
  const syncingRef = useRef(false);
  const tripsRef = useRef<DriverTrip[]>(trips);
  tripsRef.current = trips;

  const factoryCoords = me?.factory
    ? { lat: me.factory.latitude, lng: me.factory.longitude }
    : FACTORY_COORDS;
  const factoryTitle = me?.factory?.nameAr || 'مصنع مياه السحاب';
  const factorySubtitle =
    me?.factory?.location || 'حصون آل جلال، مديرية الوادي، محافظة مأرب، اليمن';
  const dieselRate = me?.factory?.dieselLitersPer100Km ?? DEFAULT_DIESEL_LITERS_PER_100KM;

  // Modals & Map Toggles
  const [showAddCustomer, setShowAddCustomer] = useState(false);
  const [showAddOrder, setShowAddOrder] = useState(false);
  const [showAllCustomersOnMap, setShowAllCustomersOnMap] = useState(false);
  const [showCustomersBrowseMap, setShowCustomersBrowseMap] = useState(false);
  const [deliveryModal, setDeliveryModal] = useState<{
    trip: DriverTrip;
    order: DriverOrderTask;
  } | null>(null);
  const [deliveryForm, setDeliveryForm] = useState({
    deliveredLiters: '',
    cashCollected: '',
    notes: '',
  });
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    return driverGpsEngine.subscribe(setGpsState);
  }, []);

  const refreshPendingCounts = useCallback(async () => {
    try {
      const pending = await getPendingOfflineData();
      setPendingCounts({
        gps: pending.gpsLogs.length,
        deliveries: pending.deliveries.length,
        customers: pending.customers.length,
        orders: pending.orders.length,
      });
    } catch {
      // ignore IndexedDB read issue
    }
  }, []);

  const loadDirectory = useCallback(async () => {
    try {
      const pending = await getPendingOfflineData();
      const pendingCustomers: DriverCustomerOption[] = pending.customers.map((c) => ({
        id: null,
        clientEventId: c.clientEventId,
        fullName: c.fullName,
        phone: c.phone,
        areaId: c.areaId,
        areaName: c.areaName || null,
        detailedAddress: c.detailedAddress || null,
        latitude: c.latitude,
        longitude: c.longitude,
        tankCapacityLiters: c.tankCapacityLiters,
        isOfflinePending: true,
      }));

      if (navigator.onLine) {
        const [custRows, areaRows, priceRes] = await Promise.all([
          apiRequest<DriverCustomerOption[]>('/driver/customers'),
          apiRequest<AreaChoice[]>('/areas'),
          apiRequest<{ pricePerLiter: number | null }>('/pricing/unified').catch(() => ({
            pricePerLiter: null,
          })),
        ]);
        const merged = [...pendingCustomers, ...custRows];
        setCustomers(merged);
        setAreas(areaRows);
        setUnifiedPricePerLiter(priceRes.pricePerLiter);
        await cacheDriverDirectory({
          customers: custRows,
          areas: areaRows,
          unifiedPricePerLiter: priceRes.pricePerLiter,
        });
      } else {
        const cached = await getCachedDriverDirectory<DriverCustomerOption, AreaChoice>();
        setCustomers([...pendingCustomers, ...cached.customers]);
        setAreas(cached.areas);
        setUnifiedPricePerLiter(cached.unifiedPricePerLiter);
      }
    } catch {
      const cached = await getCachedDriverDirectory<DriverCustomerOption, AreaChoice>();
      setCustomers(cached.customers);
      setAreas(cached.areas);
      setUnifiedPricePerLiter(cached.unifiedPricePerLiter);
    }
  }, []);

  const loadTrips = useCallback(async () => {
    setLoading(true);
    try {
      if (navigator.onLine) {
        const list = await apiRequest<DriverTrip[]>('/trips');
        setTrips(list);
        await cacheDriverTrips(list);
        setError(null);
      } else {
        const cached = await getCachedDriverTrips<DriverTrip>();
        setTrips(cached.trips);
      }
    } catch (err) {
      const cached = await getCachedDriverTrips<DriverTrip>();
      if (cached.trips.length > 0) {
        setTrips(cached.trips);
      } else {
        setError(err instanceof Error ? err.message : 'تعذر تحميل مهام السائق');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  const syncOfflineQueue = useCallback(async () => {
    if (!navigator.onLine || syncingRef.current) return;
    const pending = await getPendingOfflineData();
    const totalPending =
      pending.gpsLogs.length +
      pending.deliveries.length +
      pending.customers.length +
      pending.orders.length;
    if (totalPending === 0) return;

    syncingRef.current = true;
    setSyncing(true);
    try {
      const res = await apiRequest<{
        syncedGpsIds: string[];
        syncedDeliveryIds: string[];
        syncedCustomerIds?: string[];
        syncedOrderIds?: string[];
        autoClosedTripIds?: number[];
        autoDeliveredOrderIds?: number[];
        errors: Array<{ clientEventId: string; error: string }>;
      }>('/driver/sync', {
        method: 'POST',
        body: {
          gpsLogs: pending.gpsLogs,
          deliveries: pending.deliveries,
          customers: pending.customers,
          orders: pending.orders,
        },
      });

      const custIds = res.syncedCustomerIds || [];
      const ordIds = res.syncedOrderIds || [];
      const autoClosed = res.autoClosedTripIds || [];
      const autoDelivered = res.autoDeliveredOrderIds || [];

      await markSyncedItems(res.syncedGpsIds, res.syncedDeliveryIds, custIds, ordIds);
      await refreshPendingCounts();

      const currentTrackingTripId = driverGpsEngine.getState().activeTripId;
      if (currentTrackingTripId && autoClosed.includes(currentTrackingTripId)) {
        await driverGpsEngine.stopTracking();
      }

      const parts: string[] = [];
      if (res.syncedGpsIds.length > 0) parts.push(`${res.syncedGpsIds.length} نقطة GPS`);
      if (res.syncedDeliveryIds.length > 0) parts.push(`${res.syncedDeliveryIds.length} تسليم`);
      if (custIds.length > 0) parts.push(`${custIds.length} عميل`);
      if (ordIds.length > 0) parts.push(`${ordIds.length} طلب`);
      if (autoDelivered.length > 0) parts.push(`تسليم تلقائي لـ ${autoDelivered.length} طلب`);
      if (autoClosed.length > 0) parts.push(`إغلاق تلقائي للرحلة عند العودة للمصنع`);

      if (parts.length > 0) {
        const msg = `تمت المزامنة تلقائياً: ${parts.join(' · ')}`;
        setStatusMsg(msg);
        pushToast({
          title: 'تمت مزامنة بيانات الرحلة',
          body: msg,
          kind: 'success',
        });
        await Promise.all([loadTrips(), loadDirectory()]);
      }
      if (res.errors.length > 0) {
        setError(res.errors[0].error);
      }
    } catch (err) {
      await registerDriverBackgroundSync();
      setError(
        err instanceof Error ? err.message : 'تعذرت المزامنة حالياً، سيتم الرفع تلقائياً فور توفر الشبكة'
      );
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [loadDirectory, loadTrips, refreshPendingCounts]);

  useEffect(() => {
    loadTrips();
    loadDirectory();
    refreshPendingCounts();
    driverGpsEngine.restoreIfActive().catch(() => {});
  }, [loadDirectory, loadTrips, refreshPendingCounts]);

  // Whenever the background GPS engine persists a new point, refresh counts & upload if online
  useEffect(() => {
    return driverGpsEngine.onPointSaved(() => {
      refreshPendingCounts();
      if (navigator.onLine) {
        syncOfflineQueue();
      }
    });
  }, [refreshPendingCounts, syncOfflineQueue]);

  // Auto-sync whenever internet returns, tab returns to foreground, or SW completes background sync
  useEffect(() => {
    if (isOnline) {
      syncOfflineQueue();
    }
  }, [isOnline, syncOfflineQueue]);

  useEffect(() => {
    const retryTimer = window.setInterval(() => {
      if (navigator.onLine) {
        syncOfflineQueue();
      }
    }, 20000);

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        syncOfflineQueue();
      }
    };

    const onSwMessage = (event: MessageEvent) => {
      if (event.data?.type === 'MIYAH_BG_SYNC_COMPLETE') {
        refreshPendingCounts();
        loadTrips();
        loadDirectory();
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', onSwMessage);
    }

    return () => {
      window.clearInterval(retryTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', onSwMessage);
      }
    };
  }, [loadDirectory, loadTrips, refreshPendingCounts, syncOfflineQueue]);

  const activeTrip = trips.find((t) => t.status === 'in_progress') || null;
  const approvedTrip = !activeTrip ? trips.find((t) => t.status === 'approved') || null : null;

  // Keep geofence targets (factory site, diesel rate, pending customer tanks) synced into the GPS engine
  useEffect(() => {
    const pendingTargets = (activeTrip?.orders || [])
      .filter((o) => o.remainingLiters > 0 && o.deliveryLat !== null && o.deliveryLng !== null)
      .map((o) => ({
        orderId: o.orderId,
        orderNumber: o.orderNumber,
        customerName: o.customerName,
        lat: o.deliveryLat!,
        lng: o.deliveryLng!,
        allocatedLiters: o.allocatedLiters,
        remainingLiters: o.remainingLiters,
      }));

    driverGpsEngine.setGeofenceConfig({
      factoryLat: factoryCoords.lat,
      factoryLng: factoryCoords.lng,
      dieselLitersPer100Km: dieselRate,
      pendingTargets,
    });
  }, [activeTrip, factoryCoords.lat, factoryCoords.lng, dieselRate]);

  // Keep the persistent GPS engine synchronized with the active trip (does NOT stop on unmount!)
  useEffect(() => {
    if (activeTrip) {
      driverGpsEngine
        .startTracking(
          activeTrip.id,
          activeTrip.tripNumber,
          activeTrip.startedAt || new Date().toISOString()
        )
        .catch(() => {});
    } else if (!loading && trips.length > 0 && gpsState.activeTripId) {
      // Only stop tracking if server/cache explicitly confirms that trip is no longer in_progress
      const matching = trips.find((t) => t.id === gpsState.activeTripId);
      if (matching && matching.status !== 'in_progress') {
        driverGpsEngine.stopTracking().catch(() => {});
      }
    }
  }, [activeTrip?.id, activeTrip?.tripNumber, activeTrip?.startedAt, loading, trips, gpsState.activeTripId]);

  // Auto-start route recording when an approved trip leaves the factory perimeter
  useEffect(() => {
    if (!activeTrip && approvedTrip) {
      driverGpsEngine.startStandbyDepartureWatch(approvedTrip.id);
    } else {
      driverGpsEngine.stopStandbyDepartureWatch();
    }
    return () => {
      driverGpsEngine.stopStandbyDepartureWatch();
    };
  }, [activeTrip?.id, approvedTrip?.id]);

  const toggleBackgroundMode = async () => {
    const next = !gpsState.backgroundModeEnabled;
    await driverGpsEngine.setBackgroundMode(next);
    if (next) {
      setStatusMsg(
        'تم تفعيل وضع الخلفية — سيستمر تسجيل مسار GPS والرفع التلقائي عند الخروج من التطبيق أو انقطاع النت.'
      );
    }
  };

  const getCurrentPositionOnce = (): Promise<{
    lat: number;
    lng: number;
    accuracy: number | null;
  } | null> => {
    return new Promise((resolve) => {
      if (!('geolocation' in navigator)) return resolve(null);
      navigator.geolocation.getCurrentPosition(
        (pos) =>
          resolve({
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy: pos.coords.accuracy ?? null,
          }),
        () => resolve(null),
        { enableHighAccuracy: true, timeout: 8000 }
      );
    });
  };

  const handleStartTrip = async (
    trip: DriverTrip,
    autoInfo?: {
      lat: number;
      lng: number;
      accuracy?: number | null;
      recordedAt?: string;
      isAuto?: boolean;
    }
  ) => {
    setSubmitting(true);
    setError(null);
    try {
      const recordedAt = autoInfo?.recordedAt || new Date().toISOString();
      // Start persistent GPS engine immediately so background keep-alive activates
      await driverGpsEngine.startTracking(trip.id, trip.tripNumber, recordedAt);

      const fix = autoInfo
        ? { lat: autoInfo.lat, lng: autoInfo.lng, accuracy: autoInfo.accuracy ?? null }
        : await getCurrentPositionOnce();
      const startLat = fix?.lat ?? gpsState.lastFix?.lat ?? factoryCoords.lat;
      const startLng = fix?.lng ?? gpsState.lastFix?.lng ?? factoryCoords.lng;
      const clientEventId = `start-${trip.id}-${Date.now()}`;

      await enqueueGpsPoint({
        clientEventId,
        tripId: trip.id,
        latitude: startLat,
        longitude: startLng,
        speedKmh: 0,
        accuracyMeters: fix?.accuracy ?? null,
        eventType: 'trip_start',
        deviceRecordedAt: recordedAt,
        synced: navigator.onLine ? 1 : 0,
      });

      if (navigator.onLine) {
        await apiRequest(`/driver/trips/${trip.id}/start`, {
          method: 'POST',
          body: {
            latitude: startLat,
            longitude: startLng,
            accuracyMeters: fix?.accuracy ?? null,
            deviceRecordedAt: recordedAt,
            clientEventId,
          },
        });
        const startMsg = autoInfo?.isAuto
          ? `تم رصد تحرك الوايت من موقع المصنع — بدأ تسجيل مسار الرحلة #${trip.tripNumber} تلقائياً.`
          : `بدأت الرحلة #${trip.tripNumber} — يستمر تسجيل المسار الفعلي الآن في الخلفية وحتى عند انقطاع الإنترنت.`;
        setStatusMsg(startMsg);
        pushToast({
          title: autoInfo?.isAuto
            ? `بدء تلقائي للرحلة #${trip.tripNumber}`
            : `بدأت الرحلة #${trip.tripNumber}`,
          body: startMsg,
          kind: 'trip_status',
        });
        await loadTrips();
      } else {
        const updatedTrips = tripsRef.current.map((t) =>
          t.id === trip.id ? { ...t, status: 'in_progress', startedAt: recordedAt } : t
        );
        setTrips(updatedTrips);
        await cacheDriverTrips(updatedTrips);
        await refreshPendingCounts();
        await registerDriverBackgroundSync();
        setStatusMsg(
          autoInfo?.isAuto
            ? `تم رصد تحرك الوايت من المصنع دون إنترنت — بدأ تسجيل مسار الرحلة #${trip.tripNumber} تلقائياً محلياً.`
            : `بدأت الرحلة #${trip.tripNumber} دون إنترنت — يستمر تسجيل المسار في الخلفية وسيُرفع تلقائياً فور عودة النت.`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر بدء الرحلة');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCompleteTrip = async (
    trip: DriverTrip,
    autoInfo?: {
      lat: number;
      lng: number;
      accuracy?: number | null;
      recordedAt?: string;
      isAuto?: boolean;
      distanceFromFactoryMeters?: number;
    }
  ) => {
    setSubmitting(true);
    setError(null);
    try {
      const fix = autoInfo
        ? { lat: autoInfo.lat, lng: autoInfo.lng, accuracy: autoInfo.accuracy ?? null }
        : await getCurrentPositionOnce();
      const endLat = fix?.lat ?? gpsState.lastFix?.lat ?? factoryCoords.lat;
      const endLng = fix?.lng ?? gpsState.lastFix?.lng ?? factoryCoords.lng;
      const endTime = autoInfo?.recordedAt || new Date().toISOString();
      const clientEventId = autoInfo?.isAuto
        ? `auto-return-${trip.id}`
        : `end-${trip.id}-${Date.now()}`;

      if (navigator.onLine) {
        await syncOfflineQueue();
        await apiRequest(`/driver/trips/${trip.id}/complete`, {
          method: 'POST',
          body: {
            latitude: endLat,
            longitude: endLng,
            accuracyMeters: fix?.accuracy ?? null,
            deviceRecordedAt: endTime,
            clientEventId,
          },
        });
        await driverGpsEngine.stopTracking();
        const endMsg = autoInfo?.isAuto
          ? `عاد الوايت إلى محيط المصنع (${autoInfo.distanceFromFactoryMeters ?? 0} م) — تم إغلاق الرحلة #${trip.tripNumber} وتسجيل العودة تلقائياً.`
          : `تم إنهاء الرحلة #${trip.tripNumber} ومزامنة كامل المسار بنجاح`;
        setStatusMsg(endMsg);
        pushToast({
          title: autoInfo?.isAuto
            ? `عودة وإغلاق تلقائي #${trip.tripNumber}`
            : `تم إنهاء الرحلة #${trip.tripNumber}`,
          body: endMsg,
          kind: 'trip_status',
        });
        await loadTrips();
      } else {
        // Offline trip completion: queue trip_end event & stop GPS cleanly, syncs automatically on reconnect
        await enqueueGpsPoint({
          clientEventId,
          tripId: trip.id,
          latitude: endLat,
          longitude: endLng,
          speedKmh: 0,
          accuracyMeters: fix?.accuracy ?? null,
          eventType: 'trip_end',
          deviceRecordedAt: endTime,
          synced: 0,
        });
        await driverGpsEngine.stopTracking();
        const updatedTrips = tripsRef.current.map((t) =>
          t.id === trip.id ? { ...t, status: 'completed', endedAt: endTime } : t
        );
        setTrips(updatedTrips);
        await cacheDriverTrips(updatedTrips);
        await refreshPendingCounts();
        await registerDriverBackgroundSync();
        setStatusMsg(
          autoInfo?.isAuto
            ? `عاد الوايت إلى محيط المصنع (دون إنترنت) — تم إغلاق الرحلة #${trip.tripNumber} محلياً وسيُرفع المسار تلقائياً فور عودة النت.`
            : `تم تسجيل إنهاء الرحلة #${trip.tripNumber} محلياً وسيُرفع كامل المسار تلقائياً فور عودة الإنترنت.`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنهاء الرحلة');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAutoDeliverTank = async (
    ev: Extract<GeofenceEvent, { type: 'auto_deliver_tank' }>
  ) => {
    const deliveredLiters = Math.max(0, Math.min(ev.allocatedLiters, ev.remainingLiters));
    if (deliveredLiters <= 0) return;

    const clientEventId = `auto-del-${ev.tripId}-${ev.orderId}`;
    try {
      await enqueueDelivery({
        clientEventId,
        tripId: ev.tripId,
        orderId: ev.orderId,
        orderNumber: ev.orderNumber,
        deliveredLiters,
        cashCollected: 0,
        notes: 'تسليم تلقائي عند وصول الوايت ضمن 20 متراً دائرياً من خزان الزبون',
        latitude: ev.lat,
        longitude: ev.lng,
        deviceRecordedAt: ev.recordedAt,
        synced: 0,
      });

      await enqueueGpsPoint({
        clientEventId: `gps-auto-del-${ev.tripId}-${ev.orderId}`,
        tripId: ev.tripId,
        latitude: ev.lat,
        longitude: ev.lng,
        speedKmh: 0,
        accuracyMeters: null,
        eventType: 'delivery',
        stopDurationSeconds: null,
        deviceRecordedAt: ev.recordedAt,
        synced: 0,
      });

      // Immediately flip customer tank from Red (requested) to Green (delivered) locally
      const updatedTrips = tripsRef.current.map((t) => {
        if (t.id !== ev.tripId) return t;
        const nextOrders = t.orders.map((o) => {
          if (o.orderId !== ev.orderId) return o;
          const nextDelivered = o.deliveredLiters + deliveredLiters;
          const nextRemaining = Math.max(0, o.remainingLiters - deliveredLiters);
          return {
            ...o,
            deliveredLiters: nextDelivered,
            remainingLiters: nextRemaining,
            orderStatus: nextRemaining === 0 ? 'delivered' : 'partially_delivered',
            tripOrderStatus: nextRemaining === 0 ? 'completed' : 'partial',
          };
        });
        const nextTripDelivered = t.deliveredTotalLiters + deliveredLiters;
        return {
          ...t,
          deliveredTotalLiters: nextTripDelivered,
          remainingLoadLiters: Math.max(0, t.assignedTotalLiters - nextTripDelivered),
          orders: nextOrders,
        };
      });
      setTrips(updatedTrips);
      await cacheDriverTrips(updatedTrips);
      await refreshPendingCounts();

      const autoDelMsg = `تم تحويل طلب «${ev.customerName}» (#${ev.orderNumber}) تلقائياً إلى «تم التسليم» عند وصول الوايت ضمن 20 متراً من الخزان.`;
      setStatusMsg(autoDelMsg);
      pushToast({
        title: `تسليم تلقائي — #${ev.orderNumber}`,
        body: autoDelMsg,
        kind: 'delivery',
      });

      if (navigator.onLine) {
        await syncOfflineQueue();
      } else {
        await registerDriverBackgroundSync();
      }
    } catch {
      // ignore if already queued
    }
  };

  // Subscribe once to automatic geofence triggers (auto-departure, auto-delivery at tank, 300m factory return)
  const geofenceHandlersRef = useRef({
    approvedTrip,
    activeTrip,
    handleStartTrip,
    handleCompleteTrip,
    handleAutoDeliverTank,
  });
  geofenceHandlersRef.current = {
    approvedTrip,
    activeTrip,
    handleStartTrip,
    handleCompleteTrip,
    handleAutoDeliverTank,
  };

  useEffect(() => {
    return driverGpsEngine.onGeofenceEvent((ev) => {
      const h = geofenceHandlersRef.current;
      if (ev.type === 'auto_depart_factory') {
        const target =
          h.approvedTrip && h.approvedTrip.id === ev.tripId
            ? h.approvedTrip
            : tripsRef.current.find((t) => t.id === ev.tripId && t.status === 'approved');
        if (target) {
          h.handleStartTrip(target, {
            lat: ev.lat,
            lng: ev.lng,
            accuracy: ev.accuracy,
            recordedAt: ev.recordedAt,
            isAuto: true,
          });
        }
      } else if (ev.type === 'auto_deliver_tank') {
        h.handleAutoDeliverTank(ev);
      } else if (ev.type === 'auto_return_factory') {
        const target =
          h.activeTrip && h.activeTrip.id === ev.tripId
            ? h.activeTrip
            : tripsRef.current.find((t) => t.id === ev.tripId && t.status === 'in_progress');
        if (target) {
          h.handleCompleteTrip(target, {
            lat: ev.lat,
            lng: ev.lng,
            accuracy: ev.accuracy,
            recordedAt: ev.recordedAt,
            isAuto: true,
            distanceFromFactoryMeters: ev.distanceFromFactoryMeters,
          });
        }
      }
    });
  }, []);

  const handleRecordDelivery = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deliveryModal) return;
    setSubmitting(true);
    setError(null);

    const { trip, order } = deliveryModal;
    const deliveredLiters = Math.round(Number(deliveryForm.deliveredLiters));
    const cashCollected = Number(deliveryForm.cashCollected || 0);

    if (deliveredLiters < 0 || deliveredLiters > order.remainingLiters) {
      setError(`الكمية المسلمة يجب أن تكون بين 0 و ${order.remainingLiters} لتر`);
      setSubmitting(false);
      return;
    }
    if (cashCollected < 0 || cashCollected > order.remainingDue + 0.01) {
      setError(`المبلغ المحصل لا يمكن أن يتجاوز المستحق (${formatYER(order.remainingDue)})`);
      setSubmitting(false);
      return;
    }

    try {
      const fix =
        (await getCurrentPositionOnce()) ||
        (gpsState.lastFix ? { lat: gpsState.lastFix.lat, lng: gpsState.lastFix.lng } : null);
      const recordedAt = new Date().toISOString();
      const clientEventId = `del-${trip.id}-${order.orderId}-${Date.now()}`;

      await enqueueDelivery({
        clientEventId,
        tripId: trip.id,
        orderId: order.orderId,
        orderNumber: order.orderNumber,
        deliveredLiters,
        cashCollected,
        notes: deliveryForm.notes.trim(),
        latitude: fix?.lat ?? order.deliveryLat ?? null,
        longitude: fix?.lng ?? order.deliveryLng ?? null,
        deviceRecordedAt: recordedAt,
        synced: 0,
      });

      // Also log a delivery GPS event on the trip route
      if (fix || (order.deliveryLat !== null && order.deliveryLng !== null)) {
        await enqueueGpsPoint({
          clientEventId: `gps-del-${trip.id}-${order.orderId}-${Date.now()}`,
          tripId: trip.id,
          latitude: fix?.lat ?? order.deliveryLat ?? FACTORY_COORDS.lat,
          longitude: fix?.lng ?? order.deliveryLng ?? FACTORY_COORDS.lng,
          speedKmh: 0,
          accuracyMeters: null,
          eventType: 'delivery',
          stopDurationSeconds: null,
          deviceRecordedAt: recordedAt,
          synced: 0,
        });
      }

      // Optimistically update local cached trips so offline UI & green home-tank icon update immediately
      const updatedTrips = trips.map((t) => {
        if (t.id !== trip.id) return t;
        const nextOrders = t.orders.map((o) => {
          if (o.orderId !== order.orderId) return o;
          const nextDelivered = o.deliveredLiters + deliveredLiters;
          const nextRemaining = Math.max(0, o.remainingLiters - deliveredLiters);
          const nextPaid = Number((o.paidAmount + cashCollected).toFixed(2));
          const nextRemainingDue = Math.max(0, Number((o.remainingDue - cashCollected).toFixed(2)));
          return {
            ...o,
            deliveredLiters: nextDelivered,
            remainingLiters: nextRemaining,
            paidAmount: nextPaid,
            remainingDue: nextRemainingDue,
            orderStatus: nextRemaining === 0 ? 'delivered' : 'partially_delivered',
            tripOrderStatus: nextRemaining === 0 ? 'completed' : 'partial',
          };
        });
        const nextTripDelivered = t.deliveredTotalLiters + deliveredLiters;
        return {
          ...t,
          deliveredTotalLiters: nextTripDelivered,
          remainingLoadLiters: Math.max(0, t.assignedTotalLiters - nextTripDelivered),
          orders: nextOrders,
        };
      });
      setTrips(updatedTrips);
      await cacheDriverTrips(updatedTrips);

      await refreshPendingCounts();
      setDeliveryModal(null);
      setDeliveryForm({ deliveredLiters: '', cashCollected: '', notes: '' });

      if (navigator.onLine) {
        await syncOfflineQueue();
      } else {
        await registerDriverBackgroundSync();
        setStatusMsg(
          'تم حفظ التسليم محلياً على الجهاز (وتحديث حالة الخزان إلى أخضر) وسيتم الرفع تلقائياً فور عودة الإنترنت.'
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ التسليم');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDriverAddCustomer = async (payload: {
    fullName: string;
    phone: string;
    areaId: number | null;
    areaName: string;
    detailedAddress: string;
    latitude: number | null;
    longitude: number | null;
    tankCapacityLiters: number;
    notes: string;
  }) => {
    setSubmitting(true);
    setError(null);
    try {
      if (navigator.onLine) {
        const created = await apiRequest<{ fullName: string }>('/driver/customers', {
          method: 'POST',
          body: payload,
        });
        setShowAddCustomer(false);
        setStatusMsg(`تم إضافة العميل «${created.fullName}» بنجاح.`);
        await loadDirectory();
      } else {
        const clientEventId = `drv-cust-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        await enqueueDriverCustomer({
          clientEventId,
          ...payload,
          deviceRecordedAt: new Date().toISOString(),
          synced: 0,
        });
        await refreshPendingCounts();
        await registerDriverBackgroundSync();
        await loadDirectory();
        setShowAddCustomer(false);
        setStatusMsg(
          `تم حفظ العميل «${payload.fullName}» محلياً (دون إنترنت) وسيُرفع تلقائياً فور عودة النت.`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إضافة العميل');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDriverAddOrder = async (payload: {
    customerId: number | null;
    customerClientEventId: string | null;
    customerName: string;
    areaId: number | null;
    areaName: string;
    requestedLiters: number;
    deliveryAddress: string;
    deliveryLat: number | null;
    deliveryLng: number | null;
    customerNotes: string;
  }) => {
    setSubmitting(true);
    setError(null);
    try {
      const clientEventId = `drv-ord-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      if (navigator.onLine && payload.customerId !== null) {
        const created = await apiRequest<{ orderNumber: string; totalAmount: number }>('/orders', {
          method: 'POST',
          body: {
            customerId: payload.customerId,
            areaId: payload.areaId,
            areaName: payload.areaName,
            requestedLiters: payload.requestedLiters,
            deliveryAddress: payload.deliveryAddress,
            deliveryLat: payload.deliveryLat,
            deliveryLng: payload.deliveryLng,
            customerNotes: payload.customerNotes,
            clientRequestId: clientEventId,
          },
        });
        setShowAddOrder(false);
        setStatusMsg(
          `تم تسجيل الطلب #${created.orderNumber} للعميل «${payload.customerName}» بإجمالي ${formatYER(created.totalAmount)}.`
        );
      } else {
        await enqueueDriverOrder({
          clientEventId,
          customerId: payload.customerId,
          customerClientEventId: payload.customerClientEventId,
          customerName: payload.customerName,
          areaId: payload.areaId,
          areaName: payload.areaName,
          requestedLiters: payload.requestedLiters,
          deliveryAddress: payload.deliveryAddress,
          deliveryLat: payload.deliveryLat,
          deliveryLng: payload.deliveryLng,
          customerNotes: payload.customerNotes,
          deviceRecordedAt: new Date().toISOString(),
          synced: 0,
        });
        await refreshPendingCounts();
        await registerDriverBackgroundSync();
        setShowAddOrder(false);
        setStatusMsg(
          `تم حفظ طلب العميل «${payload.customerName}» (${formatLiters(payload.requestedLiters)}) محلياً وسيُرفع تلقائياً فور عودة الإنترنت.`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تسجيل الطلب');
    } finally {
      setSubmitting(false);
    }
  };

  const totalPendingCount =
    pendingCounts.gps + pendingCounts.deliveries + pendingCounts.customers + pendingCounts.orders;

  const activeMapPins: MapPinItem[] = [];
  const activeOrderCustomerCoords = new Set<string>();

  if (gpsState.lastFix) {
    activeMapPins.push({
      id: 'driver-self',
      lat: gpsState.lastFix.lat,
      lng: gpsState.lastFix.lng,
      title: `${activeTrip?.tankerName || me?.driverTanker?.name || 'الوايت'} — موقعك الحالي`,
      subtitle: gpsState.gpsOffActive
        ? 'تحذير: إشارة GPS مغلقة حالياً'
        : `السرعة: ${gpsState.lastFix.speedKmh ?? 0} كم/س`,
      badgeText: gpsState.gpsOffActive
        ? 'GPS مغلق'
        : activeTrip?.tankerName || me?.driverTanker?.name || 'الوايت',
      kind: 'tanker',
    });
  }

  activeTrip?.orders.forEach((o) => {
    if (o.deliveryLat && o.deliveryLng) {
      const isDelivered = o.remainingLiters === 0 || o.orderStatus === 'delivered';
      activeOrderCustomerCoords.add(`${o.deliveryLat.toFixed(4)},${o.deliveryLng.toFixed(4)}`);
      activeMapPins.push({
        id: `ord-${o.orderId}`,
        lat: o.deliveryLat,
        lng: o.deliveryLng,
        title: `${o.customerName} (#${o.orderNumber})`,
        subtitle: `${o.areaName} · ${formatLiters(o.allocatedLiters)} · ${
          isDelivered ? 'تم التسليم' : 'بانتظار التسليم'
        }`,
        badgeText: isDelivered ? 'تم التسليم' : 'مطلوب',
        kind: isDelivered ? 'customer_delivered' : 'customer_requested',
      });
    }
  });

  // Stops along active trip
  gpsState.stops.forEach((st, idx) => {
    activeMapPins.push({
      id: `drv-stop-${st.id || idx}`,
      lat: st.lat,
      lng: st.lng,
      title: st.isOngoing ? 'توقف جاري الآن' : `توقف #${idx + 1}`,
      subtitle: `المدة: ${formatDurationAr(st.durationSeconds)}\nمن: ${formatDateTime(st.startedAt)}`,
      badgeText: formatDurationAr(st.durationSeconds),
      kind: 'stop',
    });
  });

  // GPS-Off incidents along active trip
  gpsState.gpsOffEvents.forEach((ev, idx) => {
    activeMapPins.push({
      id: `drv-gpsoff-${ev.id || idx}`,
      lat: ev.lat,
      lng: ev.lng,
      title: ev.isOngoing ? 'إغلاق GPS مستمر' : `إغلاق GPS #${idx + 1}`,
      subtitle: `مدة الانقطاع: ${formatDurationAr(ev.durationSeconds)}\nالوقت: ${formatDateTime(
        ev.startedAt
      )}`,
      badgeText: `GPS مغلق · ${formatDurationAr(ev.durationSeconds)}`,
      kind: 'gps_off',
    });
  });

  // Optional overlay of all other customers (gray home tanks)
  if (showAllCustomersOnMap) {
    customers.forEach((c, idx) => {
      if (c.latitude === null || c.longitude === null) return;
      const coordKey = `${c.latitude.toFixed(4)},${c.longitude.toFixed(4)}`;
      if (activeOrderCustomerCoords.has(coordKey)) return;
      activeMapPins.push({
        id: `drv-cust-overlay-${c.id ?? c.clientEventId ?? idx}`,
        lat: c.latitude,
        lng: c.longitude,
        title: c.fullName,
        subtitle: `${c.areaName || 'بدون منطقة'} · ${c.phone} · سعة ${formatLiters(
          c.tankCapacityLiters
        )}`,
        kind: 'customer_normal',
      });
    });
  }

  // Normal Customer Directory Map pins (all customers shown as Gray Home Water Tanks)
  const customerBrowsePins: MapPinItem[] = customers
    .filter((c) => c.latitude !== null && c.longitude !== null)
    .map((c, idx) => ({
      id: `browse-cust-${c.id ?? c.clientEventId ?? idx}`,
      lat: c.latitude!,
      lng: c.longitude!,
      title: c.fullName,
      subtitle: `${c.areaName || 'بدون منطقة'} · ${c.phone} · سعة الخزان: ${formatLiters(
        c.tankCapacityLiters
      )}`,
      kind: 'customer_normal',
    }));

  return (
    <div className="min-h-screen bg-slate-50 pb-12">
      {/* Compact Sticky Mobile Top Bar */}
      <header className="sticky top-0 z-30 h-14 bg-white border-b border-slate-200 px-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <img
            src={BRAND_ASSETS.logo}
            alt="مياه السحاب"
            referrerPolicy="no-referrer"
            className="w-8 h-8 rounded-lg object-cover shrink-0"
          />
          <div className="min-w-0">
            <div className="text-sm font-bold text-slate-900 truncate">تطبيق السائق – مياه السحاب</div>
            <div className="text-[11px] text-slate-500 truncate">
              {me?.driver?.fullName || me?.profile.fullName}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <PWAInstallButton compact />
          {onBackToAdmin && (
            <button
              type="button"
              onClick={onBackToAdmin}
              className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              لوحة المدير
            </button>
          )}
          <button
            type="button"
            onClick={logout}
            className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-200 text-slate-700 cursor-pointer"
            aria-label="تسجيل الخروج"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      <main className="max-w-4xl mx-auto p-4 space-y-5">
        {/* Driver Quick Field Actions: Add Customer & Add Order */}
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => {
              setError(null);
              setShowAddCustomer(true);
            }}
            className="rounded-xl border border-sky-200 bg-white p-3.5 flex items-center justify-center gap-2 text-sm font-bold text-sky-800 hover:bg-sky-50 transition-colors cursor-pointer"
          >
            <UserPlus className="w-4 h-4 shrink-0" />
            <span>إضافة عميل</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setShowAddOrder(true);
            }}
            className="rounded-xl bg-emerald-600 p-3.5 flex items-center justify-center gap-2 text-sm font-bold text-white hover:bg-emerald-700 transition-colors cursor-pointer"
          >
            <ClipboardPlus className="w-4 h-4 shrink-0" />
            <span>إضافة طلب مياه</span>
          </button>
        </div>

        {/* Driver Vehicle, Background Mode & Offline Sync Status Bar */}
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-center">
            <div>
              <div className="text-xs text-slate-500">الوايت المخصص</div>
              <div className="text-base font-bold text-slate-900 mt-0.5">
                {me?.driverTanker?.name || activeTrip?.tankerName || 'حسب الرحلة المخصصة'}
              </div>
              {(me?.driverTanker || activeTrip) && (
                <div className="text-xs text-sky-700 font-semibold tabular-nums">
                  السعة القصوى:{' '}
                  {formatLiters(me?.driverTanker?.capacityLiters || activeTrip?.tankerCapacity || 0)}
                </div>
              )}
            </div>

            <div>
              <div className="text-xs text-slate-500">حالة الاتصال وتسجيل المسار</div>
              <div className="mt-1 flex items-center gap-2 text-sm font-semibold">
                {isOnline ? (
                  <span className="inline-flex items-center gap-1.5 text-emerald-700">
                    <Wifi className="w-4 h-4" /> متصل بالخادم
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-amber-700">
                    <WifiOff className="w-4 h-4" /> دون إنترنت (التسجيل مستمر محلياً)
                  </span>
                )}
              </div>
              <div className="text-xs text-slate-500 mt-0.5 tabular-nums">
                GPS:{' '}
                {gpsState.gpsActive
                  ? `نشط — ${gpsState.routePath.length} نقطة مسار مسجلة`
                  : 'متوقف (يبدأ تلقائياً مع الرحلة)'}
              </div>
            </div>

            <div className="flex flex-col sm:items-end gap-2">
              <div className="text-xs text-slate-600 tabular-nums">
                بانتظار الرفع: <strong>{pendingCounts.gps}</strong> GPS ·{' '}
                <strong>{pendingCounts.deliveries}</strong> تسليم ·{' '}
                <strong>{pendingCounts.customers}</strong> عميل ·{' '}
                <strong>{pendingCounts.orders}</strong> طلب
              </div>
              <button
                type="button"
                disabled={!isOnline || syncing || totalPendingCount === 0}
                onClick={syncOfflineQueue}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-50 cursor-pointer"
              >
                <CloudUpload className="w-4 h-4" />
                {syncing ? 'جاري رفع السجلات...' : 'رفع ومزامنة الآن'}
              </button>
            </div>
          </div>

          {/* Background Operation Toggle Bar */}
          <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <Radio
                className={`w-4 h-4 mt-0.5 shrink-0 ${
                  gpsState.backgroundModeEnabled ? 'text-emerald-600' : 'text-slate-400'
                }`}
              />
              <div>
                <div className="text-xs font-bold text-slate-900">
                  استمرار تسجيل المسار في الخلفية (وضع السائق)
                </div>
                <p className="text-[11px] text-slate-500 mt-0.5 leading-relaxed">
                  يواصل تسجيل نقاط GPS في الخلفية أثناء الخروج من التطبيق أو انقطاع الإنترنت ويرفع
                  المسار تلقائياً فور عودة الشبكة.
                  {gpsState.audioKeepAliveActive && ' · إبقاء الخلفية نشط.'}
                  {gpsState.wakeLockActive && ' · منع السكون نشط.'}
                  {gpsState.bgSyncRegistered && ' · المزامنة الخلفية مفعّلة.'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {activeTrip && gpsState.backgroundModeEnabled && !gpsState.audioKeepAliveActive && (
                <button
                  type="button"
                  onClick={() => driverGpsEngine.primeBackgroundKeepAlive()}
                  className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-bold text-sky-800 hover:bg-sky-100 whitespace-nowrap cursor-pointer"
                >
                  تنشيط الخلفية
                </button>
              )}
              <button
                type="button"
                onClick={toggleBackgroundMode}
                className={`rounded-lg px-3.5 py-1.5 text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                  gpsState.backgroundModeEnabled
                    ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                    : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {gpsState.backgroundModeEnabled ? 'وضع الخلفية: مفعّل' : 'تفعيل وضع الخلفية'}
              </button>
            </div>
          </div>
        </div>

        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
            {error}
          </div>
        )}
        {gpsState.gpsError && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
            {gpsState.gpsError}
          </div>
        )}
        {statusMsg && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
            {statusMsg}
          </div>
        )}

        {/* Standby Auto-Departure Banner when an approved trip waits at the factory */}
        {!activeTrip && approvedTrip && (
          <div className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-sky-900">
            <div className="flex items-center gap-2">
              <Navigation className="w-4 h-4 text-sky-700 shrink-0" />
              <span>
                الرحلة المعتمدة <strong>#{approvedTrip.tripNumber}</strong> جاهزة — سيبدأ تسجيل
                المسار الفعلي تلقائياً فور تحرك الوايت من موقع المصنع، وتُسجّل العودة وتُغلق الرحلة
                والمسار تلقائياً عند العودة لمحيط {FACTORY_RETURN_RADIUS_METERS} أمتار دائرية.
              </span>
            </div>
            {gpsState.distanceFromFactoryMeters !== null && (
              <span className="font-mono-num font-bold text-sky-800">
                البعد عن المصنع: {gpsState.distanceFromFactoryMeters} م
              </span>
            )}
          </div>
        )}

        {/* Active Trip Live Panel + Live Offline-First GPS Route Polyline Map */}
        {activeTrip && (
          <section className="rounded-xl border border-sky-200 bg-white overflow-hidden">
            <div className="p-4 bg-sky-50 border-b border-sky-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-sky-800">الرحلة النشطة حالياً</div>
                <h2 className="text-lg font-bold text-slate-900 mt-0.5">
                  #{activeTrip.tripNumber} — {activeTrip.tankerName}
                </h2>
                <div className="text-xs text-slate-600 mt-0.5 tabular-nums">
                  الحمولة: {formatLiters(activeTrip.assignedTotalLiters)} · المسلم:{' '}
                  {formatLiters(activeTrip.deliveredTotalLiters)} · المتبقي:{' '}
                  {formatLiters(activeTrip.remainingLoadLiters)}
                </div>
              </div>
              <button
                type="button"
                disabled={submitting}
                onClick={() => handleCompleteTrip(activeTrip)}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                <Square className="w-4 h-4" />
                {isOnline ? 'إنهاء الرحلة ومزامنة المسار' : 'إنهاء الرحلة (حفظ محلي)'}
              </button>
            </div>

            {gpsState.gpsOffActive && (
              <div className="px-4 py-2.5 bg-rose-50 border-b border-rose-200 flex items-center gap-2 text-xs font-bold text-rose-800">
                <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
                <span>
                  تنبيه: تم رصد إغلاق أو انقطاع إشارة GPS أثناء الرحلة — يتم توثيق مدة الإغلاق تلقائياً
                  في سجل المسار.
                </span>
              </div>
            )}

            {/* Automatic Trip & Customer Tank Geofence Status */}
            <div className="px-4 py-3 bg-emerald-50/70 border-b border-emerald-100 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="font-bold text-emerald-950">
                {gpsState.hasDepartedFactory
                  ? `تسليم تلقائي عند الوصول ≤ ${CUSTOMER_TANK_GEOFENCE_METERS}م من الخزان · إغلاق الرحلة عند العودة ≤ ${FACTORY_RETURN_RADIUS_METERS}م من المصنع`
                  : `داخل محيط المصنع — تسليم تلقائي عند ≤ ${CUSTOMER_TANK_GEOFENCE_METERS}م من الخزان المستهدف`}
              </div>
              {gpsState.distanceFromFactoryMeters !== null && (
                <div className="text-[11px] text-emerald-900 font-mono-num">
                  البعد عن المصنع:{' '}
                  {gpsState.distanceFromFactoryMeters >= 1000
                    ? `${(gpsState.distanceFromFactoryMeters / 1000).toFixed(2)} كم`
                    : `${gpsState.distanceFromFactoryMeters} م`}
                </div>
              )}
            </div>

            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
              <div className="flex flex-wrap items-center gap-3">
                {gpsState.lastFix && (
                  <span className="inline-flex items-center gap-1.5 text-sky-800 font-semibold">
                    <Navigation className="w-3.5 h-3.5" />
                    المسار الفعلي ({gpsState.routePath.length} نقطة)
                  </span>
                )}
                <span className="inline-flex items-center gap-1 text-amber-800 font-medium tabular-nums">
                  <Clock className="w-3.5 h-3.5" />
                  التوقفات: {gpsState.stops.length}
                </span>
                <span
                  className={`inline-flex items-center gap-1 font-medium tabular-nums ${
                    gpsState.gpsOffEvents.length > 0 ? 'text-rose-700' : 'text-slate-500'
                  }`}
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                  إغلاق GPS: {gpsState.gpsOffEvents.length}
                </span>
              </div>
              <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showAllCustomersOnMap}
                  onChange={(e) => setShowAllCustomersOnMap(e.target.checked)}
                />
                إظهار بقية الزبائن (خزانات رمادية)
              </label>
            </div>

            <div className="p-4 space-y-4">
              <MiyahMap
                center={
                  gpsState.lastFix
                    ? { lat: gpsState.lastFix.lat, lng: gpsState.lastFix.lng }
                    : factoryCoords
                }
                zoom={13}
                heightClass="h-72"
                pins={activeMapPins}
                routePath={gpsState.routePath}
                showFactoryPin
                factoryCoords={factoryCoords}
                factoryTitle={factoryTitle}
                factorySubtitle={factorySubtitle}
                factoryRadiusMeters={FACTORY_RETURN_RADIUS_METERS}
              />
              <MiyahMapLegend
                items={[
                  'factory',
                  'tanker',
                  'customer_requested',
                  'customer_delivered',
                  ...(showAllCustomersOnMap ? (['customer_normal'] as const) : []),
                  'stop',
                  'gps_off',
                ]}
              />

              <div className="space-y-3">
                <h3 className="text-sm font-bold text-slate-900">
                  الطلبات المخصصة في هذه الرحلة ({activeTrip.orders.length})
                </h3>
                {activeTrip.orders.map((ord) => (
                  <div
                    key={ord.orderId}
                    className="rounded-xl border border-slate-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono-num text-xs font-bold text-sky-800">
                          #{ord.orderNumber}
                        </span>
                        <span className="text-sm font-bold text-slate-900">
                          {ord.customerName}
                        </span>
                      </div>
                      <div className="text-xs text-slate-600 flex items-center gap-1">
                        <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        {ord.areaName} — {ord.deliveryAddress}
                      </div>
                      <div className="text-xs text-slate-700 tabular-nums">
                        المخصص: <strong>{formatLiters(ord.allocatedLiters)}</strong> · المتبقي:{' '}
                        <strong>{formatLiters(ord.remainingLiters)}</strong> · المستحق للتحصيل:{' '}
                        <strong className="text-emerald-700">{formatYER(ord.remainingDue)}</strong>
                      </div>
                      {ord.customerNotes && (
                        <div className="text-xs text-amber-800 bg-amber-50 px-2.5 py-1 rounded-md">
                          ملاحظة العميل: {ord.customerNotes}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <a
                        href={`tel:${ord.customerPhone}`}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <Phone className="w-4 h-4" />
                        اتصال
                      </a>
                      {ord.remainingLiters > 0 ? (
                        <button
                          type="button"
                          onClick={() => {
                            setDeliveryModal({ trip: activeTrip, order: ord });
                            setDeliveryForm({
                              deliveredLiters: String(
                                Math.min(ord.allocatedLiters, ord.remainingLiters)
                              ),
                              cashCollected: String(ord.remainingDue),
                              notes: '',
                            });
                          }}
                          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700 cursor-pointer"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          تسجيل التسليم
                        </button>
                      ) : (
                        <span className="text-xs font-bold text-emerald-700 px-3">
                          تم التسليم بالكامل
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </section>
        )}

        {/* All Assigned Trips List */}
        <section className="space-y-3">
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Truck className="w-4 h-4 text-sky-700" />
            مهام التوصيل المخصصة
          </h2>

          {loading ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
              جاري تحميل المهام...
            </div>
          ) : trips.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
              لا توجد رحلات مخصصة لك حالياً. يمكنك استخدام أزرار «إضافة عميل» و«إضافة طلب مياه»
              أعلاه لتسجيل العملاء والطلبات الميدانية.
            </div>
          ) : (
            <div className="space-y-3">
              {trips.map((tr) => {
                const meta = TRIP_STATUS_META[tr.status] || {
                  label: tr.status,
                  textClass: 'text-slate-600',
                };
                return (
                  <div
                    key={tr.id}
                    className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono-num text-xs font-bold text-slate-900">
                          #{tr.tripNumber}
                        </span>
                        <span className={`text-xs font-semibold ${meta.textClass}`}>
                          {meta.label}
                        </span>
                      </div>
                      <div className="text-sm font-semibold text-slate-800 mt-1">
                        {tr.tankerName} · الحمولة: {formatLiters(tr.assignedTotalLiters)} · عدد
                        الطلبات: {tr.orders.length}
                      </div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        {tr.approvedAt
                          ? `تم الاعتماد: ${formatDateTime(tr.approvedAt)}`
                          : 'بانتظار اعتماد المدير قبل السماح ببدء الرحلة'}
                      </div>
                    </div>

                    {tr.status === 'approved' && !activeTrip && (
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => handleStartTrip(tr)}
                        className="inline-flex items-center justify-center gap-2 rounded-lg bg-sky-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-sky-800 disabled:opacity-50 cursor-pointer shrink-0"
                      >
                        <Play className="w-4 h-4" />
                        {isOnline ? 'بدء الرحلة وتشغيل GPS' : 'بدء الرحلة دون إنترنت (GPS محلي)'}
                      </button>
                    )}
                    {tr.status === 'draft' && (
                      <span className="text-xs font-medium text-amber-700">
                        مغلق حتى اعتماد المدير
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Normal Customer Directory Map (Gray Home Tanks) for Driver Field Reference */}
        <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <button
            type="button"
            onClick={() => setShowCustomersBrowseMap((v) => !v)}
            className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-right hover:bg-slate-50 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2">
              <MapIcon className="w-4 h-4 text-slate-600" />
              <span className="text-sm font-bold text-slate-900">
                خريطة استعراض الزبائن ({customerBrowsePins.length} موقع مسجل)
              </span>
            </div>
            <span className="text-xs font-semibold text-sky-700">
              {showCustomersBrowseMap ? 'إخفاء الخريطة' : 'عرض الخريطة'}
            </span>
          </button>
          {showCustomersBrowseMap && (
            <div className="p-4 pt-0 space-y-3 border-t border-slate-100">
              <MiyahMap
                center={factoryCoords}
                zoom={12}
                heightClass="h-72"
                pins={customerBrowsePins}
                showFactoryPin
                factoryCoords={factoryCoords}
                factoryTitle={factoryTitle}
                factorySubtitle={factorySubtitle}
              />
              <MiyahMapLegend items={['factory', 'customer_normal']} />
            </div>
          )}
        </section>
      </main>

      {/* Driver Add Customer Modal (Online + Offline Queued) */}
      <DriverAddCustomerModal
        open={showAddCustomer}
        isOnline={isOnline}
        areas={areas}
        defaultCoords={
          gpsState.lastFix ? { lat: gpsState.lastFix.lat, lng: gpsState.lastFix.lng } : null
        }
        submitting={submitting}
        onClose={() => setShowAddCustomer(false)}
        onLocate={async () => {
          const fix = await getCurrentPositionOnce();
          return fix ? { lat: fix.lat, lng: fix.lng } : null;
        }}
        onSubmit={handleDriverAddCustomer}
      />

      {/* Driver Add Order Modal (Online + Offline Queued) */}
      <DriverAddOrderModal
        open={showAddOrder}
        isOnline={isOnline}
        customers={customers}
        areas={areas}
        unifiedPricePerLiter={unifiedPricePerLiter}
        defaultCoords={
          gpsState.lastFix ? { lat: gpsState.lastFix.lat, lng: gpsState.lastFix.lng } : null
        }
        submitting={submitting}
        onClose={() => setShowAddOrder(false)}
        onQuickAddCustomer={() => {
          setShowAddOrder(false);
          setShowAddCustomer(true);
        }}
        onLocate={async () => {
          const fix = await getCurrentPositionOnce();
          return fix ? { lat: fix.lat, lng: fix.lng } : null;
        }}
        onSubmit={handleDriverAddOrder}
      />

      {/* Delivery & Cash Collection Modal (Supports Partial Delivery & Offline Queue) */}
      {deliveryModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleRecordDelivery}
            className="w-full max-w-md rounded-xl bg-white p-6 border border-slate-200 shadow-xl space-y-4"
          >
            <div>
              <h3 className="text-base font-bold text-slate-900">
                تسجيل التسليم — #{deliveryModal.order.orderNumber}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                العميل: {deliveryModal.order.customerName} · المطلوب المتبقي:{' '}
                {formatLiters(deliveryModal.order.remainingLiters)}
              </p>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                الكمية المسلمة فعلياً (لتر) — يدعم التسليم الجزئي
              </label>
              <input
                type="number"
                min={0}
                max={deliveryModal.order.remainingLiters}
                required
                value={deliveryForm.deliveredLiters}
                onChange={(e) =>
                  setDeliveryForm({ ...deliveryForm, deliveredLiters: e.target.value })
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-mono-num"
              />
              <div className="text-xs text-slate-500 mt-1 tabular-nums">
                الكمية المتبقية بعد التسليم:{' '}
                <strong>
                  {formatLiters(
                    Math.max(
                      0,
                      deliveryModal.order.remainingLiters -
                        (Number(deliveryForm.deliveredLiters) || 0)
                    )
                  )}
                </strong>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                المبلغ النقدي المحصل (ريال يمني) — المستحق:{' '}
                {formatYER(deliveryModal.order.remainingDue)}
              </label>
              <input
                type="number"
                min={0}
                max={deliveryModal.order.remainingDue}
                step="0.5"
                required
                value={deliveryForm.cashCollected}
                onChange={(e) =>
                  setDeliveryForm({ ...deliveryForm, cashCollected: e.target.value })
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-mono-num"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                ملاحظات التسليم (اختياري)
              </label>
              <textarea
                rows={2}
                value={deliveryForm.notes}
                onChange={(e) => setDeliveryForm({ ...deliveryForm, notes: e.target.value })}
                placeholder="مثال: تم التعبئة في الخزان الأرضي..."
                className="w-full rounded-lg border border-slate-300 p-2.5 text-sm"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeliveryModal(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-700 cursor-pointer"
              >
                {isOnline ? 'حفظ ومزامنة التسليم' : 'حفظ محلياً (دون إنترنت)'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
