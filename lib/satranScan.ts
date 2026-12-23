// Runs a SATRAN scan in Web Workers (lib/satran.worker.ts): the selected
// satellites are split between a few workers, each propagating its share over
// the whole span; only the windows come back. Everything stays in the browser.

import type { SpaceObject } from "./catalog";
import { SATRAN_KINDS, SatranModel, SatranResult, SatranSat, SatranSite, SatranWindow } from "./satran";
import type { SatranScanRequest, SatranScanResponse } from "./satran.worker";

export interface SatranScanInput {
  sats: SatranSat[];
  objects: SpaceObject[];
  /** The enabled sites (window.site indexes this list). */
  sites: SatranSite[];
  t0: number;
  t1: number;
  stepS: number;
  model: SatranModel;
}

export function runSatranScan(p: SatranScanInput, onProgress?: (f: number) => void): { promise: Promise<SatranResult>; cancel: () => void } {
  const started = performance.now();
  const sats = p.sats.filter((s) => p.objects[s.i]);
  const workers: Worker[] = [];
  let settled = false;
  let rejectFn: (e: Error) => void = () => undefined;
  const stopAll = () => {
    for (const w of workers) w.terminate();
    workers.length = 0;
  };
  const result = (windows: SatranWindow[]): SatranResult => ({
    t0: p.t0,
    t1: p.t1,
    stepS: p.stepS,
    sites: p.sites,
    sats,
    model: p.model,
    windows: windows.sort((a, b) => a.startMs - b.startMs),
    computedMs: Date.now(),
    durationMs: performance.now() - started,
  });

  const promise = new Promise<SatranResult>((resolve, reject) => {
    rejectFn = reject;
    if (!sats.length || !p.sites.length) {
      settled = true;
      resolve(result([]));
      return;
    }
    const threads = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 1, Math.ceil(sats.length / 40)));
    const size = Math.ceil(sats.length / threads);
    const parts = Array.from({ length: threads }, (_, k) => sats.slice(k * size, (k + 1) * size)).filter((x) => x.length);
    const done: SatranWindow[][] = [];
    const fraction = new Array(parts.length).fill(0);
    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      stopAll();
      reject(new Error(message));
    };
    parts.forEach((part, k) => {
      const w = new Worker(new URL("./satran.worker.ts", import.meta.url));
      workers.push(w);
      w.onerror = (e) => fail(e.message || "The scan could not run in this browser");
      w.onmessage = (e: MessageEvent<SatranScanResponse>) => {
        const msg = e.data;
        if (settled) return;
        if (msg.type === "progress") {
          fraction[k] = msg.f;
          onProgress?.(parts.reduce((sum, x, j) => sum + fraction[j] * x.length, 0) / sats.length);
        } else if (msg.type === "error") {
          fail(msg.message);
        } else {
          done.push(msg.windows);
          w.terminate();
          if (done.length === parts.length) {
            settled = true;
            workers.length = 0;
            resolve(result(done.flat()));
          }
        }
      };
      const req: SatranScanRequest = {
        type: "scan",
        tles: part.map((s) => {
          const o = p.objects[s.i];
          return [o.name, o.line1, o.line2];
        }),
        epochs: Float64Array.from(part, (s) => p.objects[s.i].epochMs),
        ids: Int32Array.from(part, (s) => s.i),
        kinds: Uint8Array.from(part, (s) => SATRAN_KINDS.indexOf(s.kind)),
        sites: p.sites.map(({ latDeg, lonDeg, radiusKm }) => ({ latDeg, lonDeg, radiusKm })),
        t0: p.t0,
        t1: p.t1,
        stepS: p.stepS,
        model: p.model,
      };
      w.postMessage(req);
    });
  });

  return {
    promise,
    cancel: () => {
      if (settled) return;
      settled = true;
      stopAll();
      rejectFn(new Error("cancelled"));
    },
  };
}
