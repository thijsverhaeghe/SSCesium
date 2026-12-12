// Re-entry scenario: only the objects in EU SST's re-entry list are shown,
// coloured by EU SST risk level and fading with the probability that they
// are still in orbit. For the selected event: the re-entry probability map
// along the (EU SST-aligned) ground track, the track itself, window start/end,
// the nominal re-entry point and the EU SST areas of interest, highlighted
// with their share of the probability.

import * as Cesium from "cesium";
import { DEG } from "../astro";
import { hexToRgba, pack, unpack } from "../colors";
import type { SceneEngine } from "../engine";
import { RISK_COLORS, ReentryEvent, isNonArea, riskTone, trackPoints } from "../eusst";
import { CountryUnit, findUnit, normCode } from "../geo/countries";
import {
  Alignment,
  CorridorSamples,
  NO_ALIGNMENT,
  TimeModel,
  alignTrack,
  corridorSamples,
  deltaAt,
  groundAt,
  renderHeatmap,
  survival,
  unitShares,
} from "../reentry/corridor";
import type { OverlayFrame, ScenarioOverlay } from "./types";

export interface ReentrySettings {
  timeModel: TimeModel;
  showCorridor: boolean;
  remainingOnly: boolean; // only the part of the window that is still ahead of the clock
  showTrack: boolean;
  showAois: boolean;
  showOthers: boolean; // the rest of the catalogue, dimmed
  alignToEusst: boolean;
}

export const DEFAULT_REENTRY_SETTINGS: ReentrySettings = {
  timeModel: "peaked",
  showCorridor: true,
  remainingOnly: false,
  showTrack: true,
  showAois: true,
  showOthers: false,
  alignToEusst: true,
};

export interface MatchedEvent {
  ev: ReentryEvent;
  index: number | null; // catalogue index, null if the object has no element set in the catalogue
}

export interface AoiShare {
  code: string;
  name: string;
  share: number | null; // null when it could not be computed
  found: boolean;
  firstMs: number | null; // first overflight (EU SST), for the order of the areas
}

export interface CorridorInfo {
  eventId: string;
  computing: boolean;
  alignment: Alignment | null;
  source: CorridorSamples["source"] | null;
  aois: AoiShare[];
  note: string | null;
}

export const AOI_HEX = "#ff5ccd";
const C_AOI = Cesium.Color.fromCssColorString(AOI_HEX);
const C_LABEL_BG = Cesium.Color.fromCssColorString("rgba(10,16,28,0.8)");
const keyFor = (risk: string | null, alpha: number) => pack(hexToRgba(RISK_COLORS[riskTone(risk)], alpha));
const AFTER_WINDOW_HIDE_MS = 10 * 60 * 1000;

export class ReentryOverlay implements ScenarioOverlay {
  private readonly engine: SceneEngine;
  private settings: ReentrySettings;
  private units: CountryUnit[] | null = null;
  private destroyed = false;

  private events: MatchedEvent[] = [];
  private byIndex = new Map<number, MatchedEvent>();
  private eventMask = new Uint8Array(0);
  private alignments = new Map<string, Alignment>();
  private alignQueue: MatchedEvent[] = [];
  private alignTimer: number | null = null;
  private bucket = new Map<number, number>();
  private hiddenAfter = new Set<number>();
  private lastMs = NaN;
  private dimKeys = new Map<number, number>();

  private selectedId: string | null = null;
  private selected: MatchedEvent | null = null;
  private samples: CorridorSamples | null = null;
  private info: CorridorInfo | null = null;
  private heatLayer: Cesium.ImageryLayer | null = null;
  private heatUrl: string | null = null;
  private heatToken = 0;
  private heatFromMs = -Infinity;
  private heatWall = 0;

  private aoiPrim: Cesium.Primitive | null = null;
  private lines: Cesium.PolylineCollection;
  private marks: Cesium.PointPrimitiveCollection;
  private markLabels: Cesium.LabelCollection;
  private aoiLabels: Cesium.LabelCollection;
  private objLabels: Cesium.LabelCollection;
  private ticks: Cesium.PointPrimitiveCollection;
  private tickLabels: Cesium.LabelCollection;
  private objLabelFor = new Map<number, Cesium.Label>();
  private labelSel: number | null = null;
  private onChange: () => void;

