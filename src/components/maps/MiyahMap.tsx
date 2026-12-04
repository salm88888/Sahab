import React, { useEffect, useState } from 'react';
import {
  APIProvider,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import { FACTORY_COORDS } from '../../lib/constants.ts';
import { CUSTOMER_TANK_GEOFENCE_METERS } from '../../lib/routeMetrics.ts';

export type MapPinKind =
  | 'factory'
  | 'tanker'
  | 'driver'
  | 'customer_requested'
  | 'customer_delivered'
  | 'customer_normal'
  | 'customer'
  | 'delivery'
  | 'stop'
  | 'gps_off';

export interface MapPinItem {
  id: string;
  lat: number;
  lng: number;
  title: string;
  subtitle?: string;
  badgeText?: string;
  kind: MapPinKind;
}

export interface RouteLatLng {
  lat: number;
  lng: number;
}

/**
 * Custom crisp SVG icons rendered inside Google Maps AdvancedMarker
 * - Factory: industrial water factory building
 * - Tanker / Driver: water tanker truck (الوايت)
 * - Customer Tank (Red / Green / Gray): household rooftop water tank (خزان منزلي)
 * - Stop: amber pause/clock stop pin with duration badge
 * - GPS Off: crimson slashed-signal alert pin
 */
export const FactorySvgIcon: React.FC<{ className?: string }> = ({ className = 'w-5 h-5' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path
      d="M3 21V10.5L9 13.5V10.5L15 13.5V7H19.5L21 21H3Z"
      fill="currentColor"
      fillOpacity="0.95"
    />
    <path
      d="M17.25 3.2C17.25 3.2 15.5 5.2 15.5 6.3C15.5 7.27 16.28 8 17.25 8C18.22 8 19 7.27 19 6.3C19 5.2 17.25 3.2 17.25 3.2Z"
      fill="#7DD3FC"
    />
    <rect x="5.5" y="15.5" width="2.2" height="2.4" rx="0.4" fill="#0C4A6E" />
    <rect x="9.5" y="15.5" width="2.2" height="2.4" rx="0.4" fill="#0C4A6E" />
    <rect x="13.5" y="15.5" width="2.2" height="2.4" rx="0.4" fill="#0C4A6E" />
  </svg>
);

export const TankerTruckSvgIcon: React.FC<{ className?: string }> = ({ className = 'w-6 h-6' }) => (
  <svg viewBox="0 0 28 24" fill="none" className={className} aria-hidden="true">
    {/* Cylindrical Water Tank */}
    <rect x="2" y="6" width="15.5" height="9" rx="4.2" fill="currentColor" />
    {/* Tank Cap */}
    <rect x="7.5" y="4.2" width="4.5" height="2" rx="0.8" fill="currentColor" />
    {/* Water Wave Accent */}
    <path
      d="M4.5 10.8C6 9.6 7.5 12 9.2 10.8C10.9 9.6 12.6 12 14.8 10.6"
      stroke="#0284C7"
      strokeWidth="1.6"
      strokeLinecap="round"
    />
    {/* Truck Cab */}
    <path
      d="M18.5 8.2H22.6C23.4 8.2 24.1 8.7 24.4 9.4L25.8 12.6V15.5H18.5V8.2Z"
      fill="currentColor"
    />
    {/* Cab Window */}
    <path d="M19.8 9.6H22.4L23.5 12H19.8V9.6Z" fill="#0369A1" />
    {/* Chassis */}
    <rect x="2.5" y="15.2" width="23.5" height="2" rx="0.8" fill="currentColor" />
    {/* Wheels */}
    <circle cx="7" cy="18.2" r="2.5" fill="#0F172A" stroke="#FFFFFF" strokeWidth="1.2" />
    <circle cx="13.5" cy="18.2" r="2.5" fill="#0F172A" stroke="#FFFFFF" strokeWidth="1.2" />
    <circle cx="22" cy="18.2" r="2.5" fill="#0F172A" stroke="#FFFFFF" strokeWidth="1.2" />
  </svg>
);

export const HomeWaterTankSvgIcon: React.FC<{
  className?: string;
  accentColor?: string;
  showCheck?: boolean;
}> = ({ className = 'w-5 h-5', accentColor = '#FFFFFF', showCheck = false }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    {/* Tank Lid */}
    <rect x="9" y="2.2" width="6" height="2" rx="0.8" fill={accentColor} />
    {/* Main Ribbed Household Water Tank Body */}
    <path
      d="M6.5 6.5C6.5 5 8 4 12 4C16 4 17.5 5 17.5 6.5V17.8C17.5 18.8 16.7 19.5 15.7 19.5H8.3C7.3 19.5 6.5 18.8 6.5 17.8V6.5Z"
      fill={accentColor}
      fillOpacity="0.96"
    />
    {/* Tank Ribs */}
    <line x1="6.8" y1="9" x2="17.2" y2="9" stroke="currentColor" strokeWidth="1.3" strokeOpacity="0.55" />
    <line x1="6.8" y1="12.5" x2="17.2" y2="12.5" stroke="currentColor" strokeWidth="1.3" strokeOpacity="0.55" />
    <line x1="6.8" y1="16" x2="17.2" y2="16" stroke="currentColor" strokeWidth="1.3" strokeOpacity="0.55" />
    {/* Tank Base Legs */}
    <path d="M8.5 19.5V21.5M15.5 19.5V21.5M7 21.5H17" stroke={accentColor} strokeWidth="1.6" strokeLinecap="round" />
    {showCheck && (
      <path
        d="M9.6 12.2L11.3 13.9L14.8 10.2"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    )}
  </svg>
);

export const StopMarkerSvgIcon: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <rect x="6.5" y="5.5" width="4" height="13" rx="1.2" fill="currentColor" />
    <rect x="13.5" y="5.5" width="4" height="13" rx="1.2" fill="currentColor" />
  </svg>
);

export const GpsOffSvgIcon: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path
      d="M12 2C8.69 2 6 4.69 6 8C6 12.5 12 20 12 20C12 20 18 12.5 18 8C18 4.69 15.31 2 12 2Z"
      stroke="currentColor"
      strokeWidth="2"
      strokeOpacity="0.85"
    />
    <line x1="3.5" y1="3.5" x2="20.5" y2="20.5" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
  </svg>
);

