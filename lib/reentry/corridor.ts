// Re-entry corridor from EU SST predictions.
//
// EU SST is the authority on *when* (window, nominal epoch ± uncertainty) and
// gives time-tagged points on its predicted ground track (entry/exit of every
// global region, FIR and AOI). The Space-Track TLE gives the orbit's shape.
// We shift the TLE in time so its ground track passes through EU SST's points
// (a piecewise-linear time offset, so it can follow the decay), then spread a
// time probability density over the window along that track and across the
// corridor width. No re-entry modelling of our own.

import { DEG, R_EARTH, gmst } from "../astro";
import type { ReentryEvent } from "../eusst";
import { CountryUnit, unitContains } from "../geo/countries";
import { Geodetic, ecefToGeodetic, haversineKm } from "../geo/geodesy";
import type { Propagator } from "../propagator";

export interface TrackRef {
  ms: number;
  lat: number;
  lon: number;
}

export interface Alignment {
  /** Time offset knots: the object is propagated to t + deltaMs. */
  knots: { ms: number; deltaMs: number }[];
  rmsKm: number;
  used: number;
  total: number;
  ok: boolean;
  note: string;
}

export const NO_ALIGNMENT: Alignment = { knots: [], rmsKm: NaN, used: 0, total: 0, ok: false, note: "no EU SST track points" };

export type TimeModel = "peaked" | "uniform";

export interface CorridorSamples {
  ms: Float64Array;
  lat: Float32Array;
  lon: Float32Array;
  w: Float32Array; // probability mass per sample (sums to 1 over the window)
  stepMs: number;
  source: "tle" | "eusst-points";
}

// ---------------------------------------------------------------------------
// Ground track

const scratch = new Float64Array(6);
const geoScratch: Geodetic = { latDeg: 0, lonDeg: 0, altKm: 0 };

/** Sub-satellite point of catalogue object i at `ms`, propagated to ms + shiftMs. */
export function groundAt(prop: Propagator, i: number, ms: number, shiftMs: number, out: Geodetic = geoScratch): Geodetic | null {
  const s = prop.stateAtShifted(i, ms, shiftMs, scratch);
  if (!(s[0] === s[0])) return null;
  const th = gmst(ms);
  const c = Math.cos(th);
  const sn = Math.sin(th);
  return ecefToGeodetic(c * s[0] + sn * s[1], -sn * s[0] + c * s[1], s[2], out);
}

function distKm(prop: Propagator, i: number, ref: TrackRef, shift: number): number {
  const g = groundAt(prop, i, ref.ms, shift);
  return g ? haversineKm(g.latDeg, g.lonDeg, ref.lat, ref.lon) : Infinity;
}

function refine(f: (x: number) => number, lo: number, hi: number, iters = 24): number {
  const gr = (Math.sqrt(5) - 1) / 2;
  let a = lo;
  let b = hi;
  let c = b - gr * (b - a);
  let d = a + gr * (b - a);
  let fc = f(c);
  let fd = f(d);
  for (let k = 0; k < iters; k++) {
    if (fc < fd) {
      b = d;
      d = c;
      fd = fc;
      c = b - gr * (b - a);
      fc = f(c);
    } else {
      a = c;
      c = d;
      fc = fd;
      d = a + gr * (b - a);
      fd = f(d);
    }
  }
  return (a + b) / 2;
}

/**
 * Finds the time offset(s) that put the TLE ground track through EU SST's
 * track points. The first offset is found jointly from the first few points
 * (a single point is ambiguous where ground tracks cross); later ones are
 * followed locally.
 */