  constructor(engine: SceneEngine, settings: ReentrySettings, onChange: () => void = () => undefined) {
    this.engine = engine;
    this.settings = { ...settings };
    this.onChange = onChange;
    const prims = engine.viewer.scene.primitives;
    this.lines = prims.add(new Cesium.PolylineCollection());
    this.marks = prims.add(new Cesium.PointPrimitiveCollection());
    this.markLabels = prims.add(new Cesium.LabelCollection());
    this.aoiLabels = prims.add(new Cesium.LabelCollection());
    this.objLabels = prims.add(new Cesium.LabelCollection());
    this.ticks = prims.add(new Cesium.PointPrimitiveCollection());
    this.tickLabels = prims.add(new Cesium.LabelCollection());
  }

  // -------------------------------------------------------------------------
  // Inputs

  setUnits(units: CountryUnit[]) {
    this.units = units;
    if (this.selected) this.rebuildSelection();
  }

  setSettings(next: ReentrySettings) {
    const prev = this.settings;
    this.settings = { ...next };
    if (prev.showOthers !== next.showOthers) {
      this.engine.refreshVisibility();
      this.engine.markColorsDirty();
    }
    if (prev.timeModel !== next.timeModel) {
      this.bucket.clear();
      this.engine.markColorsDirty();
    }
    if (prev.alignToEusst !== next.alignToEusst) {
      if (!next.alignToEusst) this.engine.propagator?.clearTimeOffsets();
    }
    if (
      prev.timeModel !== next.timeModel ||
      prev.showCorridor !== next.showCorridor ||
      prev.remainingOnly !== next.remainingOnly ||
      prev.showTrack !== next.showTrack ||
      prev.showAois !== next.showAois ||
      prev.alignToEusst !== next.alignToEusst
    ) {
      this.rebuildSelection();
    }
  }

  setEvents(list: MatchedEvent[]) {
    this.events = list;
    this.byIndex.clear();
    const n = this.engine.catalogObjects.length;
    this.eventMask = new Uint8Array(n);
    for (const m of list) {
      if (m.index !== null) {
        this.byIndex.set(m.index, m);
        this.eventMask[m.index] = 1;
      }
    }
    // Clear offsets of objects no longer listed.
    const prop = this.engine.propagator;
    if (prop) {
      for (let i = 0; i < n; i++) if (!this.eventMask[i] && prop.timeOffset(i)) prop.setTimeOffset(i, 0);
    }
    this.bucket.clear();
    this.hiddenAfter.clear();
    for (const l of this.objLabelFor.values()) this.objLabels.remove(l);
    this.objLabelFor.clear();
    this.alignQueue = list.filter((m) => m.index !== null && !this.alignments.has(alignKey(m.ev)));
    this.scheduleAlign();
    this.rebuildMarks();
    this.engine.refreshVisibility();
    this.engine.markColorsDirty();
    this.engine.markOrbitsDirty();
    if (this.selectedId) {
      const now = list.find((m) => m.ev.eventId === this.selectedId) ?? null;
      const before = this.selected;
      this.selected = now;
      if (!now) this.select(null);
      else if (!before || before.ev.productId !== now.ev.productId || before.index !== now.index) this.rebuildSelection();
    }
  }

  private scheduleAlign() {
    if (this.alignTimer !== null || !this.alignQueue.length) return;
    this.alignTimer = window.setTimeout(() => {
      this.alignTimer = null;
      const m = this.alignQueue.shift();
      if (m && !this.destroyed) this.alignmentFor(m);
      this.scheduleAlign();
    }, 30);
  }

  private alignmentFor(m: MatchedEvent): Alignment {
    const key = alignKey(m.ev);
    let al = this.alignments.get(key);
    if (al) return al;
    const prop = this.engine.propagator;
    const refs = trackPoints(m.ev);
    al = prop && m.index !== null && refs.length ? alignTrack(prop, m.index, refs) : { ...NO_ALIGNMENT, total: refs.length };
    this.alignments.set(key, al);
    return al;
  }

  // -------------------------------------------------------------------------
  // Selection

  get selectedEventId(): string | null {
    return this.selectedId;
  }

  corridorInfo(): CorridorInfo | null {
    return this.info;
  }