const MarkerGlyph: React.FC<{ pin: MapPinItem }> = ({ pin }) => {
  const normalizedKind: MapPinKind =
    pin.kind === 'driver'
      ? 'tanker'
      : pin.kind === 'customer'
      ? 'customer_requested'
      : pin.kind === 'delivery'
      ? 'customer_delivered'
      : pin.kind;

  if (normalizedKind === 'factory') {
    return (
      <div className="flex flex-col items-center select-none cursor-pointer group">
        <div className="px-2 py-0.5 mb-0.5 rounded-md bg-sky-900 text-white text-[10px] font-bold shadow-md whitespace-nowrap border border-white/70">
          {pin.badgeText || 'المصنع'}
        </div>
        <div className="w-10 h-10 rounded-xl bg-sky-800 text-white border-2 border-white shadow-lg flex items-center justify-center group-hover:scale-105 transition-transform">
          <FactorySvgIcon className="w-6 h-6" />
        </div>
        <div className="w-0 h-0 border-l-[6px] border-l-transparent border-r-[6px] border-r-transparent border-t-[7px] border-t-sky-800 -mt-0.5" />
      </div>
    );
  }

  if (normalizedKind === 'tanker') {
    return (
      <div className="flex flex-col items-center select-none cursor-pointer group">
        {pin.badgeText && (
          <div className="px-2 py-0.5 mb-0.5 rounded-md bg-cyan-900 text-white text-[10px] font-bold shadow-md whitespace-nowrap border border-white/70">
            {pin.badgeText}
          </div>
        )}
        <div className="w-11 h-11 rounded-full bg-cyan-600 text-white border-[2.5px] border-white shadow-lg flex items-center justify-center group-hover:scale-105 transition-transform">
          <TankerTruckSvgIcon className="w-7 h-7" />
        </div>
        <div className="w-0 h-0 border-l-[6px] border-l-transparent border-r-[6px] border-r-transparent border-t-[7px] border-t-cyan-600 -mt-0.5" />
      </div>
    );
  }

  if (normalizedKind === 'customer_requested') {
    return (
      <div className="flex flex-col items-center select-none cursor-pointer group">
        {pin.badgeText && (
          <div className="px-1.5 py-0.5 mb-0.5 rounded bg-red-700 text-white text-[10px] font-bold shadow whitespace-nowrap border border-white/70">
            {pin.badgeText}
          </div>
        )}
        <div className="w-9 h-9 rounded-xl bg-red-600 text-red-700 border-2 border-white shadow-md flex items-center justify-center group-hover:scale-110 transition-transform">
          <HomeWaterTankSvgIcon className="w-5 h-5" accentColor="#FFFFFF" />
        </div>
        <div className="w-0 h-0 border-l-[5px] border-l-transparent border-r-[5px] border-r-transparent border-t-[6px] border-t-red-600 -mt-0.5" />
      </div>
    );
  }

  if (normalizedKind === 'customer_delivered') {
    return (
      <div className="flex flex-col items-center select-none cursor-pointer group">
        {pin.badgeText && (
          <div className="px-1.5 py-0.5 mb-0.5 rounded bg-emerald-700 text-white text-[10px] font-bold shadow whitespace-nowrap border border-white/70">
            {pin.badgeText}
          </div>
        )}
        <div className="w-9 h-9 rounded-xl bg-emerald-600 text-emerald-700 border-2 border-white shadow-md flex items-center justify-center group-hover:scale-110 transition-transform">
          <HomeWaterTankSvgIcon className="w-5 h-5" accentColor="#FFFFFF" showCheck />
        </div>
        <div className="w-0 h-0 border-l-[5px] border-l-transparent border-r-[5px] border-r-transparent border-t-[6px] border-t-emerald-600 -mt-0.5" />
      </div>
    );
  }

  if (normalizedKind === 'customer_normal') {
    return (
      <div className="flex flex-col items-center select-none cursor-pointer group">
        <div className="w-8 h-8 rounded-xl bg-slate-500 text-slate-600 border-2 border-white shadow-md flex items-center justify-center group-hover:scale-110 transition-transform">
          <HomeWaterTankSvgIcon className="w-5 h-5" accentColor="#FFFFFF" />
        </div>
        <div className="w-0 h-0 border-l-[5px] border-l-transparent border-r-[5px] border-r-transparent border-t-[6px] border-t-slate-500 -mt-0.5" />
      </div>
    );
  }

  if (normalizedKind === 'gps_off') {
    return (
      <div className="flex flex-col items-center select-none cursor-pointer group">
        <div className="px-1.5 py-0.5 mb-0.5 rounded bg-rose-800 text-white text-[10px] font-bold shadow whitespace-nowrap border border-white/80">
          {pin.badgeText || 'إغلاق GPS'}
        </div>
        <div className="w-8 h-8 rounded-full bg-rose-700 text-white border-2 border-white shadow-md flex items-center justify-center group-hover:scale-110 transition-transform">
          <GpsOffSvgIcon className="w-4 h-4" />
        </div>
      </div>
    );
  }

  // Stop marker (amber)
  return (
    <div className="flex flex-col items-center select-none cursor-pointer group">
      {pin.badgeText && (
        <div className="px-1.5 py-0.5 mb-0.5 rounded bg-amber-700 text-white text-[10px] font-bold shadow whitespace-nowrap border border-white/80">
          {pin.badgeText}
        </div>
      )}
      <div className="w-8 h-8 rounded-full bg-amber-500 text-white border-2 border-white shadow-md flex items-center justify-center group-hover:scale-110 transition-transform">
        <StopMarkerSvgIcon className="w-4 h-4" />
      </div>
    </div>
  );
};

