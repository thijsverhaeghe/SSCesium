// Country borders (Natural Earth 1:10m, simplified; built by
// scripts/build_countries.py) with code lookup and point-in-country tests.
// Loaded lazily: only the country and re-entry scenarios need it.

import { DEG, R_EARTH } from "../astro";

export interface CountryUnit {
  id: string; // ISO 3166-1 alpha-2 where it exists, else a Natural Earth code
  a3: string; // ISO 3166-1 alpha-3 (Natural Earth ADM0_A3) of the owning country
  name: string;
  codes: string[];
  sub: boolean; // a part of a country (e.g. the Azores, PT-20)
  bbox: [number, number, number, number]; // west, south, east, north (deg)
  /** polygons[k][0] is the outer ring, further rings are holes; [lon, lat, lon, lat, …] in degrees. */
  polygons: Float64Array[][];
  /** Per polygon: bounding cap (unit vector of the centre and cos of its angular radius). */
  caps: { x: number; y: number; z: number; cosR: number; rRad: number }[];
  /** Centre used for the camera: middle of the largest polygon's bounding box. */
  center: { lon: number; lat: number };
  /** Angular radius (rad) of the largest polygon around `center`. */
  radiusRad: number;
}

interface RawUnit {
  id: string;
  a3: string;
  n: string;
  codes: string[];
  sub: boolean;
  bbox: [number, number, number, number];
  p: number[][][];
}

let loading: Promise<CountryUnit[]> | null = null;

export function loadCountries(): Promise<CountryUnit[]> {
  loading ??= fetch("/geo/countries.json")
    .then((r) => {
      if (!r.ok) throw new Error(`Country borders unavailable (HTTP ${r.status})`);
      return r.json() as Promise<{ q: number; units: RawUnit[] }>;
    })
    .then((doc) => doc.units.map((u) => decodeUnit(u, doc.q)))
    .catch((e) => {
      loading = null;
      throw e;
    });
  return loading;
}

function unitVector(lonDeg: number, latDeg: number) {
  const lat = latDeg * DEG;
  const lon = lonDeg * DEG;
  return { x: Math.cos(lat) * Math.cos(lon), y: Math.cos(lat) * Math.sin(lon), z: Math.sin(lat) };
}

function decodeUnit(u: RawUnit, q: number): CountryUnit {
  const polygons: Float64Array[][] = u.p.map((poly) =>
    poly.map((ring) => {
      const out = new Float64Array(ring.length);
      let x = 0;
      let y = 0;
      for (let k = 0; k < ring.length; k += 2) {
        x += ring[k];
        y += ring[k + 1];
        out[k] = x / q;
        out[k + 1] = y / q;
      }
      return out;
    })
  );
  const caps = polygons.map((poly) => polygonCap(poly[0]));
  // Largest polygon (by bounding-box area) defines the camera centre.
  let best = 0;
  let bestArea = -1;
  polygons.forEach((poly, k) => {
    const [w, s, e, n] = ringBbox(poly[0]);
    const area = (e - w) * (n - s) * Math.cos(((s + n) / 2) * DEG);
    if (area > bestArea) {
      bestArea = area;
      best = k;
    }
  });
  const [w, s, e, n] = polygons.length ? ringBbox(polygons[best][0]) : u.bbox;
  return {
    id: u.id,
    a3: u.a3,
    name: u.n,
    codes: u.codes,
    sub: u.sub,
    bbox: u.bbox,
    polygons,
    caps,
    center: { lon: (w + e) / 2, lat: (s + n) / 2 },
    radiusRad: caps[best]?.rRad ?? 0.05,
  };
}

function ringBbox(ring: Float64Array): [number, number, number, number] {
  let w = 180;
  let s = 90;
  let e = -180;
  let n = -90;
  for (let k = 0; k < ring.length; k += 2) {
    w = Math.min(w, ring[k]);
    e = Math.max(e, ring[k]);
    s = Math.min(s, ring[k + 1]);
    n = Math.max(n, ring[k + 1]);
  }
  return [w, s, e, n];
}

function polygonCap(ring: Float64Array) {
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let k = 0; k < ring.length; k += 2) {
    const v = unitVector(ring[k], ring[k + 1]);
    cx += v.x;
    cy += v.y;
    cz += v.z;
  }
  const len = Math.hypot(cx, cy, cz) || 1;
  cx /= len;
  cy /= len;
  cz /= len;
  let minCos = 1;
  for (let k = 0; k < ring.length; k += 2) {
    const v = unitVector(ring[k], ring[k + 1]);
    minCos = Math.min(minCos, v.x * cx + v.y * cy + v.z * cz);
  }
  const rRad = Math.acos(Math.max(-1, Math.min(1, minCos)));
  return { x: cx, y: cy, z: cz, cosR: minCos, rRad };
}

