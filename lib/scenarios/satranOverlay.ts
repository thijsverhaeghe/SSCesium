// SATRAN scenario: markers (the user's sites with their radius on the ground, or our
// sensors) and the selected reconnaissance satellites, coloured by kind (optical,
// radar, SIGINT, early warning). A satellite inside one of its windows (as in the
// panel: it can observe a site now, margin included; or one of our sensors can
// detect it now) is drawn larger and in full colour, with its orbit in the
// "scenario" orbit mode and a line of sight from the site or sensor. The windows are
// computed by the panel (lib/satranScan.ts).
// Also: coverage rings around the sites or sensors (where the point beneath a satellite
// must be, for a typical altitude), and pass strips: for the windows now (or in the next
// hours), the ground track and the strip of ground the satellite can observe (warnings),
// or the ground track while our sensor sees it.

import * as Cesium from "cesium";
import { DEG, gmst } from "../astro";
import { hexToRgba, pack, unpack } from "../colors";
import type { SceneEngine } from "../engine";
import { DEFAULT_SATRAN_MODEL, KIND_HEX, SATRAN_KINDS, SatranModel, SatranSat, SatranSite, accessRing, sanitizeModel } from "../satran";
import { geodeticLatDeg, geodeticUnit } from "../satranArea";
import type { OverlayFrame, ScenarioOverlay } from "./types";

export type SatranOthers = "dim" | "hide" | "show";
export const SITE_HEX = "#f1f5f9";
const C_SITE = Cesium.Color.fromCssColorString(SITE_HEX);
const C_LABEL_BG = Cesium.Color.fromCssColorString("rgba(10,16,28,0.75)");
const MAX_ORBITS = 40;
const MAX_LINES = 30;
const MAX_STRIPS = 12;
const STRIP_AHEAD_MS = 3 * 3600e3;
const R_SPHERE = 6371.0088;

/** A coverage ring around a site or sensor (Earth central angles, rad). */
export interface OverlayRing {
  latDeg: number;
  lonDeg: number;
  outerRad: number;
  innerRad: number;
  color: string;
  label: string;
}

/** Pass strips: none, those in progress, or also those starting within 3 hours. */
export type StripMode = "off" | "now" | "next";

/** A window as the overlay needs it: satellite, the anchor it is seen from, a..b. */
export interface OverlayWindow {
  i: number;
  site: number;
  a: number;
  b: number;
}

/** Where a line of sight starts: a site or sensor. */
export interface OverlayAnchor {
  latDeg: number;
  lonDeg: number;
}

export class SatranOverlay implements ScenarioOverlay {
  private readonly engine: SceneEngine;
  private destroyed = false;
  /** Kind index per catalogue object (−1: not selected). */
  private kind: Int8Array;
  private inView: Uint8Array;
  private inViewList: number[] = [];
  private windows: OverlayWindow[] = [];
  private anchors: Cesium.Cartesian3[] = [];
  /** In view now: [anchor, satellite] pairs, imaging kinds first. */
  private pairs: [number, number][] = [];
  private showLines = true;
  private linesDirty = true;
  private sightPool: Cesium.Polyline[] = [];
  private outlines: Map<string, Float64Array[]> = new Map();
  private ringLines: Cesium.PolylineCollection;
  private ringLabels: Cesium.LabelCollection;
  private stripLines: Cesium.PolylineCollection;
  private stripLabels: Cesium.LabelCollection;
  private stripMode: StripMode = "now";
  /** Swath (warnings: the ground a satellite can observe) or the ground track only (our sensors). */
  private swath = true;
  private model: SatranModel = DEFAULT_SATRAN_MODEL;
  private own = new Map<number, Partial<SatranModel>>();
  private stripKeys = "";
  private stripCache = new Map<string, StripGeom | null>();
  private readonly sightColors = SATRAN_KINDS.map((k) => Cesium.Color.fromCssColorString(KIND_HEX[k]).withAlpha(0.8));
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
  private sight: Cesium.PolylineCollection;