interface PolylineLayerProps {
  path: RouteLatLng[];
}

const RawGpsPolyline: React.FC<PolylineLayerProps> = ({ path }) => {
  const map = useMap();
  const mapsLib = useMapsLibrary('maps');

  useEffect(() => {
    if (!map || !mapsLib || path.length < 2) return;
    const polyline = new mapsLib.Polyline({
      path,
      geodesic: true,
      strokeColor: '#38BDF8',
      strokeOpacity: 0.96,
      strokeWeight: 4.5,
      map,
    });
    return () => {
      polyline.setMap(null);
    };
  }, [map, mapsLib, path]);

  return null;
};

const MapPanner: React.FC<{ focusPoint?: { lat: number; lng: number; zoom?: number } | null }> = ({
  focusPoint,
}) => {
  const map = useMap();
  useEffect(() => {
    if (!map) return;
    // Default every map to Satellite imagery (hybrid shows satellite + area/road labels)
    map.setMapTypeId('hybrid');
  }, [map]);

  useEffect(() => {
    if (!map || !focusPoint) return;
    map.panTo({ lat: focusPoint.lat, lng: focusPoint.lng });
    if (focusPoint.zoom) {
      map.setZoom(focusPoint.zoom);
    }
  }, [map, focusPoint]);
  return null;
};

