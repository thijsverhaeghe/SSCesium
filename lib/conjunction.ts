// Relative motion between a primary object and secondaries, in the primary's
// RIC frame (radial, in-track, cross-track; EU SST calls it RTN), and the
// times of closest approach (TCA) in a time window. Positions come from SGP4
// with the Space-Track element sets (CPU, double precision): good enough to
// show the geometry of an encounter, not for collision-avoidance decisions
// (element-set errors are of the order of a kilometre and grow with age).

import type { Propagator } from "./propagator";

export type Vec = [number, number, number];

/** Relative position of the secondary, km, in the primary's RIC frame. */
export interface RelSample {
  t: number;
  r: number;
  i: number;
  c: number;
  d: number; // range
}

export interface Approach {
  tMs: number;
  rangeKm: number;
  ric: Vec; // km
  relSpeedKms: number;
  relVelRic: Vec; // km/s, inertial relative velocity in RIC components
}

export interface PairAnalysis {
  primary: number;
  secondary: number;
  startMs: number;
  endMs: number;
  /** Time-ordered samples (uniform plus dense ones around the closest approaches). */
  samples: RelSample[];
  /** Local minima of the range, in time order. */
  approaches: Approach[];
  closest: Approach | null;
  /** Dense samples were added for |t − tca| ≤ halfWidth around these approaches. */
  zooms: { tMs: number; halfWidthMs: number }[];
  /** Share of samples where one of the two could not be propagated. */
  invalidShare: number;
}

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Unit vectors R, I, C of the RIC frame of a state [x, y, z, vx, vy, vz] (any inertial or rotating frame). */
export function ricBasis(s: ArrayLike<number>): { R: Vec; I: Vec; C: Vec } | null {
  const rn = Math.hypot(s[0], s[1], s[2]);
  if (!(rn > 0)) return null;
  const R: Vec = [s[0] / rn, s[1] / rn, s[2] / rn];
  const h: Vec = [s[1] * s[5] - s[2] * s[4], s[2] * s[3] - s[0] * s[5], s[0] * s[4] - s[1] * s[3]];
  const hn = Math.hypot(h[0], h[1], h[2]);
  if (!(hn > 0)) return null;
  const C: Vec = [h[0] / hn, h[1] / hn, h[2] / hn];
  const I: Vec = [C[1] * R[2] - C[2] * R[1], C[2] * R[0] - C[0] * R[2], C[0] * R[1] - C[1] * R[0]];
  return { R, I, C };
}

/** Stateful helper: states of the pair at a time, in TEME (km, km/s). */
class Pair {
  private readonly a = new Float64Array(6);
  private readonly b = new Float64Array(6);
  constructor(
    private readonly prop: Propagator,
    readonly p: number,
    readonly s: number
  ) {}

  /** Range at t (km), NaN when either object cannot be propagated. */
  range(t: number): number {
    const a = this.prop.stateAt(this.p, t);
    const b = this.prop.stateAt(this.s, t);
    if (a[0] !== a[0] || b[0] !== b[0]) return NaN;
    return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  }

  /** Relative state at t in RIC, or null. */
  rel(t: number): { pos: Vec; vel: Vec; d: number } | null {
    this.a.set(this.prop.stateAt(this.p, t));
    this.b.set(this.prop.stateAt(this.s, t));
    const a = this.a;
    const b = this.b;
    if (a[0] !== a[0] || b[0] !== b[0]) return null;
    const basis = ricBasis(a);
    if (!basis) return null;
    const dp: Vec = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const dv: Vec = [b[3] - a[3], b[4] - a[4], b[5] - a[5]];
    return {
      pos: [dot(dp, basis.R), dot(dp, basis.I), dot(dp, basis.C)],
      vel: [dot(dv, basis.R), dot(dv, basis.I), dot(dv, basis.C)],
      d: Math.hypot(dp[0], dp[1], dp[2]),
    };
  }
}

const GOLDEN = (Math.sqrt(5) - 1) / 2;

/** Minimum of the range in [a, b] (golden-section search to 1 ms). */
function refine(pair: Pair, a: number, b: number): number {
  let x1 = b - GOLDEN * (b - a);
  let x2 = a + GOLDEN * (b - a);
  let f1 = pair.range(x1);
  let f2 = pair.range(x2);
  for (let k = 0; k < 60 && b - a > 1; k++) {
    if (f1 < f2 || f2 !== f2) {
      b = x2;
      x2 = x1;
      f2 = f1;
      x1 = b - GOLDEN * (b - a);
      f1 = pair.range(x1);
    } else {
      a = x1;
      x1 = x2;
      f1 = f2;
      x2 = a + GOLDEN * (b - a);
      f2 = pair.range(x2);
    }
  }
  return (a + b) / 2;
}

