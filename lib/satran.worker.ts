/// <reference lib="webworker" />
// SATRAN scan for a slice of the selected satellites (see lib/satran.ts): SGP4
// (sgp4.gl's f64 WASM) at fixed steps over the span, then at every step
//   - the access test for every site (their satellites over our sites): the windows,
//     their start and end interpolated between the steps;
//   - the Sensor tab's detection model of each of our sensors (lib/sensor.ts, with that
//     tab's settings): the passes, detections less than PASS_MERGE_MS apart merged.
// Only the windows and passes go back to the page.

import init, { WasmConstants, WasmElements } from "sgp4.gl";
import { SiteState, gmst, makeGroundSite, siteState } from "./astro";
import type { ObjectType, RcsSize, SpaceObject } from "./catalog";
import { snrMarginDb } from "./radar";
import { PASS_MERGE_MS, SATRAN_KINDS, SatranModel, SatranPass, SatranWindow, accessMargin, centralAngle, elevationWindow, sanitizeModel } from "./satran";
import { AreaShape, areaDistances } from "./satranArea";
import { SensorConfig, SensorSimulation } from "./sensor";

export interface SatranScanRequest {
  type: "scan";
  tles: [string, string, string][];
  epochs: Float64Array; // element-set epochs (ms)
  ids: Int32Array; // catalogue indices
  kinds: Uint8Array; // index into SATRAN_KINDS
  /** For our sensors' models: object type and RCS class (brightness, radar cross-section). */
  types: ObjectType[];
  rcs: RcsSize[];
  /** A country site has its simplified borders (lib/satranArea.ts); lat/lon is then its centre. */
  sites: { latDeg: number; lonDeg: number; radiusKm: number; area?: AreaShape }[];
  /** Per satellite: the user's own model values, or null for the generic ones. */
  own: (Partial<SatranModel> | null)[];
  sensors: SensorConfig[];
  t0: number;
  t1: number;
  stepS: number;
  model: SatranModel;
}

export type SatranScanResponse =
  | { type: "progress"; f: number }
  | { type: "done"; windows: SatranWindow[]; passes: SatranPass[]; darkSteps: number[]; steps: number }
  | { type: "error"; message: string };

const DEG = Math.PI / 180;
const post = (m: SatranScanResponse) => (self as unknown as Worker).postMessage(m);