interface MiyahMapProps {
  center?: { lat: number; lng: number };
  focusPoint?: { lat: number; lng: number; zoom?: number } | null;
  zoom?: number;
  heightClass?: string;
  pins?: MapPinItem[];
  routePath?: RouteLatLng[];
  selectable?: boolean;
  selectedPoint?: { lat: number; lng: number } | null;
  selectedPinKind?: 'customer_normal' | 'customer_requested';
  onSelectPoint?: (coords: { lat: number; lng: number }) => void;
  showFactoryPin?: boolean;
  factoryCoords?: { lat: number; lng: number };
  factoryTitle?: string;
  factorySubtitle?: string;
  factoryRadiusMeters?: number;
}

const FactoryPerimeterCircle: React.FC<{
  center: { lat: number; lng: number };
  radiusMeters: number;
  strokeColor?: string;
  fillColor?: string;
}> = ({ center, radiusMeters, strokeColor = '#0369A1', fillColor = '#0EA5E9' }) => {
  const map = useMap();
  const mapsLib = useMapsLibrary('maps');

  useEffect(() => {
    if (!map || !mapsLib || !radiusMeters) return;
    const circle = new mapsLib.Circle({
      map,
      center,
      radius: radiusMeters,
      strokeColor,
      strokeOpacity: 0.65,
      strokeWeight: 1.5,
      fillColor,
      fillOpacity: 0.1,
      clickable: false,
    });
    return () => {
      circle.setMap(null);
    };
  }, [map, mapsLib, center.lat, center.lng, radiusMeters, strokeColor, fillColor]);

  return null;
};

