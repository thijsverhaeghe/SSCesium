// SATRAN scenario: the user's sites (a dot, a label and the radius on the ground)
// and the selected reconnaissance satellites, coloured by kind (optical, radar,
// SIGINT, early warning). A satellite inside one of its windows (margin included,
// as in the panel: it can observe a site now) is drawn larger and in full colour,
// and its orbit is drawn in the "scenario" orbit mode. The windows are computed by
// the panel (lib/satranScan.ts).

import * as Cesium from "cesium";
import { DEG } from "../astro";
import { hexToRgba, pack, unpack } from "../colors";
import type { SceneEngine } from "../engine";
import { KIND_HEX, MarginWindow, SATRAN_KINDS, SatranSat, SatranSite } from "../satran";
import type { OverlayFrame, ScenarioOverlay } from "./types";

export type SatranOthers = "dim" | "hide" | "show";
export const SITE_HEX = "#f1f5f9";
const C_SITE = Cesium.Color.fromCssColorString(SITE_HEX);
const C_LABEL_BG = Cesium.Color.fromCssColorString("rgba(10,16,28,0.75)");
const MAX_ORBITS = 40;

export class SatranOverlay implements ScenarioOverlay {
  private readonly engine: SceneEngine;
  private destroyed = false;
  /** Kind index per catalogue object (−1: not selected). */
  private kind: Int8Array;
  private inView: Uint8Array;
  private inViewList: number[] = [];
  private windows: MarginWindow[] = [];
  private maxWindowMs = 0;
  private others: SatranOthers = "dim";
  private lastMs = NaN;
  private dimKeys = new Map<number, number>();
  private readonly fullKeys = SATRAN_KINDS.map((k) => pack(hexToRgba(KIND_HEX[k])));
  private readonly softKeys = SATRAN_KINDS.map((k) => {
    const c = hexToRgba(KIND_HEX[k]);
    return pack([c[0], c[1], c[2], c[3] * 0.55]);
  });
  private sites: SatranSite[] = [];
  /** Bumped when the set of satellites in view changes. */
  revision = 0;

  private points: Cesium.PointPrimitiveCollection;
  private labels: Cesium.LabelCollection;
  private lines: Cesium.PolylineCollection;

  constructor(engine: SceneEngine) {
    this.engine = engine;
    const n = engine.catalogObjects.length;
    this.kind = new Int8Array(n).fill(-1);
    this.inView = new Uint8Array(n);
    const prims = engine.viewer.scene.primitives;
    this.lines = prims.add(new Cesium.PolylineCollection());
    this.points = prims.add(new Cesium.PointPrimitiveCollection());
    this.labels = prims.add(new Cesium.LabelCollection());
  }

  // ------------------------------------------------------------------ inputs

  setSites(sites: SatranSite[]) {
    this.sites = sites;
    this.points.removeAll();
    this.labels.removeAll();
    this.lines.removeAll();
    for (const s of sites) {
      const alpha = s.enabled ? 1 : 0.4;
      const pos = Cesium.Cartesian3.fromDegrees(s.lonDeg, s.latDeg, 1500);
      this.points.add({ position: pos, pixelSize: 9, color: C_SITE.withAlpha(alpha), outlineColor: C_LABEL_BG, outlineWidth: 2 });
      this.labels.add({
        position: pos,
        text: s.enabled ? s.name : `${s.name} (off)`,
        font: "600 12px system-ui, sans-serif",
        fillColor: C_SITE.withAlpha(alpha),
        showBackground: true,
        backgroundColor: C_LABEL_BG,
        pixelOffset: new Cesium.Cartesian2(10, 0),
        horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
        verticalOrigin: Cesium.VerticalOrigin.CENTER,
      });
      if (s.radiusKm > 0) {
        this.lines.add({
          positions: circle(s.latDeg, s.lonDeg, s.radiusKm),
          width: 1.5,
          material: Cesium.Material.fromType("Color", { color: C_SITE.withAlpha(0.75 * alpha) }),
        });
      }
    }
  }

  setThreats(sats: SatranSat[]) {
    const changed: number[] = [];
    const next = new Int8Array(this.kind.length).fill(-1);
    for (const s of sats) if (s.i < next.length) next[s.i] = SATRAN_KINDS.indexOf(s.kind);
    for (let i = 0; i < next.length; i++) if (next[i] !== this.kind[i]) changed.push(i);
    this.kind = next;
    if (changed.length) {
      this.engine.markColorsDirty(changed);
      if (this.others === "hide") this.engine.refreshVisibility();
    }
  }

  /** The windows with their margin (a..b), as the panel shows them. */
  setWindows(windows: MarginWindow[]) {
    this.windows = windows.slice().sort((x, y) => x.a - y.a);
    this.maxWindowMs = this.windows.reduce((m, w) => Math.max(m, w.b - w.a), 0);
    this.lastMs = NaN;
  }

