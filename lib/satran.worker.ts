/// <reference lib="webworker" />
// SATRAN scan for a slice of the selected satellites (see lib/satran.ts): SGP4
// (sgp4.gl's f64 WASM) at fixed steps over the span, the access test for every
// site, and the windows, their start and end interpolated between the steps.
// Only the windows go back to the page.

import init, { WasmConstants, WasmElements } from "sgp4.gl";
import { SiteState, makeGroundSite, siteState } from "./astro";
import { SATRAN_KINDS, SatranModel, SatranWindow, accessMargin, elevationWindow } from "./satran";

export interface SatranScanRequest {
  type: "scan";
  tles: [string, string, string][];
  epochs: Float64Array; // element-set epochs (ms)
  ids: Int32Array; // catalogue indices
  kinds: Uint8Array; // index into SATRAN_KINDS
  sites: { latDeg: number; lonDeg: number; radiusKm: number }[];
  t0: number;
  t1: number;
  stepS: number;
  model: SatranModel;
}

export type SatranScanResponse = { type: "progress"; f: number } | { type: "done"; windows: SatranWindow[] } | { type: "error"; message: string };

const DEG = Math.PI / 180;
const post = (m: SatranScanResponse) => (self as unknown as Worker).postMessage(m);

self.onmessage = async (e: MessageEvent<SatranScanRequest>) => {
  if (e.data?.type !== "scan") return;
  try {
    post({ type: "done", windows: await scan(e.data) });
  } catch (err) {
    post({ type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};

async function scan(q: SatranScanRequest): Promise<SatranWindow[]> {
  await init();
  const enc = new TextEncoder();
  const consts = q.tles.map(([name, l1, l2]) => {
    try {
      const el = WasmElements.from_tle(enc.encode(name), enc.encode(l1), enc.encode(l2));
      const c = WasmConstants.from_elements(el);
      el.free();
      return c;
    } catch {
      return null;
    }
  });
  const nS = consts.length;
  const nJ = q.sites.length;
  const kinds = Array.from(q.kinds, (k) => SATRAN_KINDS[k]);
  const ground = q.sites.map((s) => makeGroundSite(s.latDeg, s.lonDeg, 0));
  const rs = ground.map((g) => Math.hypot(g.ecef[0], g.ecef[1], g.ecef[2]));
  const disc = q.sites.map((s, j) => s.radiusKm / rs[j]);
  const states: SiteState[] = ground.map((g) => siteState(g, q.t0));
  const east = ground.map(() => new Float64Array(3));
  const north = ground.map(() => new Float64Array(3));
  const minSun = q.model.opticalMinSunDeg * DEG;
  const win = new Float64Array(2);

  const prev = new Float64Array(nS * nJ).fill(NaN); // access margin at the previous step (NaN: unknown)
  const open: (SatranWindow | null)[] = new Array(nS * nJ).fill(null);
  const out: SatranWindow[] = [];
  const step = q.stepS * 1000;
  const nT = Math.max(1, Math.floor((q.t1 - q.t0) / step) + 1);
  const every = Math.max(1, Math.floor(nT / 50));

  for (let k = 0; k < nT; k++) {
    const t = Math.min(q.t1, q.t0 + k * step);
    for (let j = 0; j < nJ; j++) {
      const st = siteState(ground[j], t, states[j]);
      // Local east and north in the same (TEME) frame as the site's zenith.
      const u = st.up;
      const n = Math.hypot(u[0], u[1]);
      const E = east[j];
      if (n > 1e-9) {
        E[0] = -u[1] / n;
        E[1] = u[0] / n;
        E[2] = 0;
      } else {
        E[0] = 1;
        E[1] = 0;
        E[2] = 0;
      }
      const N = north[j];
      N[0] = u[1] * E[2] - u[2] * E[1];
      N[1] = u[2] * E[0] - u[0] * E[2];
      N[2] = u[0] * E[1] - u[1] * E[0];
    }
    for (let s = 0; s < nS; s++) {
      const c = consts[s];
      let x = NaN;
      let y = NaN;
      let z = NaN;
      if (c) {
        try {
          const p = c.propagate((t - q.epochs[s]) / 60000);
          const r = p.position;
          x = r[0];
          y = r[1];
          z = r[2];
          p.free();
        } catch {
          // decayed or diverged: no access
        }
      }
      const rsat = Math.hypot(x, y, z);
      const kind = kinds[s];
      for (let j = 0; j < nJ; j++) {
        const st = states[j];
        const slot = s * nJ + j;
        let m = NaN;
        if (rsat > rs[j]) {
          const cosPsi = (x * st.r[0] + y * st.r[1] + z * st.r[2]) / (rsat * rs[j]);
          const psi = Math.acos(Math.max(-1, Math.min(1, cosPsi)));
          elevationWindow(kind, q.model, rs[j], rsat, win);
          m = accessMargin(psi, rs[j], rsat, win[0], win[1], disc[j]);
          if (kind === "optical") m = Math.min(m, st.sunElevation - minSun);
        }
        const pm = prev[slot];
        prev[slot] = m;
        let w = open[slot];
        if (m > 0) {
          if (!w) {
            // Where the margin crossed zero between the steps.
            const start = pm === pm && pm <= 0 ? t - (step * m) / (m - pm) : t;
            w = { i: q.ids[s], site: j, startMs: start, endMs: t, maxElDeg: -90, tMaxMs: t, azStartDeg: NaN, azEndDeg: NaN, minRangeKm: Infinity };
            open[slot] = w;
          }
          const dx = x - st.r[0];
          const dy = y - st.r[1];
          const dz = z - st.r[2];
          const rho = Math.hypot(dx, dy, dz);
          const el = Math.asin((dx * st.up[0] + dy * st.up[1] + dz * st.up[2]) / rho) / DEG;
          const E = east[j];
          const N = north[j];
          const az = ((Math.atan2(dx * E[0] + dy * E[1] + dz * E[2], dx * N[0] + dy * N[1] + dz * N[2]) / DEG) + 360) % 360;
          if (w.azStartDeg !== w.azStartDeg) w.azStartDeg = az;
          w.azEndDeg = az;
          w.endMs = t;
          if (el > w.maxElDeg) {
            w.maxElDeg = el;
            w.tMaxMs = t;
          }
          if (rho < w.minRangeKm) w.minRangeKm = rho;
        } else if (w) {
          if (pm > 0 && m === m) w.endMs = t - step + (step * pm) / (pm - m);
          out.push(w);
          open[slot] = null;
        }
      }
    }
    if (k % every === 0) post({ type: "progress", f: (k + 1) / nT });
  }
  for (const w of open) if (w) out.push(w);
  for (const c of consts) c?.free();
  return out;
}
