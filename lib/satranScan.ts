// Runs a SATRAN scan in Web Workers (lib/satran.worker.ts): the selected
// satellites are split between a few workers, each propagating its share over
// the whole span; only the windows (their satellites over our sites) and the passes
// (through our sensors' models) come back. Everything stays in the browser.

import type { SpaceObject } from "./catalog";
import type { AreaShape } from "./satranArea";
import { SATRAN_KINDS, SatranModel, SatranPass, SatranResult, SatranSat, SatranSensor, SatranSite, SatranWindow } from "./satran";
import type { SatranScanRequest, SatranScanResponse } from "./satran.worker";
import type { SensorConfig, SensorId } from "./sensor";

export interface SatranScanInput {
  sats: SatranSat[];
  objects: SpaceObject[];
  /** The enabled sites (window.site indexes this list). */
  sites: SatranSite[];
  /** The borders of the country sites, by site id. */
  areas: Map<string, AreaShape>;
  /** Our sensors, with the Sensor tab's settings. */
  sensors: { id: SensorId; config: SensorConfig }[];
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
  const steps = Math.max(1, Math.floor((p.t1 - p.t0) / (p.stepS * 1000)) + 1);
  const result = (windows: SatranWindow[], passes: SatranPass[], darkSteps: number[]): SatranResult => ({
    t0: p.t0,
    t1: p.t1,
    stepS: p.stepS,
    sites: p.sites,
    sats,
    model: p.model,
    windows: windows.sort((a, b) => a.startMs - b.startMs),
    sensors: p.sensors.map(
      ({ id, config: c }, k): SatranSensor => ({
        id,
        name: c.site.name,
        kind: c.kind,
        latDeg: c.site.latDeg,
        lonDeg: c.site.lonDeg,
        darkSteps: darkSteps[k] ?? 0,
        steps,
        staring: c.kind === "optical" && c.mode === "staring",
      })
    ),
    passes: passes.sort((a, b) => a.startMs - b.startMs),
    computedMs: Date.now(),
    durationMs: performance.now() - started,
  });

  const promise = new Promise<SatranResult>((resolve, reject) => {
    rejectFn = reject;
    if (!sats.length || (!p.sites.length && !p.sensors.length)) {
      settled = true;
      resolve(result([], [], []));
      return;
    }
    const threads = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 1, Math.ceil(sats.length / 40)));
    const size = Math.ceil(sats.length / threads);
    const parts = Array.from({ length: threads }, (_, k) => sats.slice(k * size, (k + 1) * size)).filter((x) => x.length);
    const done: SatranWindow[][] = [];
    const donePasses: SatranPass[][] = [];
    let dark: number[] = [];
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
          donePasses.push(msg.passes);
          dark = msg.darkSteps; // the same in every worker (the sensors' sites, not the satellites)
          w.terminate();
          if (done.length === parts.length) {
            settled = true;
            workers.length = 0;
            resolve(result(done.flat(), donePasses.flat(), dark));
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
        types: part.map((s) => p.objects[s.i].type),
        rcs: part.map((s) => p.objects[s.i].rcs),
        sites: p.sites.map(({ id, latDeg, lonDeg, radiusKm }) => ({ latDeg, lonDeg, radiusKm, area: p.areas.get(id) })),
        own: part.map((s) => s.own ?? null),
        sensors: p.sensors.map((s) => s.config),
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
