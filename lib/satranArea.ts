// SATRAN sites that are whole countries (or a country's main territory): the borders
// of lib/geo/countries.ts, simplified, as unit vectors (Earth-fixed, spherical, like
// the rest of the SATRAN geometry). A satellite can observe the area when the area
// meets the region the satellite can observe: a disc around the point beneath it
// (optical, SIGINT, early warning) or a ring (radar). The area meets a disc of
// angular radius λ when its nearest point is within λ, and a ring λin..λout when also
// its farthest point is beyond λin (the area is connected, its distances an interval).
// Pure code: the worker imports it.

const DEG = Math.PI / 180;
const E2 = (1 / 298.257223563) * (2 - 1 / 298.257223563); // WGS-84 first eccentricity squared

export interface AreaPart {
  /** Outer ring: unit vectors, x y z per vertex. Holes are left out (they change little). */
  v: Float64Array;
  /** Per vertex i: the unit normal of the edge's great circle from the previous vertex to i (0 0 0 if degenerate). */
  nrm: Float64Array;
  /** The same ring in degrees, longitudes unwrapped around `lon0` (point-in-polygon test). */
  lonlat: Float64Array;
  lon0: number;
  /** Bounding cap: centre (unit vector) and angular radius (rad). */
  cx: number;
  cy: number;
  cz: number;
  rRad: number;
}

export interface AreaShape {
  parts: AreaPart[];
  /** Cap around all the parts. */
  cx: number;
  cy: number;
  cz: number;
  rRad: number;
  vertices: number;
}

/** Unit vector of the geodetic point (the direction of its Earth-fixed position, as for point sites). */
export function geodeticUnit(latDeg: number, lonDeg: number, out: Float64Array, o = 0) {
  const lat = latDeg * DEG;
  const lon = lonDeg * DEG;
  const s = Math.sin(lat);
  const n = 1 / Math.sqrt(1 - E2 * s * s);
  const x = n * Math.cos(lat) * Math.cos(lon);
  const y = n * Math.cos(lat) * Math.sin(lon);
  const z = n * (1 - E2) * s;
  const r = Math.hypot(x, y, z);
  out[o] = x / r;
  out[o + 1] = y / r;
  out[o + 2] = z / r;
}

/** Geodetic latitude (deg) of a unit vector's direction. */
export const geodeticLatDeg = (z: number) => Math.atan(Math.tan(Math.asin(Math.max(-1, Math.min(1, z)))) / (1 - E2)) / DEG;

/** Douglas–Peucker on a closed lon/lat ring (planar, longitudes scaled by cos(lat)). */
function simplifyRing(ring: Float64Array, tolDeg: number): Float64Array {
  const n = ring.length / 2;
  if (n <= 8) return ring;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  // Split the closed ring at the vertex farthest from the first.
  let far = 0;
  let farD = -1;
  for (let k = 1; k < n; k++) {
    const d = Math.hypot(ring[2 * k] - ring[0], ring[2 * k + 1] - ring[1]);
    if (d > farD) {
      farD = d;
      far = k;
    }
  }
  keep[far] = 1;
  const cosLat = Math.cos((ring[1] * DEG + ring[2 * far + 1] * DEG) / 2);
  const stack: [number, number][] = [
    [0, far],
    [far, n],
  ];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const bi = b % n;
    const ax = ring[2 * a] * cosLat;
    const ay = ring[2 * a + 1];
    const ex = ring[2 * bi] * cosLat - ax;
    const ey = ring[2 * bi + 1] - ay;
    const len = Math.hypot(ex, ey) || 1e-12;
    let best = -1;
    let bestD = tolDeg;
    for (let k = a + 1; k < b; k++) {
      const d = Math.abs((ring[2 * k] * cosLat - ax) * ey - (ring[2 * k + 1] - ay) * ex) / len;
      if (d > bestD) {
        bestD = d;
        best = k;
      }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([a, best], [best, b]);
    }
  }
  let m = 0;
  for (let k = 0; k < n; k++) m += keep[k];
  if (m < 3) {
    // A small island at a coarse tolerance: keep a triangle (the vertex farthest from the chord).
    const ax = ring[0] * cosLat;
    const ay = ring[1];
    const ex = ring[2 * far] * cosLat - ax;
    const ey = ring[2 * far + 1] - ay;
    let best = far === 1 ? 2 : 1;
    let bestD = -1;
    for (let k = 1; k < n; k++) {
      if (k === far) continue;
      const d = Math.abs((ring[2 * k] * cosLat - ax) * ey - (ring[2 * k + 1] - ay) * ex);
      if (d > bestD) {
        bestD = d;
        best = k;
      }
    }
    keep[best] = 1;
    m = 3;
  }
  const out = new Float64Array(2 * m);
  let j = 0;
  for (let k = 0; k < n; k++) {
    if (!keep[k]) continue;
    out[j++] = ring[2 * k];
    out[j++] = ring[2 * k + 1];
  }
  return out;
}

