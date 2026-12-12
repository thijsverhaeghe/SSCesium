// Country overflight scenario: highlights the country (border, fill and a
// translucent column up to a chosen altitude), finds the objects whose ground
// point is inside the borders (optionally within a margin) and below the top
// of the column, labels them with a drop line, logs their passes and can scan
// a time range for all passes. Also provides the data for the 2D altitude
// profile (a side view across the country).

import * as Cesium from "cesium";
import { DEG, R_EARTH, gmst as gmstOf } from "../astro";
import { hexToRgba, pack, unpack } from "../colors";
import type { SceneEngine } from "../engine";
import { CountryUnit, distanceToUnitKm, unitContains } from "../geo/countries";
import { ecefToGeodetic, Geodetic } from "../geo/geodesy";
import type { OverlayFrame, ScenarioOverlay } from "./types";

export type OthersMode = "normal" | "dim" | "hide";

export interface CountrySettings {
  columnKm: number; // objects above this altitude do not count; also the column height
  marginKm: number; // also count objects whose ground point is this close to the border
  others: OthersMode;
  showColumn: boolean;
  showLabels: boolean;
}

export const DEFAULT_COUNTRY_SETTINGS: CountrySettings = {
  columnKm: 2000,
  marginKm: 0,
  others: "dim",
  showColumn: true,
  showLabels: true,
};

export interface CountryPass {
  i: number;
  startMs: number;
  endMs: number;
  minAltKm: number;
  maxAltKm: number;
}

export interface InsideObject {
  i: number;
  altKm: number;
  latDeg: number;
  lonDeg: number;
}

export interface ProfilePoint {
  i: number;
  along: number; // km, to the right of the country centre as seen by the viewer
  depth: number; // km, away from the viewer
  altKm: number;
  inside: boolean;
  vAlong: number; // km/s
  vUp: number; // km/s
}

export interface ProfileData {
  headingRad: number;
  extent: [number, number]; // country extent along the profile axis (km)
  points: ProfilePoint[];
  columnKm: number;
}

export const INSIDE_HEX = "#ff9f1c";
const KEY_INSIDE = pack(hexToRgba(INSIDE_HEX));
const C_INSIDE = Cesium.Color.fromCssColorString(INSIDE_HEX);
const MAX_LABELS = 40;
const MAX_LOG = 5000;
const JUMP_MS = 5 * 60 * 1000; // larger jumps end open passes
const PROFILE_REACH_KM = 900; // objects this far outside the country still appear (faded) in the profile
const RULER_STEPS = [100, 200, 500, 1000, 2000, 5000, 10000, 20000, 35786];

export class CountryOverlay implements ScenarioOverlay {
  readonly unit: CountryUnit;
  private readonly engine: SceneEngine;
  private settings: CountrySettings;
  private destroyed = false;
  /** 2D map: no column, ruler or drop lines (they only make sense with altitude). */
  private flat: boolean;

  // Geometry of the country centre (unit vectors, Earth fixed)
  private readonly C: [number, number, number];
  private readonly E: [number, number, number];
  private readonly N: [number, number, number];
  private extentCache = { heading: NaN, extent: [0, 0] as [number, number] };

  // Classification
  private inside = new Uint8Array(0);
  private insideList: InsideObject[] = [];
  private nearby: number[] = [];
  private rev = 0;
  private lastMs = NaN;
  private open = new Map<number, CountryPass>();
  private log: CountryPass[] = [];
  private seen = new Set<number>();
  private dimKeys = new Map<number, number>();
  private geo: Geodetic = { latDeg: 0, lonDeg: 0, altKm: 0 };
  private lastFrame: OverlayFrame | null = null;

  // Scan results
  scanPasses: CountryPass[] | null = null;
  scanRange: [number, number] | null = null;