self.onmessage = async (e: MessageEvent<SatranScanRequest>) => {
  if (e.data?.type !== "scan") return;
  try {
    post({ type: "done", ...(await scan(e.data)) });
  } catch (err) {
    post({ type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};

/** Local east and north, in the same (TEME) frame as the zenith `u`. */
function localAxes(u: ArrayLike<number>, E: Float64Array, N: Float64Array) {
  const n = Math.hypot(u[0], u[1]);
  if (n > 1e-9) {
    E[0] = -u[1] / n;
    E[1] = u[0] / n;
    E[2] = 0;
  } else {
    E[0] = 1;
    E[1] = 0;
    E[2] = 0;
  }
  N[0] = u[1] * E[2] - u[2] * E[1];
  N[1] = u[2] * E[0] - u[0] * E[2];
  N[2] = u[0] * E[1] - u[1] * E[0];
}

/** Elevation (deg), azimuth (deg) and range (km) of TEME position x, y, z seen from a site. */
function look(st: SiteState, E: Float64Array, N: Float64Array, x: number, y: number, z: number, out: Float64Array) {
  const dx = x - st.r[0];
  const dy = y - st.r[1];
  const dz = z - st.r[2];
  const rho = Math.hypot(dx, dy, dz);
  out[0] = Math.asin((dx * st.up[0] + dy * st.up[1] + dz * st.up[2]) / rho) / DEG;
  out[1] = ((Math.atan2(dx * E[0] + dy * E[1] + dz * E[2], dx * N[0] + dy * N[1] + dz * N[2]) / DEG) + 360) % 360;
  out[2] = rho;
}

async function scan(q: SatranScanRequest) {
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
  const nK = q.sensors.length;
  const kinds = Array.from(q.kinds, (k) => SATRAN_KINDS[k]);
  const ground = q.sites.map((s) => makeGroundSite(s.latDeg, s.lonDeg, 0));
  const rs = ground.map((g) => Math.hypot(g.ecef[0], g.ecef[1], g.ecef[2]));
  const disc = q.sites.map((s, j) => s.radiusKm / rs[j]);
  const states: SiteState[] = ground.map((g) => siteState(g, q.t0));
  const east = ground.map(() => new Float64Array(3));
  const north = ground.map(() => new Float64Array(3));
  const models = q.own.map((o) => (o ? sanitizeModel({ ...q.model, ...o }) : q.model));
  const minSun = models.map((m) => m.opticalMinSunDeg * DEG);
  const areas = q.sites.map((x) => x.area ?? null);
  const anyArea = areas.some(Boolean);
  const dd = new Float64Array(2);
  const win = new Float64Array(2);
  const lk = new Float64Array(3);

  // Our sensors: the Sensor tab's model on this slice (local indices 0..nS-1).
  const pseudo = q.types.map((type, k) => ({ index: k, type, rcs: q.rcs[k], meanMotion: 0 }) as unknown as SpaceObject);
  const sims = q.sensors.map((cfg) => new SensorSimulation(pseudo, cfg));
  const sStates: SiteState[] = sims.map((sim) => siteState(sim.ground, q.t0));
  const sEast = sims.map(() => new Float64Array(3));
  const sNorth = sims.map(() => new Float64Array(3));
  const darkSteps = new Array(nK).fill(0);
  const pv = new Float32Array(nS * 6);
  const openP: (SatranPass | null)[] = new Array(nS * nK).fill(null);
  const passes: SatranPass[] = [];

  const prev = new Float64Array(nS * nJ).fill(NaN); // access margin at the previous step (NaN: unknown)
  const open: (SatranWindow | null)[] = new Array(nS * nJ).fill(null);
  const out: SatranWindow[] = [];
  const step = q.stepS * 1000;
  const half = step / 2;
  const nT = Math.max(1, Math.floor((q.t1 - q.t0) / step) + 1);
  const every = Math.max(1, Math.floor(nT / 50));

  for (let k = 0; k < nT; k++) {
    const t = Math.min(q.t1, q.t0 + k * step);
    for (let j = 0; j < nJ; j++) localAxes(siteState(ground[j], t, states[j]).up, east[j], north[j]);
    // Earth-fixed rotation, for the country sites' borders.
    const th = anyArea ? gmst(t) : 0;
    const rc = Math.cos(th);
    const rsn = Math.sin(th);
    for (let s = 0; s < nS; s++) {
      const c = consts[s];
      let x = NaN;
      let y = NaN;
      let z = NaN;
      let vx = NaN;
      let vy = NaN;
      let vz = NaN;
      if (c) {
        try {
          const p = c.propagate((t - q.epochs[s]) / 60000);
          const r = p.position;
          const v = p.velocity;
          x = r[0];
          y = r[1];
          z = r[2];
          vx = v[0];
          vy = v[1];
          vz = v[2];
          p.free();
        } catch {
          // decayed or diverged: no access
        }
      }
      const o = s * 6;
      pv[o] = x;
      pv[o + 1] = y;
      pv[o + 2] = z;
      pv[o + 3] = vx;
      pv[o + 4] = vy;
      pv[o + 5] = vz;
      const rsat = Math.hypot(x, y, z);
      const kind = kinds[s];
      const mdl = models[s];
      for (let j = 0; j < nJ; j++) {
        const st = states[j];
        const slot = s * nJ + j;
        let m = NaN;
        if (rsat > rs[j]) {
          elevationWindow(kind, mdl, rs[j], rsat, win);
          const area = areas[j];
          if (area) {
            // A country: the nearest (and for a ring the farthest) point of its borders.
            const outer = centralAngle(rs[j], rsat, win[0]);
            const inner = win[1] < Math.PI / 2 - 1e-9 ? centralAngle(rs[j], rsat, win[1]) : NaN;
            areaDistances(area, (rc * x + rsn * y) / rsat, (-rsn * x + rc * y) / rsat, z / rsat, outer + 0.02, inner, dd);
            m = outer - dd[0];
            if (dd[1] === dd[1]) m = Math.min(m, dd[1] - inner);
          } else {
            const cosPsi = (x * st.r[0] + y * st.r[1] + z * st.r[2]) / (rsat * rs[j]);
            const psi = Math.acos(Math.max(-1, Math.min(1, cosPsi)));
            m = accessMargin(psi, rs[j], rsat, win[0], win[1], disc[j]);
          }
          // Daylight: at the site, or for a country beneath the satellite (its parts can be hours apart).
          if (kind === "optical") m = Math.min(m, (area ? Math.asin((x * st.sun[0] + y * st.sun[1] + z * st.sun[2]) / rsat) : st.sunElevation) - minSun[s]);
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
          look(st, east[j], north[j], x, y, z, lk);
          if (w.azStartDeg !== w.azStartDeg) w.azStartDeg = lk[1];
          w.azEndDeg = lk[1];
          w.endMs = t;
          if (lk[0] > w.maxElDeg) {
            w.maxElDeg = lk[0];
            w.tMaxMs = t;
          }
          if (lk[2] < w.minRangeKm) w.minRangeKm = lk[2];
        } else if (w) {
          if (pm > 0 && m === m) w.endMs = t - step + (step * pm) / (pm - m);
          out.push(w);
          open[slot] = null;
        }
      }
    }

    // Our sensors at this step: each detection extends (or opens) the satellite's pass.
    for (let n = 0; n < nK; n++) {
      const sim = sims[n];
      const res = sim.evaluate(t, pv);
      if (res.siteCondition === "dark") darkSteps[n]++;
      if (!sim.detectedList.length) continue;
      const st = siteState(sim.ground, t, sStates[n]);
      localAxes(st.up, sEast[n], sNorth[n]);
      const radar = sim.config.kind === "radar";
      const photometry = !radar && sim.config.usePhotometry;
      for (const s of sim.detectedList) {
        const slot = s * nK + n;
        const o = s * 6;
        look(st, sEast[n], sNorth[n], pv[o], pv[o + 1], pv[o + 2], lk);
        const best = radar ? snrMarginDb(sim.config.radar, sim.rcsOf(s), lk[2]) : photometry ? sim.lastMagnitude[s] : NaN;
        let p = openP[slot];
        if (p && t - half - p.endMs > PASS_MERGE_MS) {
          passes.push(p);
          p = null;
        }
        if (!p) {
          p = { i: q.ids[s], sensor: n, startMs: Math.max(q.t0, t - half), endMs: t, maxElDeg: -90, tMaxMs: t, azStartDeg: lk[1], azEndDeg: lk[1], minRangeKm: Infinity, best: NaN };
          openP[slot] = p;
        }
        p.endMs = Math.min(q.t1, t + half);
        p.azEndDeg = lk[1];
        if (lk[0] > p.maxElDeg) {
          p.maxElDeg = lk[0];
          p.tMaxMs = t;
        }
        if (lk[2] < p.minRangeKm) p.minRangeKm = lk[2];
        if (best === best && (p.best !== p.best || (radar ? best > p.best : best < p.best))) p.best = best;
      }
    }
    if (k % every === 0) post({ type: "progress", f: (k + 1) / nT });
  }
  for (const w of open) if (w) out.push(w);
  for (const p of openP) if (p) passes.push(p);
  for (const c of consts) c?.free();
  return { windows: out, passes, darkSteps, steps: nT };
}
