// Conjunction scenario: a primary object and up to eight secondaries. The
// relative motion of each secondary in the primary's RIC frame is computed for
// a time window (lib/conjunction.ts), drawn on the globe attached to the
// primary and shown in the RIC plot (Components/RicPlot.tsx). The camera can
// ride along in the primary's RIC frame, so that the view matches the plot:
// in-track to the right, radial up, cross-track towards the viewer.

import * as Cesium from "cesium";
import { hexToRgba, pack, unpack } from "../colors";
import { PairAnalysis, analysePair, ricBasis } from "../conjunction";
import type { SceneEngine } from "../engine";
import type { OverlayFrame, ScenarioOverlay } from "./types";

export const MAX_SECONDARIES = 8;
export const PRIMARY_HEX = "#f8f9fa";
export const SECONDARY_HEX = ["#ff9f1c", "#ff4d6d", "#c77dff", "#3ddc84", "#ffd166", "#4cc9f0", "#f15bb5", "#90be6d"];
export const AXIS_HEX = { R: "#ff6b6b", I: "#3ddc84", C: "#4cc9f0" };

export interface ConjunctionSetup {
  primary: number | null;
  secondaries: number[];
  window: [number, number];
}

export interface ConjunctionSettings {
  others: "show" | "dim" | "hide";
  showLines: boolean; // primary–secondary lines with the range
  showRelPaths: boolean; // relative paths around the primary (globe only)
  showAxes: boolean; // RIC axes at the primary (globe only)
}

export const DEFAULT_CONJUNCTION_SETTINGS: ConjunctionSettings = {
  others: "dim",
  showLines: true,
  showRelPaths: true,
  showAxes: true,
};

/** Camera views in the RIC frame, named after the plot they match (x × y). */
export type RicView = "ir" | "ic" | "cr";

export const RIC_VIEWS: Record<RicView, { label: string; short: string; heading: number; pitch: number }> = {
  // Local frame: x = in-track, y = cross-track, z = radial.
  ir: { label: "In-track × radial", short: "I × R", heading: 0, pitch: -8 * (Math.PI / 180) },
  ic: { label: "In-track × cross-track", short: "I × C", heading: 0, pitch: -Math.PI / 2 + 1e-3 },
  cr: { label: "Cross-track × radial", short: "C × R", heading: -Math.PI / 2, pitch: -8 * (Math.PI / 180) },
};

export const secondaryHex = (k: number) => SECONDARY_HEX[k % SECONDARY_HEX.length];

const fmtRange = (km: number) =>
  km < 1 ? `${Math.round(km * 1000)} m` : km < 10 ? `${km.toFixed(2)} km` : `${km.toLocaleString("en-US", { maximumFractionDigits: km < 1000 ? 1 : 0 })} km`;

export class ConjunctionOverlay implements ScenarioOverlay {
  private readonly engine: SceneEngine;
  private settings: ConjunctionSettings;
  private setup: ConjunctionSetup = { primary: null, secondaries: [], window: [0, 0] };
  /** -1: not involved, 0: primary, k + 1: secondary k. */
  private role: Int16Array;
  private flat: boolean;
  private destroyed = false;
  private dimKeys = new Map<number, number>();
  private readonly onCamera: (locked: boolean) => void;

  analyses: PairAnalysis[] = [];
  revision = 0;

  // Primitives in the Earth-fixed frame
  private lines: Cesium.PolylineCollection;
  private labels: Cesium.LabelCollection;
  private linePool: Cesium.Polyline[] = [];
  private labelPool: Cesium.Label[] = [];
  private primaryLabel: Cesium.Label;
  // Primitives in the primary's RIC frame (model matrix = the frame)
  private rel: Cesium.PolylineCollection;
  private relPoints: Cesium.PointPrimitiveCollection;
  private relLabels: Cesium.LabelCollection;
  private axes: Cesium.PolylineCollection;
  private axisLabels: Cesium.LabelCollection;
  private axisLength = 0;

