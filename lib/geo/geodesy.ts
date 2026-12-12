// WGS-84 helpers shared by the scenario overlays.

import { DEG, R_EARTH, WGS84_F } from "../astro";

const A = R_EARTH;
const E2 = WGS84_F * (2 - WGS84_F);
const B = A * (1 - WGS84_F);
const EP2 = E2 / (1 - E2);

export interface Geodetic {
  latDeg: number;
  lonDeg: number;
  altKm: number;
}

/** Earth-fixed (km) -> geodetic latitude/longitude (deg) and height (km); Bowring, one step. */
export function ecefToGeodetic(x: number, y: number, z: number, out: Geodetic = { latDeg: 0, lonDeg: 0, altKm: 0 }): Geodetic {
  const p = Math.hypot(x, y);
  const th = Math.atan2(z * A, p * B);
  const st = Math.sin(th);
  const ct = Math.cos(th);
  const lat = Math.atan2(z + EP2 * B * st * st * st, p - E2 * A * ct * ct * ct);
  const sl = Math.sin(lat);
  const n = A / Math.sqrt(1 - E2 * sl * sl);
  const cl = Math.cos(lat);
  out.latDeg = lat / DEG;
  out.lonDeg = Math.atan2(y, x) / DEG;
  out.altKm = Math.abs(cl) > 1e-9 ? p / cl - n : Math.abs(z) - B;
  return out;
}

/** TEME (km) -> Earth-fixed (km) with the rotation of an overlay frame. */
export function temeToFixed(x: number, y: number, z: number, c: number, s: number, out: number[] | Float64Array) {
  out[0] = c * x + s * y;
  out[1] = -s * x + c * y;
  out[2] = z;
  return out;
}

/** Great-circle distance (km) between two points given in degrees. */
export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const p1 = lat1 * DEG;
  const p2 = lat2 * DEG;
  const dp = p2 - p1;
  const dl = (lon2 - lon1) * DEG;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(h)));
}
