import { FACTORY_COORDS } from './constants.ts';
import {
  clearDriverTrackingNotification,
  getSavedBackgroundMode,
  registerDriverBackgroundSync,
  requestScreenWakeLock,
  saveBackgroundMode,
  showDriverTrackingNotification,
  startBackgroundAudioKeepAlive,
  stopBackgroundAudioKeepAlive,
  triggerServiceWorkerSyncNow,
  WakeLockController,
} from './driverBackground.ts';
import {
  clearActiveTripState,
  enqueueGpsPoint,
  getActiveTripState,
  getLocalTripGpsPoints,
  OfflineGpsPoint,
  saveActiveTripState,
} from './offlineDb.ts';
import {
  AUTO_DELIVERY_STOP_SECONDS,
  computeRouteMetrics,
  CUSTOMER_TANK_GEOFENCE_METERS,
  DEFAULT_DIESEL_LITERS_PER_100KM,
  FACTORY_AUTO_START_RADIUS_METERS,
  FACTORY_DEPARTURE_CONFIRM_METERS,
  FACTORY_RETURN_RADIUS_METERS,
  haversineMeters,
} from './routeMetrics.ts';

export interface GpsFixSnapshot {
  lat: number;
  lng: number;
  speedKmh: number | null;
  accuracy: number | null;
  recordedAt: string;
}

export interface LocalStopEvent {
  id: string;
  lat: number;
  lng: number;
  startedAt: string;
  endedAt: string | null;
  durationSeconds: number;
  isOngoing: boolean;
}

export interface LocalGpsOffEvent {
  id: string;
  lat: number;
  lng: number;
  startedAt: string;
  endedAt: string | null;
  durationSeconds: number;
  isOngoing: boolean;
}

export interface PendingTankTarget {
  orderId: number;
  orderNumber: string;
  customerName: string;
  lat: number;
  lng: number;
  allocatedLiters: number;
  remainingLiters: number;
}

export interface GeofenceConfig {
  factoryLat: number;
  factoryLng: number;
  dieselLitersPer100Km: number;
  pendingTargets: PendingTankTarget[];
}

export type GeofenceEvent =
  | {
      type: 'auto_depart_factory';
      tripId: number;
      lat: number;
      lng: number;
      accuracy: number | null;
      recordedAt: string;
    }
  | {
      type: 'auto_deliver_tank';
      tripId: number;
      orderId: number;
      orderNumber: string;
      customerName: string;
      allocatedLiters: number;
      remainingLiters: number;
      lat: number;
      lng: number;
      recordedAt: string;
    }
  | {
      type: 'auto_return_factory';
      tripId: number;
      lat: number;
      lng: number;
      accuracy: number | null;
      distanceFromFactoryMeters: number;
      recordedAt: string;
    };

export interface GpsEngineState {
  activeTripId: number | null;
  activeTripNumber: string | null;
  watchingDepartureTripId: number | null;
  gpsActive: boolean;
  gpsOffActive: boolean;
  gpsOffSince: string | null;
  backgroundModeEnabled: boolean;
  bgSyncRegistered: boolean;
  wakeLockActive: boolean;
  audioKeepAliveActive: boolean;
  lastFix: GpsFixSnapshot | null;
  routePath: Array<{ lat: number; lng: number }>;
  distanceKm: number;
  dieselLiters: number;
  dieselRatePer100Km: number;
  hasDepartedFactory: boolean;
  distanceFromFactoryMeters: number | null;
  stops: LocalStopEvent[];
  gpsOffEvents: LocalGpsOffEvent[];
  gpsError: string | null;
}

type Listener = (state: GpsEngineState) => void;
type SyncTrigger = () => void;
type GeofenceListener = (event: GeofenceEvent) => void;

const STOP_RADIUS_METERS = 30;
const STOP_MIN_SECONDS = 60; // Record any stationary stop >= 1 minute
const GPS_OFF_SILENCE_MS = 45000; // If no fix arrives for 45s during active trip, log gps_off

function getDepartedStorageKey(tripId: number): string {
  return `miyah_trip_departed_${tripId}`;
}

function readPersistedDeparted(tripId: number): boolean {
  try {
    return window.localStorage.getItem(getDepartedStorageKey(tripId)) === '1';
  } catch {
    return false;
  }
}

function savePersistedDeparted(tripId: number): void {
  try {
    window.localStorage.setItem(getDepartedStorageKey(tripId), '1');
  } catch {
    // ignore
  }
}

function clearPersistedDeparted(tripId: number): void {
  try {
    window.localStorage.removeItem(getDepartedStorageKey(tripId));
  } catch {
    // ignore
  }
}

