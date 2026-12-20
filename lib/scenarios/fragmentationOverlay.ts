// Fragmentations scenario overlay.
//
// Two modes:
//   overview  the main catalogue, before an event is chosen: the parents of
//             EU SST's events stand out, everything else is dimmed.
//   event     the event's own objects (lib/fragmentation.ts: one element set
//             each, from the time of the event): the parent(s), the fragments
//             and the launch's other pieces.
//
// In an event the colours change at the moment of the breakup:
//   before    the intact parent in a cool colour, the other pieces grey; the
//             fragments are hidden (they did not exist yet).
//   at it     a pulse rings out from the breakup point; the parent turns pink,
//             the fragments appear white-hot and cool to their colour (amber,
//             or their period against the parent's) over a few simulated
//             minutes, and the other pieces fade back.
//
// The fragments' first element sets were made days or weeks after the event.
// SGP4 propagated back from them drifts mostly along the orbit (drag and
// timing), so at the event epoch they are spread around the parent's orbit
// instead of at the breakup point. anchorFragments() finds, for each fragment,
// the time shift along its own orbit that brings it closest to the breakup
// point at the event epoch; the overlay applies it near the event and fades it
// out towards the fragment's own element set, where the set is exact. A piece
// whose orbit never comes near the breakup point is not from this breakup.
//
// Every frame it computes each object's osculating elements at the clock
// (apogee, perigee, period, inclination) for the Gabbard diagram, and it marks
// where the breakup happened: the parent's position at the event epoch.

import * as Cesium from "cesium";
import { DEG, MU_EARTH, R_EARTH, gmst } from "../astro";
import type { SpaceObject } from "../catalog";
import { hexToRgba, pack } from "../colors";
import type { SceneEngine } from "../engine";
import { ROLE_FRAGMENT, ROLE_PARENT } from "../fragmentation";
import { fmtUtc } from "../format";
import type { Propagator } from "../propagator";
import type { OverlayFrame, ScenarioOverlay } from "./types";

/** The parent after the breakup (and the events' parents in the overview). */
export const PARENT_HEX = "#ec4f80";
/** The parent before the breakup, intact. */
export const INTACT_HEX = "#9fe3ff";
export const FRAGMENT_HEX = "#ffc94a";
export const OTHER_HEX = "#8b98ab";
/** Period against the parent's: shorter (energy lost), about the same, longer (energy gained). */
export const SHORTER_HEX = "#4a90e2";
export const SAME_HEX = "#a3abb8";
export const LONGER_HEX = "#e8833a";
/** The breakup point and its pulse. */
export const BREAKUP_HEX = "#f4f6fa";
/** Fragments right after the breakup. */
const HOT_HEX = "#ffffff";

export type FragOthers = "show" | "dim" | "hide";

export interface FragSettings {
  colorBy: "role" | "period";
  /** The launch's pieces that are neither parent nor fragment. */
  others: FragOthers;
  /** Hide the fragments before the event epoch. */
  hideBefore: boolean;
  showBreakup: boolean;
  /** Every orbit at once (the batched orbit layer), in the dots' colours. */
  allOrbits: boolean;
  orbitOpacity: number;
  /** Shift the fragments along their orbits so they start at the breakup point (see anchorFragments). */
  anchor: boolean;
}

export const DEFAULT_FRAG_SETTINGS: FragSettings = {
  colorBy: "role",
  others: "dim",
  hideBefore: true,
  showBreakup: true,
  allOrbits: false,
  orbitOpacity: 0.35,
  anchor: true,
};

const PERIOD_STEPS = 9; // colour steps per side of the period scale
/** Simulated time over which the fragments cool from white-hot to their colour. */
export const HEAT_MS = 8 * 60e3;
const HEAT_STEPS = 8;
/** The pulse at the breakup point (wall-clock time, so it shows at any replay speed). */
const PULSE_MS = 1500;
const PULSE_LAG_MS = 380;
const PULSE_RINGS = 2;
const FLASH_MS = 650;
/** Landing this close after the event epoch (a jump, or entering the event) plays the pulse too. */
const PULSE_WINDOW_MS = 5 * 60e3;
/** Opacity of the other pieces before and after the breakup (with "dim"; "show" keeps them at OTHER_SHOWN). */
const OTHER_BEFORE = 0.55;
const OTHER_AFTER = 0.22;
const OTHER_SHOWN = 0.85;