  // Primitives
  private ground: Cesium.Primitive | null = null;
  private column: Cesium.Primitive | null = null;
  private lines: Cesium.PolylineCollection;
  private labels: Cesium.LabelCollection;
  private drops: Cesium.PolylineCollection;
  private dropPool: Cesium.Polyline[] = [];
  private objLabels: Cesium.LabelCollection;
  private labelPool: Cesium.Label[] = [];

  constructor(engine: SceneEngine, unit: CountryUnit, settings: CountrySettings) {
    this.engine = engine;
    this.unit = unit;
    this.settings = { ...settings };
    this.flat = engine.currentViewMode === "2d";
    const lat = unit.center.lat * DEG;
    const lon = unit.center.lon * DEG;
    this.C = [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
    this.E = [-Math.sin(lon), Math.cos(lon), 0];
    this.N = [-Math.sin(lat) * Math.cos(lon), -Math.sin(lat) * Math.sin(lon), Math.cos(lat)];
    const prims = engine.viewer.scene.primitives;
    this.lines = prims.add(new Cesium.PolylineCollection());
    this.labels = prims.add(new Cesium.LabelCollection());
    this.drops = prims.add(new Cesium.PolylineCollection());
    this.objLabels = prims.add(new Cesium.LabelCollection());
    this.buildPrimitives();
  }

  // -------------------------------------------------------------------------
  // Settings & primitives

  get currentSettings(): CountrySettings {
    return this.settings;
  }

  setViewMode(mode: "3d" | "2d") {
    const flat = mode === "2d";
    if (flat === this.flat) return;
    this.flat = flat;
    this.buildPrimitives();
    if (flat) for (const d of this.dropPool) d.show = false;
    if (this.lastFrame) this.update({ ...this.lastFrame, positionsChanged: true });
  }

  setSettings(next: CountrySettings) {
    const prev = this.settings;
    this.settings = { ...next };
    if (prev.columnKm !== next.columnKm || prev.showColumn !== next.showColumn) this.buildPrimitives();
    if (prev.others !== next.others) {
      this.engine.markColorsDirty();
      this.engine.refreshVisibility();
    }
    if (prev.columnKm !== next.columnKm || prev.marginKm !== next.marginKm) {
      this.lastMs = NaN; // reclassify on the next frame
      this.engine.refreshVisibility();
    }
  }

  private polygonHierarchy(poly: Float64Array[]): Cesium.PolygonHierarchy {
    const toPositions = (ring: Float64Array) => Cesium.Cartesian3.fromDegreesArray(Array.from(ring.subarray(0, ring.length - 2)));
    return new Cesium.PolygonHierarchy(
      toPositions(poly[0]),
      poly.slice(1).map((h) => new Cesium.PolygonHierarchy(toPositions(h)))
    );
  }

  private buildPrimitives() {
    const prims = this.engine.viewer.scene.primitives;
    if (this.ground) prims.remove(this.ground);
    if (this.column) prims.remove(this.column);
    this.ground = null;
    this.column = null;
    this.lines.removeAll();
    this.labels.removeAll();
    const { unit, settings } = this;
    const showColumn = settings.showColumn && !this.flat;
    const fill = new Cesium.Color(1, 0.62, 0.11, 0.2);
    const groundInstances: Cesium.GeometryInstance[] = [];
    const columnInstances: Cesium.GeometryInstance[] = [];
    const top = settings.columnKm * 1000;
    for (const poly of unit.polygons) {
      if (poly[0].length < 8) continue;
      const hierarchy = this.polygonHierarchy(poly);
      groundInstances.push(
        new Cesium.GeometryInstance({
          geometry: new Cesium.PolygonGeometry({ polygonHierarchy: hierarchy, height: 1500, vertexFormat: Cesium.PerInstanceColorAppearance.VERTEX_FORMAT }),
          attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(fill) },
        })
      );
      if (showColumn) {
        columnInstances.push(
          new Cesium.GeometryInstance({
            geometry: new Cesium.PolygonGeometry({
              polygonHierarchy: new Cesium.PolygonHierarchy(hierarchy.positions),
              height: 0,
              extrudedHeight: top,
              closeTop: true,
              closeBottom: false,
              vertexFormat: Cesium.PerInstanceColorAppearance.VERTEX_FORMAT,
            }),
            attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(new Cesium.Color(1, 0.62, 0.11, 0.07)) },
          })
        );
      }
      // Borders on the ground and at the top of the column.
      const ring = poly[0];
      const groundLine: Cesium.Cartesian3[] = [];
      const topLine: Cesium.Cartesian3[] = [];
      for (let k = 0; k < ring.length; k += 2) {
        groundLine.push(Cesium.Cartesian3.fromDegrees(ring[k], ring[k + 1], 2000));
        if (showColumn) topLine.push(Cesium.Cartesian3.fromDegrees(ring[k], ring[k + 1], top));
      }
      this.lines.add({ positions: groundLine, width: 2, material: Cesium.Material.fromType("Color", { color: C_INSIDE.withAlpha(0.95) }) });
      if (showColumn) {
        this.lines.add({ positions: topLine, width: 1.5, material: Cesium.Material.fromType("Color", { color: C_INSIDE.withAlpha(0.6) }) });
      }
    }
    if (groundInstances.length) {
      this.ground = prims.add(
        new Cesium.Primitive({
          geometryInstances: groundInstances,
          appearance: new Cesium.PerInstanceColorAppearance({ translucent: true, flat: true }),
          asynchronous: true,
          allowPicking: false,
        })
      );
    }
    if (columnInstances.length) {
      this.column = prims.add(
        new Cesium.Primitive({
          geometryInstances: columnInstances,
          appearance: new Cesium.PerInstanceColorAppearance({ translucent: true, flat: true, closed: false }),
          asynchronous: true,
          allowPicking: false,
        })
      );
    }
    if (showColumn) this.buildRuler(top);
    // Country name on the ground.
    this.labels.add({
      position: Cesium.Cartesian3.fromDegrees(unit.center.lon, unit.center.lat, 3000),
      text: unit.name,
      font: "600 14px system-ui, sans-serif",
      fillColor: C_INSIDE,
      outlineColor: Cesium.Color.BLACK,
      outlineWidth: 3,
      style: Cesium.LabelStyle.FILL_AND_OUTLINE,
      verticalOrigin: Cesium.VerticalOrigin.CENTER,
    });
  }

  /** Altitude ruler on the northernmost border point of the main polygon. */
  private buildRuler(topM: number) {
    const main = this.unit.polygons.reduce((a, b) => (b[0].length > a[0].length ? b : a), this.unit.polygons[0]);
    if (!main) return;
    const ring = main[0];
    let k = 0;
    for (let j = 0; j < ring.length; j += 2) if (ring[j + 1] > ring[k + 1]) k = j;
    const lon = ring[k];
    const lat = ring[k + 1];
    const color = C_INSIDE.withAlpha(0.8);
    this.lines.add({
      positions: [Cesium.Cartesian3.fromDegrees(lon, lat, 0), Cesium.Cartesian3.fromDegrees(lon, lat, topM)],
      width: 1.5,
      material: Cesium.Material.fromType("Color", { color }),
    });
    const topKm = topM / 1000;
    const steps = RULER_STEPS.filter((km) => km <= topKm * 1.001);
    if (!steps.length || steps[steps.length - 1] < topKm * 0.98) steps.push(Math.round(topKm));
    // Keep at most ~6 ticks.
    const every = Math.max(1, Math.ceil(steps.length / 6));
    steps.forEach((km, idx) => {
      if (idx % every !== 0 && idx !== steps.length - 1) return;
      this.labels.add({
        position: Cesium.Cartesian3.fromDegrees(lon, lat, km * 1000),
        text: `${km.toLocaleString("en-US")} km`,
        font: "500 11px system-ui, sans-serif",
        fillColor: color,
        showBackground: true,
        backgroundColor: Cesium.Color.fromCssColorString("rgba(10,16,28,0.7)"),
        horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
        pixelOffset: new Cesium.Cartesian2(6, 0),
      });
    });
  }

  // -------------------------------------------------------------------------
  // Classification

  /**
   * Classifies object i at the given state. Returns 1 inside (geo filled in),
   * 2 nearby for the profile, 0 otherwise.
   */
  private classify(pv: Float32Array, i: number, c: number, s: number, cosReach: number, cosNear: number, geo: Geodetic): number {
    const o = i * 6;
    const x = pv[o];
    if (x !== x) return 0;
    const y = pv[o + 1];
    const z = pv[o + 2];
    const xf = c * x + s * y;
    const yf = -s * x + c * y;
    const r = Math.hypot(xf, yf, z);
    const C = this.C;
    const dot = (xf * C[0] + yf * C[1] + z * C[2]) / r;
    if (dot < cosNear) return 0;
    if (r - R_EARTH > this.settings.columnKm * 1.02 + 30) return 0;
    ecefToGeodetic(xf, yf, z, geo);
    if (geo.altKm > this.settings.columnKm || geo.altKm < 0) return 0;
    if (dot < cosReach) return 2;
    const m = this.settings.marginKm;
    if (unitContains(this.unit, geo.lonDeg, geo.latDeg)) return 1;
    if (m > 0 && distanceToUnitKm(this.unit, geo.lonDeg, geo.latDeg, m) <= m) return 1;
    return 2;
  }

  private reachCosines() {
    // Angular reach of the whole unit (largest cap distance from the centre plus its radius).
    let reach = 0;
    for (const cap of this.unit.caps) {
      const ang = Math.acos(Math.max(-1, Math.min(1, cap.x * this.C[0] + cap.y * this.C[1] + cap.z * this.C[2])));
      reach = Math.max(reach, ang + cap.rRad);
    }
    reach += this.settings.marginKm / R_EARTH + 0.002;
    const near = Math.min(Math.PI, Math.max(reach, this.unit.radiusRad) + PROFILE_REACH_KM / R_EARTH);
    return { cosReach: Math.cos(Math.min(Math.PI, reach)), cosNear: Math.cos(near) };
  }

  beforeApply(frame: OverlayFrame) {
    const objects = this.engine.catalogObjects;
    const n = objects.length;
    if (this.inside.length !== n) this.inside = new Uint8Array(n);
    const filter = this.engine.filterMaskView;
    const { pv, rotC: c, rotS: s, ms } = frame;
    const jumped = !(Math.abs(ms - this.lastMs) <= JUMP_MS);
    if (jumped) this.closeAll(this.lastMs);
    const { cosReach, cosNear } = this.reachCosines();
    const changed: number[] = [];
    const list: InsideObject[] = [];
    const nearby: number[] = [];
    const geo = this.geo;
    for (let i = 0; i < n; i++) {
      const k = filter[i] ? this.classify(pv, i, c, s, cosReach, cosNear, geo) : 0;
      const now = k === 1 ? 1 : 0;
      if (k === 1) list.push({ i, altKm: geo.altKm, latDeg: geo.latDeg, lonDeg: geo.lonDeg });
      if (k) nearby.push(i);
      if (now !== this.inside[i]) {
        this.inside[i] = now;
        changed.push(i);
        if (now) this.openPass(i, ms, geo.altKm);
        else this.closePass(i, ms);
      } else if (now) {
        const p = this.open.get(i);
        if (p) {
          p.minAltKm = Math.min(p.minAltKm, geo.altKm);
          p.maxAltKm = Math.max(p.maxAltKm, geo.altKm);
          p.startMs = Math.min(p.startMs, ms);
          p.endMs = Math.max(p.endMs, ms);
        } else {
          this.openPass(i, ms, geo.altKm);
        }
      }
    }
    this.insideList = list;
    this.nearby = nearby;
    this.lastMs = ms;
    this.rev++;
    if (changed.length) {
      this.engine.markColorsDirty(changed);
      this.engine.markOrbitsDirty();
    }
  }

  /** Orbit mode "scenario": the objects over the country now. */
  orbitCandidates(): number[] {
    return this.insideList.map((it) => it.i);
  }

  private openPass(i: number, ms: number, altKm: number) {
    this.open.set(i, { i, startMs: ms, endMs: ms, minAltKm: altKm, maxAltKm: altKm });
    this.seen.add(i);
  }

  private closePass(i: number, ms: number) {
    const p = this.open.get(i);
    if (!p) return;
    this.open.delete(i);
    if (ms === ms) {
      p.startMs = Math.min(p.startMs, ms);
      p.endMs = Math.max(p.endMs, ms);
    }
    this.log.push(p);
    if (this.log.length > MAX_LOG) this.log.splice(0, this.log.length - MAX_LOG);
  }

  private closeAll(ms: number) {
    for (const i of Array.from(this.open.keys())) this.closePass(i, ms);
  }

  visible(i: number): boolean {
    return this.settings.others !== "hide" || this.inside[i] === 1;
  }

  color(i: number): number {
    if (this.inside[i]) return KEY_INSIDE;
    if (this.settings.others !== "dim") return 0;
    const base = this.engine.basePacked[i];
    let key = this.dimKeys.get(base);
    if (key === undefined) {
      const col = unpack(base, { red: 0, green: 0, blue: 0, alpha: 0 });
      key = pack([col.red, col.green, col.blue, col.alpha * 0.22]);
      this.dimKeys.set(base, key);
    }
    return key;
  }

  size(i: number, base: number): number {
    return this.inside[i] ? base + 3 : base;
  }

  update(frame: OverlayFrame) {
    this.lastFrame = frame;
    if (!frame.positionsChanged) return;
    const { pv, rotC: c, rotS: s } = frame;
    const objects = this.engine.catalogObjects;
    const show = this.settings.showLabels;
    const list = show ? this.insideList.slice(0, MAX_LABELS) : [];
    while (this.dropPool.length < list.length) {
      // Start on the ground, not at the Earth's centre: Cesium's 2D projection of polylines
      // (hidden ones included) fails on a point that has no latitude and longitude.
      const g0 = Cesium.Cartesian3.fromDegrees(this.unit.center.lon, this.unit.center.lat, 0);
      const g1 = Cesium.Cartesian3.fromDegrees(this.unit.center.lon, this.unit.center.lat, 1000);
      this.dropPool.push(
        this.drops.add({ positions: [g0, g1], width: 1, show: false, material: Cesium.Material.fromType("Color", { color: C_INSIDE.withAlpha(0.7) }) })
      );
      this.labelPool.push(
        this.objLabels.add({
          position: Cesium.Cartesian3.ZERO,
          text: "",
          font: "600 12px system-ui, sans-serif",
          fillColor: Cesium.Color.WHITE,
          showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString("rgba(10,16,28,0.78)"),
          backgroundPadding: new Cesium.Cartesian2(6, 3),
          pixelOffset: new Cesium.Cartesian2(10, -10),
          horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
          verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
        })
      );
    }
    for (let k = 0; k < this.dropPool.length; k++) {
      const drop = this.dropPool[k];
      const label = this.labelPool[k];
      if (k >= list.length) {
        drop.show = false;
        label.show = false;
        continue;
      }
      const it = list[k];
      const o = it.i * 6;
      const x = pv[o];
      const y = pv[o + 1];
      const z = pv[o + 2];
      const pos = new Cesium.Cartesian3((c * x + s * y) * 1000, (-s * x + c * y) * 1000, z * 1000);
      if (this.flat) {
        drop.show = false;
      } else {
        drop.positions = [pos, Cesium.Cartesian3.fromDegrees(it.lonDeg, it.latDeg, 0)];
        drop.show = true;
      }
      label.position = pos;
      label.text = `${objects[it.i].name}  ${Math.round(it.altKm).toLocaleString("en-US")} km`;
      label.show = true;
    }
  }

  // -------------------------------------------------------------------------
  // Queries for the UI

  nowInside(): InsideObject[] {
    return this.insideList;
  }

  /** Passes seen while playing, most recent first (open ones included). */
  passLog(): CountryPass[] {
    const open = Array.from(this.open.values());
    return [...open, ...this.log.slice().reverse()];
  }

  get uniqueSeen(): number {
    return this.seen.size;
  }

  /** Increases every time the live lists change; the panel re-reads them on a new value. */
  get revision(): number {
    return this.rev;
  }

  clearLog() {
    this.rev++;
    this.log = [];
    this.open.clear();
    this.seen.clear();
    for (const it of this.insideList) this.openPass(it.i, this.lastMs, it.altKm);
  }

  /** Profile across the country as seen from `headingRad` (direction the viewer looks). */
  profile(headingRad: number): ProfileData {
    const frame = this.lastFrame;
    const points: ProfilePoint[] = [];
    const ch = Math.cos(headingRad);
    const sh = Math.sin(headingRad);
    if (frame) {
      const { pv, rotC: c, rotS: s } = frame;
      const { C, E, N } = this;
      const geo = this.geo;
      for (const i of this.nearby) {
        const o = i * 6;
        const x = pv[o];
        if (x !== x) continue;
        const y = pv[o + 1];
        const z = pv[o + 2];
        const xf = c * x + s * y;
        const yf = -s * x + c * y;
        ecefToGeodetic(xf, yf, z, geo);
        if (geo.altKm < 0 || geo.altKm > this.settings.columnKm) continue;
        const r = Math.hypot(xf, yf, z);
        const ux = xf / r;
        const uy = yf / r;
        const uz = z / r;
        const e = R_EARTH * (ux * E[0] + uy * E[1] + uz * E[2]);
        const nn = R_EARTH * (ux * N[0] + uy * N[1] + uz * N[2]);
        if (ux * C[0] + uy * C[1] + uz * C[2] < 0) continue;
        // Earth-fixed velocity (TEME velocity rotated; Earth rotation neglected, ~0.5 km/s at most).
        const vx = c * pv[o + 3] + s * pv[o + 4];
        const vy = -s * pv[o + 3] + c * pv[o + 4];
        const vz = pv[o + 5];
        const ve = vx * E[0] + vy * E[1] + vz * E[2];
        const vn = vx * N[0] + vy * N[1] + vz * N[2];
        points.push({
          i,
          along: e * ch - nn * sh,
          depth: e * sh + nn * ch,
          altKm: geo.altKm,
          inside: this.inside[i] === 1,
          vAlong: ve * ch - vn * sh,
          vUp: vx * ux + vy * uy + vz * uz,
        });
      }
    }
    return { headingRad, extent: this.extentAlong(headingRad), points, columnKm: this.settings.columnKm };
  }

  private extentAlong(headingRad: number): [number, number] {
    if (Math.abs(this.extentCache.heading - headingRad) < 0.01) return this.extentCache.extent;
    const ch = Math.cos(headingRad);
    const sh = Math.sin(headingRad);
    let lo = Infinity;
    let hi = -Infinity;
    const { C, E, N } = this;
    for (let k = 0; k < this.unit.polygons.length; k++) {
      const cap = this.unit.caps[k];
      if (Math.acos(Math.max(-1, Math.min(1, cap.x * C[0] + cap.y * C[1] + cap.z * C[2]))) > 0.3) continue; // far-away parts
      const ring = this.unit.polygons[k][0];
      for (let j = 0; j < ring.length; j += 2) {
        const lat = ring[j + 1] * DEG;
        const lon = ring[j] * DEG;
        const ux = Math.cos(lat) * Math.cos(lon);
        const uy = Math.cos(lat) * Math.sin(lon);
        const uz = Math.sin(lat);
        const e = R_EARTH * (ux * E[0] + uy * E[1] + uz * E[2]);
        const n = R_EARTH * (ux * N[0] + uy * N[1] + uz * N[2]);
        const a = e * ch - n * sh;
        lo = Math.min(lo, a);
        hi = Math.max(hi, a);
      }
    }
    const extent: [number, number] = Number.isFinite(lo) ? [lo, hi] : [-100, 100];
    this.extentCache = { heading: headingRad, extent };
    return extent;
  }

  /** Direction (heading, rad) the camera looks at the country from. */
  viewHeading(): number {
    const cam = this.engine.viewer.camera;
    const center = Cesium.Cartesian3.fromDegrees(this.unit.center.lon, this.unit.center.lat, 0);
    const pos = cam.positionWC;
    const d = Cesium.Cartesian3.subtract(center, pos, new Cesium.Cartesian3());
    const de = d.x * this.E[0] + d.y * this.E[1] + d.z * this.E[2];
    const dn = d.x * this.N[0] + d.y * this.N[1] + d.z * this.N[2];
    if (Math.hypot(de, dn) < 1e3) return cam.heading; // looking straight down
    return Math.atan2(de, dn);
  }

  // -------------------------------------------------------------------------
  // Camera: top and side views, optionally locked on the country (the camera
  // then orbits and zooms around it and cannot pan away).

  private cameraTarget(view: "top" | "side", headingRad: number): { frame: Cesium.Matrix4; center: Cesium.Cartesian3; hpr: Cesium.HeadingPitchRange } {
    const radiusKm = Math.max(40, this.unit.radiusRad * R_EARTH);
    const colKm = this.settings.columnKm;
    if (view === "top") {
      const center = Cesium.Cartesian3.fromDegrees(this.unit.center.lon, this.unit.center.lat, 0);
      const rangeKm = Math.max(radiusKm * 3.2, 350);
      return {
        frame: Cesium.Transforms.eastNorthUpToFixedFrame(center),
        center,
        hpr: new Cesium.HeadingPitchRange(headingRad, -89.9 * DEG, rangeKm * 1000),
      };
    }
    // Side: look almost horizontally at the column; aimed low so that the whole
    // column sits above the time bar.
    const shownKm = Math.min(colKm, 4000);
    const center = Cesium.Cartesian3.fromDegrees(this.unit.center.lon, this.unit.center.lat, shownKm * 0.36 * 1000);
    const rangeKm = Math.max(shownKm * 2.15, radiusKm * 3.4, 600);
    return {
      frame: Cesium.Transforms.eastNorthUpToFixedFrame(center),
      center,
      hpr: new Cesium.HeadingPitchRange(headingRad, -7 * DEG, rangeKm * 1000),
    };
  }

  /** Flies to a top or side view; with `lock`, the camera stays centred on the country. On the 2D map: the country from above. */
  flyTo(view: "top" | "side", lock: boolean, headingRad = 0) {
    const cam = this.engine.viewer.camera;
    this.engine.unlockCamera();
    if (this.flat) {
      cam.flyTo({ destination: this.mapRectangle(), duration: 1.4 });
      return;
    }
    const { frame, center, hpr } = this.cameraTarget(view, headingRad);
    cam.flyToBoundingSphere(new Cesium.BoundingSphere(center, 1), {
      offset: hpr,
      duration: 1.6,
      complete: () => {
        if (lock && !this.destroyed) cam.lookAtTransform(frame, hpr);
      },
    });
  }

  /** The country and its surroundings on the 2D map. */
  private mapRectangle(): Cesium.Rectangle {
    const rDeg = Math.max(0.6, (this.unit.radiusRad * 180) / Math.PI);
    const lat = this.unit.center.lat;
    const halfLat = rDeg * 2.6;
    const halfLon = Math.min(180, halfLat / Math.max(0.2, Math.cos(lat * DEG)));
    return Cesium.Rectangle.fromDegrees(
      this.unit.center.lon - halfLon,
      Math.max(-89.9, lat - halfLat),
      this.unit.center.lon + halfLon,
      Math.min(89.9, lat + halfLat)
    );
  }

  /** Locks the camera on the country from where it is now (or unlocks it). Not on the 2D map. */
  setLocked(lock: boolean) {
    const cam = this.engine.viewer.camera;
    if (!lock || this.flat) {
      this.engine.unlockCamera();
      return;
    }
    const center = Cesium.Cartesian3.fromDegrees(this.unit.center.lon, this.unit.center.lat, 0);
    const frame = Cesium.Transforms.eastNorthUpToFixedFrame(center);
    // Current camera position, as heading/pitch/range around the country centre.
    const inv = Cesium.Matrix4.inverseTransformation(frame, new Cesium.Matrix4());
    const local = Cesium.Matrix4.multiplyByPoint(inv, cam.positionWC, new Cesium.Cartesian3());
    const range = Cesium.Cartesian3.magnitude(local);
    if (!(range > 1)) return;
    const heading = Math.atan2(-local.x, -local.y);
    const pitch = Math.asin(Math.max(-1, Math.min(1, -local.z / range)));
    cam.lookAtTransform(frame, new Cesium.HeadingPitchRange(heading, pitch, range));
  }

  // -------------------------------------------------------------------------
  // Scan a time range for passes

  scan(startMs: number, endMs: number, stepS: number, onProgress?: (f: number) => void) {
    const times: number[] = [];
    const step = Math.max(1, stepS) * 1000;
    for (let t = startMs; t <= endMs; t += step) times.push(t);
    const n = this.engine.catalogObjects.length;
    const filter = this.engine.filterMaskView;
    const open = new Map<number, CountryPass & { last: number }>();
    const passes: CountryPass[] = [];
    const geo: Geodetic = { latDeg: 0, lonDeg: 0, altKm: 0 };
    let prevT = NaN;
    const job = this.engine.runScan(
      times,
      (t, pv) => {
        const { cosReach, cosNear } = this.reachCosines();
        const theta = gmstOf(t);
        const c = Math.cos(theta);
        const s = Math.sin(theta);
        for (let i = 0; i < n; i++) {
          if (!filter[i]) continue;
          const k = this.classify(pv, i, c, s, cosReach, cosNear, geo);
          if (k !== 1) continue;
          const p = open.get(i);
          if (p && p.last === prevT) {
            p.last = t;
            p.endMs = t;
            p.minAltKm = Math.min(p.minAltKm, geo.altKm);
            p.maxAltKm = Math.max(p.maxAltKm, geo.altKm);
          } else {
            if (p) passes.push(finish(p, step));
            open.set(i, { i, startMs: t, endMs: t, last: t, minAltKm: geo.altKm, maxAltKm: geo.altKm });
          }
        }
        // Close passes not seen at this epoch.
        for (const [i, p] of open) {
          if (p.last !== t) {
            passes.push(finish(p, step));
            open.delete(i);
          }
        }
        prevT = t;
      },
      onProgress
    );
    const promise = job.promise.then(() => {
      for (const p of open.values()) passes.push(finish(p, step));
      passes.sort((a, b) => a.startMs - b.startMs);
      if (!this.destroyed) {
        this.scanPasses = passes;
        this.scanRange = [startMs, endMs];
      }
      return passes;
    });
    return { promise, cancel: job.cancel };
  }

  destroy() {
    this.destroyed = true;
    const prims = this.engine.viewer.scene.primitives;
    for (const p of [this.ground, this.column, this.lines, this.labels, this.drops, this.objLabels]) {
      if (p) prims.remove(p);
    }
  }
}

function finish(p: CountryPass & { last?: number }, step: number): CountryPass {
  // Sampled every `step`: the pass extends about half a step beyond the samples.
  return { i: p.i, startMs: p.startMs - step / 2, endMs: p.endMs + step / 2, minAltKm: p.minAltKm, maxAltKm: p.maxAltKm };
}
