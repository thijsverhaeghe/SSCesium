// Batched orbit renderer: the orbits of the whole catalogue in one draw call.
//
// Geometry. Every object gets SAMPLES_3D (globe) or SAMPLES_2D (map) positions over 1 + extraRev revolutions around the
// build time t0 (a revolution is the period, at most 2 days): the half revolution on either
// side of t0 that is on show, plus extraRev ahead in the direction the clock runs (split when
// it is paused), so that the geometry lasts while the clock moves (LIVE_EXTRA_REV; with the
// clock stopped a small margin, FROZEN_EXTRA_REV, so that nothing is sampled in vain). They are spaced evenly in
// eccentric anomaly so that eccentric orbits keep their shape near perigee. The vertex
// buffer is sample-major: vertex k * n + i is sample k of object i, so one propagation
// pass (every object at its k-th sample time) is one contiguous upload. A vertex is
// (x, y, z, t): on the globe the TEME position in metres (turned with the Earth by the
// model matrix); on the map the 2D map position of the ground point at the sample's own
// time. t is seconds from the build reference. Each object is a line strip, ended by a
// primitive-restart index. On the map, a straight segment between two samples can stray
// far from the ground track where it bends (near the poles longitude changes fast), so
// such segments get extra vertices, interpolated along the orbit's great circle (exact
// path: the orbit plane hardly moves between samples) and turned with the Earth at their
// own time; and a strip is broken where it crosses the antimeridian, with a vertex on each
// map edge. The map needs no height, so there a vertex's first component holds its object
// instead, and the extra vertices are packed after the samples.
//
// Drawing. The vertex shader finds the object (globe: gl_VertexID % n) and reads
// its colour and its half revolution from two small textures; the index buffer lists only
// the strips of the objects whose colour is not transparent (setColors rewrites it from a
// copy of the full list kept in memory), so hidden orbits cost the GPU nothing; the
// fragment shader keeps |t - now| <= half a revolution, i.e. one revolution centred on
// now, so the orbits follow the clock without new geometry until the window runs out.
//
// No depth test: Cesium's logarithmic depth would make every line fragment write its
// depth, which costs the GPU enough to delay the GPU propagation several frames (measured:
// 55 ms instead of 4 per epoch). On the globe the fragment shader hides what the Earth
// covers instead, with an exact line-of-sight test against the ellipsoid.
//
// Cesium's renderer classes (buffers, shaders, draw commands) are exported but not
// documented or typed; the few used here are declared below. Needs WebGL 2.

import * as Cesium from "cesium";
import type { SpaceObject } from "./catalog";

interface GlContext {
  webgl2: boolean;
}
interface GlBuffer {
  copyFromArrayView(view: ArrayBufferView, offsetInBytes?: number): void;
  copyFromBuffer(readBuffer: GlBuffer, readOffset: number, writeOffset: number, sizeInBytes: number): void;
  destroy(): void;
}
interface GlVertexArray {
  destroy(): void;
}
interface GlTexture {
  copyFrom(o: { source: { width: number; height: number; arrayBufferView: ArrayBufferView } }): void;
  destroy(): void;
}
interface GlDrawCommand {
  modelMatrix: Cesium.Matrix4;
  renderState: unknown;
  vertexArray: GlVertexArray;
  count: number;
  boundingVolume: Cesium.BoundingSphere;
}
interface FrameStateLike {
  passes: { render: boolean };
  commandList: unknown[];
}
interface Renderer {
  Buffer: {
    createVertexBuffer(o: { context: GlContext; sizeInBytes: number; usage: unknown }): GlBuffer;
    createIndexBuffer(o: { context: GlContext; typedArray: Uint32Array; usage: unknown; indexDatatype: unknown }): GlBuffer;
  };
  BufferUsage: { STATIC_DRAW: unknown };
  IndexDatatype: { UNSIGNED_INT: unknown };
  VertexArray: new (o: {
    context: GlContext;
    attributes: { index: number; vertexBuffer: GlBuffer; componentsPerAttribute: number; componentDatatype: unknown }[];
    indexBuffer: GlBuffer;
  }) => GlVertexArray;
  ShaderProgram: {
    fromCache(o: { context: GlContext; vertexShaderSource: unknown; fragmentShaderSource: unknown; attributeLocations: Record<string, number> }): unknown;
  };
  ShaderSource: new (o: { sources: string[]; defines?: string[] }) => unknown;
  RenderState: { fromCache(o: object): unknown };
  DrawCommand: new (o: object) => GlDrawCommand;
  Pass: { OPAQUE: number };
  Texture: new (o: {
    context: GlContext;
    width: number;
    height: number;
    pixelFormat: unknown;
    pixelDatatype: unknown;
    flipY: boolean;
    sampler: unknown;
    source: { width: number; height: number; arrayBufferView: ArrayBufferView };
  }) => GlTexture;
  Sampler: { NEAREST: unknown };
  PixelDatatype: { UNSIGNED_BYTE: unknown };
}
const R = Cesium as unknown as Renderer;