function cap(vs: Float64Array[]): { cx: number; cy: number; cz: number; rRad: number } {
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const v of vs) {
    for (let k = 0; k < v.length; k += 3) {
      cx += v[k];
      cy += v[k + 1];
      cz += v[k + 2];
    }
  }
  const len = Math.hypot(cx, cy, cz) || 1;
  cx /= len;
  cy /= len;
  cz /= len;
  let minCos = 1;
  for (const v of vs) for (let k = 0; k < v.length; k += 3) minCos = Math.min(minCos, v[k] * cx + v[k + 1] * cy + v[k + 2] * cz);
  return { cx, cy, cz, rRad: Math.acos(Math.max(-1, Math.min(1, minCos))) };
}

/**
 * The shape of an area from its polygons (lib/geo/countries.ts: [lon, lat, …] rings, the
 * first of each polygon the outer one). `mainOnly`: only the largest polygon. The rings are
 * simplified until there are at most `maxVertices` (the scan tests them often).
 */
function bboxArea(ring: Float64Array) {
  let w = 180;
  let e = -180;
  let s = 90;
  let n = -90;
  for (let k = 0; k < ring.length; k += 2) {
    w = Math.min(w, ring[k]);
    e = Math.max(e, ring[k]);
    s = Math.min(s, ring[k + 1]);
    n = Math.max(n, ring[k + 1]);
  }
  return (e - w) * (n - s) * Math.cos(((s + n) / 2) * DEG);
}

/** The outer rings of an area's polygons; `mainOnly`: only the largest (by bounding box, as lib/geo/countries.ts). */
export function areaRings(polygons: Float64Array[][], mainOnly: boolean): Float64Array[] {
  const rings = polygons.map((p) => p[0]).filter((r) => r && r.length >= 6);
  if (!mainOnly || rings.length < 2) return rings;
  let best = rings[0];
  for (const r of rings) if (bboxArea(r) > bboxArea(best)) best = r;
  return [best];
}

export function areaShape(polygons: Float64Array[][], mainOnly: boolean, maxVertices = 2500): AreaShape {
  const rings = areaRings(polygons, mainOnly);
  // Coarser until small enough. Every part is kept (a far island is part of the area);
  // the smallest keep their few vertices.
  let tol = 0.01;
  let simple = rings;
  for (let pass = 0; pass < 14; pass++) {
    simple = rings.map((r) => simplifyRing(r, tol));
    if (simple.reduce((s, r) => s + r.length / 2, 0) <= maxVertices) break;
    tol *= 1.6;
  }
  const parts: AreaPart[] = simple.map((ring) => {
    const n = ring.length / 2;
    const v = new Float64Array(3 * n);
    for (let k = 0; k < n; k++) geodeticUnit(ring[2 * k + 1], ring[2 * k], v, 3 * k);
    const nrm = new Float64Array(3 * n);
    for (let i = 0, j = 3 * n - 3; i < 3 * n; j = i, i += 3) {
      const nx = v[j + 1] * v[i + 2] - v[j + 2] * v[i + 1];
      const ny = v[j + 2] * v[i] - v[j] * v[i + 2];
      const nz = v[j] * v[i + 1] - v[j + 1] * v[i];
      const l = Math.hypot(nx, ny, nz);
      if (l < 1e-15) continue;
      nrm[i] = nx / l;
      nrm[i + 1] = ny / l;
      nrm[i + 2] = nz / l;
    }
    const c = cap([v]);
    const lon0 = Math.atan2(c.cy, c.cx) / DEG;
    const lonlat = new Float64Array(2 * n);
    for (let k = 0; k < n; k++) {
      let lon = ring[2 * k];
      while (lon - lon0 > 180) lon -= 360;
      while (lon - lon0 < -180) lon += 360;
      lonlat[2 * k] = lon;
      lonlat[2 * k + 1] = ring[2 * k + 1];
    }
    return { v, nrm, lonlat, lon0, ...c };
  });
  const all = cap(parts.map((p) => p.v));
  return { parts, ...all, vertices: parts.reduce((s, p) => s + p.v.length / 3, 0) };
}

function inside(p: AreaPart, lon: number, lat: number): boolean {
  while (lon - p.lon0 > 180) lon -= 360;
  while (lon - p.lon0 < -180) lon += 360;
  const r = p.lonlat;
  const n = r.length;
  let inn = false;
  for (let a = 0, b = n - 2; a < n; b = a, a += 2) {
    const ya = r[a + 1];
    const yb = r[b + 1];
    if (ya > lat !== yb > lat) {
      const x = r[a] + ((lat - ya) / (yb - ya)) * (r[b] - r[a]);
      if (lon < x) inn = !inn;
    }
  }
  return inn;
}

