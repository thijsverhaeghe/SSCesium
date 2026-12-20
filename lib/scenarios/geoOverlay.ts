// GEO belt scenario: every object in the GEO regime, a ring at the
// geostationary radius with longitude marks, and a waterfall plot (longitude
// against time, Components/WaterfallPlot.tsx) computed here by propagating the
// catalogue over a time window in the background. Objects of interest are
// highlighted on the globe and in the plot alike, and the other objects can be
// dimmed or hidden in both; the plot's longitude range is marked on the ring.

import * as Cesium from "cesium";
import { gmst } from "../astro";
import { hexToRgba, pack, unpack } from "../colors";
import type { SceneEngine } from "../engine";
import type { OverlayFrame, ScenarioOverlay } from "./types";

export const GEO_RADIUS_KM = 42164.17;
export type DriftClass = "kept" | "east" | "west" | "unknown";
export const DRIFT_HEX: Record<DriftClass, string> = {
  kept: "#3ddc84",
  east: "#ff9f1c",
  west: "#c77dff",
  unknown: "#8b98ab",
};
export const DRIFT_LABEL: Record<DriftClass, string> = {
  kept: "Station-kept (drift < 0.1°/day)",
  east: "Drifting east",
  west: "Drifting west",
  unknown: "Unknown",
};
export const INTEREST_HEX = "#7df9ff";
const KEPT_LIMIT = 0.1; // °/day

export type GeoOthers = "show" | "dim" | "hide";

export interface GeoSettings {
  colorBy: "drift" | "display";
  showRing: boolean;
  /** The objects that are not of interest, on the globe and in the plot (only when objects of interest are set). */
  others: GeoOthers;
}

export const DEFAULT_GEO_SETTINGS: GeoSettings = { colorBy: "drift", showRing: true, others: "dim" };

/** How the other objects are shown: as set, or "show" while there are no objects of interest. */
export const effectiveOthers = (others: GeoOthers, interestCount: number): GeoOthers => (interestCount > 0 ? others : "show");

/** Longitudes (degrees east, −180…180; NaN = no position) of the GEO objects at regular times. */
export interface Waterfall {
  t0: number;
  step: number;
  nT: number;
  ids: number[]; // catalogue indices
  /** lon[j * nT + k]: object ids[j] at t0 + k·step. */
  lon: Float32Array;
  /** Mean drift over the window (°/day, east positive). */
  drift: Float32Array;
  cls: DriftClass[];
  /** Index of a catalogue object in ids (−1: not in the waterfall). */
  slot: Int32Array;
}

export const wrapLon = (l: number) => ((((l + 180) % 360) + 360) % 360) - 180;

/** Longitude of slot j at time t, interpolated across the dateline (NaN outside the window). */
export function lonAt(wf: Waterfall, j: number, t: number): number {
  const f = (t - wf.t0) / wf.step;
  if (f < 0 || f > wf.nT - 1) return NaN;
  const k = Math.min(wf.nT - 2, Math.floor(f));
  const a = wf.lon[j * wf.nT + k];
  const b = wf.lon[j * wf.nT + k + 1];
  if (a !== a) return b;
  if (b !== b) return a;
  let d = b - a;
  if (d > 180) d -= 360;
  else if (d < -180) d += 360;
  return wrapLon(a + d * (f - k));
}

export class GeoOverlay implements ScenarioOverlay {
  private readonly engine: SceneEngine;
  private settings: GeoSettings;
  private interest: number[] = [];
  private isInterest: Uint8Array;
  readonly isGeo: Uint8Array;
  readonly geoIds: number[] = [];
  private destroyed = false;
  private dimKeys = new Map<number, number>();
  private driftKeys: Record<DriftClass, number>;

  waterfall: Waterfall | null = null;
  revision = 0;
  private job: { cancel: () => void } | null = null;

  private ring: Cesium.PolylineCollection;
  private ringLabels: Cesium.LabelCollection;
  private arc: Cesium.PolylineCollection;
  private labels: Cesium.LabelCollection;
  private labelPool: Cesium.Label[] = [];
  private lonRange: [number, number] = [-180, 180];
  private lastLabelMs = 0;