const SAMPLES_3D = 90; // per object: 64 a revolution (chord sag: ~8 km in LEO, ~50 km in GEO)
const SAMPLES_2D = 64; // fewer on the map: its ground tracks are subdivided where they bend
/** Revolutions sampled beyond the one on show: while the clock runs, and while it is stopped. */
export const LIVE_EXTRA_REV = 0.4;
export const FROZEN_EXTRA_REV = 0.02;
const MAX_EXTRA = 200; // map: most extra vertices per object (bends, map edges)
const BEND_TOL_M = 8000; // map: a segment whose ground track strays further from it (map metres) is subdivided
const MAX_PIECES = 16;
const TEX_WIDTH = 2048; // WebGL 2 guarantees textures of at least 2048 x 2048
const MAX_SPAN_MS = 2 * 86400e3;
const MIN_SPAN_MS = 80 * 60e3;
const OMEGA_EARTH = 7.2921158553e-8; // rad per ms (sidereal rate: GMST advances linearly)
const RESTART = 0xffffffff;

const VS = `
in vec4 a_posTime;
uniform highp sampler2D u_colors;
uniform highp sampler2D u_params;
uniform float u_now;
uniform float u_n;
uniform float u_flat;
out vec4 v_color;
out float v_dt;
out vec3 v_wc;
void main() {
  int n = int(u_n);
  bool onMap = u_flat > 0.5;
  int obj = onMap ? int(a_posTime.x + 0.5) : gl_VertexID % n;
  vec3 pos = onMap ? vec3(0.0, a_posTime.yz) : a_posTime.xyz;
  ivec2 texel = ivec2(obj % ${TEX_WIDTH}, obj / ${TEX_WIDTH});
  vec4 color = texelFetch(u_colors, texel, 0);
  vec4 p = texelFetch(u_params, texel, 0);
  float halfRev = floor(p.r * 255.0 + 0.5) * 65536.0 + floor(p.g * 255.0 + 0.5) * 256.0 + floor(p.b * 255.0 + 0.5);
  v_color = color;
  v_dt = halfRev > 0.0 ? (a_posTime.w - u_now) / halfRev : 2.0;
  v_wc = (czm_model * vec4(pos, 1.0)).xyz;
  gl_Position = color.a > 0.0 ? czm_modelViewProjection * vec4(pos, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
}`;

const FS = `
in vec4 v_color;
in float v_dt;
in vec3 v_wc;
uniform float u_occlude;
uniform vec3 u_invRadii;
void main() {
  if (abs(v_dt) > 1.0) discard;
  if (u_occlude > 0.5) {
    // Hidden when the line of sight from the camera meets the Earth first. Scaled by the
    // radii, the ellipsoid is the unit sphere: e + s * d, s in [0, 1], camera to point.
    vec3 e = czm_viewerPositionWC * u_invRadii;
    vec3 d = v_wc * u_invRadii - e;
    float b = dot(e, d);
    float c = dot(e, e) - 1.0;
    float a = dot(d, d);
    float disc = b * b - a * c;
    if (b < 0.0 && disc > 0.0 && (-b - sqrt(disc)) < a) discard;
  }
  out_FragColor = v_color;
}`;

/** Solves Kepler's equation M = E - e sin E (any M, e < 1). */
function eccentricAnomaly(M: number, e: number): number {
  const turns = Math.floor(M / (2 * Math.PI));
  const m = M - turns * 2 * Math.PI;
  let E = e > 0.8 ? Math.PI : m;
  for (let k = 0; k < 12; k++) {
    const d = (E - e * Math.sin(E) - m) / (1 - e * Math.cos(E));
    E -= d;
    if (Math.abs(d) < 1e-10) break;
  }
  return E + turns * 2 * Math.PI;
}

/** Mean anomaly at the TLE epoch (radians), from line 2. */
function tleMeanAnomaly(o: SpaceObject): number {
  const v = parseFloat(o.line2.slice(43, 51));
  return Number.isFinite(v) ? (v * Math.PI) / 180 : 0;
}