  select(eventId: string | null) {
    if (eventId === this.selectedId) return;
    this.selectedId = eventId;
    this.selected = eventId ? (this.events.find((m) => m.ev.eventId === eventId) ?? null) : null;
    this.engine.markColorsDirty();
    this.rebuildSelection();
  }

  private clearSelectionGraphics() {
    this.heatToken++;
    if (this.heatLayer) {
      this.engine.viewer.imageryLayers.remove(this.heatLayer, true);
      this.heatLayer = null;
    }
    if (this.heatUrl) {
      URL.revokeObjectURL(this.heatUrl);
      this.heatUrl = null;
    }
    if (this.aoiPrim) {
      this.engine.viewer.scene.primitives.remove(this.aoiPrim);
      this.aoiPrim = null;
    }
    this.lines.removeAll();
    this.aoiLabels.removeAll();
    this.ticks.removeAll();
    this.tickLabels.removeAll();
    this.samples = null;
    this.rebuildMarks();
  }

  private rebuildSelection() {
    this.clearSelectionGraphics();
    const m = this.selected;
    if (!m) {
      this.info = null;
      this.onChange();
      return;
    }
    this.info = { eventId: m.ev.eventId, computing: true, alignment: null, source: null, aois: [], note: null };
    this.onChange();
    const token = this.heatToken;
    window.setTimeout(() => {
      if (this.destroyed || token !== this.heatToken) return;
      this.computeSelection(m);
    }, 20);
  }

  private computeSelection(m: MatchedEvent) {
    const e = m.ev;
    const prop = this.engine.propagator;
    const refs = trackPoints(e);
    const al = this.settings.alignToEusst && m.index !== null ? this.alignmentFor(m) : NO_ALIGNMENT;
    const samples = corridorSamples(m.index !== null ? prop : null, m.index, e, al, refs, this.settings.timeModel);
    this.samples = samples;
    let note: string | null = null;
    if (!samples) note = m.index === null ? "No element set in the catalogue and no EU SST track points: no corridor." : "The element set could not be propagated over the window.";
    else if (samples.source === "eusst-points") note = "No element set in the catalogue: the track is interpolated between EU SST's track points.";
    else if (this.settings.alignToEusst && !al.ok && al.note) note = `Alignment: ${al.note}.`;

    // AOIs (EU SST's list only).
    const aois: AoiShare[] = [];
    const units = this.units;
    const aoiUnits: CountryUnit[] = [];
    for (const code of e.aois) {
      if (isNonArea(code)) continue;
      const u = units ? findUnit(units, code) : null;
      if (u) aoiUnits.push(u);
      const over = e.aoiOverflights.filter((o) => normCode(o.area) === normCode(code));
      const firstMs = over.length ? Math.min(...over.map((o) => o.entryMs)) : null;
      aois.push({ code, name: u?.name ?? code, share: null, found: !!u, firstMs });
    }
    if (samples && aoiUnits.length) {
      const shares = unitShares(samples, aoiUnits, this.settings.remainingOnly ? this.lastMs : -Infinity);
      for (const a of aois) {
        const u = units ? findUnit(units, a.code) : null;
        if (u && shares.has(u)) a.share = shares.get(u)!;
      }
    }
    this.info = { eventId: e.eventId, computing: false, alignment: m.index !== null ? al : null, source: samples?.source ?? null, aois, note };

    if (this.settings.showAois && aoiUnits.length) this.drawAois(aoiUnits, aois);
    if (samples && this.settings.showTrack) this.drawTrack(m, samples, al);
    this.rebuildMarks();
    if (samples && this.settings.showCorridor) this.drawHeatmap(e, this.settings.remainingOnly ? this.lastMs : -Infinity);
    this.onChange();
  }

