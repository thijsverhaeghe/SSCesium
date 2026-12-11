// Low-level astrodynamics helpers: time scales, Earth rotation, Sun position and
// geodetic conversions. Units: km, km/s, radians and Unix milliseconds (UTC)
// unless stated otherwise. Everything here is pure and allocation-free in the
// hot paths, so it can be called for every catalogue object each frame.

export const DEG = Math.PI / 180;
export const RAD = 180 / Math.PI;
export const ARCSEC = DEG / 3600;
export const MU_EARTH = 398600.4418; // km^3 s^-2
export const R_EARTH = 6378.137; // km, WGS-84 equatorial radius
export const WGS84_F = 1 / 298.257223563;
export const OMEGA_EARTH = 7.292115146706979e-5; // rad s^-1
export const AU_KM = 149597870.7;
export const MS_PER_DAY = 86400000;
export const MS_PER_MIN = 60000;
const JD_UNIX_EPOCH = 2440587.5;
const JD_J2000 = 2451545.0;

export type Vec3 = Float64Array;

export const vec3 = (x = 0, y = 0, z = 0): Vec3 => Float64Array.of(x, y, z);

export function msToJd(ms: number): number {
  return ms / MS_PER_DAY + JD_UNIX_EPOCH;
}

/**
 * Greenwich mean sidereal time (IAU-82, as used by SGP4/TEME; Vallado `gstime`).
 * UT1 is approximated by UTC (|DUT1| < 0.9 s, i.e. < 0.5 km at the surface).
 */
export function gmst(ms: number): number {
  const t = (msToJd(ms) - JD_J2000) / 36525;
  const sec =
    -6.2e-6 * t * t * t +
    0.093104 * t * t +
    (876600 * 3600 + 8640184.812866) * t +
    67310.54841;
  let g = ((sec * DEG) / 240) % (2 * Math.PI);
  if (g < 0) g += 2 * Math.PI;
  return g;
}

/** Rotate an Earth-fixed (pseudo-fixed) vector into TEME: r_teme = Rz(-gmst) r_ecef. */
export function ecefToTeme(ecef: ArrayLike<number>, theta: number, out: Vec3): Vec3 {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const x = ecef[0];
  const y = ecef[1];
  out[0] = c * x - s * y;
  out[1] = s * x + c * y;
  out[2] = ecef[2];
  return out;
}

/** Rotate a TEME vector into the Earth-fixed (pseudo-fixed) frame: r_ecef = Rz(gmst) r_teme. */
export function temeToEcef(teme: ArrayLike<number>, theta: number, out: Vec3): Vec3 {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const x = teme[0];
  const y = teme[1];
  out[0] = c * x + s * y;
  out[1] = -s * x + c * y;
  out[2] = teme[2];
  return out;
}

/** WGS-84 geodetic coordinates to ECEF (km). */
export function geodeticToEcef(latDeg: number, lonDeg: number, hKm: number, out: Vec3 = vec3()): Vec3 {
  const lat = latDeg * DEG;
  const lon = lonDeg * DEG;
  const e2 = WGS84_F * (2 - WGS84_F);
  const sinLat = Math.sin(lat);
  const N = R_EARTH / Math.sqrt(1 - e2 * sinLat * sinLat);
  out[0] = (N + hKm) * Math.cos(lat) * Math.cos(lon);
  out[1] = (N + hKm) * Math.cos(lat) * Math.sin(lon);
  out[2] = (N * (1 - e2) + hKm) * sinLat;
  return out;
}

/** Local East/North/Up unit vectors (ECEF) at a geodetic location. */
export function enuBasis(latDeg: number, lonDeg: number) {
  const lat = latDeg * DEG;
  const lon = lonDeg * DEG;
  const sl = Math.sin(lat);
  const cl = Math.cos(lat);
  const so = Math.sin(lon);
  const co = Math.cos(lon);
  return {
    east: vec3(-so, co, 0),
    north: vec3(-sl * co, -sl * so, cl),
    up: vec3(cl * co, cl * so, sl),
  };
}

/**
 * Geocentric Sun position (km) in the mean equator/equinox of date, which is
 * TEME to within an arcminute. Astronomical Almanac low-precision formula
 * (~0.01 deg), more than enough for eclipse and phase-angle tests.
 */