function mix(a: string, b: string, t: number): [number, number, number, number] {
  const ca = hexToRgba(a);
  const cb = hexToRgba(b);
  return [ca[0] + (cb[0] - ca[0]) * t, ca[1] + (cb[1] - ca[1]) * t, ca[2] + (cb[2] - ca[2]) * t, 0.95];
}

/** Blend two packed colours (0xRRGGBBAA), alpha included. */
function mixPacked(a: number, b: number, t: number): number {
  const ch = (shift: number) => {
    const x = (a >>> shift) & 255;
    const y = (b >>> shift) & 255;
    return Math.round(x + (y - x) * t);
  };
  return ((ch(24) << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0)) >>> 0;
}

/** CSS gradient of the period scale (legend). */
export const periodRampCss = () => `linear-gradient(90deg, ${SHORTER_HEX}, ${SAME_HEX}, ${LONGER_HEX})`;

export interface Breakup {
  latDeg: number;
  lonDeg: number;
  altKm: number;
  /** Earth-fixed position (m). */
  position: Cesium.Cartesian3;
}

// ---------------------------------------------------------------------------
// Fragments anchored to the breakup point

/** A fragment whose orbit stays farther than this from the breakup point is not counted as one of its fragments. */
export const ANCHOR_MAX_KM = 150;

export interface FragAnchor {
  /** Time shift per object at the event epoch (ms; 0 when not anchored): it is shown at t + shift. */
  shiftMs: Float64Array;
  /** Element-set epoch per object (ms): the shift fades out towards it. */
  setEpochMs: Float64Array;
  /** The anchored fragments. */
  indices: number[];
  /** Fragments whose orbit never comes within ANCHOR_MAX_KM of the breakup point. */
  rejected: number[];
  medianShiftMin: number;
  maxShiftMin: number;
  /** Distance to the breakup point at the event epoch, once shifted (km). */
  medianResidualKm: number;
  maxResidualKm: number;
}

type StateSource = Pick<Propagator, "stateAtShifted">;