export function alignTrack(prop: Propagator, i: number, refsIn: TrackRef[]): Alignment {
  if (!refsIn.length) return NO_ALIGNMENT;
  // At most ~150 points, spread over the window.
  const stride = Math.max(1, Math.ceil(refsIn.length / 150));
  const refs = refsIn.filter((_, k) => k % stride === 0);
  const head = refs.slice(0, Math.min(6, refs.length));
  const joint = (shift: number) => {
    const d = head.map((r) => distKm(prop, i, r, shift)).sort((a, b) => a - b);
    return d[Math.floor((d.length - 1) / 2)] + d[d.length - 1] * 0.25;
  };
  let best = 0;
  let bestVal = Infinity;
  const span = 100 * 60000;
  for (let sh = -span; sh <= span; sh += 15000) {
    const v = joint(sh);
    if (v < bestVal) {
      bestVal = v;
      best = sh;
    }
  }
  if (!Number.isFinite(bestVal)) return { ...NO_ALIGNMENT, total: refs.length, note: "the element set does not propagate over the window" };
  let delta = refine(joint, best - 15000, best + 15000);

  const knots: { ms: number; deltaMs: number }[] = [];
  let sum2 = 0;
  let used = 0;
  for (const r of refs) {
    const f = (sh: number) => distKm(prop, i, r, sh);
    let localBest = delta;
    let localVal = Infinity;
    for (let sh = delta - 120000; sh <= delta + 120000; sh += 4000) {
      const v = f(sh);
      if (v < localVal) {
        localVal = v;
        localBest = sh;
      }
    }
    const sh = refine(f, localBest - 4000, localBest + 4000, 18);
    const d = f(sh);
    if (d < 60) {
      knots.push({ ms: r.ms, deltaMs: sh });
      sum2 += d * d;
      used++;
      delta = sh;
    }
  }
  const rmsKm = used ? Math.sqrt(sum2 / used) : NaN;
  const ok = used >= Math.max(2, refs.length * 0.5) && rmsKm < 30;
  if (!ok) {
    // Fall back to the single joint offset if it is reasonable.
    const d0 = joint(delta);
    if (d0 < 150) {
      return {
        knots: [{ ms: refs[0].ms, deltaMs: delta }],
        rmsKm: d0,
        used: head.length,
        total: refs.length,
        ok: false,
        note: "the TLE does not follow EU SST's track closely; one constant time shift is used",
      };
    }
    return { ...NO_ALIGNMENT, total: refs.length, note: "the TLE ground track does not match EU SST's track (element set too old?)" };
  }
  return { knots, rmsKm, used, total: refs.length, ok: true, note: "" };
}

export function deltaAt(al: Alignment, ms: number): number {
  const k = al.knots;
  if (!k.length) return 0;
  if (ms <= k[0].ms) return k[0].deltaMs;
  if (ms >= k[k.length - 1].ms) return k[k.length - 1].deltaMs;
  let lo = 0;
  let hi = k.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (k[mid].ms <= ms) lo = mid;
    else hi = mid;
  }
  const f = (ms - k[lo].ms) / (k[hi].ms - k[lo].ms);
  return k[lo].deltaMs + f * (k[hi].deltaMs - k[lo].deltaMs);
}

// ---------------------------------------------------------------------------
// Time probability

export function sigmaMs(e: ReentryEvent): number {
  const half = e.uncertaintyMin !== null ? e.uncertaintyMin * 60000 : (e.windowEndMs - e.windowStartMs) / 2;
  return Math.max(60000, half / 2); // window = ±2σ
}

/** Unnormalised re-entry time density. */
export function timeDensity(e: ReentryEvent, model: TimeModel): (ms: number) => number {
  const segs = e.windowSegments.length ? e.windowSegments : [[e.windowStartMs, e.windowEndMs] as [number, number]];
  const inWindow = (ms: number) => segs.some(([a, b]) => ms >= a && ms <= b);
  if (model === "peaked" && e.epochMs !== null) {
    const mu = e.epochMs;
    const sg = sigmaMs(e);
    return (ms) => (inWindow(ms) ? Math.exp(-0.5 * ((ms - mu) / sg) ** 2) : 0);
  }
  return (ms) => (inWindow(ms) ? 1 : 0);
}

/** Probability that the object has not re-entered yet at `ms`. */
export function survival(e: ReentryEvent, model: TimeModel, ms: number): number {
  if (ms <= e.windowStartMs) return 1;
  if (ms >= e.windowEndMs) return 0;
  const f = timeDensity(e, model);
  const n = 200;
  const dt = (e.windowEndMs - e.windowStartMs) / n;
  let total = 0;
  let after = 0;
  for (let k = 0; k < n; k++) {
    const t = e.windowStartMs + (k + 0.5) * dt;
    const v = f(t);
    total += v;
    if (t >= ms) after += v;
  }
  return total > 0 ? after / total : 0;
}

// ---------------------------------------------------------------------------
// Samples along the track

function slerpRefs(refs: TrackRef[]): (ms: number) => { lat: number; lon: number } | null {
  return (ms) => {
    if (!refs.length || ms < refs[0].ms || ms > refs[refs.length - 1].ms) return null;
    let k = 0;
    while (k < refs.length - 2 && refs[k + 1].ms < ms) k++;
    const a = refs[k];
    const b = refs[k + 1] ?? a;
    const f = b.ms > a.ms ? (ms - a.ms) / (b.ms - a.ms) : 0;
    const va = [Math.cos(a.lat * DEG) * Math.cos(a.lon * DEG), Math.cos(a.lat * DEG) * Math.sin(a.lon * DEG), Math.sin(a.lat * DEG)];
    const vb = [Math.cos(b.lat * DEG) * Math.cos(b.lon * DEG), Math.cos(b.lat * DEG) * Math.sin(b.lon * DEG), Math.sin(b.lat * DEG)];
    const dot = Math.max(-1, Math.min(1, va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2]));
    const om = Math.acos(dot);
    let v: number[];
    if (om < 1e-9) v = va;
    else {
      const sa = Math.sin((1 - f) * om) / Math.sin(om);
      const sb = Math.sin(f * om) / Math.sin(om);
      v = [sa * va[0] + sb * vb[0], sa * va[1] + sb * vb[1], sa * va[2] + sb * vb[2]];
    }
    return { lat: Math.asin(Math.max(-1, Math.min(1, v[2]))) / DEG, lon: Math.atan2(v[1], v[0]) / DEG };
  };
}