export function sunPosition(ms: number, out: Vec3 = vec3()): Vec3 {
  const n = msToJd(ms) - JD_J2000;
  const L = (280.46 + 0.9856474 * n) * DEG;
  const g = (357.528 + 0.9856003 * n) * DEG;
  const lambda = L + (1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * DEG;
  const eps = (23.439 - 4e-7 * n) * DEG;
  const r = (1.00014 - 0.01671 * Math.cos(g) - 0.00014 * Math.cos(2 * g)) * AU_KM;
  out[0] = r * Math.cos(lambda);
  out[1] = r * Math.cos(eps) * Math.sin(lambda);
  out[2] = r * Math.sin(eps) * Math.sin(lambda);
  return out;
}

/** A ground site, precomputed in the Earth-fixed frame. */
export interface GroundSite {
  latDeg: number;
  lonDeg: number;
  altKm: number;
  ecef: Vec3;
  upEcef: Vec3;
}

export function makeGroundSite(latDeg: number, lonDeg: number, altKm: number): GroundSite {
  return {
    latDeg,
    lonDeg,
    altKm,
    ecef: geodeticToEcef(latDeg, lonDeg, altKm),
    upEcef: enuBasis(latDeg, lonDeg).up,
  };
}

/** Site position, inertial velocity and zenith direction in TEME at a given time. */
export interface SiteState {
  r: Vec3; // km
  v: Vec3; // km/s (Earth rotation)
  up: Vec3; // unit
  sun: Vec3; // unit vector Earth -> Sun
  sunElevation: number; // rad, at the site
}

export function siteState(site: GroundSite, ms: number, out?: SiteState): SiteState {
  const s: SiteState = out ?? { r: vec3(), v: vec3(), up: vec3(), sun: vec3(), sunElevation: 0 };
  const theta = gmst(ms);
  ecefToTeme(site.ecef, theta, s.r);
  ecefToTeme(site.upEcef, theta, s.up);
  s.v[0] = -OMEGA_EARTH * s.r[1];
  s.v[1] = OMEGA_EARTH * s.r[0];
  s.v[2] = 0;
  sunPosition(ms, s.sun);
  const n = Math.hypot(s.sun[0], s.sun[1], s.sun[2]);
  s.sun[0] /= n;
  s.sun[1] /= n;
  s.sun[2] /= n;
  s.sunElevation = Math.asin(s.sun[0] * s.up[0] + s.sun[1] * s.up[1] + s.sun[2] * s.up[2]);
  return s;
}

/** Sun elevation (rad) at a site, cheap version for searches. */
export function sunElevationAt(site: GroundSite, ms: number): number {
  const theta = gmst(ms);
  const sun = sunPosition(ms);
  const up = ecefToTeme(site.upEcef, theta, vec3());
  const n = Math.hypot(sun[0], sun[1], sun[2]);
  return Math.asin((sun[0] * up[0] + sun[1] * up[1] + sun[2] * up[2]) / n);
}

/**
 * Start of the next window (at or after startMs) during which the Sun stays
 * below `maxSunElDeg` at the site for at least `minDurationMin` minutes.
 * Searched over `horizonDays` with a 10 min step and refined to ~1 min.
 * Returns null if there is none (e.g. polar summer with a strict limit).
 */
export function nextDarkTime(
  site: GroundSite,
  startMs: number,
  maxSunElDeg: number,
  minDurationMin = 60,
  horizonDays = 366
): number | null {
  const limit = maxSunElDeg * DEG;
  const step = 10 * MS_PER_MIN;
  const end = startMs + horizonDays * MS_PER_DAY;
  const dark = (t: number) => sunElevationAt(site, t) <= limit;
  let t = startMs;
  while (t < end) {
    if (!dark(t)) {
      t += step;
      continue;
    }
    // Refine the start of this window (unless we are already inside it).
    let begin = t;
    if (t > startMs) {
      let lo = t - step;
      let hi = t;
      while (hi - lo > MS_PER_MIN) {
        const mid = (lo + hi) / 2;
        if (dark(mid)) hi = mid;
        else lo = mid;
      }
      begin = hi;
    }
    let u = t;
    while (u < end && dark(u) && u - begin < minDurationMin * MS_PER_MIN) u += step;
    if (u - begin >= minDurationMin * MS_PER_MIN) return begin;
    t = u + step; // window too short, keep looking
  }
  return null;
}

/** Semi-major axis (km) from mean motion (rev/day). */
export function semiMajorAxisKm(revPerDay: number): number {
  const n = (revPerDay * 2 * Math.PI) / 86400;
  return Math.cbrt(MU_EARTH / (n * n));
}