  private drawHeatmap(e: ReentryEvent, fromMs: number) {
    const s = this.samples;
    if (!s) return;
    const token = ++this.heatToken;
    this.heatFromMs = fromMs;
    this.heatWall = performance.now();
    const heat = renderHeatmap(s, e.corridorKm ?? 200, fromMs);
    if (!heat) {
      if (this.heatLayer) {
        this.engine.viewer.imageryLayers.remove(this.heatLayer, true);
        this.heatLayer = null;
      }
      return;
    }
    heat.canvas.toBlob(async (blob) => {
      if (!blob || this.destroyed || token !== this.heatToken) return;
      const url = URL.createObjectURL(blob);
      try {
        const provider = await Cesium.SingleTileImageryProvider.fromUrl(url, {
          rectangle: Cesium.Rectangle.fromDegrees(-180, heat.south, 180, heat.north),
        });
        if (this.destroyed || token !== this.heatToken) {
          URL.revokeObjectURL(url);
          return;
        }
        const layers = this.engine.viewer.imageryLayers;
        const old = this.heatLayer;
        const oldUrl = this.heatUrl;
        this.heatLayer = layers.addImageryProvider(provider);
        this.heatUrl = url;
        if (old) layers.remove(old, true);
        if (oldUrl) URL.revokeObjectURL(oldUrl);
      } catch (err) {
        console.warn("Re-entry probability map could not be shown", err);
        URL.revokeObjectURL(url);
      }
    }, "image/png");
  }