// ---------------------------------------------------------------------------
// Codes

/** Normalises a code for matching: "PT-20", "PT20" and "pt 20" are the same. */
export const normCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Codes that mean "no area" rather than a place (EU SST uses NONEU). */
export const NON_AREA_CODES = new Set(["NONEU", "NONE", ""]);

export function findUnit(units: CountryUnit[], code: string): CountryUnit | null {
  const c = normCode(code);
  if (NON_AREA_CODES.has(c)) return null;
  // Sub-units first only when the code names one (PT20); plain codes find countries.
  let hit: CountryUnit | null = null;
  for (const u of units) {
    if (u.codes.some((k) => normCode(k) === c) || normCode(u.id) === c) {
      if (!hit || (hit.sub && !u.sub)) hit = u;
    }
  }
  return hit;
}

/** Countries for pickers: no sub-units, sorted by name. */
export function countryList(units: CountryUnit[]): CountryUnit[] {
  return units.filter((u) => !u.sub).sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// Geometry tests

function ringContains(ring: Float64Array, lon: number, lat: number): boolean {
  let inside = false;
  const n = ring.length;
  for (let a = 0, b = n - 2; a < n; b = a, a += 2) {
    const ya = ring[a + 1];
    const yb = ring[b + 1];
    if (ya > lat !== yb > lat) {
      const xa = ring[a];
      const xb = ring[b];
      const x = xa + ((lat - ya) / (yb - ya)) * (xb - xa);
      if (lon < x) inside = !inside;
    }
  }
  return inside;
}

/** Is (lon, lat) inside the unit? Fast rejection via the per-polygon caps. */
export function unitContains(u: CountryUnit, lonDeg: number, latDeg: number): boolean {
  const v = unitVector(lonDeg, latDeg);
  for (let k = 0; k < u.polygons.length; k++) {
    const c = u.caps[k];
    if (v.x * c.x + v.y * c.y + v.z * c.z < c.cosR) continue;
    const poly = u.polygons[k];
    if (!ringContains(poly[0], lonDeg, latDeg)) continue;
    let inHole = false;
    for (let h = 1; h < poly.length; h++) {
      if (ringContains(poly[h], lonDeg, latDeg)) {
        inHole = true;
        break;
      }
    }
    if (!inHole) return true;
  }
  return false;
}

/** Same as unitContains, for a unit vector (Earth-fixed, spherical). */
export function unitContainsVec(u: CountryUnit, x: number, y: number, z: number): boolean {
  let near = false;
  for (const c of u.caps) {
    if (x * c.x + y * c.y + z * c.z >= c.cosR) {
      near = true;
      break;
    }
  }
  if (!near) return false;
  return unitContains(u, Math.atan2(y, x) / DEG, Math.asin(Math.max(-1, Math.min(1, z))) / DEG);
}

/**
 * Distance (km, along the surface, approximate) from a point to the unit's
 * border; 0 inside. Only used for small margins, so a local equirectangular
 * projection per edge is accurate enough.
 */
export function distanceToUnitKm(u: CountryUnit, lonDeg: number, latDeg: number, maxKm: number): number {
  if (unitContains(u, lonDeg, latDeg)) return 0;
  const v = unitVector(lonDeg, latDeg);
  const maxRad = maxKm / R_EARTH;
  const cosLat = Math.cos(latDeg * DEG);
  let best = Infinity;
  for (let k = 0; k < u.polygons.length; k++) {
    const c = u.caps[k];
    const ang = Math.acos(Math.max(-1, Math.min(1, v.x * c.x + v.y * c.y + v.z * c.z)));
    if (ang > c.rRad + maxRad) continue;
    for (const ring of u.polygons[k]) {
      for (let a = 0, b = ring.length - 2; a < ring.length; b = a, a += 2) {
        let dxa = ring[b] - lonDeg;
        let dxb = ring[a] - lonDeg;
        if (dxa > 180) dxa -= 360;
        if (dxa < -180) dxa += 360;
        if (dxb > 180) dxb -= 360;
        if (dxb < -180) dxb += 360;
        const ax = dxa * cosLat;
        const ay = ring[b + 1] - latDeg;
        const bx = dxb * cosLat;
        const by = ring[a + 1] - latDeg;
        const ex = bx - ax;
        const ey = by - ay;
        const len2 = ex * ex + ey * ey;
        const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * ex + ay * ey) / len2)) : 0;
        const d = Math.hypot(ax + t * ex, ay + t * ey);
        if (d < best) best = d;
      }
    }
  }
  return best * DEG * R_EARTH;
}