export const MiyahMap: React.FC<MiyahMapProps> = ({
  center = FACTORY_COORDS,
  focusPoint = null,
  zoom = 13,
  heightClass = 'h-80',
  pins = [],
  routePath = [],
  selectable = false,
  selectedPoint = null,
  selectedPinKind = 'customer_normal',
  onSelectPoint,
  showFactoryPin = true,
  factoryCoords = FACTORY_COORDS,
  factoryTitle = 'مصنع مياه السحاب',
  factorySubtitle = 'حصون آل جلال، مديرية الوادي، مأرب',
  factoryRadiusMeters,
}) => {
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';
  const [activePin, setActivePin] = useState<MapPinItem | null>(null);
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  if (!apiKey || (isOffline && typeof window !== 'undefined' && !(window as { google?: unknown }).google)) {
    return (
      <div
        className={`${heightClass} w-full rounded-xl border border-slate-200 bg-slate-100 flex flex-col items-center justify-center p-5 text-center space-y-2`}
      >
        <div className="w-10 h-10 rounded-xl bg-sky-800 text-white flex items-center justify-center">
          <FactorySvgIcon className="w-6 h-6" />
        </div>
        <p className="text-xs font-bold text-slate-800">
          {isOffline
            ? 'الخريطة في وضع عدم الاتصال — يتم حفظ جميع نقاط GPS والإحداثيات محلياً'
            : 'خريطة مصنع مياه السحاب – حصون آل جلال، مديرية الوادي، مأرب'}
        </p>
        <p className="text-[11px] text-slate-600 font-mono-num">
          {(selectedPoint || center).lat.toFixed(6)}, {(selectedPoint || center).lng.toFixed(6)}
        </p>
        {routePath.length > 0 && (
          <p className="text-[11px] font-semibold text-sky-700">
            نقاط المسار المحفوظة محلياً: {routePath.length} نقطة
          </p>
        )}
      </div>
    );
  }

  const allPins: MapPinItem[] = showFactoryPin
    ? [
        {
          id: 'factory-main',
          lat: factoryCoords.lat,
          lng: factoryCoords.lng,
          title: factoryTitle,
          subtitle: factorySubtitle,
          kind: 'factory',
        },
        ...pins,
      ]
    : pins;

  return (
    <div className={`${heightClass} w-full rounded-xl overflow-hidden border border-slate-200 relative`}>
      <APIProvider apiKey={apiKey} language="ar" region="YE">
        <GoogleMap
          style={{ width: '100%', height: '100%' }}
          defaultCenter={center}
          defaultZoom={zoom}
          mapId="DEMO_MAP_ID"
          mapTypeControl={true}
          gestureHandling="greedy"
          internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
          onClick={(e) => {
            if (selectable && onSelectPoint && e.detail.latLng) {
              onSelectPoint({
                lat: Number(e.detail.latLng.lat.toFixed(7)),
                lng: Number(e.detail.latLng.lng.toFixed(7)),
              });
            }
          }}
        >
          <MapPanner focusPoint={focusPoint} />
          {showFactoryPin && factoryRadiusMeters && factoryRadiusMeters > 0 && (
            <FactoryPerimeterCircle center={factoryCoords} radiusMeters={factoryRadiusMeters} />
          )}
          {allPins
            .filter((p) => p.kind === 'customer_requested' || p.kind === 'customer')
            .map((p) => (
              <FactoryPerimeterCircle
                key={`tank-ring-${p.id}`}
                center={{ lat: p.lat, lng: p.lng }}
                radiusMeters={CUSTOMER_TANK_GEOFENCE_METERS}
                strokeColor="#DC2626"
                fillColor="#EF4444"
              />
            ))}
          {routePath.length >= 2 && <RawGpsPolyline path={routePath} />}

          {allPins.map((pin) => (
            <AdvancedMarker
              key={pin.id}
              position={{ lat: pin.lat, lng: pin.lng }}
              title={pin.title}
              onClick={() => setActivePin(pin)}
            >
              <MarkerGlyph pin={pin} />
            </AdvancedMarker>
          ))}

          {selectable && selectedPoint && (
            <AdvancedMarker
              position={selectedPoint}
              title="موقع منزل العميل (اسحب أو انقر لتعديل الدبوس)"
              draggable
              onDragEnd={(e) => {
                if (onSelectPoint && e.latLng) {
                  onSelectPoint({
                    lat: Number(e.latLng.lat().toFixed(7)),
                    lng: Number(e.latLng.lng().toFixed(7)),
                  });
                }
              }}
            >
              <div className="flex flex-col items-center select-none">
                <div className="px-2 py-0.5 mb-0.5 rounded bg-sky-800 text-white text-[10px] font-bold shadow whitespace-nowrap border border-white">
                  موقع الخزان المحدد
                </div>
                <div
                  className={`w-10 h-10 rounded-xl border-2 border-white shadow-xl flex items-center justify-center ring-4 ${
                    selectedPinKind === 'customer_requested'
                      ? 'bg-red-600 text-red-700 ring-red-500/30'
                      : 'bg-sky-700 text-sky-800 ring-sky-500/30'
                  }`}
                >
                  <HomeWaterTankSvgIcon className="w-6 h-6" accentColor="#FFFFFF" />
                </div>
                <div
                  className={`w-0 h-0 border-l-[6px] border-l-transparent border-r-[6px] border-r-transparent border-t-[7px] -mt-0.5 ${
                    selectedPinKind === 'customer_requested'
                      ? 'border-t-red-600'
                      : 'border-t-sky-700'
                  }`}
                />
              </div>
            </AdvancedMarker>
          )}

          {activePin && (
            <InfoWindow
              position={{ lat: activePin.lat, lng: activePin.lng }}
              onCloseClick={() => setActivePin(null)}
            >
              <div className="p-1 text-right max-w-[230px]" dir="rtl">
                <div className="text-sm font-bold text-slate-900">{activePin.title}</div>
                {activePin.subtitle && (
                  <div className="text-xs text-slate-600 mt-0.5 whitespace-pre-line">
                    {activePin.subtitle}
                  </div>
                )}
                <div className="text-[11px] text-slate-500 mt-1 font-mono-num">
                  {activePin.lat.toFixed(6)}, {activePin.lng.toFixed(6)}
                </div>
              </div>
            </InfoWindow>
          )}
        </GoogleMap>
      </APIProvider>
    </div>
  );
};