function summarizeLocalEvents(points: OfflineGpsPoint[]): {
  stops: LocalStopEvent[];
  gpsOffEvents: LocalGpsOffEvent[];
} {
  const stops: LocalStopEvent[] = [];
  const gpsOffEvents: LocalGpsOffEvent[] = [];

  let openStop: LocalStopEvent | null = null;
  let openOff: LocalGpsOffEvent | null = null;

  for (const p of points) {
    if (p.eventType === 'stop_start') {
      const startedMs =
        new Date(p.deviceRecordedAt).getTime() - (p.stopDurationSeconds || 0) * 1000;
      openStop = {
        id: p.clientEventId,
        lat: p.latitude,
        lng: p.longitude,
        startedAt: new Date(startedMs).toISOString(),
        endedAt: null,
        durationSeconds: p.stopDurationSeconds || 0,
        isOngoing: true,
      };
      stops.push(openStop);
    } else if (p.eventType === 'stop_end') {
      if (openStop) {
        openStop.endedAt = p.deviceRecordedAt;
        openStop.durationSeconds =
          p.stopDurationSeconds ??
          Math.max(
            0,
            Math.round(
              (new Date(p.deviceRecordedAt).getTime() - new Date(openStop.startedAt).getTime()) /
                1000
            )
          );
        openStop.isOngoing = false;
        openStop = null;
      } else {
        const dur = p.stopDurationSeconds || 0;
        const startedMs = new Date(p.deviceRecordedAt).getTime() - dur * 1000;
        stops.push({
          id: p.clientEventId,
          lat: p.latitude,
          lng: p.longitude,
          startedAt: new Date(startedMs).toISOString(),
          endedAt: p.deviceRecordedAt,
          durationSeconds: dur,
          isOngoing: false,
        });
      }
    } else if (p.eventType === 'gps_off') {
      if (!openOff) {
        openOff = {
          id: p.clientEventId,
          lat: p.latitude,
          lng: p.longitude,
          startedAt: p.deviceRecordedAt,
          endedAt: null,
          durationSeconds: 0,
          isOngoing: true,
        };
        gpsOffEvents.push(openOff);
      }
    } else if (p.eventType === 'gps_on') {
      if (openOff) {
        openOff.endedAt = p.deviceRecordedAt;
        openOff.durationSeconds =
          p.stopDurationSeconds ??
          Math.max(
            0,
            Math.round(
              (new Date(p.deviceRecordedAt).getTime() - new Date(openOff.startedAt).getTime()) /
                1000
            )
          );
        openOff.isOngoing = false;
        openOff = null;
      }
    }
  }

  return { stops, gpsOffEvents };
}

class DriverGpsEngine {
  private state: GpsEngineState = {
    activeTripId: null,
    activeTripNumber: null,
    watchingDepartureTripId: null,
    gpsActive: false,
    gpsOffActive: false,
    gpsOffSince: null,
    backgroundModeEnabled: getSavedBackgroundMode(),
    bgSyncRegistered: false,
    wakeLockActive: false,
    audioKeepAliveActive: false,
    lastFix: null,
    routePath: [],
    distanceKm: 0,
    dieselLiters: 0,
    dieselRatePer100Km: DEFAULT_DIESEL_LITERS_PER_100KM,
    hasDepartedFactory: false,
    distanceFromFactoryMeters: null,
    stops: [],
    gpsOffEvents: [],
    gpsError: null,
  };

  private geofenceConfig: GeofenceConfig = {
    factoryLat: FACTORY_COORDS.lat,
    factoryLng: FACTORY_COORDS.lng,
    dieselLitersPer100Km: DEFAULT_DIESEL_LITERS_PER_100KM,
    pendingTargets: [],
  };

  private listeners = new Set<Listener>();
  private onPointSavedCallbacks = new Set<SyncTrigger>();
  private geofenceListeners = new Set<GeofenceListener>();

  private watchId: number | null = null;
  private standbyWatchId: number | null = null;
  private standbyTriggeredTripIds = new Set<number>();

  private worker: Worker | null = null;
  private fallbackIntervalId: number | null = null;
  private wakeLock: WakeLockController | null = null;
  private permissionStatus: PermissionStatus | null = null;

  private lastSavedPoint: { lat: number; lng: number; timeMs: number } | null = null;
  private actualTripPoints: OfflineGpsPoint[] = [];
  private lastFixReceivedAtMs: number = 0;
  private gpsOffSinceMs: number | null = null;
  private stopAnchor: { lat: number; lng: number; sinceMs: number; logged: boolean } | null = null;
  private tankDwellTimers = new Map<number, number>();
  private autoDeliveredOrderIds = new Set<number>();
  private autoReturnedTripIds = new Set<number>();
  private hasDepartedFactory = false;
  private globalListenersBound = false;