function approachAt(pair: Pair, t: number): Approach | null {
  const rel = pair.rel(t);
  if (!rel) return null;
  return { tMs: t, rangeKm: rel.d, ric: rel.pos, relSpeedKms: Math.hypot(...rel.vel), relVelRic: rel.vel };
}

const MAX_APPROACHES = 400;
const ZOOMED = 6; // closest approaches that get dense samples
const ZOOM_SAMPLES = 241;

/**
 * Samples the relative motion of `secondary` around `primary` between
 * `startMs` and `endMs` and finds every local minimum of the range.
 */
export function analysePair(prop: Propagator, primary: number, secondary: number, startMs: number, endMs: number): PairAnalysis {
  const pair = new Pair(prop, primary, secondary);
  const span = Math.max(1000, endMs - startMs);
  const n = Math.max(600, Math.min(2400, Math.round(span / 20e3)));
  const step = span / (n - 1);
  const uniform: (RelSample | null)[] = [];
  let invalid = 0;
  for (let k = 0; k < n; k++) {
    const t = startMs + k * step;
    const rel = pair.rel(t);
    if (!rel) {
      invalid++;
      uniform.push(null);
      continue;
    }
    uniform.push({ t, r: rel.pos[0], i: rel.pos[1], c: rel.pos[2], d: rel.d });
  }

  // Local minima of the sampled range, refined between the neighbouring samples.
  const approaches: Approach[] = [];
  for (let k = 1; k < n - 1 && approaches.length < MAX_APPROACHES; k++) {
    const a = uniform[k - 1];
    const m = uniform[k];
    const b = uniform[k + 1];
    if (!a || !m || !b) continue;
    if (m.d < a.d && m.d <= b.d) {
      const t = refine(pair, a.t, b.t);
      const ap = approachAt(pair, t);
      if (ap) approaches.push(ap);
    }
  }
  let closest: Approach | null = null;
  for (const ap of approaches) if (!closest || ap.rangeKm < closest.rangeKm) closest = ap;

  // Dense samples around the closest few: a fast encounter is a near-straight line
  // that the uniform samples would cut short.
  const zooms: PairAnalysis["zooms"] = [];
  const extra: RelSample[] = [];
  const byRange = approaches.slice().sort((x, y) => x.rangeKm - y.rangeKm).slice(0, ZOOMED);
  for (const ap of byRange) {
    const v = Math.max(1e-4, ap.relSpeedKms);
    const half = Math.max(20e3, Math.min(900e3, ((12 * Math.max(ap.rangeKm, 1)) / v) * 1000));
    zooms.push({ tMs: ap.tMs, halfWidthMs: half });
    for (let k = 0; k < ZOOM_SAMPLES; k++) {
      const t = ap.tMs - half + (2 * half * k) / (ZOOM_SAMPLES - 1);
      if (t < startMs || t > endMs) continue;
      const rel = pair.rel(t);
      if (rel) extra.push({ t, r: rel.pos[0], i: rel.pos[1], c: rel.pos[2], d: rel.d });
    }
    extra.push({ t: ap.tMs, r: ap.ric[0], i: ap.ric[1], c: ap.ric[2], d: ap.rangeKm });
  }
  const samples = (uniform.filter((s): s is RelSample => !!s) as RelSample[]).concat(extra).sort((a, b) => a.t - b.t);

  return {
    primary,
    secondary,
    startMs,
    endMs,
    samples,
    approaches,
    closest,
    zooms,
    invalidShare: invalid / n,
  };
}

/** Index of the last sample at or before t (binary search), -1 if none. */
export function sampleIndexAt(samples: RelSample[], t: number): number {
  let lo = 0;
  let hi = samples.length - 1;
  if (hi < 0 || t < samples[0].t) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (samples[mid].t <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Relative position at t, interpolated between samples (for the plot cursor). */
export function interpolate(samples: RelSample[], t: number): RelSample | null {
  const k = sampleIndexAt(samples, t);
  if (k < 0) return null;
  const a = samples[k];
  const b = samples[k + 1];
  if (!b) return t - a.t < 1 ? a : null;
  const f = (t - a.t) / Math.max(1e-9, b.t - a.t);
  return { t, r: a.r + (b.r - a.r) * f, i: a.i + (b.i - a.i) * f, c: a.c + (b.c - a.c) * f, d: a.d + (b.d - a.d) * f };
}
