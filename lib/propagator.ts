// SGP4 propagation of the whole catalogue with sgp4.gl: WebGPU when available,
// WebGL as a fallback, and the library's (WASM, f64) CPU path in a pool of Web
// Workers otherwise (also used beyond 69 days from the TLE epochs, where the
// f32 GPU kernels refuse to run). The main-thread CPU path is the last resort.
// Resonant deep-space orbits (GEO, Molniya) more than 10 days from their epoch
// are redone on the CPU: the GPU kernels get them wrong there.
// Output layout is always [x, y, z, vx, vy, vz] per object in TEME, km and
// km/s; objects that fail to propagate (e.g. decayed) are returned as NaN.

import wasmInit, { GpuPropagator, WasmConstants, WasmElements, WasmGpuConsts } from "sgp4.gl";
import type { SpaceObject } from "./catalog";
import { MS_PER_MIN } from "./astro";
import { CpuPool } from "./cpuPool";

export type BackendKind = "WebGPU" | "WebGL" | "CPU";
export type BackendPreference = "gpu" | "cpu";

type Gpu = InstanceType<typeof GpuPropagator>;
type Constants = InstanceType<typeof WasmConstants>;

let wasmReady: Promise<unknown> | null = null;
let gpuReady: Promise<{ gpu: Gpu; kind: BackendKind } | null> | null = null;

function ensureWasm() {
  wasmReady ??= wasmInit();
  return wasmReady;
}

/** One GPU device for the page; WebGPU first, WebGL otherwise. */
function ensureGpu() {
  gpuReady ??= (async () => {
    await ensureWasm();
    try {
      if (typeof navigator !== "undefined" && "gpu" in navigator) {
        return { gpu: await GpuPropagator.new_for_web(), kind: "WebGPU" as BackendKind };
      }
    } catch (e) {
      console.warn("WebGPU propagator unavailable, trying WebGL", e);
    }
    try {
      return { gpu: await GpuPropagator.new_for_web_gl(), kind: "WebGL" as BackendKind };
    } catch (e) {
      console.warn("WebGL propagator unavailable, using CPU", e);
      return null;
    }
  })();
  return gpuReady;
}

/**
 * The page's GPU object is shared by every propagator (the catalogue's, and a fragmentation
 * event's), and each wasm call borrows it until it returns: an async propagation holds it
 * until it resolves, so a second call meanwhile fails ("recursive use of an object"). All
 * calls on it go through this queue, one at a time and in order.
 */
let gpuQueue: Promise<unknown> = Promise.resolve();
function withGpu<T>(fn: () => T | Promise<T>): Promise<T> {
  const run = gpuQueue.then(fn, fn);
  gpuQueue = run.catch(() => undefined);
  return run;
}

const MIN_RADIUS_KM = 6300;
/** sgp4.gl's GPU kernels are f32 and refuse |t| >= 1e5 min (~69 d) from epoch. */
const GPU_MAX_MINUTES = 99_000;
const MAX_RADIUS_KM = 2.0e6;
/**
 * sgp4.gl's GPU kernels integrate the deep-space resonance terms (1-day: GEO;
 * half-day: Molniya) in at most 20 steps of 720 min, so beyond ±14,400 min
 * (10 days) from the epoch they return a frozen mean longitude: positions
 * thousands of km off. Those objects are redone with the f64 CPU path.
 */
const GPU_RESONANCE_MINUTES = 14_000;

/** SGP4's resonance test (dsinit), with a margin: the CPU path is exact for any object. */
function isResonant(line2: string): boolean {
  const nRadMin = (parseFloat(line2.substring(52, 63)) * 2 * Math.PI) / 1440;
  const ecc = parseFloat("0." + line2.substring(26, 33).trim());
  const oneDay = nRadMin > 0.00347 && nRadMin < 0.00528; // periods ~1190–1810 min
  const halfDay = nRadMin >= 0.0082 && nRadMin <= 0.0093 && ecc >= 0.49;
  return oneDay || halfDay;
}

export class Propagator {
  readonly count: number;
  kind: BackendKind = "CPU";
  /** Backend actually used by the last call (CPU when too far from the TLE epochs). */
  lastUsed: BackendKind = "CPU";
  lastDurationMs = 0;
  private readonly constants: Constants[];
  /** Epochs used for propagation: the TLE epochs minus any per-object time offset. */
  private readonly epochMs: Float64Array;
  private readonly baseEpochMs: Float64Array;
  private readonly offsets = new Map<number, number>();
  private readonly minutes: Float64Array;
  private readonly epochMin: number;
  private readonly epochMax: number;
  /** Objects in a resonant deep-space orbit (see GPU_RESONANCE_MINUTES). */
  private readonly resonant: Int32Array;
  /** Resonant objects redone on the CPU by the last GPU call. */
  lastCpuFixed = 0;
  private gpu: Gpu | null = null;
  private setId: number | null = null;
  private pool: CpuPool | null = null;
  private busy = false;
  disposed = false;