/** Times (ms) for which a geometry built at t0 is complete, and fresh (no new build needed yet). */
export interface OrbitWindow {
  validFrom: number; // the samples cover one revolution centred on now for now in [validFrom, validUntil]
  validUntil: number;
  freshFrom: number;
  freshUntil: number;
}

interface Geometry extends OrbitWindow {
  n: number;
  flat: boolean;
  t0: number; // build time (ms)
  ref: number; // time origin of the vertex times (ms)
  va: GlVertexArray;
  ibuf: GlBuffer;
  count: number; // indices drawn (the strips on show)
  allIndices: Uint32Array; // every strip, in object order (the index buffer when all are on show)
  stripStart: Uint32Array; // n + 1: where each object's strip starts in allIndices
  shownMask: Uint8Array | null; // objects whose strips are in the index buffer (null: all)
  params: GlTexture;
  radius: number; // bounding sphere radius (m)
  drawn: number; // objects with an orbit
}

/** One geometry build, run by the engine's propagation loop: `passes` calls of times() → propagate → ingest(). */
export class OrbitBuild {
  readonly passes: number; // samples per object, one propagation pass each
  next = 0;
  cancelled = false;
  readonly n: number;
  readonly t0: number;
  readonly flat: boolean;
  private readonly layer: OrbitLayer;
  private readonly ref: number;
  private readonly start: Float64Array; // per object: time of the first sample (ms), NaN = no orbit
  private readonly E0: Float64Array;
  private readonly dE: Float64Array;
  private readonly M0: Float64Array;
  private readonly ecc: Float64Array;
  private readonly rate: Float64Array; // mean motion, rad/ms
  private readonly halfRevS: Float64Array;
  private readonly timeBuf: Float64Array;
  private readonly pass: Float32Array;
  private readonly valid: Uint16Array; // samples so far, contiguous from the first
  private readonly prev: Float32Array; // map: previous (east, north, t) of each object
  private readonly prevTeme: Float32Array; // map: previous TEME position (km) of each object
  private extraBuf = new Float32Array(0); // map: extra vertices, packed (object, east, north, t)
  private extraCount = 0;
  private readonly extraUsed: Uint16Array;
  /** Map: (object, k, vertex) for each extra vertex or restart (vertex -1) before sample k, in order. */
  private events = new Int32Array(0);
  private eventCount = 0;
  private vbuf: GlBuffer;
  private mapE = 0; // toMap() output
  private mapN = 0;
  private readonly theta0: number;
  private readonly a: number; // map scale: equatorial radius (m)
  private readonly b: number;
  private readonly e2: number;
  private readonly ep2: number;
  private radius = 0;
  private minSpan = MAX_SPAN_MS;
  private done = false;
  private readonly ahead: number; // share of extraRev after t0: 1 forward, 0 backward, 0.5 paused
  private readonly extraRev: number;

  /** `ahead`: 1 when the clock runs forward, 0 backward, 0.5 paused; `extraRev`: revolutions sampled beyond the one on show. */
  constructor(layer: OrbitLayer, context: GlContext, objects: SpaceObject[], t0: number, window: { ahead: number; extraRev: number }, flat: boolean, gmst0: number, ellipsoid: Cesium.Ellipsoid) {
    this.layer = layer;
    this.passes = flat ? SAMPLES_2D : SAMPLES_3D;
    this.ahead = Math.min(1, Math.max(0, window.ahead));
    this.extraRev = Math.max(0, window.extraRev);
    const before = 0.5 + this.extraRev * (1 - this.ahead);
    const n = objects.length;
    this.n = n;
    this.t0 = t0;
    this.ref = t0;
    this.flat = flat;
    this.theta0 = gmst0;
    this.a = ellipsoid.radii.x;
    this.b = ellipsoid.radii.z;
    this.e2 = 1 - (this.b * this.b) / (this.a * this.a);
    this.ep2 = (this.a * this.a) / (this.b * this.b) - 1;
    this.start = new Float64Array(n).fill(NaN);
    this.E0 = new Float64Array(n);
    this.dE = new Float64Array(n);
    this.M0 = new Float64Array(n);
    this.ecc = new Float64Array(n);
    this.rate = new Float64Array(n);
    this.halfRevS = new Float64Array(n);
    for (const o of objects) {
      const i = o.index;
      if (!(o.meanMotion > 0) || !(o.eccentricity >= 0 && o.eccentricity < 1)) continue;
      const periodMs = 86400e3 / o.meanMotion;
      const span = Math.min(Math.max(periodMs, MIN_SPAN_MS), MAX_SPAN_MS);
      const rate = (2 * Math.PI) / periodMs;
      const begin = t0 - before * span;
      const e = o.eccentricity;
      // Mean anomaly at the start (two-body; only used to place the samples, SGP4 gives the positions).
      const M0 = tleMeanAnomaly(o) + rate * (begin - o.epochMs);
      const M1 = M0 + rate * (1 + this.extraRev) * span;
      const E0 = eccentricAnomaly(M0, e);
      const E1 = eccentricAnomaly(M1, e);
      this.start[i] = begin;
      this.M0[i] = M0;
      this.E0[i] = E0;
      this.dE[i] = (E1 - E0) / (this.passes - 1);
      this.ecc[i] = e;
      this.rate[i] = rate;
      this.halfRevS[i] = span / 2000;
      this.minSpan = Math.min(this.minSpan, span);
    }
    this.timeBuf = new Float64Array(n);
    this.pass = new Float32Array(n * 4);
    this.valid = new Uint16Array(n);
    this.prev = new Float32Array(flat ? n * 3 : 0);
    this.prevTeme = new Float32Array(flat ? n * 3 : 0);
    this.extraUsed = new Uint16Array(flat ? n : 0);
    this.vbuf = R.Buffer.createVertexBuffer({ context, sizeInBytes: Math.max(16, this.passes * n * 16), usage: R.BufferUsage.STATIC_DRAW });
  }

