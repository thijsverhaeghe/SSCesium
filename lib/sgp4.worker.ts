/// <reference lib="webworker" />
// CPU (f64 WASM) SGP4 for one slice of the catalogue, off the main thread.
// Used when the GPU cannot be (no WebGPU/WebGL, or > 69 days from the TLE
// epochs, where sgp4.gl's f32 kernels refuse to propagate).

import init, { WasmConstants, WasmElements } from "sgp4.gl";

type Constants = InstanceType<typeof WasmConstants>;

export type WorkerRequest =
  | { type: "init"; tles: [string, string, string][]; epochs: Float64Array }
  | { type: "epoch"; index: number; epochMs: number }
  | { type: "prop"; id: number; ms: number }
  | { type: "propt"; id: number; times: Float64Array };

export type WorkerResponse = { type: "ready"; count: number } | { type: "result"; id: number; buf: Float32Array };

let consts: (Constants | null)[] = [];
let epochs = new Float64Array(0);

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const msg = e.data;
  if (msg.type === "init") {
    await init();
    const enc = new TextEncoder();
    consts = msg.tles.map(([name, l1, l2]) => {
      try {
        const el = WasmElements.from_tle(enc.encode(name), enc.encode(l1), enc.encode(l2));
        const c = WasmConstants.from_elements(el);
        el.free();
        return c;
      } catch {
        return null;
      }
    });
    epochs = msg.epochs;
    (self as unknown as Worker).postMessage({ type: "ready", count: consts.length } satisfies WorkerResponse);
    return;
  }
  if (msg.type === "epoch") {
    // Per-object time shift (see Propagator.setTimeOffset).
    if (msg.index >= 0 && msg.index < epochs.length) epochs[msg.index] = msg.epochMs;
    return;
  }
  if (msg.type === "prop" || msg.type === "propt") {
    // "prop": every object at one time; "propt": each object at its own time (NaN: skipped).
    const times = msg.type === "propt" ? msg.times : null;
    const n = consts.length;
    const out = new Float32Array(n * 6);
    for (let i = 0; i < n; i++) {
      const o = i * 6;
      const c = consts[i];
      const ms = times ? times[i] : (msg as { ms: number }).ms;
      if (!c || ms !== ms) {
        out[o] = NaN;
        continue;
      }
      try {
        const p = c.propagate((ms - epochs[i]) / 60000);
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
    (self as unknown as Worker).postMessage({ type: "result", id: msg.id, buf: out } satisfies WorkerResponse, [out.buffer]);
  }
};