  constructor(engine: SceneEngine, settings: GeoSettings) {
    this.engine = engine;
    this.settings = { ...settings };
    const objects = engine.catalogObjects;
    this.isGeo = new Uint8Array(objects.length);
    this.isInterest = new Uint8Array(objects.length);
    for (const o of objects) {
      if (o.regime === "GEO") {
        this.isGeo[o.index] = 1;
        this.geoIds.push(o.index);
      }
    }
    this.driftKeys = {
      kept: pack(hexToRgba(DRIFT_HEX.kept)),
      east: pack(hexToRgba(DRIFT_HEX.east)),
      west: pack(hexToRgba(DRIFT_HEX.west)),
      unknown: pack(hexToRgba(DRIFT_HEX.unknown)),
    };
    const prims = engine.viewer.scene.primitives;
    this.ring = prims.add(new Cesium.PolylineCollection());
    this.ringLabels = prims.add(new Cesium.LabelCollection());
    this.arc = prims.add(new Cesium.PolylineCollection());
    this.labels = prims.add(new Cesium.LabelCollection());
    this.buildRing();
    this.buildArc();
  }

  // -------------------------------------------------------------------------
  // Settings

  setSettings(next: GeoSettings) {
    const prev = this.settings;
    this.settings = { ...next };
    if (prev.colorBy !== next.colorBy || prev.others !== next.others) this.engine.markColorsDirty();
    if (prev.others !== next.others) this.engine.refreshVisibility();
    this.ring.show = next.showRing;
    this.ringLabels.show = next.showRing;
    this.arc.show = next.showRing;
  }

  setInterest(ids: number[]) {
    this.isInterest.fill(0);
    for (const i of ids) this.isInterest[i] = 1;
    this.interest = ids.slice();
    this.engine.markColorsDirty();
    this.engine.refreshVisibility();
    this.engine.markOrbitsDirty();
    this.lastLabelMs = 0;
  }

  /** The longitude range shown in the plot, marked on the ring. */
  setLonRange(range: [number, number]) {
    if (range[0] === this.lonRange[0] && range[1] === this.lonRange[1]) return;
    this.lonRange = [range[0], range[1]];
    this.buildArc();
  }

  driftClass(i: number): DriftClass {
    const wf = this.waterfall;
    if (!wf) return "unknown";
    const j = wf.slot[i];
    return j >= 0 ? wf.cls[j] : "unknown";
  }

  // -------------------------------------------------------------------------
  // Waterfall: the whole catalogue is propagated to each time in the background
  // (a few epochs per frame) and the longitudes of the GEO objects are kept.

  computeWaterfall(startMs: number, endMs: number, onProgress?: (f: number) => void): Promise<Waterfall> {
    this.job?.cancel();
    const span = Math.max(3600e3, endMs - startMs);
    const nT = Math.max(48, Math.min(480, Math.round(span / (30 * 60e3)) + 1));
    const step = span / (nT - 1);
    const times = Array.from({ length: nT }, (_, k) => startMs + k * step);
    const ids = this.geoIds.slice();
    const lon = new Float32Array(ids.length * nT).fill(NaN);
    const job = this.engine.runScan(
      times,
      (t, pv) => {
        const k = Math.round((t - startMs) / step);
        const th = gmst(t);
        const c = Math.cos(th);
        const s = Math.sin(th);
        for (let j = 0; j < ids.length; j++) {
          const o = ids[j] * 6;
          const x = pv[o];
          if (x !== x) continue;
          const y = pv[o + 1];
          lon[j * nT + k] = (Math.atan2(-s * x + c * y, c * x + s * y) * 180) / Math.PI;
        }
      },
      onProgress
    );
    this.job = job;
    return job.promise.then(() => {
      if (this.job === job) this.job = null;
      const wf = finishWaterfall(startMs, step, nT, ids, lon, this.engine.catalogObjects.length);
      if (!this.destroyed) {
        this.waterfall = wf;
        this.revision++;
        if (this.settings.colorBy === "drift") this.engine.markColorsDirty();
      }
      return wf;
    });
  }

  cancelWaterfall() {
    this.job?.cancel();
    this.job = null;
  }

  // -------------------------------------------------------------------------
  // Hooks