  setOthers(others: SatranOthers) {
    if (others === this.others) return;
    this.others = others;
    this.engine.markColorsDirty();
    this.engine.refreshVisibility();
  }

  /** Catalogue indices of the selected satellites that can observe a site now. */
  inViewNow(): number[] {
    return this.inViewList;
  }

  // ------------------------------------------------------- object appearance

  visible(i: number): boolean {
    return this.others !== "hide" || this.kind[i] >= 0;
  }

  forceShow(i: number): boolean {
    return this.kind[i] >= 0;
  }

  color(i: number): number {
    const k = this.kind[i];
    if (k >= 0) return this.inView[i] ? this.fullKeys[k] : this.softKeys[k];
    if (this.others !== "dim") return 0;
    const base = this.engine.basePacked[i];
    let key = this.dimKeys.get(base);
    if (key === undefined) {
      const c = unpack(base, { red: 0, green: 0, blue: 0, alpha: 0 });
      key = pack([c.red, c.green, c.blue, c.alpha * 0.2]);
      this.dimKeys.set(base, key);
    }
    return key;
  }

  size(i: number, base: number): number {
    if (this.inView[i]) return base + 4;
    return this.kind[i] >= 0 ? base + 1 : base;
  }

  orbitCandidates(): number[] {
    return this.inViewList.slice(0, MAX_ORBITS);
  }

  update(frame: OverlayFrame) {
    if (Math.abs(frame.ms - this.lastMs) < 500) return;
    this.lastMs = frame.ms;
    const t = frame.ms;
    const now = new Set<number>();
    // Windows are sorted by start: those that started up to the longest window ago.
    let hi = upperBound(this.windows, t);
    while (--hi >= 0) {
      const w = this.windows[hi];
      if (w.a < t - this.maxWindowMs) break;
      if (w.b >= t && this.kind[w.i] >= 0) now.add(w.i);
    }
    const changed: number[] = [];
    for (const i of this.inViewList) if (!now.has(i)) changed.push(i);
    for (const i of now) if (!this.inView[i]) changed.push(i);
    if (!changed.length) return;
    for (const i of changed) this.inView[i] = now.has(i) ? 1 : 0;
    this.inViewList = Array.from(now);
    this.revision++;
    this.engine.markColorsDirty(changed);
    this.engine.markOrbitsDirty();
  }

  // ------------------------------------------------------------------ camera

  flyToSites(flat: boolean) {
    const on = this.sites.filter((s) => s.enabled);
    const list = on.length ? on : this.sites;
    if (!list.length) return;
    this.engine.unlockCamera();
    const cam = this.engine.viewer.camera;
    if (list.length === 1 && !flat) {
      const s = list[0];
      cam.flyTo({ destination: Cesium.Cartesian3.fromDegrees(s.lonDeg, s.latDeg, 7.5e6), duration: 1.5 });
      return;
    }
    const pad = flat ? 14 : 18;
    const lat = list.map((s) => s.latDeg);
    const lon = list.map((s) => s.lonDeg);
    cam.flyTo({
      destination: Cesium.Rectangle.fromDegrees(
        Math.max(-180, Math.min(...lon) - pad),
        Math.max(-85, Math.min(...lat) - pad),
        Math.min(180, Math.max(...lon) + pad),
        Math.min(85, Math.max(...lat) + pad)
      ),
      duration: 1.5,
    });
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    const prims = this.engine.viewer.scene.primitives;
    for (const p of [this.lines, this.points, this.labels]) prims.remove(p);
  }
}

/** First index whose window starts after t. */
function upperBound(ws: MarginWindow[], t: number): number {
  let lo = 0;
  let hi = ws.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ws[mid].a <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** A circle of the given radius on the ground (1.5 km up, above the imagery). */
function circle(latDeg: number, lonDeg: number, radiusKm: number): Cesium.Cartesian3[] {
  const lat = latDeg * DEG;
  const lon = lonDeg * DEG;
  const d = radiusKm / 6371.0088;
  const out: Cesium.Cartesian3[] = [];
  for (let a = 0; a <= 360; a += 4) {
    const az = a * DEG;
    const lat2 = Math.asin(Math.sin(lat) * Math.cos(d) + Math.cos(lat) * Math.sin(d) * Math.cos(az));
    const lon2 = lon + Math.atan2(Math.sin(az) * Math.sin(d) * Math.cos(lat), Math.cos(d) - Math.sin(lat) * Math.sin(lat2));
    out.push(Cesium.Cartesian3.fromRadians(lon2, lat2, 1500));
  }
  return out;
}