/**
 * Samples the window: ground points (aligned TLE, or EU SST's points when the
 * object has no element set) with their probability mass.
 */
export function corridorSamples(
  prop: Propagator | null,
  index: number | null,
  e: ReentryEvent,
  al: Alignment,
  refs: TrackRef[],
  model: TimeModel
): CorridorSamples | null {
  const span = e.windowEndMs - e.windowStartMs;
  if (!(span > 0)) return null;
  const stepMs = Math.min(120000, Math.max(10000, span / 4000));
  const n = Math.floor(span / stepMs) + 1;
  const density = timeDensity(e, model);
  const ms = new Float64Array(n);
  const lat = new Float32Array(n);
  const lon = new Float32Array(n);
  const w = new Float32Array(n);
  const useTle = prop !== null && index !== null;
  const interp = useTle ? null : slerpRefs(refs);
  if (!useTle && refs.length < 2) return null;
  const g: Geodetic = { latDeg: 0, lonDeg: 0, altKm: 0 };
  let total = 0;
  let count = 0;
  for (let k = 0; k < n; k++) {
    const t = e.windowStartMs + k * stepMs;
    let la: number;
    let lo: number;
    if (useTle) {
      const p = groundAt(prop!, index!, t, deltaAt(al, t), g);
      if (!p) continue;
      la = p.latDeg;
      lo = p.lonDeg;
    } else {
      const p = interp!(t);
      if (!p) continue;
      la = p.lat;
      lo = p.lon;
    }
    const d = density(t);
    ms[count] = t;
    lat[count] = la;
    lon[count] = lo;
    w[count] = d;
    total += d;
    count++;
  }
  if (!count || !(total > 0)) return null;
  for (let k = 0; k < count; k++) w[k] /= total;
  return {
    ms: ms.subarray(0, count),
    lat: lat.subarray(0, count),
    lon: lon.subarray(0, count),
    w: w.subarray(0, count),
    stepMs,
    source: useTle ? "tle" : "eusst-points",
  };
}