  private drawAois(aoiUnits: CountryUnit[], aois: AoiShare[]) {
    const instances: Cesium.GeometryInstance[] = [];
    const fill = C_AOI.withAlpha(0.28);
    for (const u of aoiUnits) {
      for (const poly of u.polygons) {
        if (poly[0].length < 8) continue;
        const toPos = (ring: Float64Array) => Cesium.Cartesian3.fromDegreesArray(Array.from(ring.subarray(0, ring.length - 2)));
        instances.push(
          new Cesium.GeometryInstance({
            geometry: new Cesium.PolygonGeometry({
              polygonHierarchy: new Cesium.PolygonHierarchy(toPos(poly[0]), poly.slice(1).map((h) => new Cesium.PolygonHierarchy(toPos(h)))),
              height: 2500,
              vertexFormat: Cesium.PerInstanceColorAppearance.VERTEX_FORMAT,
            }),
            attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(fill) },
          })
        );
        const outline: Cesium.Cartesian3[] = [];
        const ring = poly[0];
        for (let k = 0; k < ring.length; k += 2) outline.push(Cesium.Cartesian3.fromDegrees(ring[k], ring[k + 1], 3000));
        this.lines.add({ positions: outline, width: 2, material: Cesium.Material.fromType("Color", { color: C_AOI }) });
      }
      const aoi = aois.find((a) => findUnit([u], a.code));
      const share = aoi?.share;
      const first = aoi?.firstMs;
      const parts = [u.name];
      if (share !== null && share !== undefined) parts.push(fmtShare(share));
      if (first) parts.push(`${new Date(first).toISOString().slice(11, 16)} UTC`);
      this.aoiLabels.add({
        position: Cesium.Cartesian3.fromDegrees(u.center.lon, u.center.lat, 5000),
        text: parts.join(" · "),
        font: "600 12px system-ui, sans-serif",
        fillColor: Cesium.Color.WHITE,
        showBackground: true,
        backgroundColor: C_AOI.withAlpha(0.75),
        backgroundPadding: new Cesium.Cartesian2(6, 3),
        distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 2.5e7),
      });
    }
    if (instances.length) {
      this.aoiPrim = this.engine.viewer.scene.primitives.add(
        new Cesium.Primitive({
          geometryInstances: instances,
          appearance: new Cesium.PerInstanceColorAppearance({ translucent: true, flat: true }),
          asynchronous: true,
          allowPicking: false,
        })
      );
    }
  }

  private drawTrack(m: MatchedEvent, s: CorridorSamples, al: Alignment) {
    const e = m.ev;
    // Full-window track only for reports (a 30-day-list window spans days).
    if (e.windowEndMs - e.windowStartMs <= 36 * 3600e3) {
      let seg: Cesium.Cartesian3[] = [];
      const flush = () => {
        if (seg.length > 1) this.lines.add({ positions: seg, width: 1.3, material: Cesium.Material.fromType("Color", { color: Cesium.Color.WHITE.withAlpha(0.5) }) });
        seg = [];
      };
      for (let k = 0; k < s.ms.length; k++) {
        if (k && s.ms[k] - s.ms[k - 1] > s.stepMs * 1.5) flush();
        seg.push(Cesium.Cartesian3.fromDegrees(s.lon[k], s.lat[k], 4000));
      }
      flush();
      this.drawDirection(s);
    }
    // Track segments over the areas of interest, as EU SST reports them.
    const prop = this.engine.propagator;
    for (const o of e.aoiOverflights) {
      const pts: Cesium.Cartesian3[] = [];
      if (prop && m.index !== null && s.source === "tle") {
        for (let t = o.entryMs; t <= o.exitMs; t += 5000) {
          const g = groundAt(prop, m.index, t, deltaAt(al, t));
          if (g) pts.push(Cesium.Cartesian3.fromDegrees(g.lonDeg, g.latDeg, 6000));
        }
      }
      if (pts.length < 2) {
        pts.length = 0;
        pts.push(Cesium.Cartesian3.fromDegrees(o.entryLon, o.entryLat, 6000), Cesium.Cartesian3.fromDegrees(o.exitLon, o.exitLat, 6000));
      }
      this.lines.add({ positions: pts, width: 4, material: Cesium.Material.fromType("Color", { color: C_AOI }) });
    }
  }

  /** Arrows along the track (direction of flight) and time ticks (which areas come first). */
  private drawDirection(s: CorridorSamples) {
    const n = s.ms.length;
    if (n < 3) return;
    // A new material per arrow: each Polyline destroys its own material on removal.
    const arrowColor = Cesium.Color.WHITE.withAlpha(0.9);
    const ARROW_EVERY_KM = 1500;
    const ARROW_LEN_KM = 260;
    const R = 6371;
    const dist = (a: number, b: number) => {
      const la1 = s.lat[a] * DEG;
      const la2 = s.lat[b] * DEG;
      const dl = (s.lon[b] - s.lon[a]) * DEG;
      const h = Math.sin((la2 - la1) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dl / 2) ** 2;
      return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
    };
    let since = ARROW_EVERY_KM * 0.5;
    for (let k = 1; k < n; k++) {
      if (s.ms[k] - s.ms[k - 1] > s.stepMs * 1.5) {
        since = ARROW_EVERY_KM * 0.5;
        continue;
      }
      since += dist(k - 1, k);
      if (since < ARROW_EVERY_KM) continue;
      // Arrow from k to the sample ~ARROW_LEN_KM further on.
      let j = k;
      let len = 0;
      while (j + 1 < n && len < ARROW_LEN_KM && s.ms[j + 1] - s.ms[j] <= s.stepMs * 1.5) {
        len += dist(j, j + 1);
        j++;
      }
      if (j - k < 1) continue;
      const pts: Cesium.Cartesian3[] = [];
      for (let q = k; q <= j; q++) pts.push(Cesium.Cartesian3.fromDegrees(s.lon[q], s.lat[q], 4500));
      this.lines.add({ positions: pts, width: 11, material: Cesium.Material.fromType(Cesium.Material.PolylineArrowType, { color: arrowColor }) });
      since = 0;
    }
    // Time ticks: about 6-14 along the window.
    const span = s.ms[n - 1] - s.ms[0];
    const stepMin = [10, 15, 30, 60, 120, 180, 360].find((m) => span / (m * 60e3) <= 14) ?? 360;
    const step = stepMin * 60e3;
    let k = 0;
    for (let t = Math.ceil(s.ms[0] / step) * step; t < s.ms[n - 1]; t += step) {
      while (k + 1 < n && s.ms[k + 1] <= t) k++;
      if (Math.abs(s.ms[k] - t) > s.stepMs * 1.5) continue;
      const pos = Cesium.Cartesian3.fromDegrees(s.lon[k], s.lat[k], 4500);
      this.ticks.add({ position: pos, pixelSize: 5, color: Cesium.Color.WHITE, outlineColor: Cesium.Color.BLACK, outlineWidth: 1 });
      this.tickLabels.add({
        position: pos,
        text: new Date(t).toISOString().slice(11, 16),
        font: "500 11px system-ui, sans-serif",
        fillColor: Cesium.Color.WHITE,
        outlineColor: Cesium.Color.BLACK,
        outlineWidth: 3,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        pixelOffset: new Cesium.Cartesian2(7, 0),
        horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
        distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 3.2e7),
      });
    }
  }

  /** Nominal re-entry points of all listed events, and window start/end of the selected one. */
  private rebuildMarks() {
    this.marks.removeAll();
    this.markLabels.removeAll();
    const sel = this.selected;
    for (const m of this.events) {
      const e = m.ev;
      if (e.pointLat === null || e.pointLon === null) continue;
      const isSel = sel?.ev.eventId === e.eventId;
      const color = Cesium.Color.fromCssColorString(RISK_COLORS[riskTone(e.risk)]);
      this.marks.add({
        position: Cesium.Cartesian3.fromDegrees(e.pointLon, e.pointLat, 8000),
        pixelSize: isSel ? 11 : 6,
        color: isSel ? Cesium.Color.WHITE : color.withAlpha(0.8),
        outlineColor: isSel ? color : Cesium.Color.BLACK,
        outlineWidth: isSel ? 3 : 1,
      });
      if (isSel && e.epochMs !== null) {
        this.markLabels.add({
          position: Cesium.Cartesian3.fromDegrees(e.pointLon, e.pointLat, 8000),
          text: `Nominal re-entry\n${new Date(e.epochMs).toISOString().slice(0, 19).replace("T", " ")} UTC`,
          font: "600 12px system-ui, sans-serif",
          fillColor: Cesium.Color.WHITE,
          showBackground: true,
          backgroundColor: C_LABEL_BG,
          backgroundPadding: new Cesium.Cartesian2(7, 4),
          pixelOffset: new Cesium.Cartesian2(12, -12),
          horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
          verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
        });
      }
    }
    const s = this.samples;
    if (sel && s && s.ms.length > 1 && sel.ev.windowEndMs - sel.ev.windowStartMs <= 36 * 3600e3) {
      const ends: [number, string][] = [
        [0, "Window start"],
        [s.ms.length - 1, "Window end"],
      ];
      for (const [k, label] of ends) {
        const pos = Cesium.Cartesian3.fromDegrees(s.lon[k], s.lat[k], 8000);
        this.marks.add({ position: pos, pixelSize: 7, color: Cesium.Color.WHITE, outlineColor: Cesium.Color.BLACK, outlineWidth: 1 });
        this.markLabels.add({
          position: pos,
          text: `${label} ${new Date(s.ms[k]).toISOString().slice(11, 16)} UTC`,
          font: "500 11px system-ui, sans-serif",
          fillColor: Cesium.Color.WHITE,
          showBackground: true,
          backgroundColor: C_LABEL_BG,
          pixelOffset: new Cesium.Cartesian2(8, 0),
          horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
        });
      }
    }
  }

  // -------------------------------------------------------------------------
  // Engine hooks

  visible(i: number): boolean {
    if (!this.eventMask[i]) return this.settings.showOthers;
    return !this.hiddenAfter.has(i);
  }

  /** Orbit mode "scenario": the re-entry objects still in orbit. */
  orbitCandidates(): number[] {
    const out: number[] = [];
    for (const i of this.byIndex.keys()) if (!this.hiddenAfter.has(i)) out.push(i);
    return out;
  }

  forceShow(i: number): boolean {
    return this.eventMask[i] === 1;
  }

  color(i: number): number {
    const m = this.byIndex.get(i);
    if (!m) {
      if (!this.settings.showOthers) return 0;
      const base = this.engine.basePacked[i];
      let key = this.dimKeys.get(base);
      if (key === undefined) {
        const col = unpack(base, { red: 0, green: 0, blue: 0, alpha: 0 });
        key = pack([col.red, col.green, col.blue, col.alpha * 0.18]);
        this.dimKeys.set(base, key);
      }
      return key;
    }
    const b = this.bucket.get(i) ?? 10;
    return keyFor(m.ev.risk, 0.3 + 0.07 * b);
  }

  size(i: number, base: number): number {
    if (!this.eventMask[i]) return base;
    return this.byIndex.get(i)?.ev.eventId === this.selectedId ? base + 8 : base + 5;
  }

  pick(): number | null {
    return null;
  }

  update(frame: OverlayFrame) {
    const ms = frame.ms;
    this.lastMs = ms;
    const prop = this.engine.propagator;
    let visChanged = false;
    const dirty: number[] = [];
    for (const m of this.events) {
      const i = m.index;
      if (i === null) continue;
      const e = m.ev;
      // Time shift that keeps the TLE on EU SST's track.
      if (prop && this.settings.alignToEusst) {
        const al = this.alignments.get(alignKey(e));
        if (al && al.knots.length) {
          const d = deltaAt(al, ms);
          if (Math.abs(d - prop.timeOffset(i)) > 250) prop.setTimeOffset(i, d);
        }
      }
      // Survival: fade during the window, hide after it.
      const after = ms > e.windowEndMs + AFTER_WINDOW_HIDE_MS;
      if (after !== this.hiddenAfter.has(i)) {
        if (after) this.hiddenAfter.add(i);
        else this.hiddenAfter.delete(i);
        visChanged = true;
      }
      const b = Math.round(survival(e, this.settings.timeModel, ms) * 10);
      if (this.bucket.get(i) !== b) {
        this.bucket.set(i, b);
        dirty.push(i);
      }
    }
    if (dirty.length) this.engine.markColorsDirty(dirty);
    if (visChanged) {
      this.engine.refreshVisibility();
      this.engine.markOrbitsDirty();
      this.onChange();
    }
    if (frame.positionsChanged || this.engine.selectedIndex !== this.labelSel) this.updateLabels(frame);
    // Remaining-window map follows the clock (throttled).
    const sel = this.selected;
    if (sel && this.settings.remainingOnly && this.settings.showCorridor && this.samples) {
      const span = sel.ev.windowEndMs - sel.ev.windowStartMs;
      const from = Math.max(ms, sel.ev.windowStartMs);
      const moved = Math.abs(from - Math.max(this.heatFromMs, sel.ev.windowStartMs));
      if (moved > Math.max(60000, span / 150) && performance.now() - this.heatWall > 700) this.drawHeatmap(sel.ev, ms);
    }
  }

  private updateLabels(frame: OverlayFrame) {
    const { pv, rotC: c, rotS: s } = frame;
    const sel = this.engine.selectedIndex; // already labelled by the engine
    this.labelSel = sel;
    for (const m of this.events) {
      const i = m.index;
      if (i === null) continue;
      let label = this.objLabelFor.get(i);
      const o = i * 6;
      const x = pv[o];
      const show = x === x && !this.hiddenAfter.has(i) && i !== sel;
      if (!label) {
        label = this.objLabels.add({
          position: Cesium.Cartesian3.ZERO,
          text: m.ev.objectName,
          font: "600 12px system-ui, sans-serif",
          fillColor: Cesium.Color.fromCssColorString(RISK_COLORS[riskTone(m.ev.risk)]),
          showBackground: true,
          backgroundColor: C_LABEL_BG,
          backgroundPadding: new Cesium.Cartesian2(6, 3),
          pixelOffset: new Cesium.Cartesian2(12, -10),
          horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
          verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
        });
        this.objLabelFor.set(i, label);
      }
      label.show = show;
      if (show) label.position = new Cesium.Cartesian3((c * x + s * pv[o + 1]) * 1000, (-s * x + c * pv[o + 1]) * 1000, pv[o + 2] * 1000);
    }
  }

  // -------------------------------------------------------------------------
  // Camera

  flyToSelected() {
    const m = this.selected;
    if (!m) return;
    const e = m.ev;
    this.engine.unlockCamera();
    let lon = e.pointLon;
    let lat = e.pointLat;
    if ((lon === null || lat === null) && this.samples && this.samples.ms.length) {
      // Most probable sample.
      let best = 0;
      for (let k = 1; k < this.samples.w.length; k++) if (this.samples.w[k] > this.samples.w[best]) best = k;
      lon = this.samples.lon[best];
      lat = this.samples.lat[best];
    }
    if (lon === null || lat === null) return;
    this.engine.viewer.camera.flyTo({ destination: Cesium.Cartesian3.fromDegrees(lon, lat, 1.3e7), duration: 1.6 });
  }

  destroy() {
    this.destroyed = true;
    if (this.alignTimer !== null) window.clearTimeout(this.alignTimer);
    this.clearSelectionGraphics();
    this.engine.propagator?.clearTimeOffsets();
    const prims = this.engine.viewer.scene.primitives;
    for (const p of [this.lines, this.marks, this.markLabels, this.aoiLabels, this.objLabels, this.ticks, this.tickLabels]) prims.remove(p);
  }
}

function alignKey(e: ReentryEvent) {
  return `${e.eventId}|${e.productId}`;
}

/** Share of the probability; EU SST-listed areas the centre line misses show as < 0.1 %. */
export function fmtShare(x: number): string {
  if (!(x > 0)) return "< 0.1 %";
  if (x < 0.001) return "< 0.1 %";
  return `${(x * 100).toFixed(x < 0.1 ? 1 : 0)} %`;
}