export const MiyahMapLegend: React.FC<{
  items?: Array<
    'factory' | 'tanker' | 'customer_requested' | 'customer_delivered' | 'customer_normal' | 'stop' | 'gps_off'
  >;
}> = ({
  items = [
    'factory',
    'tanker',
    'customer_requested',
    'customer_delivered',
    'customer_normal',
    'stop',
    'gps_off',
  ],
}) => {
  const catalog: Record<string, { label: string; icon: React.ReactNode }> = {
    factory: {
      label: 'المصنع',
      icon: (
        <span className="w-6 h-6 rounded-md bg-sky-800 text-white inline-flex items-center justify-center">
          <FactorySvgIcon className="w-4 h-4" />
        </span>
      ),
    },
    tanker: {
      label: 'الوايت',
      icon: (
        <span className="w-6 h-6 rounded-full bg-cyan-600 text-white inline-flex items-center justify-center">
          <TankerTruckSvgIcon className="w-4 h-4" />
        </span>
      ),
    },
    customer_requested: {
      label: 'خزان مطلوب',
      icon: (
        <span className="w-6 h-6 rounded-md bg-red-600 text-red-700 inline-flex items-center justify-center">
          <HomeWaterTankSvgIcon className="w-4 h-4" accentColor="#FFFFFF" />
        </span>
      ),
    },
    customer_delivered: {
      label: 'خزان تم تسليمه',
      icon: (
        <span className="w-6 h-6 rounded-md bg-emerald-600 text-emerald-700 inline-flex items-center justify-center">
          <HomeWaterTankSvgIcon className="w-4 h-4" accentColor="#FFFFFF" showCheck />
        </span>
      ),
    },
    customer_normal: {
      label: 'خزان زبون (عادي)',
      icon: (
        <span className="w-6 h-6 rounded-md bg-slate-500 text-slate-600 inline-flex items-center justify-center">
          <HomeWaterTankSvgIcon className="w-4 h-4" accentColor="#FFFFFF" />
        </span>
      ),
    },
    stop: {
      label: 'توقف الوايت',
      icon: (
        <span className="w-6 h-6 rounded-full bg-amber-500 text-white inline-flex items-center justify-center">
          <StopMarkerSvgIcon className="w-3.5 h-3.5" />
        </span>
      ),
    },
    gps_off: {
      label: 'إغلاق GPS',
      icon: (
        <span className="w-6 h-6 rounded-full bg-rose-700 text-white inline-flex items-center justify-center">
          <GpsOffSvgIcon className="w-3.5 h-3.5" />
        </span>
      ),
    },
  };

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px] font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
      {items.map((key) => {
        const item = catalog[key];
        if (!item) return null;
        return (
          <span key={key} className="inline-flex items-center gap-1.5">
            {item.icon}
            <span>{item.label}</span>
          </span>
        );
      })}
    </div>
  );
};
