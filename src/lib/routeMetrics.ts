export const FACTORY_RETURN_RADIUS_METERS = 10;
export const FACTORY_DEPARTURE_CONFIRM_METERS = 35;
export const FACTORY_AUTO_START_RADIUS_METERS = 25;
export const CUSTOMER_TANK_GEOFENCE_METERS = 20;
export const AUTO_DELIVERY_STOP_SECONDS = 0;
export const DEFAULT_DIESEL_LITERS_PER_100KM = 28;

export interface GpsPointLike {
  latitude: number;
  longitude: number;
  eventType?: string | null;
  accuracyMeters?: number | null;
  deviceRecordedAt?: string | Date | null;
}

export function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Filters raw GPS logs to ONLY the actual physical path traveled by the water tanker:
 * - Excludes synthetic gps_off markers
 * - Excludes coarse/corrupted readings with accuracy > 150m
 * - Excludes impossible GPS teleportation spikes (> 160 km/h between consecutive points)
 */
export function extractActualTankerPoints<T extends GpsPointLike>(points: T[]): T[] {
  const valid: T[] = [];
  for (const pt of points) {
    if (pt.eventType === 'gps_off') continue;
    if (!Number.isFinite(pt.latitude) || !Number.isFinite(pt.longitude)) continue;
    if (pt.latitude === 0 && pt.longitude === 0) continue;
    if (
      pt.accuracyMeters !== null &&
      pt.accuracyMeters !== undefined &&
      Number.isFinite(pt.accuracyMeters) &&
      pt.accuracyMeters > 150
    ) {
      continue;
    }

    if (valid.length > 0) {
      const prev = valid[valid.length - 1];
      const distM = haversineMeters(prev.latitude, prev.longitude, pt.latitude, pt.longitude);
      if (prev.deviceRecordedAt && pt.deviceRecordedAt) {
        const dtSec =
          (new Date(pt.deviceRecordedAt).getTime() - new Date(prev.deviceRecordedAt).getTime()) /
          1000;
        // Reject impossible GPS teleport spike (> 160 km/h over short interval)
        if (dtSec > 0 && dtSec < 300) {
          const speedKmh = (distM / 1000) / (dtSec / 3600);
          if (speedKmh > 160 && distM > 250) {
            continue;
          }
        }
      }
    }
    valid.push(pt);
  }
  return valid;
}

export function computeRouteMetrics(
  points: GpsPointLike[],
  dieselLitersPer100Km: number = DEFAULT_DIESEL_LITERS_PER_100KM
): {
  actualPath: Array<{ lat: number; lng: number }>;
  distanceMeters: number;
  distanceKm: number;
  dieselLiters: number;
  dieselRatePer100Km: number;
} {
  const safeRate =
    Number.isFinite(dieselLitersPer100Km) && dieselLitersPer100Km > 0
      ? dieselLitersPer100Km
      : DEFAULT_DIESEL_LITERS_PER_100KM;

  const actualPoints = extractActualTankerPoints(points);
  const actualPath: Array<{ lat: number; lng: number }> = [];
  let distanceMeters = 0;

  let prevAnchor: { lat: number; lng: number } | null = null;
  for (const pt of actualPoints) {
    const cur = { lat: pt.latitude, lng: pt.longitude };
    if (!prevAnchor) {
      actualPath.push(cur);
      prevAnchor = cur;
      continue;
    }
    const segM = haversineMeters(prevAnchor.lat, prevAnchor.lng, cur.lat, cur.lng);
    // Ignore tiny parked GPS drift (< 6m) so idle jitter doesn't inflate distance or diesel
    if (segM >= 6) {
      distanceMeters += segM;
      actualPath.push(cur);
      prevAnchor = cur;
    }
  }

  const distanceKm = Number((distanceMeters / 1000).toFixed(2));
  const dieselLiters = Number(((distanceKm * safeRate) / 100).toFixed(2));

  return {
    actualPath,
    distanceMeters: Math.round(distanceMeters),
    distanceKm,
    dieselLiters,
    dieselRatePer100Km: safeRate,
  };
}

export function formatDistanceKm(km: number | null | undefined): string {
  const n = Number(km || 0);
  return `${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} كم`;
}

export function formatDieselLiters(liters: number | null | undefined): string {
  const n = Number(liters || 0);
  return `${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} لتر ديزل`;
}