  get progress(): number {
    return this.next / this.passes;
  }

  /** When the geometry is complete and fresh (limited by the fastest object). */
  get window(): OrbitWindow {
    const back = this.extraRev * (1 - this.ahead) * this.minSpan;
    const fwd = this.extraRev * this.ahead * this.minSpan;
    return { validFrom: this.t0 - back, validUntil: this.t0 + fwd, freshFrom: this.t0 - back / 2, freshUntil: this.t0 + fwd / 2 };
  }

  /** Whether this build is still worth finishing for the clock at `now`. */
  covers(now: number): boolean {
    const w = this.window;
    return now >= w.validFrom && now <= w.validUntil;
  }

  /** Per-object times (Unix ms) of sample k; NaN for objects without an orbit or already ended. */
  times(k: number): Float64Array {
    const out = this.timeBuf;
    for (let i = 0; i < this.n; i++) {
      const s = this.start[i];
      if (s !== s || this.valid[i] < k) {
        out[i] = NaN;
        continue;
      }
      const E = this.E0[i] + k * this.dE[i];
      const M = E - this.ecc[i] * Math.sin(E);
      out[i] = s + (M - this.M0[i]) / this.rate[i];
    }
    return out;
  }

  /** States (TEME km) of sample k, as returned for times(k). */
  ingest(k: number, pv: Float32Array) {
    const n = this.n;
    const out = this.pass;
    const times = this.timeBuf;
    const flat = this.flat;
    const { a, b, e2, ep2 } = this;
    const PI_A = Math.PI * a;
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const t = times[i];
      const x = pv[i * 6];
      if (t !== t || x !== x || this.valid[i] !== k) {
        out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0;
        continue;
      }
      const y = pv[i * 6 + 1];
      const z = pv[i * 6 + 2];
      const tRel = (t - this.ref) / 1000;
      this.valid[i] = k + 1;
      if (!flat) {
        out[o] = x * 1000;
        out[o + 1] = y * 1000;
        out[o + 2] = z * 1000;
        out[o + 3] = tRel;
        const r = Math.sqrt(x * x + y * y + z * z) * 1000;
        if (r > this.radius) this.radius = r;
        continue;
      }
      this.toMap(x, y, z, t);
      const east = this.mapE;
      const north = this.mapN;
      out[o] = i; // the object (no height on the map)
      out[o + 1] = east;
      out[o + 2] = north;
      out[o + 3] = tRel;
      const q = i * 3;
      if (k > 0) this.link(i, k, x, y, z, t, east, north, tRel);
      this.prev[q] = east;
      this.prev[q + 1] = north;
      this.prev[q + 2] = tRel;
      this.prevTeme[q] = x;
      this.prevTeme[q + 1] = y;
      this.prevTeme[q + 2] = z;
    }
    this.vbuf.copyFromArrayView(out, k * n * 16);
  }

  /**
   * Map position (Cesium's 2D world: east, north in map metres; the height is 0) of a TEME
   * position (km) at time t (ms): the ground point at that time, geographic projection,
   * Bowring's latitude as for the dots. Result in mapE, mapN.
   */
  private toMap(x: number, y: number, z: number, t: number) {
    const { a, b, e2, ep2 } = this;
    const th = this.theta0 + OMEGA_EARTH * (t - this.ref);
    const c = Math.cos(th);
    const s = Math.sin(th);
    const X = (c * x + s * y) * 1000;
    const Y = (-s * x + c * y) * 1000;
    const Z = z * 1000;
    const p = Math.sqrt(X * X + Y * Y);
    const tb = Math.atan2(Z * a, p * b);
    const st = Math.sin(tb);
    const ct = Math.cos(tb);
    this.mapN = Math.atan2(Z + ep2 * b * st * st * st, p - e2 * a * ct * ct * ct) * a;
    this.mapE = Math.atan2(Y, X) * a;
  }

  /** Map position of the point a fraction s along the orbit arc between two TEME positions (times ta, tb). */
  private arcToMap(px: number, py: number, pz: number, cx: number, cy: number, cz: number, ta: number, tb: number, s: number) {
    const ra = Math.sqrt(px * px + py * py + pz * pz);
    const rb = Math.sqrt(cx * cx + cy * cy + cz * cz);
    const cosW = Math.min(1, Math.max(-1, (px * cx + py * cy + pz * cz) / (ra * rb)));
    const W = Math.acos(cosW);
    let wa = 1 - s;
    let wb = s;
    if (W > 1e-6) {
      const sw = Math.sin(W);
      wa = Math.sin((1 - s) * W) / sw;
      wb = Math.sin(s * W) / sw;
    }
    const r = ra + s * (rb - ra);
    const ux = wa * (px / ra) + wb * (cx / rb);
    const uy = wa * (py / ra) + wb * (cy / rb);
    const uz = wa * (pz / ra) + wb * (cz / rb);
    this.toMap(ux * r, uy * r, uz * r, ta + s * (tb - ta));
  }

  /** Map: before sample k of object i comes vertex v (-1: a restart). */
  private push(i: number, k: number, v: number) {
    if (this.eventCount * 3 + 3 > this.events.length) {
      const grown = new Int32Array(Math.max(3 * 65536, this.events.length * 2));
      grown.set(this.events);
      this.events = grown;
    }
    const o = this.eventCount++ * 3;
    this.events[o] = i;
    this.events[o + 1] = k;
    this.events[o + 2] = v;
  }

  /** Map: a new extra vertex of object i; its vertex index, or -1 when the object has used its share. */
  private putExtra(i: number, east: number, north: number, tRel: number): number {
    if (this.extraUsed[i] >= MAX_EXTRA) return -1;
    this.extraUsed[i]++;
    if (this.extraCount * 4 + 4 > this.extraBuf.length) {
      const grown = new Float32Array(Math.max(4 * 65536, this.extraBuf.length * 2));
      grown.set(this.extraBuf);
      this.extraBuf = grown;
    }
    const o = this.extraCount * 4;
    this.extraBuf[o] = i;
    this.extraBuf[o + 1] = east;
    this.extraBuf[o + 2] = north;
    this.extraBuf[o + 3] = tRel;
    return this.passes * this.n + this.extraCount++;
  }

  /**
   * Map: the segment from the previous sample of object i to sample k (TEME x, y, z km at
   * time t; map position east, north). Subdivided along the orbit arc where the ground
   * track bends away from the straight line; broken at the antimeridian.
   */
  private link(i: number, k: number, x: number, y: number, z: number, t: number, ce: number, cn: number, cRel: number) {
    const PI_A = Math.PI * this.a;
    const q = i * 3;
    const pe = this.prev[q];
    const pn = this.prev[q + 1];
    const pRel = this.prev[q + 2];
    const px = this.prevTeme[q];
    const py = this.prevTeme[q + 1];
    const pz = this.prevTeme[q + 2];
    const pt = this.ref + pRel * 1000;
    // How far the ground track's midpoint is from the straight segment's (longitudes unwrapped).
    this.arcToMap(px, py, pz, x, y, z, pt, t, 0.5);
    const ceU = ce - pe > PI_A ? ce - 2 * PI_A : pe - ce > PI_A ? ce + 2 * PI_A : ce;
    let dE = this.mapE - (pe + ceU) / 2;
    if (dE > PI_A) dE -= 2 * PI_A;
    else if (dE < -PI_A) dE += 2 * PI_A;
    const dev = Math.hypot(dE, this.mapN - (pn + cn) / 2);
    const pieces = dev > BEND_TOL_M ? Math.min(MAX_PIECES, Math.ceil(Math.sqrt(dev / BEND_TOL_M))) : 1;
    let ae = pe;
    let an = pn;
    let aRel = pRel;
    for (let j = 1; j <= pieces; j++) {
      let be = ce;
      let bn = cn;
      let bRel = cRel;
      if (j < pieces) {
        if (this.extraUsed[i] >= MAX_EXTRA - 4) continue; // keep some for the map edges
        const f = j / pieces;
        this.arcToMap(px, py, pz, x, y, z, pt, t, f);
        be = this.mapE;
        bn = this.mapN;
        bRel = pRel + f * (cRel - pRel);
      }
      if (Math.abs(be - ae) > PI_A) this.cross(i, k, ae, an, aRel, be, bn, bRel);
      if (j < pieces) {
        const v = this.putExtra(i, be, bn, bRel);
        if (v >= 0) this.push(i, k, v);
      }
      ae = be;
      an = bn;
      aRel = bRel;
    }
  }

  /** Map: antimeridian crossing before sample k, from (pe, pn) to (ce, cn): a vertex on each map edge. */
  private cross(i: number, k: number, pe: number, pn: number, pt: number, ce: number, cn: number, ct: number) {
    const PI_A = Math.PI * this.a;
    const eastward = pe > 0; // leaves at +180°, comes back at -180°
    const edge = eastward ? PI_A : -PI_A;
    const unwrapped = eastward ? ce + 2 * PI_A : ce - 2 * PI_A;
    const f = (edge - pe) / (unwrapped - pe);
    const north = pn + f * (cn - pn);
    const t = pt + f * (ct - pt);
    if (this.extraUsed[i] + 2 > MAX_EXTRA) {
      this.push(i, k, -1); // none left: just break the line
      return;
    }
    this.push(i, k, this.putExtra(i, edge, north, t));
    this.push(i, k, -1);
    this.push(i, k, this.putExtra(i, -edge, north, t));
  }

  /** Last pass done: indices, then the layer switches to the new geometry. */
  finish(context: GlContext) {
    if (this.done || this.cancelled) return;
    this.done = true;
    const n = this.n;
    if (this.extraCount) {
      // One buffer: the samples, then the extra vertices.
      const sampleBytes = this.passes * n * 16;
      const full = R.Buffer.createVertexBuffer({ context, sizeInBytes: sampleBytes + this.extraCount * 16, usage: R.BufferUsage.STATIC_DRAW });
      full.copyFromBuffer(this.vbuf, 0, 0, sampleBytes);
      full.copyFromArrayView(this.extraBuf.subarray(0, this.extraCount * 4), sampleBytes);
      this.vbuf.destroy();
      this.vbuf = full;
      this.extraBuf = new Float32Array(0);
    }
    // Events grouped by object, in the order they came (counting sort).
    const ev = this.events;
    const evStart = new Int32Array(n + 1);
    for (let e = 0; e < this.eventCount; e++) evStart[ev[e * 3] + 1]++;
    for (let i = 0; i < n; i++) evStart[i + 1] += evStart[i];
    const evK = new Int32Array(this.eventCount);
    const evV = new Int32Array(this.eventCount);
    const fill = evStart.slice(0, n);
    for (let e = 0; e < this.eventCount; e++) {
      const i = ev[e * 3];
      const at = fill[i]++;
      evK[at] = ev[e * 3 + 1];
      evV[at] = ev[e * 3 + 2];
    }
    this.events = new Int32Array(0);
    let count = 0;
    for (let i = 0; i < n; i++) {
      const c = this.valid[i];
      if (c < 2) continue;
      count += c + 1 + (evStart[i + 1] - evStart[i]);
    }
    const idx = new Uint32Array(Math.max(1, count));
    const stripStart = new Uint32Array(n + 1);
    let w = 0;
    let drawn = 0;
    for (let i = 0; i < n; i++) {
      stripStart[i] = w;
      const c = this.valid[i];
      if (c < 2) continue;
      drawn++;
      let next = evStart[i];
      const end = evStart[i + 1];
      for (let k = 0; k < c; k++) {
        while (next < end && evK[next] === k) {
          const v = evV[next++];
          idx[w++] = v >= 0 ? v : RESTART;
        }
        idx[w++] = k * n + i;
      }
      idx[w++] = RESTART;
    }
    stripStart[n] = w;
    const ibuf = R.Buffer.createIndexBuffer({ context, typedArray: idx.subarray(0, Math.max(1, w)), usage: R.BufferUsage.STATIC_DRAW, indexDatatype: R.IndexDatatype.UNSIGNED_INT });
    const va = new R.VertexArray({
      context,
      attributes: [{ index: 0, vertexBuffer: this.vbuf, componentsPerAttribute: 4, componentDatatype: Cesium.ComponentDatatype.FLOAT }],
      indexBuffer: ibuf,
    });
    // Half revolution per object (seconds, 24 bits in RGB): the shader's clip window.
    const params = new Uint8Array(textureSize(n) * 4);
    for (let i = 0; i < n; i++) {
      const v = Math.round(this.halfRevS[i]);
      params[i * 4] = (v >> 16) & 255;
      params[i * 4 + 1] = (v >> 8) & 255;
      params[i * 4 + 2] = v & 255;
      params[i * 4 + 3] = 255;
    }
    this.layer.adopt({
      ...this.window,
      n,
      flat: this.flat,
      t0: this.t0,
      ref: this.ref,
      va,
      ibuf,
      count: w,
      allIndices: idx.subarray(0, w),
      stripStart,
      shownMask: null,
      params: makeTexture(context, n, params),
      radius: this.radius || 5e7,
      drawn,
    });
  }

  /** Releases the buffer of a build that will not finish (after finish(), the layer owns it). */
  dispose() {
    if (this.done || this.cancelled) return;
    this.cancelled = true;
    this.vbuf.destroy();
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function textureSize(n: number): number {
  return TEX_WIDTH * Math.max(1, Math.ceil(n / TEX_WIDTH));
}

function makeTexture(context: GlContext, n: number, data: Uint8Array): GlTexture {
  const height = Math.max(1, Math.ceil(n / TEX_WIDTH));
  return new R.Texture({
    context,
    width: TEX_WIDTH,
    height,
    pixelFormat: Cesium.PixelFormat.RGBA,
    pixelDatatype: R.PixelDatatype.UNSIGNED_BYTE,
    flipY: false,
    sampler: R.Sampler.NEAREST,
    source: { width: TEX_WIDTH, height, arrayBufferView: data },
  });
}

/** Cesium primitive drawing the current geometry (add it to scene.primitives). */
export class OrbitLayer {
  show = false;
  /** TEME to Earth-fixed on the globe; identity on the map (set by the engine). */
  modelMatrix: Cesium.Matrix4 = Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY);
  /** Current time (ms): the clip window is one revolution centred on it. */
  nowMs = 0;
  readonly supported: boolean;
  private readonly context: GlContext | null;
  private geom: Geometry | null = null;
  private colors: GlTexture | null = null;
  private colorsN = 0;
  private alpha: Uint8Array = new Uint8Array(0); // per object: 1 = colour not transparent
  private compactScratch: Uint32Array | null = null;
  private program: unknown = null;
  private command: GlDrawCommand | null = null;
  private renderState: unknown = null;
  private readonly invRadii = new Cesium.Cartesian3(1 / Cesium.Ellipsoid.WGS84.radii.x, 1 / Cesium.Ellipsoid.WGS84.radii.y, 1 / Cesium.Ellipsoid.WGS84.radii.z);
  private destroyed = false;

  constructor(scene: Cesium.Scene) {
    const ctx = (scene as unknown as { context?: GlContext }).context ?? null;
    this.context = ctx;
    this.supported = !!ctx?.webgl2;
  }

  /** Starts building the orbits of `objects` around `t0` (globe or map); `window` as for OrbitBuild. */
  startBuild(objects: SpaceObject[], t0: number, window: { ahead: number; extraRev: number }, flat: boolean, gmst0: number, ellipsoid: Cesium.Ellipsoid): OrbitBuild | null {
    if (!this.supported || !this.context) return null;
    return new OrbitBuild(this, this.context, objects, t0, window, flat, gmst0, ellipsoid);
  }

  finishBuild(build: OrbitBuild) {
    if (this.context) build.finish(this.context);
  }

  /** The current geometry, if any (drawn: objects with an orbit; indices: in the index buffer now). */
  get state(): (OrbitWindow & { flat: boolean; n: number; t0: number; drawn: number; indices: number }) | null {
    const g = this.geom;
    return g
      ? {
          flat: g.flat,
          n: g.n,
          t0: g.t0,
          drawn: g.drawn,
          indices: g.count,
          validFrom: g.validFrom,
          validUntil: g.validUntil,
          freshFrom: g.freshFrom,
          freshUntil: g.freshUntil,
        }
      : null;
  }

  adopt(g: Geometry) {
    this.releaseGeometry();
    this.geom = g;
    this.compact();
  }

  /**
   * Puts in the index buffer the strips of the objects whose colour is not transparent,
   * when that set changed (a copy of at most the full list: ~10 ms for the catalogue).
   */
  private compact() {
    const g = this.geom;
    const shown = this.alpha;
    if (!g || shown.length !== g.n) return;
    const n = g.n;
    let all = true;
    for (let i = 0; i < n && all; i++) all = shown[i] === 1 || g.stripStart[i + 1] === g.stripStart[i];
    const prev = g.shownMask;
    if (all ? prev === null : prev !== null && sameBytes(prev, shown)) return;
    if (all) {
      if (prev !== null) g.ibuf.copyFromArrayView(g.allIndices, 0);
      g.count = g.allIndices.length;
      g.shownMask = null;
      return;
    }
    const src = g.allIndices;
    if (!this.compactScratch || this.compactScratch.length < src.length) this.compactScratch = new Uint32Array(src.length);
    const out = this.compactScratch;
    const starts = g.stripStart;
    let w = 0;
    for (let i = 0; i < n; i++) {
      if (!shown[i]) continue;
      const a = starts[i];
      const b = starts[i + 1];
      if (b - a > 0) {
        out.set(src.subarray(a, b), w);
        w += b - a;
      }
    }
    if (w) g.ibuf.copyFromArrayView(out.subarray(0, w), 0);
    g.count = w;
    g.shownMask = shown.slice();
  }

  /** Colour of each object (RGBA bytes, n * 4; alpha 0 hides its orbit, and takes it out of the index buffer). */
  setColors(rgba: Uint8Array, n: number) {
    if (!this.context) return;
    if (this.alpha.length !== n) this.alpha = new Uint8Array(n);
    for (let i = 0; i < n; i++) this.alpha[i] = rgba[i * 4 + 3] > 0 ? 1 : 0;
    const size = textureSize(n) * 4;
    let data = rgba;
    if (rgba.length !== size) {
      data = new Uint8Array(size);
      data.set(rgba.subarray(0, Math.min(rgba.length, size)));
    }
    if (!this.colors || this.colorsN !== n) {
      this.colors?.destroy();
      this.colors = makeTexture(this.context, n, data);
      this.colorsN = n;
    } else {
      this.colors.copyFrom({ source: { width: TEX_WIDTH, height: size / 4 / TEX_WIDTH, arrayBufferView: data } });
    }
    this.compact();
  }

  /** Frees the geometry (the colours stay). */
  clear() {
    this.releaseGeometry();
  }

  private releaseGeometry() {
    const g = this.geom;
    if (!g) return;
    g.va.destroy(); // and its buffers
    g.params.destroy();
    this.geom = null;
    this.compactScratch = null;
  }

  update(frameState: FrameStateLike) {
    const g = this.geom;
    if (!this.show || !g || !g.count || !this.colors || this.colorsN !== g.n || !frameState.passes.render || !this.context) return;
    const context = this.context;
    if (!this.program) {
      this.program = R.ShaderProgram.fromCache({
        context,
        vertexShaderSource: new R.ShaderSource({ sources: [VS] }),
        // Keeps Cesium from deriving a logarithmic-depth version that writes the depth.
        fragmentShaderSource: new R.ShaderSource({ sources: [FS], defines: ["LOG_DEPTH_READ_ONLY"] }),
        attributeLocations: { a_posTime: 0 },
      });
      this.renderState = R.RenderState.fromCache({ depthTest: { enabled: false }, depthMask: false, blending: Cesium.BlendingState.ALPHA_BLEND });
    }
    if (!this.command) {
      this.command = new R.DrawCommand({
        primitiveType: Cesium.PrimitiveType.LINE_STRIP,
        shaderProgram: this.program,
        uniformMap: {
          u_colors: () => this.colors,
          u_params: () => this.geom?.params,
          u_now: () => (this.geom ? (this.nowMs - this.geom.ref) / 1000 : 0),
          u_n: () => this.geom?.n ?? 1,
          u_occlude: () => (this.geom && !this.geom.flat ? 1 : 0),
          u_flat: () => (this.geom?.flat ? 1 : 0),
          u_invRadii: () => this.invRadii,
        },
        pass: R.Pass.OPAQUE,
        owner: this,
        cull: false,
        boundingVolume: new Cesium.BoundingSphere(Cesium.Cartesian3.ZERO, 1),
      });
    }
    const cmd = this.command;
    cmd.vertexArray = g.va;
    cmd.count = g.count;
    cmd.modelMatrix = this.modelMatrix;
    cmd.renderState = this.renderState;
    cmd.boundingVolume.radius = g.flat ? 2.5e7 : g.radius;
    frameState.commandList.push(cmd);
  }

  isDestroyed() {
    return this.destroyed;
  }

  destroy() {
    this.releaseGeometry();
    this.colors?.destroy();
    this.colors = null;
    this.destroyed = true;
  }
}