  getState(): GpsEngineState {
    return this.state;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onPointSaved(cb: SyncTrigger): () => void {
    this.onPointSavedCallbacks.add(cb);
    return () => {
      this.onPointSavedCallbacks.delete(cb);
    };
  }

  onGeofenceEvent(cb: GeofenceListener): () => void {
    this.geofenceListeners.add(cb);
    return () => {
      this.geofenceListeners.delete(cb);
    };
  }

  private emitGeofenceEvent(event: GeofenceEvent) {
    for (const cb of this.geofenceListeners) {
      cb(event);
    }
  }

  setGeofenceConfig(cfg: Partial<GeofenceConfig>) {
    this.geofenceConfig = {
      ...this.geofenceConfig,
      ...cfg,
    };

    // Recompute live distance & diesel immediately if diesel rate updated
    if (this.actualTripPoints.length > 0) {
      const metrics = computeRouteMetrics(
        this.actualTripPoints,
        this.geofenceConfig.dieselLitersPer100Km
      );
      this.emit({
        routePath: metrics.actualPath,
        distanceKm: metrics.distanceKm,
        dieselLiters: metrics.dieselLiters,
        dieselRatePer100Km: metrics.dieselRatePer100Km,
      });
    } else if (cfg.dieselLitersPer100Km !== undefined) {
      this.emit({ dieselRatePer100Km: cfg.dieselLitersPer100Km });
    }
  }

  /**
   * Standby Departure Monitor:
   * While an approved trip waits at the factory, monitors movement from the factory site.
   * As soon as the tanker leaves the factory perimeter (>150m, or >80m moving >8 km/h),
   * fires `auto_depart_factory` so tracking starts automatically!
   */
  startStandbyDepartureWatch(tripId: number) {
    if (this.state.activeTripId) {
      this.stopStandbyDepartureWatch();
      return;
    }
    if (this.state.watchingDepartureTripId === tripId && this.standbyWatchId !== null) {
      return;
    }
    this.stopStandbyDepartureWatch();
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) return;

    this.emit({ watchingDepartureTripId: tripId });

    this.standbyWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (this.state.activeTripId || this.standbyTriggeredTripIds.has(tripId)) return;
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        const accuracy = pos.coords.accuracy ?? null;
        if (accuracy !== null && accuracy > 120) return;

        const speedKmh =
          pos.coords.speed !== null && pos.coords.speed >= 0
            ? Number((pos.coords.speed * 3.6).toFixed(1))
            : 0;
        const distFromFactory = Math.round(
          haversineMeters(
            lat,
            lng,
            this.geofenceConfig.factoryLat,
            this.geofenceConfig.factoryLng
          )
        );

        this.emit({
          lastFix: {
            lat,
            lng,
            speedKmh,
            accuracy,
            recordedAt: new Date(pos.timestamp || Date.now()).toISOString(),
          },
          distanceFromFactoryMeters: distFromFactory,
        });

        const movedOutOfFactory =
          distFromFactory >= FACTORY_AUTO_START_RADIUS_METERS ||
          (distFromFactory >= 15 && speedKmh >= 6);

        if (movedOutOfFactory) {
          this.standbyTriggeredTripIds.add(tripId);
          this.stopStandbyDepartureWatch();
          this.emitGeofenceEvent({
            type: 'auto_depart_factory',
            tripId,
            lat,
            lng,
            accuracy,
            recordedAt: new Date(pos.timestamp || Date.now()).toISOString(),
          });
        }
      },
      () => {
        // Silent in standby; manual start button remains available
      },
      {
        enableHighAccuracy: true,
        maximumAge: 8000,
        timeout: 15000,
      }
    );
  }

  stopStandbyDepartureWatch() {
    if (this.standbyWatchId !== null && typeof navigator !== 'undefined' && 'geolocation' in navigator) {
      navigator.geolocation.clearWatch(this.standbyWatchId);
      this.standbyWatchId = null;
    }
    if (this.state.watchingDepartureTripId !== null) {
      this.emit({ watchingDepartureTripId: null });
    }
  }

  private emit(patch: Partial<GpsEngineState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  private notifySaved() {
    if (!navigator.onLine && this.state.backgroundModeEnabled) {
      registerDriverBackgroundSync();
    }
    for (const cb of this.onPointSavedCallbacks) {
      cb();
    }
  }

  private bindGlobalLifecycleListeners() {
    if (this.globalListenersBound || typeof window === 'undefined') return;
    this.globalListenersBound = true;

    const handleVisibility = async () => {
      if (!this.state.activeTripId) return;

      this.sampleOnce(true);

      if (document.visibilityState === 'hidden') {
        if (this.state.backgroundModeEnabled) {
          const ok = await registerDriverBackgroundSync();
          this.emit({ bgSyncRegistered: ok });
          if (navigator.onLine) {
            triggerServiceWorkerSyncNow();
          }
        }
      } else {
        if (this.state.backgroundModeEnabled) {
          const wl = await requestScreenWakeLock();
          this.wakeLock = wl;
          const audioOk = this.state.activeTripNumber
            ? await startBackgroundAudioKeepAlive(this.state.activeTripNumber)
            : false;
          this.emit({ wakeLockActive: Boolean(wl), audioKeepAliveActive: audioOk });
        }
      }
    };

    const handlePageHide = () => {
      if (!this.state.activeTripId) return;
      this.sampleOnce(true);
      registerDriverBackgroundSync();
      if (navigator.onLine) {
        triggerServiceWorkerSyncNow();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', handlePageHide);
  }

  private async watchGeolocationPermission() {
    if (typeof navigator === 'undefined' || !('permissions' in navigator)) return;
    try {
      const status = await navigator.permissions.query({
        name: 'geolocation' as PermissionName,
      });
      this.permissionStatus = status;
      status.onchange = () => {
        if (!this.state.activeTripId) return;
        if (status.state === 'denied') {
          this.markGpsOff('تم إغلاق إذن الموقع (GPS) من الجهاز');
        } else if (status.state === 'granted') {
          this.sampleOnce(true);
        }
      };
    } catch {
      // Permissions API not supported on all mobile browsers
    }
  }

  async restoreIfActive(): Promise<void> {
    const persisted = await getActiveTripState();
    if (persisted && this.state.activeTripId !== persisted.tripId) {
      await this.startTracking(persisted.tripId, persisted.tripNumber, persisted.startedAt);
    }
  }

  async setBackgroundMode(enabled: boolean): Promise<void> {
    saveBackgroundMode(enabled);
    this.emit({ backgroundModeEnabled: enabled });

    if (!enabled) {
      if (this.wakeLock) {
        await this.wakeLock.release();
        this.wakeLock = null;
      }
      stopBackgroundAudioKeepAlive();
      await clearDriverTrackingNotification();
      this.emit({ wakeLockActive: false, audioKeepAliveActive: false });
      return;
    }

    const bgOk = await registerDriverBackgroundSync();
    this.emit({ bgSyncRegistered: bgOk });
    if (this.state.activeTripId && this.state.activeTripNumber) {
      await this.activateBackgroundKeepAlive(this.state.activeTripNumber);
    }
  }

  async primeBackgroundKeepAlive(): Promise<void> {
    if (!this.state.backgroundModeEnabled) return;
    if (this.state.activeTripNumber) {
      await this.activateBackgroundKeepAlive(this.state.activeTripNumber);
    }
  }

  private async activateBackgroundKeepAlive(tripNumber: string): Promise<void> {
    const [bgOk, wl, audioOk] = await Promise.all([
      registerDriverBackgroundSync(),
      requestScreenWakeLock(),
      startBackgroundAudioKeepAlive(tripNumber),
    ]);
    this.wakeLock = wl;
    await showDriverTrackingNotification(
      `الرحلة #${tripNumber} نشطة — يستمر تسجيل المسار الفعلي للوايت تلقائياً مع رصد الخزانات والعودة للمصنع.`
    );
    this.emit({
      bgSyncRegistered: bgOk,
      wakeLockActive: Boolean(wl),
      audioKeepAliveActive: audioOk,
    });
  }

  private async markGpsOff(reasonMessage: string) {
    const tripId = this.state.activeTripId;
    if (!tripId) return;

    if (this.gpsOffSinceMs !== null) {
      const dur = Math.max(0, Math.round((Date.now() - this.gpsOffSinceMs) / 1000));
      const updatedOffs = this.state.gpsOffEvents.map((ev) =>
        ev.isOngoing ? { ...ev, durationSeconds: dur } : ev
      );
      this.emit({ gpsOffEvents: updatedOffs, gpsError: reasonMessage });
      return;
    }

    const nowMs = Date.now();
    const recordedAt = new Date(nowMs).toISOString();
    this.gpsOffSinceMs = nowMs;

    const lat =
      this.state.lastFix?.lat ?? this.lastSavedPoint?.lat ?? this.geofenceConfig.factoryLat;
    const lng =
      this.state.lastFix?.lng ?? this.lastSavedPoint?.lng ?? this.geofenceConfig.factoryLng;
    const clientEventId = `gps-off-${tripId}-${nowMs}-${Math.random().toString(36).slice(2, 6)}`;

    await enqueueGpsPoint({
      clientEventId,
      tripId,
      latitude: lat,
      longitude: lng,
      speedKmh: 0,
      accuracyMeters: null,
      eventType: 'gps_off',
      stopDurationSeconds: null,
      deviceRecordedAt: recordedAt,
      synced: 0,
    });

    const newOffEvent: LocalGpsOffEvent = {
      id: clientEventId,
      lat,
      lng,
      startedAt: recordedAt,
      endedAt: null,
      durationSeconds: 0,
      isOngoing: true,
    };

    this.emit({
      gpsOffActive: true,
      gpsOffSince: recordedAt,
      gpsOffEvents: [...this.state.gpsOffEvents, newOffEvent],
      gpsError: reasonMessage,
    });

    this.notifySaved();
  }

  private async markGpsRecovered(lat: number, lng: number, nowMs: number) {
    const tripId = this.state.activeTripId;
    if (!tripId || this.gpsOffSinceMs === null) return;

    const durationSeconds = Math.max(1, Math.round((nowMs - this.gpsOffSinceMs) / 1000));
    const recordedAt = new Date(nowMs).toISOString();
    this.gpsOffSinceMs = null;

    const clientEventId = `gps-on-${tripId}-${nowMs}-${Math.random().toString(36).slice(2, 6)}`;
    await enqueueGpsPoint({
      clientEventId,
      tripId,
      latitude: lat,
      longitude: lng,
      speedKmh: 0,
      accuracyMeters: null,
      eventType: 'gps_on',
      stopDurationSeconds: durationSeconds,
      deviceRecordedAt: recordedAt,
      synced: 0,
    });

    const updatedOffs = this.state.gpsOffEvents.map((ev) =>
      ev.isOngoing
        ? { ...ev, endedAt: recordedAt, durationSeconds, isOngoing: false }
        : ev
    );

    this.emit({
      gpsOffActive: false,
      gpsOffSince: null,
      gpsOffEvents: updatedOffs,
      gpsError: null,
    });

    this.notifySaved();
  }

  async startTracking(
    tripId: number,
    tripNumber: string,
    startedAt: string = new Date().toISOString()
  ): Promise<void> {
    this.stopStandbyDepartureWatch();
    this.bindGlobalLifecycleListeners();
    this.watchGeolocationPermission();

    await saveActiveTripState({ tripId, tripNumber, startedAt });

    if (this.state.activeTripId === tripId && this.state.gpsActive) {
      if (this.state.backgroundModeEnabled) {
        await this.activateBackgroundKeepAlive(tripNumber);
      }
      return;
    }

    this.stopWatchersOnly();

    const existingPoints = await getLocalTripGpsPoints(tripId);
    this.actualTripPoints = existingPoints;
    const metrics = computeRouteMetrics(
      existingPoints,
      this.geofenceConfig.dieselLitersPer100Km
    );
    const { stops: initialStops, gpsOffEvents: initialOffs } = summarizeLocalEvents(existingPoints);

    // Check if trip already departed factory (> 350m) from earlier points or persisted flag
    let departed = readPersistedDeparted(tripId);
    if (!departed) {
      for (const p of existingPoints) {
        if (p.eventType === 'gps_off') continue;
        const dM = haversineMeters(
          p.latitude,
          p.longitude,
          this.geofenceConfig.factoryLat,
          this.geofenceConfig.factoryLng
        );
        if (dM >= FACTORY_DEPARTURE_CONFIRM_METERS) {
          departed = true;
          savePersistedDeparted(tripId);
          break;
        }
      }
    }
    this.hasDepartedFactory = departed;
    this.tankDwellTimers.clear();
    this.autoDeliveredOrderIds.clear();

    const openOff = initialOffs.find((o) => o.isOngoing) || null;
    this.gpsOffSinceMs = openOff ? new Date(openOff.startedAt).getTime() : null;
    this.lastFixReceivedAtMs = Date.now();

    let initialLastFix: GpsFixSnapshot | null = null;
    let initialFactoryDist: number | null = null;
    const realFixPoints = existingPoints.filter((p) => p.eventType !== 'gps_off');
    if (realFixPoints.length > 0) {
      const last = realFixPoints[realFixPoints.length - 1];
      this.lastSavedPoint = {
        lat: last.latitude,
        lng: last.longitude,
        timeMs: new Date(last.deviceRecordedAt).getTime(),
      };
      initialLastFix = {
        lat: last.latitude,
        lng: last.longitude,
        speedKmh: last.speedKmh,
        accuracy: last.accuracyMeters,
        recordedAt: last.deviceRecordedAt,
      };
      initialFactoryDist = Math.round(
        haversineMeters(
          last.latitude,
          last.longitude,
          this.geofenceConfig.factoryLat,
          this.geofenceConfig.factoryLng
        )
      );
    } else {
      this.lastSavedPoint = null;
    }
    this.stopAnchor = null;

    if (!('geolocation' in navigator)) {
      this.emit({
        activeTripId: tripId,
        activeTripNumber: tripNumber,
        gpsActive: false,
        gpsOffActive: true,
        routePath: metrics.actualPath,
        distanceKm: metrics.distanceKm,
        dieselLiters: metrics.dieselLiters,
        dieselRatePer100Km: metrics.dieselRatePer100Km,
        hasDepartedFactory: departed,
        distanceFromFactoryMeters: initialFactoryDist,
        stops: initialStops,
        gpsOffEvents: initialOffs,
        lastFix: initialLastFix,
        gpsError: 'هذا المتصفح لا يدعم خدمة تحديد المواقع GPS',
      });
      return;
    }

    this.emit({
      activeTripId: tripId,
      activeTripNumber: tripNumber,
      gpsActive: true,
      gpsOffActive: Boolean(openOff),
      gpsOffSince: openOff ? openOff.startedAt : null,
      routePath: metrics.actualPath,
      distanceKm: metrics.distanceKm,
      dieselLiters: metrics.dieselLiters,
      dieselRatePer100Km: metrics.dieselRatePer100Km,
      hasDepartedFactory: departed,
      distanceFromFactoryMeters: initialFactoryDist,
      stops: initialStops,
      gpsOffEvents: initialOffs,
      lastFix: initialLastFix,
      gpsError: null,
    });

    // 1. Primary continuous Geolocation watchPosition
    this.watchId = navigator.geolocation.watchPosition(
      (pos) => {
        this.recordGeoFix(pos, false);
      },
      (geoErr) => {
        if (geoErr.code === geoErr.PERMISSION_DENIED) {
          this.markGpsOff('تم إغلاق GPS أو رفض إذن الموقع على هاتف السائق');
        } else if (geoErr.code === geoErr.POSITION_UNAVAILABLE) {
          this.markGpsOff('تم إيقاف خدمة الموقع (GPS) أو فقدان إشارة الأقمار');
        } else {
          if (Date.now() - this.lastFixReceivedAtMs >= GPS_OFF_SILENCE_MS) {
            this.markGpsOff('انقطعت إشارة GPS لأكثر من 45 ثانية');
          } else {
            this.emit({ gpsError: 'جارٍ إعادة التقاط إشارة GPS...' });
          }
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 5000,
        timeout: 15000,
      }
    );

    // 2. Unthrottled Web Worker 10s heartbeat for background GPS sampling + GPS-off watchdog
    const onHeartbeatTick = () => {
      if (this.state.activeTripId !== tripId) return;
      if (
        this.lastFixReceivedAtMs > 0 &&
        Date.now() - this.lastFixReceivedAtMs >= GPS_OFF_SILENCE_MS
      ) {
        this.markGpsOff('تم إغلاق GPS أو توقفت إشارة الموقع أثناء الرحلة');
      }
      if (this.stopAnchor && this.stopAnchor.logged) {
        const liveDur = Math.max(0, Math.round((Date.now() - this.stopAnchor.sinceMs) / 1000));
        const updatedStops = this.state.stops.map((s) =>
          s.isOngoing ? { ...s, durationSeconds: liveDur } : s
        );
        this.emit({ stops: updatedStops });
      }
      this.sampleOnce(false);
    };

    try {
      this.worker = new Worker('/gps-heartbeat-worker.js');
      this.worker.onmessage = (e) => {
        if (e.data?.type === 'TICK') {
          onHeartbeatTick();
        }
      };
      this.worker.postMessage({ type: 'START', intervalMs: 10000 });
    } catch {
      this.fallbackIntervalId = window.setInterval(onHeartbeatTick, 12000);
    }

    // 3. Background Keep-Alive
    if (this.state.backgroundModeEnabled) {
      await this.activateBackgroundKeepAlive(tripNumber);
    }
  }

  private sampleOnce(forceSave: boolean) {
    if (!('geolocation' in navigator) || !this.state.activeTripId) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        this.recordGeoFix(pos, forceSave);
      },
      (geoErr) => {
        if (geoErr.code === geoErr.PERMISSION_DENIED) {
          this.markGpsOff('تم إغلاق GPS أو رفض إذن الموقع على هاتف السائق');
        } else if (
          geoErr.code === geoErr.POSITION_UNAVAILABLE &&
          Date.now() - this.lastFixReceivedAtMs >= GPS_OFF_SILENCE_MS
        ) {
          this.markGpsOff('خدمة الموقع (GPS) متوقفة حالياً');
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 8000,
        timeout: 10000,
      }
    );
  }

  private evaluateGeofences(
    tripId: number,
    lat: number,
    lng: number,
    speedKmh: number,
    accuracyMeters: number | null,
    nowMs: number,
    recordedAt: string
  ) {
    // Ignore very noisy fixes for geofence decisions
    if (accuracyMeters !== null && accuracyMeters > 120) return;

    const distFromFactory = Math.round(
      haversineMeters(lat, lng, this.geofenceConfig.factoryLat, this.geofenceConfig.factoryLng)
    );

    // 1. Confirm departure from factory once tanker moves >= 350m away
    if (!this.hasDepartedFactory && distFromFactory >= FACTORY_DEPARTURE_CONFIRM_METERS) {
      this.hasDepartedFactory = true;
      savePersistedDeparted(tripId);
    }

    this.emit({
      hasDepartedFactory: this.hasDepartedFactory,
      distanceFromFactoryMeters: distFromFactory,
    });

    // 2. Check Customer Home Tank Auto-Delivery (tanker enters within 20m circular radius of targeted tank)
    for (const target of this.geofenceConfig.pendingTargets) {
      if (target.remainingLiters <= 0 || this.autoDeliveredOrderIds.has(target.orderId)) {
        this.tankDwellTimers.delete(target.orderId);
        continue;
      }
      const distToTank = haversineMeters(lat, lng, target.lat, target.lng);

      if (distToTank <= CUSTOMER_TANK_GEOFENCE_METERS) {
        if (AUTO_DELIVERY_STOP_SECONDS <= 0) {
          this.autoDeliveredOrderIds.add(target.orderId);
          this.tankDwellTimers.delete(target.orderId);
          this.emitGeofenceEvent({
            type: 'auto_deliver_tank',
            tripId,
            orderId: target.orderId,
            orderNumber: target.orderNumber,
            customerName: target.customerName,
            allocatedLiters: target.allocatedLiters,
            remainingLiters: target.remainingLiters,
            lat,
            lng,
            recordedAt,
          });
        } else {
          const sinceMs = this.tankDwellTimers.get(target.orderId);
          if (!sinceMs) {
            this.tankDwellTimers.set(target.orderId, nowMs);
          } else if (nowMs - sinceMs >= AUTO_DELIVERY_STOP_SECONDS * 1000) {
            this.autoDeliveredOrderIds.add(target.orderId);
            this.tankDwellTimers.delete(target.orderId);
            this.emitGeofenceEvent({
              type: 'auto_deliver_tank',
              tripId,
              orderId: target.orderId,
              orderNumber: target.orderNumber,
              customerName: target.customerName,
              allocatedLiters: target.allocatedLiters,
              remainingLiters: target.remainingLiters,
              lat,
              lng,
              recordedAt,
            });
          }
        }
      } else if (distToTank > CUSTOMER_TANK_GEOFENCE_METERS + 15) {
        this.tankDwellTimers.delete(target.orderId);
      }
    }

    // 3. Auto-Return & Close Trip/Route when tanker returns within 10m circular perimeter of factory after departing
    if (
      this.hasDepartedFactory &&
      !this.autoReturnedTripIds.has(tripId) &&
      distFromFactory <= FACTORY_RETURN_RADIUS_METERS
    ) {
      this.autoReturnedTripIds.add(tripId);
      this.emitGeofenceEvent({
        type: 'auto_return_factory',
        tripId,
        lat,
        lng,
        accuracy: accuracyMeters,
        distanceFromFactoryMeters: distFromFactory,
        recordedAt,
      });
    }
  }

  private async recordGeoFix(pos: GeolocationPosition, forceSave: boolean) {
    const tripId = this.state.activeTripId;
    if (!tripId) return;

    const lat = pos.coords.latitude;
    const lng = pos.coords.longitude;
    const speedKmh =
      pos.coords.speed !== null && pos.coords.speed >= 0
        ? Number((pos.coords.speed * 3.6).toFixed(1))
        : 0;
    const accuracyMeters = pos.coords.accuracy ? Number(pos.coords.accuracy.toFixed(1)) : null;
    const nowMs = pos.timestamp || Date.now();
    const deviceRecordedAt = new Date(nowMs).toISOString();

    this.lastFixReceivedAtMs = Date.now();

    if (this.gpsOffSinceMs !== null) {
      await this.markGpsRecovered(lat, lng, nowMs);
    }

    this.emit({
      lastFix: { lat, lng, speedKmh, accuracy: accuracyMeters, recordedAt: deviceRecordedAt },
      gpsError: null,
    });

    // Evaluate geofences on EVERY real fix (customer tank stop auto-delivery + 300m factory return)
    this.evaluateGeofences(tripId, lat, lng, speedKmh, accuracyMeters, nowMs, deviceRecordedAt);

    // Stop detection (>= 60 seconds within 30 meters)
    let eventType: 'track' | 'stop_start' | 'stop_end' = 'track';
    let stopDurationSeconds: number | null = null;

    if (!this.stopAnchor) {
      this.stopAnchor = { lat, lng, sinceMs: nowMs, logged: false };
    } else {
      const dist = haversineMeters(this.stopAnchor.lat, this.stopAnchor.lng, lat, lng);
      if (dist < STOP_RADIUS_METERS) {
        const elapsedSec = Math.round((nowMs - this.stopAnchor.sinceMs) / 1000);
        if (elapsedSec >= STOP_MIN_SECONDS && !this.stopAnchor.logged) {
          eventType = 'stop_start';
          stopDurationSeconds = elapsedSec;
          this.stopAnchor.logged = true;
        }
      } else {
        if (this.stopAnchor.logged) {
          eventType = 'stop_end';
          stopDurationSeconds = Math.round((nowMs - this.stopAnchor.sinceMs) / 1000);
        }
        this.stopAnchor = { lat, lng, sinceMs: nowMs, logged: false };
      }
    }

    // Save if forced, stop event, moved >= 8m, or >= 15s since last saved point
    const prev = this.lastSavedPoint;
    if (!forceSave && prev && eventType === 'track') {
      const movedMeters = haversineMeters(prev.lat, prev.lng, lat, lng);
      const elapsedMs = nowMs - prev.timeMs;
      if (movedMeters < 8 && elapsedMs < 15000) {
        return;
      }
    }

    this.lastSavedPoint = { lat, lng, timeMs: nowMs };

    const clientEventId = `gps-${tripId}-${nowMs}-${Math.random().toString(36).slice(2, 7)}`;
    const newPoint: OfflineGpsPoint = {
      clientEventId,
      tripId,
      latitude: lat,
      longitude: lng,
      speedKmh,
      accuracyMeters,
      eventType,
      stopDurationSeconds,
      deviceRecordedAt,
      synced: 0,
    };

    await enqueueGpsPoint(newPoint);
    this.actualTripPoints.push(newPoint);

    const metrics = computeRouteMetrics(
      this.actualTripPoints,
      this.geofenceConfig.dieselLitersPer100Km
    );

    let nextStops = this.state.stops;
    if (eventType === 'stop_start' && this.stopAnchor) {
      nextStops = [
        ...nextStops,
        {
          id: clientEventId,
          lat: this.stopAnchor.lat,
          lng: this.stopAnchor.lng,
          startedAt: new Date(this.stopAnchor.sinceMs).toISOString(),
          endedAt: null,
          durationSeconds: stopDurationSeconds ?? 0,
          isOngoing: true,
        },
      ];
    } else if (eventType === 'stop_end') {
      nextStops = nextStops.map((s) =>
        s.isOngoing
          ? {
              ...s,
              endedAt: deviceRecordedAt,
              durationSeconds: stopDurationSeconds ?? s.durationSeconds,
              isOngoing: false,
            }
          : s
      );
    }

    this.emit({
      routePath: metrics.actualPath,
      distanceKm: metrics.distanceKm,
      dieselLiters: metrics.dieselLiters,
      dieselRatePer100Km: metrics.dieselRatePer100Km,
      stops: nextStops,
    });

    this.notifySaved();
  }

  private stopWatchersOnly() {
    if (this.watchId !== null && 'geolocation' in navigator) {
      navigator.geolocation.clearWatch(this.watchId);
      this.watchId = null;
    }
    if (this.worker) {
      try {
        this.worker.postMessage({ type: 'STOP' });
        this.worker.terminate();
      } catch {
        // ignore
      }
      this.worker = null;
    }
    if (this.fallbackIntervalId !== null) {
      window.clearInterval(this.fallbackIntervalId);
      this.fallbackIntervalId = null;
    }
    if (this.permissionStatus) {
      this.permissionStatus.onchange = null;
      this.permissionStatus = null;
    }
  }

  async stopTracking(): Promise<void> {
    const tripId = this.state.activeTripId;
    const nowMs = Date.now();
    const recordedAt = new Date(nowMs).toISOString();

    if (tripId && this.stopAnchor && this.stopAnchor.logged) {
      const durationSeconds = Math.max(1, Math.round((nowMs - this.stopAnchor.sinceMs) / 1000));
      await enqueueGpsPoint({
        clientEventId: `stop-end-${tripId}-${nowMs}`,
        tripId,
        latitude: this.stopAnchor.lat,
        longitude: this.stopAnchor.lng,
        speedKmh: 0,
        accuracyMeters: null,
        eventType: 'stop_end',
        stopDurationSeconds: durationSeconds,
        deviceRecordedAt: recordedAt,
        synced: 0,
      }).catch(() => {});
    }

    if (tripId) {
      clearPersistedDeparted(tripId);
    }

    this.stopWatchersOnly();
    this.stopStandbyDepartureWatch();
    await clearActiveTripState();

    if (this.wakeLock) {
      await this.wakeLock.release();
      this.wakeLock = null;
    }
    stopBackgroundAudioKeepAlive();
    await clearDriverTrackingNotification();

    this.lastSavedPoint = null;
    this.actualTripPoints = [];
    this.stopAnchor = null;
    this.gpsOffSinceMs = null;
    this.lastFixReceivedAtMs = 0;
    this.hasDepartedFactory = false;
    this.tankDwellTimers.clear();
    this.autoDeliveredOrderIds.clear();

    this.emit({
      activeTripId: null,
      activeTripNumber: null,
      watchingDepartureTripId: null,
      gpsActive: false,
      gpsOffActive: false,
      gpsOffSince: null,
      wakeLockActive: false,
      audioKeepAliveActive: false,
      routePath: [],
      distanceKm: 0,
      dieselLiters: 0,
      hasDepartedFactory: false,
      distanceFromFactoryMeters: null,
      stops: [],
      gpsOffEvents: [],
      gpsError: null,
    });
  }
}

export const driverGpsEngine = new DriverGpsEngine();