  private constructor(constants: Constants[], epochMs: Float64Array, resonant: Int32Array) {
    this.constants = constants;
    this.resonant = resonant;
    this.epochMs = epochMs;
    this.baseEpochMs = Float64Array.from(epochMs);
    this.count = constants.length;
    this.minutes = new Float64Array(this.count);
    this.epochMin = epochMs.reduce((a, b) => Math.min(a, b), Infinity);
    this.epochMax = epochMs.reduce((a, b) => Math.max(a, b), -Infinity);
  }

  /**
   * Builds SGP4 constants for every object. Objects the library rejects are
   * reported in `kept` (0) so the caller can drop them from the catalogue.
   */
  static async create(objects: SpaceObject[], preference: BackendPreference) {
    await ensureWasm();
    const enc = new TextEncoder();
    const kept = new Uint8Array(objects.length);
    const constants: Constants[] = [];
    const epochs: number[] = [];
    const resonant: number[] = [];
    for (const o of objects) {
      try {
        const el = WasmElements.from_tle(enc.encode(o.name), enc.encode(o.line1), enc.encode(o.line2));
        const c = WasmConstants.from_elements(el);
        el.free();
        if (isResonant(o.line2)) resonant.push(constants.length);
        constants.push(c);
        epochs.push(o.epochMs);
        kept[o.index] = 1;
      } catch {
        // rejected by SGP4 (bad elements); dropped from the catalogue
      }
    }
    const p = new Propagator(constants, Float64Array.from(epochs), Int32Array.from(resonant));
    await p.setBackend(preference);
    // Worker pool for f64 CPU propagation, started in the background.
    try {
      const tles = objects.filter((o) => kept[o.index]).map((o) => [o.name, o.line1, o.line2] as [string, string, string]);
      const threads = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 2));
      const pool = new CpuPool(tles, p.epochMs, threads);
      pool.ready.then(
        () => {
          if (p.disposed) {
            pool.dispose();
            return;
          }
          for (const [i] of p.offsets) pool.setEpoch(i, p.epochMs[i]);
          p.pool = pool;
        },
        (e) => {
          console.warn("CPU worker pool unavailable; using the main thread", e);
          pool.dispose();
        }
      );
    } catch (e) {
      console.warn("Could not start CPU workers", e);
    }
    return { propagator: p, kept };
  }

  async setBackend(preference: BackendPreference) {
    this.releaseGpu();
    if (preference === "gpu") {
      const g = await ensureGpu();
      if (g && !this.disposed) {
        const gpuConsts = this.constants.map((c) => WasmGpuConsts.from_constants(c));
        const setId = await withGpu(() => g.gpu.register_const_set(gpuConsts));
        if (this.disposed) {
          void withGpu(() => g.gpu.unregister_const_set(setId));
        } else {
          this.setId = setId;
          this.gpu = g.gpu;
          this.kind = g.kind;
          return;
        }
      }
    }
    this.kind = "CPU";
  }

  private releaseGpu() {
    const gpu = this.gpu;
    const setId = this.setId;
    this.gpu = null;
    this.setId = null;
    // Queued: after any propagation of this set already waiting for the GPU.
    if (gpu && setId !== null) {
      void withGpu(() => gpu.unregister_const_set(setId)).catch((e) => console.warn("unregister_const_set failed", e));
    }
  }

  /**
   * Propagate every object to several epochs. On the worker pool the epochs
   * are computed concurrently (pipelined), elsewhere one after the other.
   */
  async propagateMany(times: number[]): Promise<Float32Array[]> {
    if (!times.length) return [];
    let maxAbs = 0;
    for (const t of times) {
      for (const e of [this.epochMin, this.epochMax]) maxAbs = Math.max(maxAbs, Math.abs(t - e) / MS_PER_MIN);
    }
    const gpuOk = this.gpu && this.setId !== null && maxAbs < GPU_MAX_MINUTES;
    if (gpuOk || !this.pool) {
      const outs: Float32Array[] = [];
      for (const t of times) outs.push(await this.propagate(t));
      return outs;
    }
    if (this.busy) throw new Error("Propagator is busy");
    this.busy = true;
    const t0 = performance.now();
    try {
      const pool = this.pool;
      const outs = await Promise.all(times.map((t) => pool.propagate(t, this.count)));
      for (const o of outs) sanitize(o, this.count);
      this.lastUsed = "CPU";
      return outs;
    } finally {
      this.lastDurationMs = (performance.now() - t0) / times.length;
      this.busy = false;
    }
  }

  /** Propagate every object to `ms` (Unix ms, UTC). Calls must not overlap. */
  async propagate(ms: number): Promise<Float32Array> {
    if (this.busy) throw new Error("Propagator is busy");
    this.busy = true;
    const t0 = performance.now();
    try {
      const n = this.count;
      let maxAbs = 0;
      for (let i = 0; i < n; i++) {
        const m = (ms - this.epochMs[i]) / MS_PER_MIN;
        this.minutes[i] = m;
        if (m > maxAbs) maxAbs = m;
        else if (-m > maxAbs) maxAbs = -m;
      }
      let out: Float32Array;
      const gpu = this.gpu;
      const setId = this.setId;
      if (gpu && setId !== null && maxAbs < GPU_MAX_MINUTES) {
        this.lastUsed = this.kind;
        out = await withGpu(() => gpu.propagate_registered_f32(setId, this.minutes));
        this.fixResonant(out);
      } else if (this.pool) {
        this.lastUsed = "CPU";
        out = await this.pool.propagate(ms, n);
      } else {
        this.lastUsed = "CPU";
        out = new Float32Array(n * 6);
        for (let i = 0; i < n; i++) this.cpuState(i, this.minutes[i], out, i * 6);
      }
      sanitize(out, n);
      return out;
    } finally {
      this.lastDurationMs = performance.now() - t0;
      this.busy = false;
    }
  }

  /**
   * Propagate each object to its own time (`times[i]`, Unix ms; NaN skips the object and
   * returns NaN for it). Used to sample many orbits at once. Calls must not overlap.
   */
  async propagateTimes(times: Float64Array): Promise<Float32Array> {
    if (this.busy) throw new Error("Propagator is busy");
    this.busy = true;
    const t0 = performance.now();
    try {
      const n = this.count;
      let maxAbs = 0;
      for (let i = 0; i < n; i++) {
        const t = times[i];
        // Skipped objects are propagated to their epoch and discarded below.
        const m = t === t ? (t - this.epochMs[i]) / MS_PER_MIN : 0;
        this.minutes[i] = m;
        if (m > maxAbs) maxAbs = m;
        else if (-m > maxAbs) maxAbs = -m;
      }
      let out: Float32Array;
      const gpu = this.gpu;
      const setId = this.setId;
      if (gpu && setId !== null && maxAbs < GPU_MAX_MINUTES) {
        out = await withGpu(() => gpu.propagate_registered_f32(setId, this.minutes));
        this.fixResonant(out);
      } else if (this.pool) {
        out = await this.pool.propagateTimes(times);
      } else {
        out = new Float32Array(n * 6);
        for (let i = 0; i < n; i++) this.cpuState(i, this.minutes[i], out, i * 6);
      }
      sanitize(out, n);
      for (let i = 0; i < n; i++) if (times[i] !== times[i]) out[i * 6] = NaN;
      return out;
    } finally {
      this.lastSampleMs = performance.now() - t0;
      this.busy = false;
    }
  }

  /** Duration of the last propagateTimes call (ms). */
  lastSampleMs = 0;

  /**
   * Every object at each of `times` on the CPU worker pool alone (null without a pool).
   * Touches no GPU and no shared state, so it may overlap the other calls: long scans use
   * it to keep the GPU free for drawing and for the display epochs.
   */
  async propagateOnPool(times: number[]): Promise<Float32Array[] | null> {
    const pool = this.pool;
    if (!pool) return null;
    const n = this.count;
    const outs = await Promise.all(times.map((t) => pool.propagate(t, n)));
    for (const o of outs) sanitize(o, n);
    return outs;
  }

  /** Redo, on the CPU, the resonant objects the GPU kernels get wrong (see GPU_RESONANCE_MINUTES). */
  private fixResonant(out: Float32Array) {
    let fixed = 0;
    for (let k = 0; k < this.resonant.length; k++) {
      const i = this.resonant[k];
      const m = this.minutes[i];
      if (m > GPU_RESONANCE_MINUTES || m < -GPU_RESONANCE_MINUTES) {
        this.cpuState(i, m, out, i * 6);
        fixed++;
      }
    }
    this.lastCpuFixed = fixed;
  }

  private cpuState(i: number, minutes: number, out: Float32Array | Float64Array, o: number) {
    try {
      const p = this.constants[i].propagate(minutes);
      const r = p.position;
      const v = p.velocity;
      p.free();
      out[o] = r[0];
      out[o + 1] = r[1];
      out[o + 2] = r[2];
      out[o + 3] = v[0];
      out[o + 4] = v[1];
      out[o + 5] = v[2];
    } catch {
      out[o] = NaN;
    }
  }

  /**
   * Shifts one object along its orbit: it is propagated to t + offsetMs
   * instead of t. Used to align a TLE with an external prediction (EU SST
   * re-entry tracks). Pass 0 to clear.
   */
  setTimeOffset(i: number, offsetMs: number) {
    if (i < 0 || i >= this.count) return;
    if (offsetMs) this.offsets.set(i, offsetMs);
    else this.offsets.delete(i);
    const epoch = this.baseEpochMs[i] - offsetMs;
    if (this.epochMs[i] === epoch) return;
    this.epochMs[i] = epoch;
    this.pool?.setEpoch(i, epoch);
  }

  timeOffset(i: number): number {
    return this.offsets.get(i) ?? 0;
  }

  clearTimeOffsets() {
    for (const i of Array.from(this.offsets.keys())) this.setTimeOffset(i, 0);
  }

  /** TEME state of one object at `ms` + `shiftMs`, ignoring setTimeOffset (CPU, f64). */
  stateAtShifted(i: number, ms: number, shiftMs: number, out = new Float64Array(6)): Float64Array {
    this.cpuState(i, (ms + shiftMs - this.baseEpochMs[i]) / MS_PER_MIN, out, 0);
    return out;
  }

  /** Worker threads used for CPU propagation (0 = main thread only). */
  get cpuThreads(): number {
    return this.pool?.threads ?? 0;
  }

  /** TEME position/velocity of one object (CPU, f64). */
  stateAt(i: number, ms: number): Float64Array {
    const out = new Float64Array(6);
    this.cpuState(i, (ms - this.epochMs[i]) / MS_PER_MIN, out, 0);
    return out;
  }

  /** `n` TEME positions (km) at startMs, startMs + stepMs, … (x is NaN where propagation fails). */
  samplePath(i: number, startMs: number, stepMs: number, n: number): Float64Array {
    const out = new Float64Array(n * 3);
    const tmp = new Float64Array(6);
    const m0 = (startMs - this.epochMs[i]) / MS_PER_MIN;
    const dm = stepMs / MS_PER_MIN;
    for (let k = 0; k < n; k++) {
      this.cpuState(i, m0 + k * dm, tmp, 0);
      out[k * 3] = tmp[0];
      out[k * 3 + 1] = tmp[1];
      out[k * 3 + 2] = tmp[2];
    }
    return out;
  }

  /** `samples` TEME positions (km) spanning one orbital period centred on `centerMs`. */
  orbitPath(i: number, centerMs: number, periodMin: number, samples: number): Float64Array {
    const out = new Float64Array(samples * 3);
    const tmp = new Float64Array(6);
    const span = Math.min(periodMin, 1440 * 2);
    const start = (centerMs - this.epochMs[i]) / MS_PER_MIN - span / 2;
    for (let k = 0; k < samples; k++) {
      this.cpuState(i, start + (span * k) / (samples - 1), tmp, 0);
      out[k * 3] = tmp[0];
      out[k * 3 + 1] = tmp[1];
      out[k * 3 + 2] = tmp[2];
    }
    return out;
  }

  dispose() {
    this.disposed = true;
    const release = (): void => {
      if (this.busy) {
        setTimeout(release, 20);
        return;
      }
      this.releaseGpu();
      this.pool?.dispose();
      for (const c of this.constants) c.free();
    };
    release();
  }
}

function sanitize(out: Float32Array, n: number) {
  for (let i = 0; i < n; i++) {
    const o = i * 6;
    const r2 = out[o] * out[o] + out[o + 1] * out[o + 1] + out[o + 2] * out[o + 2];
    if (!(r2 > MIN_RADIUS_KM * MIN_RADIUS_KM && r2 < MAX_RADIUS_KM * MAX_RADIUS_KM) || out[o + 3] !== out[o + 3]) {
      out[o] = NaN;
    }
  }
}