  constructor(engine: SceneEngine) {
    this.engine = engine;
    const n = engine.catalogObjects.length;
    this.kind = new Int8Array(n).fill(-1);
    this.inView = new Uint8Array(n);
    const prims = engine.viewer.scene.primitives;
    this.lines = prims.add(new Cesium.PolylineCollection());
    this.sight = prims.add(new Cesium.PolylineCollection());
    this.ringLines = prims.add(new Cesium.PolylineCollection());
    this.ringLabels = prims.add(new Cesium.LabelCollection());
    this.stripLines = prims.add(new Cesium.PolylineCollection());
    this.stripLabels = prims.add(new Cesium.LabelCollection());
    this.points = prims.add(new Cesium.PointPrimitiveCollection());
    this.labels = prims.add(new Cesium.LabelCollection());
  }

  // ------------------------------------------------------------------ inputs

  /** `outlines`: the borders to draw for country sites ([lon, lat, …] rings), by site id. */
  setSites(sites: SatranSite[], outlines?: Map<string, Float64Array[]>) {
    this.sites = sites;
    if (outlines) this.outlines = outlines;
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
      const outline = s.area ? this.outlines.get(s.id) : undefined;
      if (outline) {
        for (const ring of outline) {
          const pts: Cesium.Cartesian3[] = [];
          for (let k = 0; k < ring.length; k += 2) pts.push(Cesium.Cartesian3.fromDegrees(ring[k], ring[k + 1], 1500));
          if (pts.length > 1) pts.push(pts[0]);
          this.lines.add({ positions: pts, width: 1.5, material: Cesium.Material.fromType("Color", { color: C_SITE.withAlpha(0.75 * alpha) }) });
        }
      } else if (s.radiusKm > 0) {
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
    this.own = new Map(sats.filter((s) => s.own).map((s) => [s.i, s.own!]));
    this.stripCache.clear();
    this.stripKeys = "";
    for (let i = 0; i < next.length; i++) if (next[i] !== this.kind[i]) changed.push(i);
    this.kind = next;
    if (changed.length) {
      this.engine.markColorsDirty(changed);
      if (this.others === "hide") this.engine.refreshVisibility();
    }
  }

  /** The windows as the panel shows them (with the margin), or our sensors' passes. */
  setWindows(windows: OverlayWindow[]) {
    this.windows = windows.slice().sort((x, y) => x.a - y.a);
    this.maxWindowMs = this.windows.reduce((m, w) => Math.max(m, w.b - w.a), 0);
    this.lastMs = NaN;
    this.stripCache.clear();
    this.stripKeys = "";
  }

  /** The start of each window's line of sight, by `window.site`. */
  setAnchors(anchors: OverlayAnchor[]) {
    this.anchors = anchors.map((a) => Cesium.Cartesian3.fromDegrees(a.lonDeg, a.latDeg, 1500));
    this.lastMs = NaN;
    this.linesDirty = true;
  }

  /** Rings around the sites or sensors (replaces those drawn). */
  setRings(rings: OverlayRing[]) {
    this.ringLines.removeAll();
    this.ringLabels.removeAll();
    rings.forEach((r, k) => {
      const color = Cesium.Color.fromCssColorString(r.color);
      const centre = new Float64Array(3);
      geodeticUnit(r.latDeg, r.lonDeg, centre);
      for (const [rad, alpha] of [
        [r.outerRad, 0.85],
        [r.innerRad, 0.6],
      ] as const) {
        if (!(rad > 1e-4)) continue;
        for (const piece of capCircle(centre, rad)) {
          this.ringLines.add({ positions: piece, width: 1.5, material: Cesium.Material.fromType("PolylineDash", { color: color.withAlpha(alpha), dashLength: 14 }) });
        }
      }
      // Label on the outer ring, on the side facing the equator (towards the middle of the view),
      // a different bearing for each ring so that they do not overlap.
      const at = pointAt(centre, r.outerRad, ((r.latDeg >= 0 ? 180 : 0) + ((k % 2 ? -1 : 1) * Math.ceil(k / 2) * 23)) * DEG);
      this.ringLabels.add({
        position: at,
        text: r.label,
        font: "600 11px system-ui, sans-serif",
        fillColor: color,
        showBackground: true,
        backgroundColor: C_LABEL_BG,
        pixelOffset: new Cesium.Cartesian2(6, 0),
        horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
        verticalOrigin: Cesium.VerticalOrigin.CENTER,
      });
    });
  }

  /** Pass strips: which, and whether with the observable ground (warnings) or the track only. */
  setStrips(mode: StripMode, swath: boolean, model: SatranModel) {
    if (mode === this.stripMode && swath === this.swath && model === this.model) return;
    this.stripMode = mode;
    this.swath = swath;
    this.model = model;
    this.stripCache.clear();
    this.stripKeys = "";
    this.lastMs = NaN;
    if (mode === "off") {
      this.stripLines.removeAll();
      this.stripLabels.removeAll();
    }
  }

  setLinesOfSight(on: boolean) {
    this.showLines = on;
    this.linesDirty = true;
    if (!on) for (const l of this.sightPool) l.show = false;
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
    // Twice a second of simulated time, and at once after new inputs (lastMs NaN).
    if (!(Math.abs(frame.ms - this.lastMs) < 500)) this.refreshInView(frame.ms);
    if (this.showLines && (frame.positionsChanged || this.linesDirty)) this.drawLines(frame);
  }

  private refreshInView(t: number) {
    this.lastMs = t;
    const now = new Set<number>();
    const pairs: [number, number][] = [];
    const seen = new Set<string>();
    // Windows are sorted by start: those that started up to the longest window ago.
    let hi = upperBound(this.windows, t);
    while (--hi >= 0) {
      const w = this.windows[hi];
      if (w.a < t - this.maxWindowMs) break;
      if (w.b < t || this.kind[w.i] < 0) continue;
      now.add(w.i);
      const key = `${w.site}:${w.i}`;
      if (!seen.has(key)) {
        seen.add(key);
        pairs.push([w.site, w.i]);
      }
    }
    // Imaging first (SIGINT and early warning are in view most of the time).
    pairs.sort((x, y) => this.kind[x[1]] - this.kind[y[1]]);
    this.refreshStrips(t);
    if (pairs.length !== this.pairs.length || pairs.some((p, k) => p[0] !== this.pairs[k][0] || p[1] !== this.pairs[k][1])) {
      this.pairs = pairs;
      this.linesDirty = true;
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

  /** One strip per satellite: its window now (or the next one within 3 h), imaging first, at most MAX_STRIPS. */
  private refreshStrips(t: number) {
    if (this.stripMode === "off") return;
    const ahead = this.stripMode === "next" ? STRIP_AHEAD_MS : 0;
    const pick = new Map<number, OverlayWindow>();
    let hi = upperBound(this.windows, t + ahead);
    while (--hi >= 0) {
      const w = this.windows[hi];
      if (w.a < t - this.maxWindowMs) break;
      if (w.b < t || this.kind[w.i] < 0 || w.b - w.a > 3 * 3600e3) continue;
      const cur = pick.get(w.i);
      if (!cur || w.a < cur.a) pick.set(w.i, w);
    }
    const list = Array.from(pick.values())
      .sort((x, y) => (x.a <= t ? 0 : 1) - (y.a <= t ? 0 : 1) || this.kind[x.i] - this.kind[y.i] || x.a - y.a)
      .slice(0, MAX_STRIPS);
    const keys = list.map((w) => `${w.i}:${w.a}:${w.b}`).join("|");
    if (keys === this.stripKeys) return;
    this.stripKeys = keys;
    this.stripLines.removeAll();
    this.stripLabels.removeAll();
    const objects = this.engine.catalogObjects;
    for (const w of list) {
      const key = `${w.i}:${w.a}:${w.b}`;
      let g = this.stripCache.get(key);
      if (g === undefined) {
        g = this.buildStrip(w);
        this.stripCache.set(key, g);
      }
      if (!g) continue;
      const k = this.kind[w.i];
      const color = Cesium.Color.fromCssColorString(KIND_HEX[SATRAN_KINDS[k] ?? "optical"]);
      const now = w.a <= t;
      for (const piece of g.track) this.stripLines.add({ positions: piece, width: now ? 3 : 2, material: Cesium.Material.fromType("Color", { color: color.withAlpha(now ? 0.95 : 0.6) }) });
      for (const edge of g.edges)
        for (const piece of edge)
          this.stripLines.add({ positions: piece, width: 1.25, material: Cesium.Material.fromType("PolylineDash", { color: color.withAlpha(now ? 0.75 : 0.45), dashLength: 10 }) });
      const at = new Date(w.a).toISOString().slice(11, 16);
      this.stripLabels.add({
        position: g.start,
        text: `${objects[w.i]?.name ?? w.i} ${at}`,
        font: "600 11px system-ui, sans-serif",
        fillColor: color,
        showBackground: true,
        backgroundColor: C_LABEL_BG,
        pixelOffset: new Cesium.Cartesian2(6, -6),
        horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
        verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
      });
    }
  }

  /** The ground track over the window and, for warnings, the edges of the ground it can observe. */
  private buildStrip(w: OverlayWindow): StripGeom | null {
    const prop = this.engine.propagator;
    const kind = SATRAN_KINDS[this.kind[w.i]];
    if (!prop || !kind) return null;
    const dur = Math.max(1000, w.b - w.a);
    const n = Math.min(91, Math.max(3, Math.ceil(dur / 10e3) + 1));
    const step = dur / (n - 1);
    const path = prop.samplePath(w.i, w.a, step, n);
    const u: number[][] = [];
    const alt: number[] = [];
    for (let k = 0; k < n; k++) {
      const x = path[3 * k];
      if (x !== x) continue;
      const th = gmst(w.a + k * step);
      const c = Math.cos(th);
      const s = Math.sin(th);
      const xf = c * x + s * path[3 * k + 1];
      const yf = -s * x + c * path[3 * k + 1];
      const zf = path[3 * k + 2];
      const r = Math.hypot(xf, yf, zf);
      u.push([xf / r, yf / r, zf / r]);
      alt.push(r - R_SPHERE);
    }
    if (u.length < 2) return null;
    const track = pieces(u, 2000);
    const edges: Cesium.Cartesian3[][][] = [];
    if (this.swath) {
      const own = this.own.get(w.i);
      const model = own ? sanitizeModel({ ...this.model, ...own }) : this.model;
      const sides: number[][][] = [[], [], [], []]; // outer left, outer right, inner left, inner right
      for (let k = 0; k < u.length; k++) {
        const p = u[k];
        const a = u[Math.max(0, k - 1)];
        const b = u[Math.min(u.length - 1, k + 1)];
        // Across the track: p × (direction of travel).
        const t = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let cx = p[1] * t[2] - p[2] * t[1];
        let cy = p[2] * t[0] - p[0] * t[2];
        let cz = p[0] * t[1] - p[1] * t[0];
        const cl = Math.hypot(cx, cy, cz) || 1;
        cx /= cl;
        cy /= cl;
        cz /= cl;
        const ring = accessRing(kind, model, alt[k]);
        const at = (rad: number, sgn: number) => [
          Math.cos(rad) * p[0] + sgn * Math.sin(rad) * cx,
          Math.cos(rad) * p[1] + sgn * Math.sin(rad) * cy,
          Math.cos(rad) * p[2] + sgn * Math.sin(rad) * cz,
        ];
        sides[0].push(at(ring.outerRad, 1));
        sides[1].push(at(ring.outerRad, -1));
        if (ring.innerRad > 1e-4) {
          sides[2].push(at(ring.innerRad, 1));
          sides[3].push(at(ring.innerRad, -1));
        }
      }
      for (const side of sides) if (side.length > 1) edges.push(pieces(side, 2000));
    }
    return { track, edges, start: toCartesian(u[0], 2000) };
  }

  /** A line from the site or sensor to each satellite in view (at most MAX_LINES). */
  private drawLines(frame: OverlayFrame) {
    this.linesDirty = false;
    const { pv, rotC: c, rotS: s } = frame;
    const list = this.pairs.slice(0, MAX_LINES);
    while (this.sightPool.length < list.length) {
      // Valid points from the start: Cesium's 2D projection fails on positions without a latitude.
      this.sightPool.push(
        this.sight.add({
          positions: [Cesium.Cartesian3.fromDegrees(0, 0, 0), Cesium.Cartesian3.fromDegrees(0, 0, 1000)],
          width: 1.5,
          show: false,
          material: Cesium.Material.fromType("Color", { color: Cesium.Color.WHITE }),
        })
      );
    }
    list.forEach(([site, i], k) => {
      const line = this.sightPool[k];
      const from = this.anchors[site];
      const o = i * 6;
      const x = pv[o];
      if (!from || x !== x) {
        line.show = false;
        return;
      }
      const y = pv[o + 1];
      line.positions = [from, new Cesium.Cartesian3((c * x + s * y) * 1000, (-s * x + c * y) * 1000, pv[o + 2] * 1000)];
      (line.material.uniforms as { color: Cesium.Color }).color = this.sightColors[Math.max(0, this.kind[i])];
      line.show = true;
    });
    for (let k = list.length; k < this.sightPool.length; k++) this.sightPool[k].show = false;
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
    for (const p of [this.lines, this.sight, this.ringLines, this.ringLabels, this.stripLines, this.stripLabels, this.points, this.labels]) prims.remove(p);
  }
}

/** First index whose window starts after t. */
function upperBound(ws: OverlayWindow[], t: number): number {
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

interface StripGeom {
  track: Cesium.Cartesian3[][];
  edges: Cesium.Cartesian3[][][];
  start: Cesium.Cartesian3;
}

/** A unit vector (Earth-fixed, spherical) as a point `heightM` above the ellipsoid in its direction. */
function toCartesian(v: ArrayLike<number>, heightM: number): Cesium.Cartesian3 {
  return Cesium.Cartesian3.fromDegrees(Math.atan2(v[1], v[0]) / DEG, geodeticLatDeg(v[2] / Math.hypot(v[0], v[1], v[2])), heightM);
}

/**
 * A line through unit vectors, cut where it crosses the antimeridian (the 2D map would
 * otherwise draw it across the whole map), with the crossing point added to both sides.
 */
function pieces(vs: ArrayLike<number>[], heightM: number): Cesium.Cartesian3[][] {
  const out: Cesium.Cartesian3[][] = [];
  let cur: Cesium.Cartesian3[] = [];
  let prevLon = NaN;
  let prevLat = NaN;
  for (const v of vs) {
    const lon = Math.atan2(v[1], v[0]) / DEG;
    const lat = geodeticLatDeg(v[2] / Math.hypot(v[0], v[1], v[2]));
    if (prevLon === prevLon && Math.abs(lon - prevLon) > 180) {
      const edge = prevLon > 0 ? 180 : -180;
      const lon2 = lon + (prevLon > 0 ? 360 : -360);
      const f = (edge - prevLon) / (lon2 - prevLon);
      const latX = prevLat + f * (lat - prevLat);
      cur.push(Cesium.Cartesian3.fromDegrees(edge, latX, heightM));
      if (cur.length > 1) out.push(cur);
      cur = [Cesium.Cartesian3.fromDegrees(-edge, latX, heightM)];
    }
    cur.push(Cesium.Cartesian3.fromDegrees(lon, lat, heightM));
    prevLon = lon;
    prevLat = lat;
  }
  if (cur.length > 1) out.push(cur);
  return out;
}

/** The point at angular distance `rad` from `c` (unit vector), at bearing `bearing` (rad, from north). */
function pointAt(c: Float64Array, rad: number, bearing: number): Cesium.Cartesian3 {
  const [e, n] = enu(c);
  const d = [Math.sin(bearing) * e[0] + Math.cos(bearing) * n[0], Math.sin(bearing) * e[1] + Math.cos(bearing) * n[1], Math.sin(bearing) * e[2] + Math.cos(bearing) * n[2]];
  return toCartesian([Math.cos(rad) * c[0] + Math.sin(rad) * d[0], Math.cos(rad) * c[1] + Math.sin(rad) * d[1], Math.cos(rad) * c[2] + Math.sin(rad) * d[2]], 1500);
}

/** Local east and north unit vectors at the unit vector c. */
function enu(c: ArrayLike<number>): [number[], number[]] {
  const h = Math.hypot(c[0], c[1]);
  const e = h > 1e-9 ? [-c[1] / h, c[0] / h, 0] : [1, 0, 0];
  const n = [c[1] * e[2] - c[2] * e[1], c[2] * e[0] - c[0] * e[2], c[0] * e[1] - c[1] * e[0]];
  return [e, n];
}

/** A circle of angular radius `rad` around the unit vector c, on the ground (cut at the antimeridian). */
function capCircle(c: Float64Array, rad: number): Cesium.Cartesian3[][] {
  const [e, n] = enu(c);
  const pts: number[][] = [];
  for (let a = 0; a <= 360; a += 3) {
    const b = a * DEG;
    const d = [Math.sin(b) * e[0] + Math.cos(b) * n[0], Math.sin(b) * e[1] + Math.cos(b) * n[1], Math.sin(b) * e[2] + Math.cos(b) * n[2]];
    pts.push([Math.cos(rad) * c[0] + Math.sin(rad) * d[0], Math.cos(rad) * c[1] + Math.sin(rad) * d[1], Math.cos(rad) * c[2] + Math.sin(rad) * d[2]]);
  }
  return pieces(pts, 1500);
}
