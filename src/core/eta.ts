/**
 * Delivery ETA = kitchen time + travel time.
 *   travel = 60 × straight-line km × road factor ÷ speed (km/h)
 * The road factor and speed are ASSUMPTIONS, not measurements. They are configurable and every
 * response carries the breakdown, so nobody has to take the number on faith.
 */
import type { Point } from './types';

export const SPEED_KMH = Number(process.env.ETA_SPEED_KMH ?? 20);
export const ROAD_FACTOR = Number(process.env.ETA_ROAD_FACTOR ?? 1.4);

const RAD = Math.PI / 180;
export function haversineKm(a: Point, b: Point): number {
  const dLat = (b.lat - a.lat) * RAD;
  const dLng = (b.lng - a.lng) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
export const travelMinutes = (km: number) => (60 * km * ROAD_FACTOR) / SPEED_KMH;

export interface Eta {
  /** Rounded up for display. Filters use the unrounded value. */
  minutes: number;
  exact: number;
  prep_minutes: number;
  travel_minutes: number;
  distance_km: number;
}
/** A cart cooks in parallel, so its kitchen time is the slowest dish. */
export function eta(prepMinutes: number, km: number): Eta {
  const travel = travelMinutes(km);
  const exact = prepMinutes + travel;
  return {
    minutes: Math.ceil(exact),
    exact,
    prep_minutes: prepMinutes,
    travel_minutes: Math.round(travel * 10) / 10,
    distance_km: Math.round(km * 100) / 100,
  };
}
