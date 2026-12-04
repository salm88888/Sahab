import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  Fuel,
  Layers,
  MapPin,
  Navigation,
  PauseCircle,
  RefreshCw,
  Route,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { apiRequest } from '../../lib/api.ts';
import {
  FACTORY_COORDS,
  formatDateTime,
  formatDurationAr,
  formatLiters,
  TRIP_STATUS_META,
} from '../../lib/constants.ts';
import {
  computeRouteMetrics,
  FACTORY_RETURN_RADIUS_METERS,
  formatDieselLiters,
  formatDistanceKm,
} from '../../lib/routeMetrics.ts';
import { MapPinItem, MiyahMap, MiyahMapLegend } from '../maps/MiyahMap.tsx';
import type { TripItem } from './AdminTripsTankersSection.tsx';

interface LiveTripGps {
  tripId: number;
  tripNumber: string;
  driverName: string;
  driverPhone: string;
  tankerName: string;
  assignedTotalLiters: number;
  deliveredTotalLiters: number;
  startedAt: string | null;
  gpsOffActive?: boolean;
  gpsOffCount?: number;
  stopCount?: number;
  distanceKm?: number;
  dieselLiters?: number;
  dieselRatePer100Km?: number;
  lastLocation: {
    latitude: number;
    longitude: number;
    speedKmh: number | null;
    accuracyMeters: number | null;
    eventType?: string;
    deviceRecordedAt: string;
    serverReceivedAt: string;
  } | null;
}

interface MapSnapshotResponse {
  requestedOrders: Array<{
    orderId: number;
    orderNumber: string;
    customerId: number;
    customerName: string;
    customerPhone: string;
    areaName: string;
    requestedLiters: number;
    remainingLiters: number;
    status: string;
    deliveryAddress: string;
    latitude: number;
    longitude: number;
  }>;
  deliveredOrders: Array<{
    orderId: number;
    orderNumber: string;
    customerId: number;
    customerName: string;
    customerPhone: string;
    areaName: string;
    deliveredLiters: number;
    deliveryAddress: string;
    latitude: number;
    longitude: number;
    deliveredAt: string;
  }>;
  normalCustomers: Array<{
    customerId: number;
    fullName: string;
    phone: string;
    areaName: string;
    detailedAddress: string | null;
    tankCapacityLiters: number;
    latitude: number;
    longitude: number;
  }>;
}

interface TripGpsDetail {
  trip: {
    id: number;
    tripNumber: string;
    status: string;
    startedAt: string | null;
    endedAt: string | null;
  };
  driverName: string;
  tankerName: string;
  points: Array<{
    id: number;
    latitude: number;
    longitude: number;
    speedKmh: number | null;
    accuracyMeters: number | null;
    eventType: string;
    stopDurationSeconds: number | null;
    deviceRecordedAt: string;
    serverReceivedAt: string;
  }>;
  actualRoutePath?: Array<{ lat: number; lng: number }>;
  distanceKm?: number;
  dieselLiters?: number;
  dieselRatePer100Km?: number;
  stops: Array<{
    latitude: number;
    longitude: number;
    startedAt: string;
    endedAt: string | null;
    durationSeconds: number;
    isOngoing?: boolean;
    eventType: string;
  }>;
  gpsOffEvents?: Array<{
    latitude: number;
    longitude: number;
    startedAt: string;
    endedAt: string | null;
    durationSeconds: number;
    isOngoing: boolean;
    reason: 'gps_disabled' | 'signal_gap';
  }>;
  tripOrders?: Array<{
    orderId: number;
    orderNumber: string;
    customerName: string;
    customerPhone: string;
    areaName: string;
    requestedLiters: number;
    deliveredLiters: number;
    remainingLiters: number;
    allocatedLiters: number;
    orderStatus: string;
    deliveryAddress: string;
    latitude: number | null;
    longitude: number | null;
  }>;
  totalStopSeconds?: number;
  totalGpsOffSeconds?: number;
  lastKnownLocation: {
    latitude: number;
    longitude: number;
    speedKmh: number | null;
    eventType?: string;
    deviceRecordedAt: string;
  } | null;
  durationSeconds: number;
}