  color(i: number): number {
    const dim = effectiveOthers(this.settings.others, this.interest.length) === "dim" && !this.isInterest[i];
    let key = 0;
    if (this.settings.colorBy === "drift" && this.isGeo[i]) key = this.driftKeys[this.driftClass(i)];
    if (!dim) return key;
    const base = key || this.engine.basePacked[i];
    let d = this.dimKeys.get(base);
    if (d === undefined) {
      const c = unpack(base, { red: 0, green: 0, blue: 0, alpha: 0 });
      d = pack([c.red, c.green, c.blue, c.alpha * 0.25]);
      this.dimKeys.set(base, d);
    }
    return d;
  }

  size(i: number, base: number): number {
    return this.isInterest[i] ? base + 4 : base;
  }

  visible(i: number): boolean {
    return this.isInterest[i] === 1 || effectiveOthers(this.settings.others, this.interest.length) !== "hide";
  }

  forceShow(i: number): boolean {
    return this.isInterest[i] === 1;
  }

  orbitCandidates(): number[] {
    return this.interest.slice();
  }

  pick(): number | null {
    return null;
  }

  setViewMode() {
    // The ring and labels are Earth-fixed positions: valid on the globe and the map.
  }

  update(frame: OverlayFrame) {
    if (this.destroyed || !frame.positionsChanged) return;
    const now = performance.now();
    if (now - this.lastLabelMs < 150) return;
    this.lastLabelMs = now;
    const objects = this.engine.catalogObjects;
    const { pv, rotC: c, rotS: s } = frame;
    while (this.labelPool.length < this.interest.length) {
      this.labelPool.push(
        this.labels.add({
          position: Cesium.Cartesian3.fromDegrees(0, 0, 0),
          text: "",
          font: "600 12px system-ui, sans-serif",
          fillColor: Cesium.Color.fromCssColorString(INTEREST_HEX),
          showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString("rgba(10,16,28,0.8)"),
          backgroundPadding: new Cesium.Cartesian2(6, 3),
          pixelOffset: new Cesium.Cartesian2(10, -10),
          horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
          verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
          show: false,
        })
      );
    }
    for (let k = 0; k < this.labelPool.length; k++) {
      const label = this.labelPool[k];
      const i = this.interest[k];
      const o = i !== undefined ? i * 6 : -1;
      if (i === undefined || pv[o] !== pv[o]) {
        label.show = false;
        continue;
      }
      const x = pv[o];
      const y = pv[o + 1];
      const xf = c * x + s * y;
      const yf = -s * x + c * y;
      const lon = (Math.atan2(yf, xf) * 180) / Math.PI;
      label.position = new Cesium.Cartesian3(xf * 1000, yf * 1000, pv[o + 2] * 1000);
      label.text = `${objects[i]?.name ?? ""} · ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? "E" : "W"}`;
      label.show = true;
    }
  }

  // -------------------------------------------------------------------------
  // Ring at the geostationary radius, with marks every 10° and labels every 30°

  private buildRing() {
    const R = GEO_RADIUS_KM * 1000;
    const at = (lonDeg: number, r = R) => {
      const l = (lonDeg * Math.PI) / 180;
      return new Cesium.Cartesian3(r * Math.cos(l), r * Math.sin(l), 0);
    };
    const pts: Cesium.Cartesian3[] = [];
    for (let l = -180; l <= 180; l += 1) pts.push(at(l));
    const ringColor = Cesium.Color.fromCssColorString("#4cc9f0").withAlpha(0.35);
    this.ring.add({ positions: pts, width: 1.2, material: Cesium.Material.fromType("Color", { color: ringColor }) });
    for (let l = -180; l < 180; l += 10) {
      const major = l % 30 === 0;
      const d = (major ? 1400 : 700) * 1000;
      this.ring.add({
        positions: [at(l, R - d), at(l, R + d)],
        width: major ? 1.5 : 1,
        material: Cesium.Material.fromType("Color", { color: ringColor.withAlpha(major ? 0.7 : 0.4) }),
      });
      if (major) {
        this.ringLabels.add({
          position: at(l, R + 2600e3),
          text: l === 0 ? "0°" : l === -180 ? "180°" : `${Math.abs(l)}°${l > 0 ? "E" : "W"}`,
          font: "500 11px system-ui, sans-serif",
          fillColor: Cesium.Color.fromCssColorString("#9fdcf0"),
          horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
          verticalOrigin: Cesium.VerticalOrigin.CENTER,
        });
      }
    }
    this.ring.show = this.settings.showRing;
    this.ringLabels.show = this.settings.showRing;
  }