const acos = (c: number) => Math.acos(Math.max(-1, Math.min(1, c)));

/**
 * Angular distances (rad) from the unit vector (x, y, z) to the nearest and the farthest
 * point of the area: out[0], out[1]. Parts whose cap is farther than `beyondRad` from the
 * point are skipped for the nearest distance (their lower bound is used).
 *
 * The farthest is computed only when `farStop` is a number and the nearest is within
 * `beyondRad` (else NaN), and only until it reaches farStop + (beyondRad − nearest): for a
 * radar ring (farStop: the inner radius) the term farthest − farStop then exceeds
 * beyondRad − nearest, so it cannot be the smaller of the two margins.
 */
export function areaDistances(a: AreaShape, x: number, y: number, z: number, beyondRad: number, farStop: number, out: Float64Array) {
  // Far from the whole area (most of the time): its cap's lower bound.
  const lowerAll = acos(x * a.cx + y * a.cy + z * a.cz) - a.rRad;
  if (lowerAll > beyondRad) {
    out[0] = lowerAll;
    out[1] = NaN;
    return;
  }
  let dmin = Infinity;
  let lon = NaN;
  let lat = NaN;
  for (const p of a.parts) {
    const toCap = acos(x * p.cx + y * p.cy + z * p.cz);
    const lower = Math.max(0, toCap - p.rRad);
    if (lower >= dmin) continue;
    if (lower > beyondRad) {
      dmin = Math.min(dmin, lower);
      continue;
    }
    if (toCap <= p.rRad) {
      if (lon !== lon) {
        lon = Math.atan2(y, x) / DEG;
        lat = geodeticLatDeg(z);
      }
      if (inside(p, lon, lat)) {
        dmin = 0;
        continue;
      }
    }
    // Nearest point of the ring: a vertex, or inside an edge (great-circle arc).
    const v = p.v;
    const nr = p.nrm;
    const n = v.length;
    let bestCos = -1;
    let bestSin = Infinity;
    for (let i = 0, j = n - 3; i < n; j = i, i += 3) {
      const bx = v[i];
      const by = v[i + 1];
      const bz = v[i + 2];
      const c = x * bx + y * by + z * bz;
      if (c > bestCos) bestCos = c;
      const nx = nr[i];
      const ny = nr[i + 1];
      const nz = nr[i + 2];
      const pn = x * nx + y * ny + z * nz;
      // Only an edge whose great circle passes closer than the best so far can hold the nearest point.
      if (Math.abs(pn) >= bestSin || (nx === 0 && ny === 0 && nz === 0)) continue;
      const ax = v[j];
      const ay = v[j + 1];
      const az = v[j + 2];
      // The foot of the point on the circle lies between a and b?
      const fx = x - pn * nx;
      const fy = y - pn * ny;
      const fz = z - pn * nz;
      const s1 = (ay * fz - az * fy) * nx + (az * fx - ax * fz) * ny + (ax * fy - ay * fx) * nz;
      const s2 = (fy * bz - fz * by) * nx + (fz * bx - fx * bz) * ny + (fx * by - fy * bx) * nz;
      if (s1 > 0 && s2 > 0 && fx * ax + fy * ay + fz * az > 0) {
        const s = Math.abs(pn);
        if (s < bestSin) bestSin = s;
      }
    }
    const d = Math.min(acos(bestCos), bestSin <= 1 ? Math.asin(bestSin) : Infinity);
    if (d < dmin) dmin = d;
  }
  out[0] = dmin;
  // The farthest point matters only when the nearest is in reach.
  if (farStop !== farStop || dmin > beyondRad) {
    out[1] = NaN;
    return;
  }
  const stopCos = Math.cos(Math.min(Math.PI, farStop + beyondRad - dmin));
  let maxCos = 1;
  for (const p of a.parts) {
    // A part whose farthest possible point is nearer than the farthest so far cannot change it.
    if (Math.cos(Math.min(Math.PI, acos(x * p.cx + y * p.cy + z * p.cz) + p.rRad)) >= maxCos) continue;
    const v = p.v;
    for (let i = 0; i < v.length; i += 3) {
      const c = x * v[i] + y * v[i + 1] + z * v[i + 2];
      if (c < maxCos) {
        maxCos = c;
        if (c <= stopCos) {
          out[1] = acos(maxCos);
          return;
        }
      }
    }
  }
  out[1] = acos(maxCos);
}