/** Share of the re-entry probability whose ground point falls in each unit. */
export function unitShares(s: CorridorSamples, units: CountryUnit[], fromMs = -Infinity): Map<CountryUnit, number> {
  const out = new Map<CountryUnit, number>();
  let total = 0;
  for (let k = 0; k < s.ms.length; k++) if (s.ms[k] >= fromMs) total += s.w[k];
  if (!(total > 0)) return out;
  for (const u of units) {
    let sum = 0;
    const [w, so, e, n] = u.bbox;
    for (let k = 0; k < s.ms.length; k++) {
      if (s.ms[k] < fromMs) continue;
      const la = s.lat[k];
      const lo = s.lon[k];
      if (la < so - 1 || la > n + 1 || lo < w - 1 || lo > e + 1) continue;
      if (unitContains(u, lo, la)) sum += s.w[k];
    }
    out.set(u, sum / total);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Probability map

export interface Heatmap {
  canvas: HTMLCanvasElement;
  south: number;
  north: number;
}

const RAMP: [number, [number, number, number, number]][] = [
  [0, [255, 245, 140, 0]],
  [0.12, [255, 235, 110, 0.32]],
  [0.35, [255, 185, 50, 0.58]],
  [0.6, [250, 115, 35, 0.76]],
  [0.82, [228, 45, 45, 0.86]],
  [1, [170, 0, 90, 0.93]],
];

export function rampColor(t: number): [number, number, number, number] {
  const x = Math.max(0, Math.min(1, t));
  for (let k = 1; k < RAMP.length; k++) {
    if (x <= RAMP[k][0]) {
      const [t0, c0] = RAMP[k - 1];
      const [t1, c1] = RAMP[k];
      const f = (x - t0) / (t1 - t0);
      return [0, 1, 2, 3].map((j) => c0[j] + f * (c1[j] - c0[j])) as [number, number, number, number];
    }
  }
  return RAMP[RAMP.length - 1][1];
}

/** Colour stops of the ramp, evenly spaced (for canvas gradients). */
export function rampStops(n = 9): string[] {
  return Array.from({ length: n }, (_, k) => {
    const c = rampColor(k / (n - 1));
    return `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${Math.max(c[3], 0.15).toFixed(2)})`;
  });
}

/** CSS gradient of the colour ramp (for legends). */
export function rampCss(): string {
  return `linear-gradient(90deg, ${RAMP.map(([t, c]) => `rgba(${c[0]},${c[1]},${c[2]},${Math.max(c[3], 0.15)}) ${t * 100}%`).join(", ")})`;
}

/**
 * Spreads the samples' probability across the corridor (Gaussian, the corridor
 * width = ±2σ) on an equirectangular grid and colours it.
 */
export function renderHeatmap(s: CorridorSamples, corridorKm: number, fromMs = -Infinity, width = 4096): Heatmap | null {
  const sigmaKm = Math.max(15, corridorKm / 4);
  const degPerPx = 360 / width;
  let maxAbsLat = 0;
  for (let k = 0; k < s.lat.length; k++) maxAbsLat = Math.max(maxAbsLat, Math.abs(s.lat[k]));
  const marginDeg = (3 * sigmaKm) / 111.32 + 1;
  const north = Math.min(90, maxAbsLat + marginDeg);
  const south = -north;
  const height = Math.max(8, Math.round((north - south) / degPerPx));
  const grid = new Float32Array(width * height);
  const spacingKm = sigmaKm * 0.6;
  const sigPxY = sigmaKm / 111.32 / degPerPx;
  let any = false;

  const splat = (la: number, lo: number, mass: number) => {
    const cy = (north - la) / degPerPx;
    const cx = (((lo + 180) % 360) + 360) % 360 / degPerPx;
    const cosl = Math.max(0.05, Math.cos(la * DEG));
    const sigPxX = sigPxY / cosl;
    const ry = Math.ceil(2.5 * sigPxY);
    const rx = Math.min(width >> 1, Math.ceil(2.5 * sigPxX));
    const norm = mass / (2 * Math.PI * sigPxX * sigPxY);
    const y0 = Math.max(0, Math.floor(cy - ry));
    const y1 = Math.min(height - 1, Math.ceil(cy + ry));
    for (let y = y0; y <= y1; y++) {
      const dy = (y + 0.5 - cy) / sigPxY;
      const fy = Math.exp(-0.5 * dy * dy);
      if (fy < 1e-4) continue;
      const row = y * width;
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
        const dx = (x + 0.5 - cx) / sigPxX;
        const v = fy * Math.exp(-0.5 * dx * dx);
        if (v < 1e-4) continue;
        const xx = ((x % width) + width) % width;
        grid[row + xx] += norm * v;
      }
    }
    any = true;
  };

  for (let k = 0; k < s.ms.length; k++) {
    if (s.ms[k] < fromMs || !(s.w[k] > 0)) continue;
    // Subdivide towards the next sample so the corridor has no gaps.
    const la = s.lat[k];
    const lo = s.lon[k];
    const next = k + 1 < s.ms.length && s.ms[k + 1] - s.ms[k] <= s.stepMs * 1.5 ? k + 1 : -1;
    if (next < 0) {
      splat(la, lo, s.w[k]);
      continue;
    }
    let dLon = s.lon[next] - lo;
    if (dLon > 180) dLon -= 360;
    if (dLon < -180) dLon += 360;
    const dLat = s.lat[next] - la;
    const distKm = Math.hypot(dLat, dLon * Math.cos(la * DEG)) * 111.32;
    const sub = Math.max(1, Math.min(200, Math.ceil(distKm / spacingKm)));
    for (let j = 0; j < sub; j++) {
      const f = j / sub;
      splat(la + f * dLat, lo + f * dLon, s.w[k] / sub);
    }
  }
  if (!any) return null;

  // Mass per pixel -> density per area (pixels shrink with cos(latitude)).
  let max = 0;
  for (let y = 0; y < height; y++) {
    const la = north - (y + 0.5) * degPerPx;
    const inv = 1 / Math.max(0.05, Math.cos(la * DEG));
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const v = grid[row + x] * inv;
      grid[row + x] = v;
      if (v > max) max = v;
    }
  }
  if (!(max > 0)) return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(width, height);
  const d = img.data;
  for (let p = 0; p < grid.length; p++) {
    const v = grid[p] / max;
    if (v < 0.002) continue;
    const [r, g, b, a] = rampColor(Math.pow(v, 0.45));
    const o = p * 4;
    d[o] = r;
    d[o + 1] = g;
    d[o + 2] = b;
    d[o + 3] = Math.round(a * 255);
  }
  ctx.putImageData(img, 0, 0);
  return { canvas, south, north };
}

/** Kilometres per degree of latitude (for UI text). */
export const KM_PER_DEG = (R_EARTH * Math.PI) / 180;