  private buildArc() {
    this.arc.removeAll();
    const [a, b] = this.lonRange;
    if (b - a >= 359.5) return; // the whole belt: nothing to mark
    const R = GEO_RADIUS_KM * 1000;
    const pts: Cesium.Cartesian3[] = [];
    const n = Math.max(2, Math.ceil(b - a) + 1);
    for (let k = 0; k < n; k++) {
      const l = ((a + ((b - a) * k) / (n - 1)) * Math.PI) / 180;
      pts.push(new Cesium.Cartesian3(R * Math.cos(l), R * Math.sin(l), 0));
    }
    this.arc.add({ positions: pts, width: 4, material: Cesium.Material.fromType("Color", { color: Cesium.Color.fromCssColorString("#4cc9f0").withAlpha(0.9) }) });
    this.arc.show = this.settings.showRing;
  }

  /** Camera on the belt between two longitudes (the whole belt: from above the North Pole). */
  flyToLonRange(range: [number, number], flat: boolean) {
    const cam = this.engine.viewer.camera;
    this.engine.unlockCamera();
    const [a, b] = range;
    const span = Math.max(1, b - a);
    const mid = wrapLon((a + b) / 2);
    if (flat) {
      const canvas = this.engine.viewer.scene.canvas;
      const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
      const halfLon = Math.min(180, span / 2 + 2);
      const halfLat = Math.min(80, Math.max(8, halfLon / aspect));
      cam.flyTo({ destination: Cesium.Rectangle.fromDegrees(mid - halfLon, -halfLat, mid + halfLon, halfLat), duration: 1.2 });
      return;
    }
    if (span >= 200) {
      cam.flyTo({
        destination: Cesium.Cartesian3.fromDegrees(mid, 89.9, 1.55e8),
        orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
        duration: 1.6,
      });
      return;
    }
    const R = GEO_RADIUS_KM;
    const chord = 2 * R * Math.sin(((span / 2) * Math.PI) / 180);
    const target = Cesium.Cartesian3.fromDegrees(mid, 0, (R - 6378.137) * 1000);
    const dist = Math.max(1.2e7, ((chord / 2 / Math.tan(Math.PI / 6)) * 1.25 + 4000) * 1000);
    cam.flyToBoundingSphere(new Cesium.BoundingSphere(target, 1), {
      // Above the belt, looking down at it and at the Earth behind: east to the right.
      offset: new Cesium.HeadingPitchRange(0, -72 * (Math.PI / 180), dist),
      duration: 1.6,
    });
  }

  destroy() {
    this.destroyed = true;
    this.job?.cancel();
    const prims = this.engine.viewer.scene.primitives;
    for (const p of [this.ring, this.ringLabels, this.arc, this.labels]) prims.remove(p);
  }
}

function finishWaterfall(t0: number, step: number, nT: number, ids: number[], lon: Float32Array, n: number): Waterfall {
  const drift = new Float32Array(ids.length).fill(NaN);
  const cls: DriftClass[] = new Array(ids.length).fill("unknown");
  const slot = new Int32Array(n).fill(-1);
  for (let j = 0; j < ids.length; j++) {
    slot[ids[j]] = j;
    // Unwrapped longitude change between the first and last valid samples.
    let first = -1;
    let acc = 0;
    let prev = NaN;
    let last = -1;
    for (let k = 0; k < nT; k++) {
      const v = lon[j * nT + k];
      if (v !== v) continue;
      if (first < 0) first = k;
      else {
        let d = v - prev;
        if (d > 180) d -= 360;
        else if (d < -180) d += 360;
        acc += d;
      }
      prev = v;
      last = k;
    }
    if (first >= 0 && last > first) {
      const days = ((last - first) * step) / 86400e3;
      const r = acc / days;
      drift[j] = r;
      cls[j] = Math.abs(r) <= KEPT_LIMIT ? "kept" : r > 0 ? "east" : "west";
    }
  }
  return { t0, step, nT, ids, lon, drift, cls, slot };
}