const GPS_EVENT_LABELS: Record<string, string> = {
  trip_start: 'بداية الرحلة',
  track: 'نقطة مسار',
  stop_start: 'بداية توقف',
  stop_end: 'نهاية توقف',
  gps_off: 'إغلاق GPS',
  gps_on: 'عودة GPS',
  delivery: 'نقطة تسليم',
  trip_end: 'نهاية الرحلة',
};

export const AdminGpsSection: React.FC = () => {
  const { me } = useAuth();
  const factoryCoords = me?.factory
    ? { lat: me.factory.latitude, lng: me.factory.longitude }
    : FACTORY_COORDS;
  const factoryTitle = me?.factory?.nameAr || 'مصنع مياه السحاب';
  const factorySubtitle = me?.factory?.location || 'حصون آل جلال، مديرية الوادي، مأرب';

  const [liveTrips, setLiveTrips] = useState<LiveTripGps[]>([]);
  const [allTrips, setAllTrips] = useState<TripItem[]>([]);
  const [mapSnapshot, setMapSnapshot] = useState<MapSnapshotResponse | null>(null);
  const [showNormalCustomers, setShowNormalCustomers] = useState(true);
  const [selectedTripId, setSelectedTripId] = useState<number | null>(null);
  const [tripDetail, setTripDetail] = useState<TripGpsDetail | null>(null);
  const [focusPoint, setFocusPoint] = useState<{ lat: number; lng: number; zoom?: number } | null>(
    null
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadTrips = useCallback(async () => {
    setLoading(true);
    try {
      const [live, list, snapshot] = await Promise.all([
        apiRequest<LiveTripGps[]>('/admin/gps/live'),
        apiRequest<TripItem[]>('/trips'),
        apiRequest<MapSnapshotResponse>('/admin/gps/map-snapshot').catch(() => null),
      ]);
      setLiveTrips(live);
      setAllTrips(list);
      if (snapshot) setMapSnapshot(snapshot);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل بيانات GPS');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTrips();
  }, [loadTrips]);

  const loadTripRoute = async (tripId: number) => {
    setSelectedTripId(tripId);
    try {
      const detail = await apiRequest<TripGpsDetail>(`/admin/gps/trips/${tripId}`);
      setTripDetail(detail);
      if (detail.lastKnownLocation) {
        setFocusPoint({
          lat: detail.lastKnownLocation.latitude,
          lng: detail.lastKnownLocation.longitude,
          zoom: 14,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل خط سير الرحلة');
    }
  };

  const realStops = (tripDetail?.stops || []).filter((s) => s.eventType !== 'delivery');
  const gpsOffEvents = tripDetail?.gpsOffEvents || [];

  const mapPins: MapPinItem[] = [];
  if (tripDetail) {
    // Tanker last/live position (Tanker Truck Icon)
    if (tripDetail.lastKnownLocation) {
      const isOffNow =
        tripDetail.lastKnownLocation.eventType === 'gps_off' ||
        gpsOffEvents.some((e) => e.isOngoing);
      mapPins.push({
        id: 'last-loc',
        lat: tripDetail.lastKnownLocation.latitude,
        lng: tripDetail.lastKnownLocation.longitude,
        title: `${tripDetail.tankerName} — ${tripDetail.driverName}`,
        subtitle: `آخر موقع: ${formatDateTime(tripDetail.lastKnownLocation.deviceRecordedAt)}${
          isOffNow ? '\nتحذير: GPS مغلق حالياً' : ''
        }`,
        badgeText: isOffNow ? `${tripDetail.tankerName} (GPS مغلق)` : tripDetail.tankerName,
        kind: 'tanker',
      });
    }

    // Customer Home Tanks on this trip (Red = Requested/Pending, Green = Delivered)
    (tripDetail.tripOrders || []).forEach((ord) => {
      if (ord.latitude === null || ord.longitude === null) return;
      const isDelivered = ord.remainingLiters === 0 || ord.orderStatus === 'delivered';
      mapPins.push({
        id: `trip-ord-${ord.orderId}`,
        lat: ord.latitude,
        lng: ord.longitude,
        title: `${ord.customerName} (#${ord.orderNumber})`,
        subtitle: `${ord.areaName} · ${formatLiters(ord.allocatedLiters)}\n${
          isDelivered ? 'تم التسليم' : `بانتظار التسليم (${formatLiters(ord.remainingLiters)})`
        }`,
        badgeText: isDelivered ? 'تم التسليم' : 'مطلوب',
        kind: isDelivered ? 'customer_delivered' : 'customer_requested',
      });
    });

    // Stops along route with duration badges
    realStops.forEach((s, idx) => {
      mapPins.push({
        id: `stop-${idx}`,
        lat: s.latitude,
        lng: s.longitude,
        title: s.isOngoing ? `توقف جاري #${idx + 1}` : `توقف الوايت #${idx + 1}`,
        subtitle: `المدة: ${formatDurationAr(s.durationSeconds)}\nمن: ${formatDateTime(
          s.startedAt
        )}${s.endedAt ? `\nإلى: ${formatDateTime(s.endedAt)}` : ''}`,
        badgeText: `توقف ${formatDurationAr(s.durationSeconds)}`,
        kind: 'stop',
      });
    });

    // GPS-Off Incidents along route
    gpsOffEvents.forEach((ev, idx) => {
      mapPins.push({
        id: `gpsoff-${idx}`,
        lat: ev.latitude,
        lng: ev.longitude,
        title:
          ev.reason === 'gps_disabled'
            ? `إغلاق GPS #${idx + 1}`
            : `انقطاع إشارة GPS #${idx + 1}`,
        subtitle: `مدة الانقطاع: ${formatDurationAr(ev.durationSeconds)}\nمن: ${formatDateTime(
          ev.startedAt
        )}${ev.endedAt ? `\nعودة: ${formatDateTime(ev.endedAt)}` : '\nالحالة: مستمر الآن'}`,
        badgeText: `GPS مغلق · ${formatDurationAr(ev.durationSeconds)}`,
        kind: 'gps_off',
      });
    });
  } else {
    // Live Overview Mode: Factory + Active Tankers + Red Requested Tanks + Green Delivered Tanks + Optional Gray Normal Tanks
    liveTrips.forEach((lt) => {
      if (lt.lastLocation) {
        mapPins.push({
          id: `live-${lt.tripId}`,
          lat: lt.lastLocation.latitude,
          lng: lt.lastLocation.longitude,
          title: `${lt.tankerName} — ${lt.driverName}`,
          subtitle: `رحلة #${lt.tripNumber} · السرعة: ${lt.lastLocation.speedKmh ?? 0} كم/س${
            lt.gpsOffActive ? '\nتنبيه: إشارة GPS متوقفة' : ''
          }`,
          badgeText: lt.gpsOffActive ? `${lt.tankerName} (GPS مغلق)` : lt.tankerName,
          kind: 'tanker',
        });
      }
    });

    if (mapSnapshot) {
      mapSnapshot.requestedOrders.forEach((o) => {
        mapPins.push({
          id: `req-${o.orderId}`,
          lat: o.latitude,
          lng: o.longitude,
          title: `${o.customerName} (#${o.orderNumber})`,
          subtitle: `طلب نشط · ${o.areaName} · ${formatLiters(o.requestedLiters)}`,
          badgeText: 'مطلوب',
          kind: 'customer_requested',
        });
      });

      mapSnapshot.deliveredOrders.forEach((o) => {
        mapPins.push({
          id: `del-${o.orderId}`,
          lat: o.latitude,
          lng: o.longitude,
          title: `${o.customerName} (#${o.orderNumber})`,
          subtitle: `تم التسليم · ${o.areaName} · ${formatLiters(o.deliveredLiters)}`,
          badgeText: 'تم التسليم',
          kind: 'customer_delivered',
        });
      });

      if (showNormalCustomers) {
        mapSnapshot.normalCustomers.forEach((c) => {
          mapPins.push({
            id: `norm-${c.customerId}`,
            lat: c.latitude,
            lng: c.longitude,
            title: c.fullName,
            subtitle: `${c.areaName} · ${c.phone} · خزان ${formatLiters(c.tankCapacityLiters)}`,
            kind: 'customer_normal',
          });
        });
      }
    }
  }

  // ONLY actual physical route points taken by the tanker (cleaned of gps_off & outliers)
  const fallbackMetrics = tripDetail
    ? computeRouteMetrics(
        tripDetail.points,
        tripDetail.dieselRatePer100Km ?? me?.factory?.dieselLitersPer100Km ?? 28
      )
    : null;
  const routePath =
    tripDetail?.actualRoutePath ?? fallbackMetrics?.actualPath ?? [];
  const tripDistanceKm = tripDetail?.distanceKm ?? fallbackMetrics?.distanceKm ?? 0;
  const tripDieselLiters = tripDetail?.dieselLiters ?? fallbackMetrics?.dieselLiters ?? 0;
  const tripDieselRate =
    tripDetail?.dieselRatePer100Km ??
    fallbackMetrics?.dieselRatePer100Km ??
    me?.factory?.dieselLitersPer100Km ??
    28;

  const mapCenter = tripDetail?.lastKnownLocation
    ? {
        lat: tripDetail.lastKnownLocation.latitude,
        lng: tripDetail.lastKnownLocation.longitude,
      }
    : liveTrips[0]?.lastLocation
    ? {
        lat: liveTrips[0].lastLocation.latitude,
        lng: liveTrips[0].lastLocation.longitude,
      }
    : factoryCoords;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900">تتبع الوايتات ومسارات GPS</h2>
          <p className="text-sm text-slate-500 mt-0.5">
            متابعة حية للوايتات والمصنع وخزانات الزبائن، مع رصد التوقفات ومدتها وحوادث إغلاق GPS
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {tripDetail && (
            <button
              type="button"
              onClick={() => {
                setSelectedTripId(null);
                setTripDetail(null);
                setFocusPoint({ ...FACTORY_COORDS, zoom: 13 });
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-800 hover:bg-sky-100 cursor-pointer"
            >
              <Layers className="w-3.5 h-3.5" />
              الخريطة المباشرة العامة
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              loadTrips();
              if (selectedTripId) loadTripRoute(selectedTripId);
            }}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
            تحديث المواقع
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Trips List Sidebar */}
        <div className="lg:col-span-4 rounded-xl border border-slate-200 bg-white divide-y divide-slate-100 overflow-hidden">
          <div className="p-4 bg-slate-50">
            <h3 className="text-sm font-bold text-slate-900">
              الرحلات النشطة والسابقة ({allTrips.length})
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              اختر رحلة لعرض مسار الوايت والتوقفات ومدتها وأي إغلاق لـ GPS
            </p>
          </div>
          <div className="max-h-[520px] overflow-y-auto divide-y divide-slate-100">
            {loading ? (
              <div className="p-6 text-center text-xs text-slate-500">جاري التحميل...</div>
            ) : allTrips.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                لا توجد رحلات مسجلة بعد.
              </div>
            ) : (
              allTrips.map((tr) => {
                const isSelected = selectedTripId === tr.id;
                const liveMatch = liveTrips.find((lt) => lt.tripId === tr.id);
                const statusMeta = TRIP_STATUS_META[tr.status] || {
                  label: tr.status,
                  textClass: 'text-slate-600',
                };
                return (
                  <button
                    key={tr.id}
                    type="button"
                    onClick={() => loadTripRoute(tr.id)}
                    className={`w-full text-right p-4 transition-colors cursor-pointer ${
                      isSelected ? 'bg-sky-50' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-num text-xs font-bold text-slate-900">
                        #{tr.tripNumber}
                      </span>
                      <span className={`text-xs font-semibold ${statusMeta.textClass}`}>
                        {statusMeta.label}
                      </span>
                    </div>
                    <div className="text-sm font-medium text-slate-800 mt-1">
                      {tr.tankerName} · {tr.driverName}
                    </div>
                    <div className="text-[11px] text-sky-800 font-semibold mt-1 flex items-center gap-3 tabular-nums">
                      <span className="inline-flex items-center gap-1">
                        <Route className="w-3 h-3" />
                        {formatDistanceKm(liveMatch?.distanceKm ?? tr.distanceKm ?? 0)}
                      </span>
                      <span className="inline-flex items-center gap-1 text-amber-800">
                        <Fuel className="w-3 h-3" />
                        {formatDieselLiters(liveMatch?.dieselLiters ?? tr.dieselLiters ?? 0)}
                      </span>
                    </div>
                    <div className="text-xs text-slate-500 mt-1 flex items-center justify-between gap-2">
                      <span>
                        {tr.startedAt
                          ? `البدء: ${formatDateTime(tr.startedAt)}`
                          : `الإنشاء: ${formatDateTime(tr.createdAt)}`}
                      </span>
                      {liveMatch?.gpsOffActive && (
                        <span className="text-[11px] font-bold text-rose-700">GPS مغلق</span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Map & Trip Route Analysis */}
        <div className="lg:col-span-8 space-y-4">
          {!tripDetail && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-3 text-slate-700 font-medium tabular-nums">
                <span>
                  وايتات نشطة: <strong>{liveTrips.length}</strong>
                </span>
                <span>
                  خزانات مطلوبة (أحمر):{' '}
                  <strong className="text-red-600">{mapSnapshot?.requestedOrders.length ?? 0}</strong>
                </span>
                <span>
                  تم تسليمها (أخضر):{' '}
                  <strong className="text-emerald-700">
                    {mapSnapshot?.deliveredOrders.length ?? 0}
                  </strong>
                </span>
              </div>
              <label className="inline-flex items-center gap-1.5 text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showNormalCustomers}
                  onChange={(e) => setShowNormalCustomers(e.target.checked)}
                />
                عرض الزبائن العاديين (رمادي)
              </label>
            </div>
          )}

          <MiyahMap
            center={mapCenter}
            focusPoint={focusPoint}
            zoom={13}
            heightClass="h-[430px]"
            pins={mapPins}
            routePath={routePath}
            showFactoryPin
            factoryCoords={factoryCoords}
            factoryTitle={factoryTitle}
            factorySubtitle={factorySubtitle}
            factoryRadiusMeters={FACTORY_RETURN_RADIUS_METERS}
          />

          <MiyahMapLegend
            items={
              tripDetail
                ? [
                    'factory',
                    'tanker',
                    'customer_requested',
                    'customer_delivered',
                    'stop',
                    'gps_off',
                  ]
                : [
                    'factory',
                    'tanker',
                    'customer_requested',
                    'customer_delivered',
                    ...(showNormalCustomers ? (['customer_normal'] as const) : []),
                  ]
            }
          />

          {tripDetail ? (
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    تحليل مسار الوايت — رحلة #{tripDetail.trip.tripNumber}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {tripDetail.tankerName} · السائق: {tripDetail.driverName}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 tabular-nums">
                  <span className="inline-flex items-center gap-1">
                    <Navigation className="w-3.5 h-3.5 text-sky-700" />
                    النقاط: {tripDetail.points.length}
                  </span>
                  <span className="inline-flex items-center gap-1 text-amber-700 font-semibold">
                    <PauseCircle className="w-3.5 h-3.5" />
                    التوقفات: {realStops.length} ({formatDurationAr(tripDetail.totalStopSeconds)})
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 font-semibold ${
                      gpsOffEvents.length > 0 ? 'text-rose-700' : 'text-slate-500'
                    }`}
                  >
                    <AlertTriangle className="w-3.5 h-3.5" />
                    إغلاق GPS: {gpsOffEvents.length} (
                    {formatDurationAr(tripDetail.totalGpsOffSeconds)})
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5 text-slate-500" />
                    مدة الرحلة: {formatDurationAr(tripDetail.durationSeconds)}
                  </span>
                </div>
              </div>

              {/* Actual Distance (km) & Estimated Diesel Consumption Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-xl bg-sky-50 border border-sky-200 p-4 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold text-sky-900">
                      المسافة الفعلية التي سلكها الوايت
                    </div>
                    <div className="text-2xl font-bold text-sky-950 mt-1 tabular-nums">
                      {formatDistanceKm(tripDistanceKm)}
                    </div>
                    <div className="text-[11px] text-sky-700 mt-0.5">
                      محسوبة من نقاط المسار الفعلي للوايت فقط ({routePath.length} نقطة مسار فعلية)
                    </div>
                  </div>
                  <div className="w-11 h-11 rounded-xl bg-sky-700 text-white flex items-center justify-center shrink-0">
                    <Route className="w-5 h-5" />
                  </div>
                </div>

                <div className="rounded-xl bg-amber-50 border border-amber-200 p-4 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold text-amber-900">
                      كمية الديزل المستهلكة التقديرية
                    </div>
                    <div className="text-2xl font-bold text-amber-950 mt-1 tabular-nums">
                      {formatDieselLiters(tripDieselLiters)}
                    </div>
                    <div className="text-[11px] text-amber-800 mt-0.5 tabular-nums">
                      بناءً على المسافة المقطوعة (معدل {tripDieselRate} لتر / 100 كم — قابل للتعديل في الإعدادات)
                    </div>
                  </div>
                  <div className="w-11 h-11 rounded-xl bg-amber-600 text-white flex items-center justify-center shrink-0">
                    <Fuel className="w-5 h-5" />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="rounded-lg bg-slate-50 p-3">
                  <div className="text-slate-500">بداية الرحلة</div>
                  <div className="font-semibold text-slate-900 mt-0.5">
                    {formatDateTime(tripDetail.trip.startedAt)}
                  </div>
                </div>
                <div className="rounded-lg bg-slate-50 p-3">
                  <div className="text-slate-500">نهاية الرحلة / العودة للمصنع</div>
                  <div className="font-semibold text-slate-900 mt-0.5">
                    {formatDateTime(tripDetail.trip.endedAt)}
                  </div>
                </div>
                <div className="rounded-lg bg-amber-50 border border-amber-100 p-3">
                  <div className="text-amber-800">إجمالي مدة التوقفات</div>
                  <div className="font-bold text-amber-950 mt-0.5 tabular-nums">
                    {formatDurationAr(tripDetail.totalStopSeconds)} ({realStops.length} توقف)
                  </div>
                </div>
                <div
                  className={`rounded-lg p-3 border ${
                    gpsOffEvents.length > 0
                      ? 'bg-rose-50 border-rose-200'
                      : 'bg-emerald-50 border-emerald-100'
                  }`}
                >
                  <div className={gpsOffEvents.length > 0 ? 'text-rose-800' : 'text-emerald-800'}>
                    حالات إغلاق GPS
                  </div>
                  <div
                    className={`font-bold mt-0.5 tabular-nums ${
                      gpsOffEvents.length > 0 ? 'text-rose-900' : 'text-emerald-900'
                    }`}
                  >
                    {gpsOffEvents.length > 0
                      ? `${gpsOffEvents.length} مرات (${formatDurationAr(
                          tripDetail.totalGpsOffSeconds
                        )})`
                      : 'لم يُغلق GPS طوال الرحلة'}
                  </div>
                </div>
              </div>

              {/* Dedicated Stops & GPS-Off Cards */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Stops & Durations List */}
                <div className="rounded-xl border border-amber-200 bg-amber-50/30 p-4 space-y-2.5">
                  <h4 className="text-sm font-bold text-amber-950 flex items-center gap-1.5">
                    <PauseCircle className="w-4 h-4 text-amber-600" />
                    توقفات الوايت ومدتها ({realStops.length})
                  </h4>
                  {realStops.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      لا توجد توقفات مسجلة (أطول من دقيقة) في هذه الرحلة.
                    </p>
                  ) : (
                    <div className="space-y-2 max-h-52 overflow-y-auto">
                      {realStops.map((s, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() =>
                            setFocusPoint({ lat: s.latitude, lng: s.longitude, zoom: 16 })
                          }
                          className="w-full text-right rounded-lg border border-amber-200 bg-white p-2.5 hover:bg-amber-50 transition-colors cursor-pointer"
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-bold text-slate-900 inline-flex items-center gap-1">
                              <MapPin className="w-3.5 h-3.5 text-amber-600" />
                              توقف #{idx + 1} {s.isOngoing ? '(مستمر الآن)' : ''}
                            </span>
                            <span className="font-bold text-amber-800 tabular-nums">
                              {formatDurationAr(s.durationSeconds)}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-600 mt-1">
                            من {formatDateTime(s.startedAt)}
                            {s.endedAt ? ` · إلى ${formatDateTime(s.endedAt)}` : ''}
                          </div>
                          <div className="text-[10px] text-slate-400 font-mono-num mt-0.5">
                            {s.latitude.toFixed(5)}, {s.longitude.toFixed(5)}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* GPS-Off Incidents List */}
                <div className="rounded-xl border border-rose-200 bg-rose-50/30 p-4 space-y-2.5">
                  <h4 className="text-sm font-bold text-rose-950 flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-rose-600" />
                    سجل إغلاق وانقطاع GPS ({gpsOffEvents.length})
                  </h4>
                  {gpsOffEvents.length === 0 ? (
                    <p className="text-xs text-emerald-700">
                      إشارة GPS بقيت متصلة ومنتظمة دون أي إغلاق خلال هذه الرحلة.
                    </p>
                  ) : (
                    <div className="space-y-2 max-h-52 overflow-y-auto">
                      {gpsOffEvents.map((ev, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() =>
                            setFocusPoint({ lat: ev.latitude, lng: ev.longitude, zoom: 16 })
                          }
                          className="w-full text-right rounded-lg border border-rose-200 bg-white p-2.5 hover:bg-rose-50 transition-colors cursor-pointer"
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-bold text-rose-800">
                              {ev.reason === 'gps_disabled'
                                ? `إغلاق GPS من الجهاز #${idx + 1}`
                                : `انقطاع إشارة GPS #${idx + 1}`}
                              {ev.isOngoing ? ' (مغلق الآن)' : ''}
                            </span>
                            <span className="font-bold text-rose-700 tabular-nums">
                              {formatDurationAr(ev.durationSeconds)}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-600 mt-1">
                            من {formatDateTime(ev.startedAt)}
                            {ev.endedAt ? ` · عاد ${formatDateTime(ev.endedAt)}` : ''}
                          </div>
                          <div className="text-[10px] text-slate-400 font-mono-num mt-0.5">
                            آخر موقع قبل الإغلاق: {ev.latitude.toFixed(5)}, {ev.longitude.toFixed(5)}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {tripDetail.points.length > 0 && (
                <div className="overflow-x-auto max-h-64 overflow-y-auto border border-slate-100 rounded-lg">
                  <table className="w-full text-right text-xs border-collapse">
                    <thead className="bg-slate-50 text-slate-600 sticky top-0">
                      <tr>
                        <th className="py-2 px-3">الحدث</th>
                        <th className="py-2 px-3">الإحداثيات</th>
                        <th className="py-2 px-3">السرعة / الدقة</th>
                        <th className="py-2 px-3">توقيت الجهاز (الأصلي)</th>
                        <th className="py-2 px-3">وقت استلام الخادم</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {tripDetail.points.map((pt) => {
                        const isGpsOff = pt.eventType === 'gps_off';
                        const isStop =
                          pt.eventType === 'stop_start' || pt.eventType === 'stop_end';
                        return (
                          <tr
                            key={pt.id}
                            className={
                              isGpsOff
                                ? 'bg-rose-50/70'
                                : isStop
                                ? 'bg-amber-50/50'
                                : undefined
                            }
                          >
                            <td
                              className={`py-2 px-3 font-medium ${
                                isGpsOff
                                  ? 'text-rose-800 font-bold'
                                  : isStop
                                  ? 'text-amber-900 font-semibold'
                                  : 'text-slate-800'
                              }`}
                            >
                              {GPS_EVENT_LABELS[pt.eventType] || pt.eventType}
                              {pt.stopDurationSeconds
                                ? ` (${formatDurationAr(pt.stopDurationSeconds)})`
                                : ''}
                            </td>
                            <td className="py-2 px-3 font-mono-num text-slate-600">
                              {pt.latitude.toFixed(6)}, {pt.longitude.toFixed(6)}
                            </td>
                            <td className="py-2 px-3 font-mono-num text-slate-600">
                              {pt.speedKmh !== null ? `${pt.speedKmh.toFixed(1)} كم/س` : '—'} /{' '}
                              {pt.accuracyMeters !== null ? `${Math.round(pt.accuracyMeters)}م` : '—'}
                            </td>
                            <td className="py-2 px-3 text-slate-800 whitespace-nowrap">
                              {formatDateTime(pt.deviceRecordedAt)}
                            </td>
                            <td className="py-2 px-3 text-slate-500 whitespace-nowrap">
                              {formatDateTime(pt.serverReceivedAt)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-600">
              تظهر على الخريطة المباشرة أعلاه: أيقونة المصنع، مواقع الوايتات النشطة ({liveTrips.length}
              )، خزانات الزبائن باللون <strong className="text-red-600">الأحمر</strong> عند وجود
              طلب نشط، وباللون <strong className="text-emerald-700">الأخضر</strong> بعد التسليم،
              وباللون <strong className="text-slate-600">الرمادي</strong> للزبائن العاديين. اختر أي
              رحلة من القائمة لاستعراض خط سيرها والتوقفات ومدتها وحوادث إغلاق GPS.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