  private readonly frameM = Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY);
  private frameOk = false;
  private camLocked = false;
  private readonly camM = new Cesium.Matrix4();
  private lastLabelMs = 0;
  private lastFrame: OverlayFrame | null = null;

  constructor(engine: SceneEngine, settings: ConjunctionSettings, onCamera: (locked: boolean) => void) {
    this.engine = engine;
    this.settings = { ...settings };
    this.onCamera = onCamera;
    this.flat = engine.currentViewMode === "2d";
    this.role = new Int16Array(engine.catalogObjects.length).fill(-1);
    const prims = engine.viewer.scene.primitives;
    this.lines = prims.add(new Cesium.PolylineCollection());
    this.labels = prims.add(new Cesium.LabelCollection());
    this.rel = prims.add(new Cesium.PolylineCollection());
    this.relPoints = prims.add(new Cesium.PointPrimitiveCollection());
    this.relLabels = prims.add(new Cesium.LabelCollection());
    this.axes = prims.add(new Cesium.PolylineCollection());
    this.axisLabels = prims.add(new Cesium.LabelCollection());
    this.primaryLabel = this.labels.add(this.labelOptions(PRIMARY_HEX));
  }

  private labelOptions(hex: string, below = false): Cesium.Label.ConstructorOptions {
    return {
      position: Cesium.Cartesian3.fromDegrees(0, 0, 0),
      text: "",
      font: "600 12px system-ui, sans-serif",
      fillColor: Cesium.Color.fromCssColorString(hex),
      showBackground: true,
      backgroundColor: Cesium.Color.fromCssColorString("rgba(10,16,28,0.8)"),
      backgroundPadding: new Cesium.Cartesian2(6, 3),
      // The primary's label above, the secondaries' below: close pairs stay readable.
      pixelOffset: new Cesium.Cartesian2(10, below ? 10 : -10),
      horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
      verticalOrigin: below ? Cesium.VerticalOrigin.TOP : Cesium.VerticalOrigin.BOTTOM,
      show: false,
    };
  }

  // -------------------------------------------------------------------------
  // Setup

  get currentSetup(): ConjunctionSetup {
    return this.setup;
  }

  /** New primary, secondaries or window: recomputes the relative motion. */
  setSetup(setup: ConjunctionSetup) {
    this.setup = { primary: setup.primary, secondaries: setup.secondaries.slice(0, MAX_SECONDARIES), window: [setup.window[0], setup.window[1]] };
    const n = this.engine.catalogObjects.length;
    if (this.role.length !== n) this.role = new Int16Array(n);
    this.role.fill(-1);
    const prop = this.engine.propagator;
    const { primary, secondaries, window } = this.setup;
    this.analyses = [];
    if (primary !== null) this.role[primary] = 0;
    secondaries.forEach((s, k) => {
      if (s !== primary) this.role[s] = k + 1;
    });
    if (prop && primary !== null && window[1] > window[0]) {
      for (const s of secondaries) {
        if (s === primary) continue;
        this.analyses.push(analysePair(prop, primary, s, window[0], window[1]));
      }
    }
    this.revision++;
    this.buildRelPaths();
    this.engine.markColorsDirty();
    this.engine.refreshVisibility();
    this.engine.markOrbitsDirty();
    if (this.lastFrame) this.update({ ...this.lastFrame, positionsChanged: true });
  }

  setSettings(next: ConjunctionSettings) {
    const prev = this.settings;
    this.settings = { ...next };
    if (prev.others !== next.others) {
      this.engine.markColorsDirty();
      this.engine.refreshVisibility();
    }
    if (prev.showRelPaths !== next.showRelPaths) this.buildRelPaths();
    if (this.lastFrame) this.update({ ...this.lastFrame, positionsChanged: true });
  }

  setViewMode(mode: "3d" | "2d") {
    this.flat = mode === "2d";
    if (this.flat && this.camLocked) this.unlockCamera();
    // Primitives in the RIC frame have positions near the origin, which Cesium cannot
    // project onto the map (even hidden ones): rebuilt when back on the globe.
    this.axes.removeAll();
    this.axisLabels.removeAll();
    this.axisLength = 0;
    this.buildRelPaths();
    if (this.lastFrame) this.update({ ...this.lastFrame, positionsChanged: true });
  }

  /** Colour of a catalogue index in this scenario (null: not involved). */
  roleHex(i: number): string | null {
    const r = this.role[i];
    if (r === undefined || r < 0) return null;
    return r === 0 ? PRIMARY_HEX : secondaryHex(r - 1);
  }

  // -------------------------------------------------------------------------
  // Hooks for the engine

  visible(i: number): boolean {
    return this.settings.others !== "hide" || this.role[i] >= 0;
  }

  forceShow(i: number): boolean {
    return this.role[i] >= 0;
  }

  color(i: number): number {
    const r = this.role[i];
    if (r >= 0) return pack(hexToRgba(r === 0 ? PRIMARY_HEX : secondaryHex(r - 1)));
    if (this.settings.others !== "dim") return 0;
    const base = this.engine.basePacked[i];
    let key = this.dimKeys.get(base);
    if (key === undefined) {
      const c = unpack(base, { red: 0, green: 0, blue: 0, alpha: 0 });
      key = pack([c.red, c.green, c.blue, c.alpha * 0.22]);
      this.dimKeys.set(base, key);
    }
    return key;
  }

  size(i: number, base: number): number {
    const r = this.role[i];
    return r === 0 ? base + 6 : r > 0 ? base + 5 : base;
  }

  orbitCandidates(): number[] {
    const { primary, secondaries } = this.setup;
    return primary === null ? secondaries.slice() : [primary, ...secondaries.filter((s) => s !== primary)];
  }

  pick(): number | null {
    return null;
  }

  // -------------------------------------------------------------------------
  // Drawing

  /** Relative paths of the secondaries (whole window) and their closest approaches, in the RIC frame. */
  private buildRelPaths() {
    this.rel.removeAll();
    this.relPoints.removeAll();
    this.relLabels.removeAll();
    if (this.flat || !this.settings.showRelPaths) return;
    this.analyses.forEach((a, k) => {
      const color = Cesium.Color.fromCssColorString(secondaryHex(k));
      const positions: Cesium.Cartesian3[] = [];
      let last: Cesium.Cartesian3 | null = null;
      for (const s of a.samples) {
        // Local frame: x = in-track, y = cross-track, z = radial (metres).
        const p = new Cesium.Cartesian3(s.i * 1000, s.c * 1000, s.r * 1000);
        if (last && Cesium.Cartesian3.equalsEpsilon(p, last, 0, 1e-3)) continue;
        positions.push(p);
        last = p;
      }
      if (positions.length >= 2) {
        this.rel.add({ positions, width: 2, material: Cesium.Material.fromType("Color", { color: color.withAlpha(0.85) }) });
      }
      const c = a.closest;
      if (c) {
        const pos = new Cesium.Cartesian3(c.ric[1] * 1000, c.ric[2] * 1000, c.ric[0] * 1000);
        this.relPoints.add({ position: pos, pixelSize: 9, color: Cesium.Color.TRANSPARENT, outlineColor: color, outlineWidth: 2 });
        this.relLabels.add({
          position: pos,
          text: `TCA ${new Date(c.tMs).toISOString().slice(11, 19)} · ${fmtRange(c.rangeKm)}`,
          font: "500 11px system-ui, sans-serif",
          fillColor: color,
          showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString("rgba(10,16,28,0.72)"),
          backgroundPadding: new Cesium.Cartesian2(5, 2),
          pixelOffset: new Cesium.Cartesian2(9, 9),
          horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
          verticalOrigin: Cesium.VerticalOrigin.TOP,
        });
      }
    });
  }

  private setAxes(lengthM: number) {
    if (Math.abs(lengthM - this.axisLength) < this.axisLength * 0.15) return;
    this.axisLength = lengthM;
    this.axes.removeAll();
    this.axisLabels.removeAll();
    const L = lengthM;
    const axes: [string, Cesium.Cartesian3, string][] = [
      ["R", new Cesium.Cartesian3(0, 0, L), AXIS_HEX.R],
      ["I", new Cesium.Cartesian3(L, 0, 0), AXIS_HEX.I],
      ["C", new Cesium.Cartesian3(0, L, 0), AXIS_HEX.C],
    ];
    for (const [name, tip, hex] of axes) {
      const color = Cesium.Color.fromCssColorString(hex);
      this.axes.add({
        positions: [Cesium.Cartesian3.ZERO, tip],
        width: 3,
        material: Cesium.Material.fromType("Color", { color: color.withAlpha(0.9) }),
      });
      this.axisLabels.add({
        position: tip,
        text: name,
        font: "700 12px system-ui, sans-serif",
        fillColor: color,
        pixelOffset: new Cesium.Cartesian2(5, -5),
        horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
        verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
      });
    }
  }

  /** The primary's RIC frame in the Earth-fixed frame (x = I, y = C, z = R), from the display states. */
  private computeFrame(frame: OverlayFrame): boolean {
    const p = this.setup.primary;
    if (p === null) return false;
    const { pv, rotC: c, rotS: s } = frame;
    const o = p * 6;
    if (pv[o] !== pv[o]) return false;
    const st = [
      c * pv[o] + s * pv[o + 1],
      -s * pv[o] + c * pv[o + 1],
      pv[o + 2],
      c * pv[o + 3] + s * pv[o + 4],
      -s * pv[o + 3] + c * pv[o + 4],
      pv[o + 5],
    ];
    const b = ricBasis(st);
    if (!b) return false;
    const m = this.frameM as unknown as number[];
    // Column-major: columns are the local axes x = I, y = C, z = R, then the origin (m).
    m[0] = b.I[0];
    m[1] = b.I[1];
    m[2] = b.I[2];
    m[3] = 0;
    m[4] = b.C[0];
    m[5] = b.C[1];
    m[6] = b.C[2];
    m[7] = 0;
    m[8] = b.R[0];
    m[9] = b.R[1];
    m[10] = b.R[2];
    m[11] = 0;
    m[12] = st[0] * 1000;
    m[13] = st[1] * 1000;
    m[14] = st[2] * 1000;
    m[15] = 1;
    return true;
  }

  update(frame: OverlayFrame) {
    if (this.destroyed) return;
    this.lastFrame = frame;
    this.frameOk = this.computeFrame(frame);
    const globe = !this.flat && this.frameOk;
    const cam = this.engine.viewer.camera;

    // Things attached to the primary's frame follow it every frame.
    this.rel.show = globe && this.settings.showRelPaths;
    this.relPoints.show = this.rel.show;
    this.relLabels.show = this.rel.show;
    this.axes.show = globe && this.settings.showAxes;
    this.axisLabels.show = this.axes.show;
    if (globe) {
      for (const c of [this.rel, this.relPoints, this.relLabels, this.axes, this.axisLabels]) c.modelMatrix = this.frameM;
      if (this.settings.showAxes) {
        const origin = Cesium.Matrix4.getTranslation(this.frameM, new Cesium.Cartesian3());
        const dist = Cesium.Cartesian3.distance(cam.positionWC, origin);
        this.setAxes(Math.max(20, Math.min(2e6, dist * 0.18)));
      }
    }
    this.followCamera();

    if (!frame.positionsChanged) return;
    // Positions every time they change; the range in the labels a few times a second.
    const now = performance.now();
    const texts = now - this.lastLabelMs > 150;
    if (texts) this.lastLabelMs = now;
    this.updateLinesAndLabels(frame, texts);
  }

  private fixedPos(frame: OverlayFrame, i: number): Cesium.Cartesian3 | null {
    const { pv, rotC: c, rotS: s } = frame;
    const o = i * 6;
    const x = pv[o];
    if (x !== x) return null;
    const y = pv[o + 1];
    return new Cesium.Cartesian3((c * x + s * y) * 1000, (-s * x + c * y) * 1000, pv[o + 2] * 1000);
  }

  private updateLinesAndLabels(frame: OverlayFrame, texts = true) {
    const objects = this.engine.catalogObjects;
    const { primary, secondaries } = this.setup;
    const pPos = primary !== null ? this.fixedPos(frame, primary) : null;
    if (primary !== null && pPos) {
      this.primaryLabel.position = pPos;
      if (texts) this.primaryLabel.text = `${objects[primary]?.name ?? ""} · primary`;
      this.primaryLabel.show = true;
    } else {
      this.primaryLabel.show = false;
    }
    const list = secondaries.filter((s) => s !== primary);
    while (this.linePool.length < list.length) {
      const k = this.linePool.length;
      const color = Cesium.Color.fromCssColorString(secondaryHex(k));
      // Valid ground points: Cesium's 2D projection fails on positions without a latitude.
      const g0 = Cesium.Cartesian3.fromDegrees(0, 0, 0);
      const g1 = Cesium.Cartesian3.fromDegrees(0, 0, 1000);
      this.linePool.push(
        this.lines.add({
          positions: [g0, g1],
          width: 1.5,
          show: false,
          material: Cesium.Material.fromType("PolylineDash", { color: color.withAlpha(0.85), dashLength: 12 }),
        })
      );
      this.labelPool.push(this.labels.add(this.labelOptions(secondaryHex(k), true)));
    }
    for (let k = 0; k < this.linePool.length; k++) {
      const line = this.linePool[k];
      const label = this.labelPool[k];
      const s = list[k];
      const sPos = s !== undefined ? this.fixedPos(frame, s) : null;
      if (s === undefined || !sPos) {
        line.show = false;
        label.show = false;
        continue;
      }
      const name = objects[s]?.name ?? "";
      if (pPos) {
        if (texts || !label.text) label.text = `${name} · ${fmtRange(Cesium.Cartesian3.distance(pPos, sPos) / 1000)}`;
        line.positions = [pPos, sPos];
        line.show = this.settings.showLines;
      } else {
        label.text = name;
        line.show = false;
      }
      label.position = sPos;
      label.show = true;
    }
  }

  // -------------------------------------------------------------------------
  // Camera in the RIC frame

  get cameraLocked(): boolean {
    return this.camLocked;
  }

  /** Puts the camera in the primary's RIC frame, looking at it from `view`, `rangeKm` away. */
  lockCamera(view: RicView, rangeKm: number): boolean {
    if (this.flat || !this.lastFrame || !this.computeFrame(this.lastFrame)) return false;
    const cam = this.engine.viewer.camera;
    this.engine.unlockCamera();
    this.engine.setCloseZoom(true);
    const v = RIC_VIEWS[view];
    cam.lookAtTransform(this.frameM, new Cesium.HeadingPitchRange(v.heading, v.pitch, Math.max(0.05, rangeKm) * 1000));
    Cesium.Matrix4.clone(this.frameM, this.camM);
    if (!this.camLocked) {
      this.camLocked = true;
      this.onCamera(true);
    }
    return true;
  }

  unlockCamera() {
    if (!this.camLocked) return;
    this.camLocked = false;
    this.engine.unlockCamera();
    this.engine.setCloseZoom(false);
    this.onCamera(false);
  }

  /** Keeps the camera's pose in the moving RIC frame (unless something else took the camera). */
  private followCamera() {
    if (!this.camLocked) return;
    const cam = this.engine.viewer.camera;
    if (!Cesium.Matrix4.equals(cam.transform, this.camM)) {
      // Another view (home, fly to, follow) took over.
      this.camLocked = false;
      this.engine.setCloseZoom(false);
      this.onCamera(false);
      return;
    }
    if (!this.frameOk || this.flat) return;
    const pos = Cesium.Cartesian3.clone(cam.position);
    const dir = Cesium.Cartesian3.clone(cam.direction);
    const up = Cesium.Cartesian3.clone(cam.up);
    cam.lookAtTransform(this.frameM);
    Cesium.Cartesian3.clone(pos, cam.position);
    Cesium.Cartesian3.clone(dir, cam.direction);
    Cesium.Cartesian3.clone(up, cam.up);
    Cesium.Cartesian3.cross(cam.direction, cam.up, cam.right);
    Cesium.Matrix4.clone(this.frameM, this.camM);
  }

  /** Flies to the primary from far enough to see all secondaries (camera not locked). */
  flyToPrimary() {
    const p = this.setup.primary;
    if (p === null || !this.lastFrame) return;
    const pos = this.fixedPos(this.lastFrame, p);
    if (!pos) return;
    this.unlockCamera();
    let reach = 300;
    for (const s of this.setup.secondaries) {
      const q = this.fixedPos(this.lastFrame, s);
      if (q) reach = Math.max(reach, Cesium.Cartesian3.distance(pos, q) / 1000);
    }
    const cam = this.engine.viewer.camera;
    if (this.flat) {
      const c = Cesium.Cartographic.fromCartesian(pos);
      const half = Math.min(80, Math.max(8, (reach / 111) * 1.5));
      cam.flyTo({
        destination: Cesium.Rectangle.fromDegrees(
          (c.longitude * 180) / Math.PI - half * 1.6,
          Math.max(-89, (c.latitude * 180) / Math.PI - half),
          (c.longitude * 180) / Math.PI + half * 1.6,
          Math.min(89, (c.latitude * 180) / Math.PI + half)
        ),
        duration: 1.2,
      });
      return;
    }
    cam.flyToBoundingSphere(new Cesium.BoundingSphere(pos, Math.min(4e7, reach * 1000)), {
      offset: new Cesium.HeadingPitchRange(0, -0.5, Math.min(8e7, Math.max(2e6, reach * 2600))),
      duration: 1.4,
    });
  }

  destroy() {
    this.destroyed = true;
    if (this.camLocked) {
      this.camLocked = false;
      this.engine.unlockCamera();
      this.engine.setCloseZoom(false);
    }
    const prims = this.engine.viewer.scene.primitives;
    for (const p of [this.lines, this.labels, this.rel, this.relPoints, this.relLabels, this.axes, this.axisLabels]) prims.remove(p);
  }
}