const median = (v: number[]) => {
  if (!v.length) return NaN;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/**
 * For each fragment, the shift along its own orbit (within half a period) that brings it
 * closest to the parent's position at the event epoch. Element sets as they are (any time
 * shift already set on the propagator is ignored). Null without the parent's state there.
 */
export function anchorFragments(src: StateSource, objects: SpaceObject[], roles: Uint8Array, parent: number, epochMs: number): FragAnchor | null {
  const n = roles.length;
  const out = new Float64Array(6);
  src.stateAtShifted(parent, epochMs, 0, out);
  if (!(out[0] === out[0])) return null;
  const px = out[0];
  const py = out[1];
  const pz = out[2];
  const dist = (i: number, s: number) => {
    src.stateAtShifted(i, epochMs, s, out);
    const x = out[0];
    return x === x ? Math.hypot(x - px, out[1] - py, out[2] - pz) : Infinity;
  };
  const shiftMs = new Float64Array(n);
  const setEpochMs = new Float64Array(n);
  const indices: number[] = [];
  const rejected: number[] = [];
  const shifts: number[] = [];
  const residuals: number[] = [];
  const K = 72; // coarse samples over one period
  const G = 0.6180339887;
  for (let i = 0; i < n; i++) {
    setEpochMs[i] = objects[i]?.epochMs ?? NaN;
    if (roles[i] !== ROLE_FRAGMENT) continue;
    const T = (objects[i]?.periodMin ?? NaN) * 60e3;
    if (!(T > 0)) continue;
    let best = Infinity;
    let bestS = 0;
    for (let k = 0; k < K; k++) {
      const s = (k / K - 0.5) * T;
      const d = dist(i, s);
      if (d < best) {
        best = d;
        bestS = s;
      }
    }
    if (best === Infinity) continue; // no state at the event: leave it as it is
    // Golden-section search around the best sample, to half a second.
    let a = bestS - T / K;
    let b = bestS + T / K;
    let c = b - G * (b - a);
    let d = a + G * (b - a);
    let fc = dist(i, c);
    let fd = dist(i, d);
    while (b - a > 500) {
      if (fc < fd) {
        b = d;
        d = c;
        fd = fc;
        c = b - G * (b - a);
        fc = dist(i, c);
      } else {
        a = c;
        c = d;
        fc = fd;
        d = a + G * (b - a);
        fd = dist(i, d);
      }
    }
    const s = (a + b) / 2;
    const r = dist(i, s);
    const [res, shift] = r <= best ? [r, s] : [best, bestS];
    if (res > ANCHOR_MAX_KM) {
      rejected.push(i);
      continue;
    }
    shiftMs[i] = shift;
    indices.push(i);
    shifts.push(Math.abs(shift) / 60e3);
    residuals.push(res);
  }
  return {
    shiftMs,
    setEpochMs,
    indices,
    rejected,
    medianShiftMin: median(shifts),
    maxShiftMin: shifts.length ? Math.max(...shifts) : NaN,
    medianResidualKm: median(residuals),
    maxResidualKm: residuals.length ? Math.max(...residuals) : NaN,
  };
}

/** A shift along the orbit, for text: "40 s", "3.5 min", "12 min". */
export function fmtShiftMin(min: number): string {
  if (!Number.isFinite(min)) return "—";
  if (min < 1) return `${Math.max(1, Math.round(min * 60))} s`;
  return min < 10 ? `${min.toFixed(1)} min` : `${Math.round(min)} min`;
}

/** Share of the anchor shift applied at `ms`: all of it up to the event, none at the fragment's own element set. */
function anchorWeight(ms: number, epochMs: number, setMs: number): number {
  if (ms <= epochMs) return 1;
  if (!(setMs > epochMs)) return 0;
  return Math.max(0, Math.min(1, (setMs - ms) / (setMs - epochMs)));
}

// ---------------------------------------------------------------------------

export class FragmentationOverlay implements ScenarioOverlay {
  private readonly engine: SceneEngine;
  private settings: FragSettings;
  mode: "overview" | "event" = "overview";
  private n: number;
  // Overview: the parents of the listed events (1) in the main catalogue.
  private highlight: Uint8Array;
  // Event
  roles: Uint8Array;
  parents: number[] = [];
  epochMs = 0;
  /** Period scale of the colouring: |Δ period| (min) at the ends. */
  periodScale = 1;
  /** Colours after the breakup, once cooled (and in the overview). */
  private packed: Uint32Array;
  private packedBefore: Uint32Array;
  private hot = pack(hexToRgba(HOT_HEX, 1));
  private nowMs = 0;
  /** -1 before the event; 0 (white-hot) to HEAT_STEPS (cooled) after it. */
  private step = HEAT_STEPS;
  private prevMs = NaN;
  private reachMode = false;
  private anchor: FragAnchor | null = null;
  /** The propagator the anchor shifts were set on. */
  private anchorProp: Propagator | null = null;
  /** Osculating elements at the clock (NaN: no valid state). */
  readonly apo: Float32Array;
  readonly peri: Float32Array;
  readonly period: Float32Array;
  readonly inc: Float32Array;
  /**
   * Offsets from the parent at the clock (km), curvilinear in its orbit frame: in-track (arc
   * along the parent's orbit, + ahead), radial (+ above) and cross-track (arc). NaN without
   * a valid state, or without the parent's.
   */
  readonly ricI: Float32Array;
  readonly ricR: Float32Array;
  readonly ricC: Float32Array;
  /** Bumped when the elements were recomputed. */
  revision = 0;
  frameMs = 0;
  breakup: Breakup | null = null;
  private markers: Cesium.PointPrimitiveCollection;
  private labels: Cesium.LabelCollection;
  private marker: Cesium.PointPrimitive;
  private label: Cesium.Label;
  private rings: Cesium.PointPrimitive[] = [];
  private flash: Cesium.PointPrimitive;
  /** performance.now() when the pulse starts (-1: none). */
  private pulseStart = -1;
  private scratch = new Cesium.Color();

  constructor(engine: SceneEngine, settings: FragSettings) {
    this.engine = engine;
    this.settings = settings;
    this.n = engine.catalogObjects.length;
    this.highlight = new Uint8Array(this.n);
    this.roles = new Uint8Array(this.n);
    this.packed = new Uint32Array(this.n);
    this.packedBefore = new Uint32Array(this.n);
    this.apo = new Float32Array(this.n).fill(NaN);
    this.peri = new Float32Array(this.n).fill(NaN);
    this.period = new Float32Array(this.n).fill(NaN);
    this.inc = new Float32Array(this.n).fill(NaN);
    this.ricI = new Float32Array(this.n).fill(NaN);
    this.ricR = new Float32Array(this.n).fill(NaN);
    this.ricC = new Float32Array(this.n).fill(NaN);
    const scene = engine.viewer.scene;
    this.markers = scene.primitives.add(new Cesium.PointPrimitiveCollection());
    this.labels = scene.primitives.add(new Cesium.LabelCollection());
    const breakup = Cesium.Color.fromCssColorString(BREAKUP_HEX);
    this.marker = this.markers.add({
      position: new Cesium.Cartesian3(7e6, 0, 0),
      pixelSize: 12,
      color: breakup.withAlpha(0.12),
      outlineColor: breakup.withAlpha(0.9),
      outlineWidth: 1.5,
      show: false,
    });
    for (let k = 0; k < PULSE_RINGS; k++) {
      this.rings.push(
        this.markers.add({ position: new Cesium.Cartesian3(7e6, 0, 0), pixelSize: 10, color: Cesium.Color.TRANSPARENT, outlineColor: breakup, outlineWidth: 2.5, show: false })
      );
    }
    this.flash = this.markers.add({ position: new Cesium.Cartesian3(7e6, 0, 0), pixelSize: 16, color: breakup, show: false });
    this.label = this.labels.add({
      position: new Cesium.Cartesian3(7e6, 0, 0),
      text: "",
      font: "600 11px system-ui, sans-serif",
      fillColor: breakup,
      showBackground: true,
      backgroundColor: Cesium.Color.fromCssColorString("rgba(10,16,28,0.7)"),
      backgroundPadding: new Cesium.Cartesian2(5, 3),
      pixelOffset: new Cesium.Cartesian2(10, 10),
      horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
      verticalOrigin: Cesium.VerticalOrigin.TOP,
      show: false,
    });
  }

  /** Overview: highlight these catalogue objects (the events' parents). */
  setOverview(indices: number[]) {
    this.mode = "overview";
    this.highlight.fill(0);
    for (const i of indices) if (i >= 0 && i < this.n) this.highlight[i] = 1;
    this.breakup = null;
    this.setAnchor(null);
    this.pulseStart = -1;
    this.recolor();
  }

  /**
   * Event: roles per object (ROLE_*) and the event epoch. `atEvent`: the element sets are
   * those of the time of the event, so the breakup point can be computed (from the parent's).
   * `anchor`: the fragments' shifts to the breakup point (see anchorFragments).
   */
  setEvent(roles: Uint8Array, epochMs: number, atEvent = true, anchor: FragAnchor | null = null) {
    const entering = this.mode !== "event" || this.epochMs !== epochMs;
    this.mode = "event";
    this.roles = roles.length === this.n ? roles : new Uint8Array(this.n);
    this.parents = [];
    for (let i = 0; i < this.n; i++) if (this.roles[i] === ROLE_PARENT) this.parents.push(i);
    this.epochMs = epochMs;
    this.nowMs = this.engine.simMs();
    this.step = this.stepAt(this.nowMs);
    this.prevMs = NaN;
    // Period scale: the 95th percentile of the fragments' |Δ period|.
    const objs = this.engine.catalogObjects;
    const p0 = this.parents.length ? objs[this.parents[0]].periodMin : NaN;
    const d: number[] = [];
    if (Number.isFinite(p0)) for (let i = 0; i < this.n; i++) if (this.roles[i] === ROLE_FRAGMENT) d.push(Math.abs(objs[i].periodMin - p0));
    d.sort((a, b) => a - b);
    this.periodScale = Math.max(0.2, d.length ? d[Math.min(d.length - 1, Math.floor(d.length * 0.95))] : 1);
    this.setAnchor(atEvent && anchor && anchor.shiftMs.length === this.n ? anchor : null);
    if (atEvent) this.computeBreakup();
    else {
      this.breakup = null;
      this.updateMarker();
    }
    this.recolor();
    this.engine.refreshVisibility();
    this.engine.markOrbitsDirty();
    // Entering the event right after the breakup (the clock goes there): the pulse, once the camera has arrived.
    if (entering && this.breakup && this.nowMs >= epochMs && this.nowMs <= epochMs + PULSE_WINDOW_MS) this.pulse(1300);
  }

  setSettings(next: FragSettings) {
    const prev = this.settings;
    this.settings = next;
    if (prev.colorBy !== next.colorBy || prev.others !== next.others) this.recolor();
    if (prev.others !== next.others || prev.hideBefore !== next.hideBefore) this.engine.refreshVisibility();
    if (prev.anchor !== next.anchor) this.applyAnchor(this.engine.simMs(), true);
    this.updateMarker();
  }

  /** The sensor-reach screen: the dots take the reach colours (color() steps aside). */
  setReachMode(on: boolean) {
    if (on === this.reachMode) return;
    this.reachMode = on;
    if (on) this.pulseStart = -1;
    this.engine.markColorsDirty();
  }

  /** Anchored fragments and their shifts (null: none). */
  get anchored(): FragAnchor | null {
    return this.anchor;
  }

  private setAnchor(a: FragAnchor | null) {
    const prop = this.engine.propagator;
    // Shifts set on another propagator (an earlier data set) are cleared there.
    if (this.anchorProp && (this.anchorProp !== prop || !a)) this.clearShifts();
    this.anchor = a;
    this.anchorProp = a ? prop : null;
    if (a) this.applyAnchor(this.engine.simMs(), true);
  }

  private clearShifts() {
    const prop = this.anchorProp;
    const a = this.anchor;
    if (prop && !prop.disposed && a) for (const i of a.indices) if (prop.timeOffset(i)) prop.setTimeOffset(i, 0);
  }

  /** Sets the fragments' time shifts for `ms` (those that moved by more than 20 ms, about 150 m along the orbit; all if `force`). */
  private applyAnchor(ms: number, force = false) {
    const a = this.anchor;
    const prop = this.anchorProp;
    if (!a || !prop || prop.disposed || prop !== this.engine.propagator) return;
    const on = this.settings.anchor && this.mode === "event";
    let changed = false;
    for (const i of a.indices) {
      const target = on ? a.shiftMs[i] * anchorWeight(ms, this.epochMs, a.setEpochMs[i]) : 0;
      const cur = prop.timeOffset(i);
      if (force ? target !== cur : Math.abs(target - cur) > 20) {
        prop.setTimeOffset(i, target);
        changed = true;
      }
    }
    // The frame on show was propagated with the old shifts: again with the new ones (the clock may stand still).
    if (changed) {
      this.engine.refreshPositions();
      if (force) this.engine.markOrbitsDirty();
    }
  }

  private stepAt(ms: number): number {
    if (this.mode !== "event") return HEAT_STEPS;
    if (ms < this.epochMs) return -1;
    return Math.min(HEAT_STEPS, Math.floor(((ms - this.epochMs) / HEAT_MS) * HEAT_STEPS));
  }

  private recolor() {
    const objs = this.engine.catalogObjects;
    const s = this.settings;
    const parent = pack(hexToRgba(PARENT_HEX, 0.95));
    const intact = pack(hexToRgba(INTACT_HEX, 0.95));
    const fragment = pack(hexToRgba(FRAGMENT_HEX, 0.95));
    const ghost = pack(hexToRgba(FRAGMENT_HEX, 0.35)); // fragments shown before the event: back-propagated
    const other = pack(hexToRgba(OTHER_HEX, s.others === "dim" ? OTHER_AFTER : OTHER_SHOWN));
    const otherBefore = pack(hexToRgba(OTHER_HEX, s.others === "dim" ? OTHER_BEFORE : OTHER_SHOWN));
    const dimmed = pack(hexToRgba(OTHER_HEX, 0.28));
    const steps: number[] = [];
    for (let k = -PERIOD_STEPS; k <= PERIOD_STEPS; k++) {
      const t = k / PERIOD_STEPS;
      steps.push(pack(t < 0 ? mix(SAME_HEX, SHORTER_HEX, -t) : mix(SAME_HEX, LONGER_HEX, t)));
    }
    const p0 = this.parents.length ? objs[this.parents[0]].periodMin : NaN;
    for (let i = 0; i < this.n; i++) {
      if (this.mode === "overview") {
        this.packed[i] = this.packedBefore[i] = this.highlight[i] ? parent : dimmed;
        continue;
      }
      const r = this.roles[i];
      if (r === ROLE_PARENT) {
        this.packed[i] = parent;
        this.packedBefore[i] = intact;
      } else if (r === ROLE_FRAGMENT) {
        if (s.colorBy === "period" && Number.isFinite(p0)) {
          const t = Math.max(-1, Math.min(1, (objs[i].periodMin - p0) / this.periodScale));
          this.packed[i] = steps[Math.round(t * PERIOD_STEPS) + PERIOD_STEPS];
        } else this.packed[i] = fragment;
        this.packedBefore[i] = ghost;
      } else {
        this.packed[i] = other;
        this.packedBefore[i] = otherBefore;
      }
    }
    this.engine.markColorsDirty();
  }

  /** Colour of an object now (phase of the breakup included). */
  private current(i: number): number {
    if (this.mode !== "event") return this.packed[i];
    const step = this.step;
    if (step < 0) return this.packedBefore[i];
    if (step >= HEAT_STEPS) return this.packed[i];
    const u = step / HEAT_STEPS;
    const r = this.roles[i];
    // White-hot fragments cool to their colour; the other pieces fade back.
    if (r === ROLE_FRAGMENT) return mixPacked(this.hot, this.packed[i], 1 - (1 - u) * (1 - u));
    if (r === ROLE_PARENT) return this.packed[i];
    return mixPacked(this.packedBefore[i], this.packed[i], u);
  }

  /** CSS colour of an object (the plot uses the same colours as the globe). */
  cssColor(i: number): string {
    const v = this.current(i) >>> 0;
    // pack() stores RGBA with red in the high byte (see colors.ts).
    return `rgb(${(v >>> 24) & 255},${(v >>> 16) & 255},${(v >>> 8) & 255})`;
  }

  color(i: number): number {
    if (this.reachMode) return 0;
    return this.current(i);
  }

  visible(i: number): boolean {
    if (this.mode !== "event") return true;
    const r = this.roles[i];
    if (r === ROLE_FRAGMENT) return !(this.settings.hideBefore && this.nowMs < this.epochMs);
    if (r === ROLE_PARENT) return true;
    return this.settings.others !== "hide";
  }

  size(i: number, base: number): number {
    if (this.mode === "overview") return this.highlight[i] ? base + 3 : base;
    const r = this.roles[i];
    if (r === ROLE_PARENT) return base + 3;
    if (r !== ROLE_FRAGMENT || this.step < 0) return base;
    // Fragments a little larger than the other pieces, larger still while hot.
    return base + 1 + (this.step < HEAT_STEPS ? Math.round(2 * (1 - this.step / HEAT_STEPS)) : 0);
  }

  orbitCandidates(): number[] {
    return this.mode === "event" ? this.parents : [];
  }

  /** Shown on the globe now (filters, visibility, a valid state): what the plot shows too. */
  isShown(i: number): boolean {
    return this.engine.filterMaskView[i] === 1 && this.visible(i) && this.apo[i] === this.apo[i];
  }

  /** Plays the pulse at the breakup point (after `delayMs`). */
  pulse(delayMs = 0) {
    if (this.mode !== "event" || !this.breakup || this.reachMode) return;
    this.pulseStart = performance.now() + delayMs;
  }

  beforeApply(frame: OverlayFrame) {
    const ms = frame.ms;
    this.nowMs = ms;
    if (this.mode !== "event") return;
    const step = this.stepAt(ms);
    if (step !== this.step) {
      const crossed = (step < 0) !== (this.step < 0);
      this.step = step;
      // Colours (and sizes) follow the phase; the fragments appear or vanish, with their batched orbits.
      this.engine.markColorsDirty();
      if (crossed) this.engine.refreshVisibility();
    }
    // The pulse: the clock passed the event epoch going forwards, or landed just after it.
    const prev = this.prevMs;
    if (prev === prev && prev !== ms) {
      const E = this.epochMs;
      const inWindow = (t: number) => t >= E && t <= E + PULSE_WINDOW_MS;
      if ((prev < E && ms >= E) || (inWindow(ms) && !inWindow(prev))) this.pulse();
    }
    this.prevMs = ms;
  }

  update(frame: OverlayFrame) {
    this.animatePulse();
    if (this.mode === "event" && this.anchor) this.applyAnchor(frame.ms);
    if (!frame.positionsChanged || this.mode !== "event") return;
    const pv = frame.pv;
    for (let i = 0; i < this.n; i++) {
      const o = i * 6;
      const x = pv[o];
      if (x !== x) {
        this.apo[i] = this.peri[i] = this.period[i] = this.inc[i] = NaN;
        continue;
      }
      const y = pv[o + 1];
      const z = pv[o + 2];
      const vx = pv[o + 3];
      const vy = pv[o + 4];
      const vz = pv[o + 5];
      const r = Math.sqrt(x * x + y * y + z * z);
      const v2 = vx * vx + vy * vy + vz * vz;
      const a = 1 / (2 / r - v2 / MU_EARTH);
      if (!(a > 0)) {
        this.apo[i] = this.peri[i] = this.period[i] = this.inc[i] = NaN;
        continue;
      }
      const hx = y * vz - z * vy;
      const hy = z * vx - x * vz;
      const hz = x * vy - y * vx;
      const h = Math.sqrt(hx * hx + hy * hy + hz * hz);
      const rv = x * vx + y * vy + z * vz;
      const k = v2 - MU_EARTH / r;
      const ex = (k * x - rv * vx) / MU_EARTH;
      const ey = (k * y - rv * vy) / MU_EARTH;
      const ez = (k * z - rv * vz) / MU_EARTH;
      const e = Math.sqrt(ex * ex + ey * ey + ez * ez);
      this.apo[i] = a * (1 + e) - R_EARTH;
      this.peri[i] = a * (1 - e) - R_EARTH;
      this.period[i] = (2 * Math.PI * Math.sqrt((a * a * a) / MU_EARTH)) / 60;
      this.inc[i] = Math.acos(Math.max(-1, Math.min(1, hz / h))) / DEG;
    }
    this.computeRelative(pv);
    this.frameMs = frame.ms;
    this.revision++;
  }

  /** Each object's offset from the parent (see ricI): curvilinear, so it holds once the cloud wraps around the orbit. */
  private computeRelative(pv: Float32Array) {
    const p = this.parents[0];
    const o = p === undefined ? -1 : p * 6;
    if (o < 0 || !(pv[o] === pv[o])) {
      this.ricI.fill(NaN);
      this.ricR.fill(NaN);
      this.ricC.fill(NaN);
      return;
    }
    const px = pv[o];
    const py = pv[o + 1];
    const pz = pv[o + 2];
    const rp = Math.sqrt(px * px + py * py + pz * pz);
    // R: radial; C: orbit normal (r × v); I = C × R: along the motion.
    const rx = px / rp;
    const ry = py / rp;
    const rz = pz / rp;
    let cx = py * pv[o + 5] - pz * pv[o + 4];
    let cy = pz * pv[o + 3] - px * pv[o + 5];
    let cz = px * pv[o + 4] - py * pv[o + 3];
    const cn = Math.sqrt(cx * cx + cy * cy + cz * cz);
    cx /= cn;
    cy /= cn;
    cz /= cn;
    const ix = cy * rz - cz * ry;
    const iy = cz * rx - cx * rz;
    const iz = cx * ry - cy * rx;
    for (let i = 0; i < this.n; i++) {
      const k = i * 6;
      const x = pv[k];
      if (!(x === x)) {
        this.ricI[i] = this.ricR[i] = this.ricC[i] = NaN;
        continue;
      }
      const y = pv[k + 1];
      const z = pv[k + 2];
      const rho = Math.sqrt(x * x + y * y + z * z);
      const a = x * rx + y * ry + z * rz;
      const b = x * ix + y * iy + z * iz;
      const c = x * cx + y * cy + z * cz;
      this.ricR[i] = rho - rp;
      this.ricI[i] = rp * Math.atan2(b, a);
      this.ricC[i] = rp * Math.asin(Math.max(-1, Math.min(1, c / rho)));
    }
  }

  /** Rings expanding from the breakup point, and a flash at its centre. */
  private animatePulse() {
    const b = this.breakup;
    if (this.pulseStart < 0 || !b) {
      if (this.flash.show) for (const p of [...this.rings, this.flash]) p.show = false;
      return;
    }
    const t = performance.now() - this.pulseStart;
    if (t < 0) return;
    if (t > PULSE_MS + PULSE_LAG_MS * (PULSE_RINGS - 1)) {
      for (const p of [...this.rings, this.flash]) p.show = false;
      this.pulseStart = -1;
      return;
    }
    const white = Cesium.Color.fromCssColorString(BREAKUP_HEX, this.scratch);
    this.rings.forEach((ring, k) => {
      const u = (t - k * PULSE_LAG_MS) / PULSE_MS;
      ring.show = u >= 0 && u <= 1;
      if (!ring.show) return;
      const e = 1 - (1 - u) * (1 - u) * (1 - u);
      ring.position = b.position;
      ring.pixelSize = 10 + 110 * e;
      ring.outlineWidth = 3 - 1.5 * u;
      // White, warming to the fragments' amber as it fades.
      const c = Cesium.Color.lerp(white, Cesium.Color.fromCssColorString(FRAGMENT_HEX), u, new Cesium.Color());
      ring.outlineColor = c.withAlpha(0.95 * Math.pow(1 - u, 1.4), c);
    });
    const f = t / FLASH_MS;
    this.flash.show = f <= 1;
    if (this.flash.show) {
      this.flash.position = b.position;
      this.flash.pixelSize = 22 - 12 * f;
      this.flash.color = white.withAlpha(1 - f, new Cesium.Color());
    }
  }

  /** The parent's position at the event epoch (from its element set before the event). */
  private computeBreakup() {
    this.breakup = null;
    const prop = this.engine.propagator;
    const i = this.parents[0];
    if (!prop || i === undefined) return this.updateMarker();
    try {
      const st = prop.stateAt(i, this.epochMs);
      if (!(st[0] === st[0])) return this.updateMarker();
      const th = gmst(this.epochMs);
      const c = Math.cos(th);
      const s = Math.sin(th);
      const position = new Cesium.Cartesian3((c * st[0] + s * st[1]) * 1000, (-s * st[0] + c * st[1]) * 1000, st[2] * 1000);
      const carto = Cesium.Cartographic.fromCartesian(position);
      if (carto) this.breakup = { latDeg: carto.latitude / DEG, lonDeg: carto.longitude / DEG, altKm: carto.height / 1000, position };
    } catch (e) {
      console.warn("Breakup point unavailable", e);
    }
    this.updateMarker();
  }

  private updateMarker() {
    const b = this.breakup;
    const show = this.mode === "event" && !!b && this.settings.showBreakup;
    this.marker.show = show;
    this.label.show = show;
    if (!b || !show) return;
    this.marker.position = b.position;
    this.label.position = b.position;
    this.label.text = `Breakup · ${fmtUtc(this.epochMs, false)} · ${Math.round(b.altKm).toLocaleString("en-US")} km`;
  }

  /** Camera on the breakup point, far enough to see the cloud spread along the orbit. */
  flyToBreakup(flat: boolean) {
    const b = this.breakup;
    const camera = this.engine.viewer.camera;
    if (!b) return;
    if (flat) {
      camera.flyTo({ destination: Cesium.Rectangle.fromDegrees(b.lonDeg - 45, Math.max(-85, b.latDeg - 28), b.lonDeg + 45, Math.min(85, b.latDeg + 28)), duration: 1.2 });
      return;
    }
    const range = (2500 + b.altKm * 1.2) * 1000;
    camera.flyToBoundingSphere(new Cesium.BoundingSphere(b.position, 1), {
      offset: new Cesium.HeadingPitchRange(0, -Math.PI / 3, range),
      duration: 1.5,
    });
  }

  destroy() {
    this.clearShifts();
    const prims = this.engine.viewer.scene.primitives;
    prims.remove(this.markers);
    prims.remove(this.labels);
  }
}
