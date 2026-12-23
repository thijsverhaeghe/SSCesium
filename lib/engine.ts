// SceneEngine: owns the Cesium viewer and everything drawn in it.
//
// Data flow per frame:
//   runLoop()     async, between frames: GPU-propagates the sensor epochs
//                 (fixed cadence, within a time budget) and then the display
//                 epoch, at most once per rendered frame.
//   preRender     copies the latest display positions into the point
//                 collection (TEME, rotated to Earth-fixed by modelMatrix),
//                 applies colour changes and updates selection / ellipsoids.
//
// React talks to the engine through setters and polls getSnapshot().

import * as Cesium from "cesium";
import { DEG, GroundSite, enuBasis, gmst, nextDarkTime, sunElevationAt } from "./astro";
import type { Catalog, SpaceObject } from "./catalog";
import {
  ColorMode,
  DETECTED_NOW,
  OBSERVED,
  REGIME_COLORS,
  UNOBSERVED,
  baseColor,
  hexToRgba,
  pack,
  sigmaColor,
  unpack,
} from "./colors";
import { eigenSym3, positionCovarianceAfter } from "./od";
import type { BackendPreference, Propagator } from "./propagator";
import type { OverlayFrame, ScenarioId, ScenarioOverlay } from "./scenarios/types";
import { minDetectableRcs } from "./radar";
import { SensorConfig, SensorSimulation } from "./sensor";
import { installFast2dPointProjection, keepPointBuffersStreaming } from "./cesiumPerf";
import { FROZEN_EXTRA_REV, LIVE_EXTRA_REV, OrbitBuild, OrbitLayer } from "./orbitLayer";

/** "scenario": the scenario's own set (observed objects, objects over the country, re-entry objects). */
export type OrbitMode = "none" | "selected" | "filtered" | "scenario";
export type EllipsoidMode = "off" | "selected" | "recent";
export type SkyMode = "realistic" | "default" | "off";
export type BaseMap = "tiles" | "natural" | "ion";
/** "3d": the globe. "2d": a flat map (objects at their sub-satellite points, orbits as ground tracks). */
export type ViewMode = "3d" | "2d";

export interface DisplaySettings {
  dotSize: number;
  colorMode: ColorMode;
  topCountries: string[];
  orbitMode: OrbitMode;
  lighting: boolean;
  sky: SkyMode;
  baseMap: BaseMap;
  mapBrightness: number;
}

/** Orbit tracks of the observed objects: the whole revolution, or a trail that starts at the first detection. */
export type TrackStyle = "orbit" | "trail";

export interface SensorDisplaySettings {
  showFor: boolean;
  forRangeKm: number;
  showRings: boolean;
  ellipsoidMode: EllipsoidMode;
  ellipsoidScale: number;
  ellipsoidSigma: number;
  /** Hide the objects the sensor has not detected (Sensor scenario only). */
  observedOnly: boolean;
  trackStyle: TrackStyle;
  /** Most recently observed objects whose orbits are drawn. */
  maxTracks: number;
}

/**
 * Sensor reach (Sensor and Fragmentations scenarios, a screen of its own with the clock
 * stopped): the orbits of every object that passes the filter, in one batched draw call, and
 * the dots, coloured by whether the sensor can detect the object. The Fragmentations scenario
 * also uses the batched orbits on their own, coloured like the dots (colorBy "dots").
 */
export interface ReachDisplay {
  enabled: boolean;
  /** Per object: 1 = within the sensor's reach. null: not classified (every orbit neutral). */
  flags: Uint8Array | null;
  /** The flags change in place (a scan in progress, or the live observed flags): recoloured twice a second. */
  live: boolean;
  /** Hide the orbits (and dots) of the objects out of reach. */
  onlyReachable: boolean;
  /** Line opacity of the orbits within reach (0..1). */
  opacity: number;
  /** "reach": within / out of reach (default). "dots": each orbit in its dot's colour, the dots as they are. */
  colorBy?: "reach" | "dots";
}

export const REACH_IN_HEX = "#3ddc84";
export const REACH_OUT_HEX = "#8b98ab";
/** Opacity of the out-of-reach orbits, relative to the ones within reach. */
export const REACH_OUT_ALPHA = 0.45;

export interface SelectedDetails {
  index: number;
  altitudeKm: number;
  latDeg: number;
  lonDeg: number;
  speedKmS: number;
  rangeKm: number;
  elevationDeg: number;
  sunlit: boolean;
  phaseDeg: number;
  magnitude: number;
  /** Radar: RCS assumed for the object, and the smallest the radar detects at its range (m²); NaN for a telescope. */
  rcsM2: number;
  minRcsM2: number;
  observed: boolean;
  detectedNow: boolean;
  detections: number;
  firstSeenMs: number;
  lastSeenMs: number;
  sigmaKm: number;
}

export interface EngineSnapshot {
  ready: boolean;
  scenario: ScenarioId;
  viewMode: ViewMode;
  backend: string;
  objects: number;
  shown: number;
  fps: number;
  propMs: number;
  simMs: number;
  multiplier: number;
  playing: boolean;
  scanning: number | null; // progress 0..1 of a running scan, null when idle
  sensor: {
    active: boolean;
    running: boolean;
    odEnabled: boolean;
    observed: number;
    detectedNow: number;
    siteSunElevationDeg: number;
    siteDark: boolean;
    coverage: number; // fraction of simulated time actually sampled
    lagS: number;
    epochs: number;
    startedMs: number;
    medianSigmaKm: number;
  };
  selected: SelectedDetails | null;
  reach: {
    supported: boolean; // needs WebGL 2
    shown: boolean;
    building: number | null; // progress 0..1 of a geometry build, null when idle
    drawn: number; // objects with an orbit in the current geometry
  };
}

const MAX_ORBITS = 300;
const REACH_BUILD_BUDGET_MS = 10; // propagation passes for the sensor-reach orbits, per frame
/** Name labels for the user's own objects ("My objects" in the Objects tab). */
const MAX_TAGGED = 150;
export const TAG_HEX = "#ffd166";
const MIN_ZOOM_M = 150_000;
const MAX_ELLIPSOIDS = 100;
const ORBIT_SAMPLES = 180;
const MAX_EPOCHS_PER_BATCH = 8; // sensor epochs propagated per loop iteration
// Orbits of the observed objects (Sensor scenario), in both styles. The geometry of a
// track covers a window of samples around the clock; the shader clips it to the part on
// show (one revolution centred on now, or from the first detection to now), so it follows
// the clock every frame without new geometry. Tracks are added and removed one by one as
// the set of observed objects changes.
const TRACK_SAMPLES_PER_REV = 120;
const TRACK_LEAD = 0.5; // revolutions sampled beyond the part on show
const TRACK_SHARDS = 64; // a polyline collection re-uploads all its lines when one changes length
const TRACK_BUILD_BUDGET_MS = 6; // CPU propagation for new track geometry, per frame
/**
 * Most observed orbits drawn (slider in the Sensor tab). Each is a Cesium polyline with
 * its own clip range, i.e. its own draw call: beyond about 1,000 the frame rate drops.
 */
export const MAX_OBSERVED_TRACKS = 1000;
const TRACK_SHADER = `
uniform vec4 trackColor;
uniform vec2 trackRange;
uniform float trackFade;
czm_material czm_getMaterial(czm_materialInput materialInput) {
  czm_material material = czm_getDefaultMaterial(materialInput);
  float s = materialInput.st.s;
  if (s < trackRange.x || s > trackRange.y) discard;
  // Trails (trackFade < 1): brightest at the object, fainter towards the first detection.
  float f = trackRange.y > trackRange.x ? (s - trackRange.x) / (trackRange.y - trackRange.x) : 1.0;
  material.diffuse = trackColor.rgb;
  material.alpha = trackColor.a * mix(trackFade, 1.0, f);
  return material;
}`;
const MAX_LAG_MS = 10 * 60 * 1000; // beyond this, skip ahead (gap)
const SIGMA_CHUNK = 4000; // objects re-coloured by uncertainty per frame
const PICK_BEHIND = 6; // objects looked through to find a dot behind something else

const ALT_RINGS: { km: number; label: string }[] = [
  { km: 550, label: "550 km" },
  { km: 1200, label: "1,200 km" },
  { km: 20200, label: "GNSS 20,200 km" },
  { km: 35786, label: "GEO 35,786 km" },
];

const C_ACCENT = Cesium.Color.fromCssColorString("#4cc9f0");
const fmtRangeKm = (km: number) => `${km.toLocaleString("en-US", { maximumFractionDigits: 0 })} km`;
const C_SELECT = Cesium.Color.fromCssColorString("#7df9ff");
const KEY_UNOBSERVED = pack(UNOBSERVED);
const KEY_OBSERVED = pack(OBSERVED);
const KEY_DETECTED = pack(DETECTED_NOW);
const KEY_REACH_IN = pack(hexToRgba(REACH_IN_HEX, 0.95));
const KEY_REACH_OUT = pack(hexToRgba(REACH_OUT_HEX, 0.7));

interface ScanJob {
  times: number[];
  next: number;
  evaluate: (t: number, pv: Float32Array) => void;
  onProgress?: (fraction: number) => void;
  resolve: () => void;
  reject: (e: unknown) => void;
  cancelled: boolean;
  /** Propagated on the CPU worker pool by pumpPoolScan, not in the display loop. */
  pool: boolean;
}

const POOL_SCAN_BATCH = 8; // epochs per request to the worker pool (the next batch is computed meanwhile)
const POOL_SCAN_EVAL_MS = 6; // main-thread evaluation of pool scan epochs, per frame

/** Orbit track of one observed object (see TRACK_SHADER). */
interface ObservedTrack {
  shard: Cesium.PolylineCollection;
  line: Cesium.Polyline | null; // null until it has geometry
  material: Cesium.Material | null;
  first: number; // first detection, ms
  span: number; // one revolution (at most 2 days), ms
  perRev: number; // samples per revolution (more for eccentric orbits, which are fast near perigee)
  a: number; // time of the first sample, ms
  step: number; // ms between samples
  idx: Float64Array; // vertex index (as Cesium counts them) of each sample
  cut: Float64Array; // 2D: where segment k crosses the antimeridian (0..1), NaN if it does not
  last: number; // highest vertex index: texture coordinate s = index / last
  flat: boolean; // built for the 2D map
  ends: boolean; // propagation fails inside the window (decay): the track ends there
  failed: boolean; // no geometry at all: not retried until the set changes
}

/**
 * Vertex index of each sample as Cesium numbers a polyline's vertices (its texture
 * coordinate s is index / (count - 1)). On the 2D map Cesium splits a line where it
 * crosses the antimeridian (x < 0, y = 0) and inserts two vertices there.
 */
function trackIndices(pos: Cesium.Cartesian3[], flat: boolean) {
  const n = pos.length;
  const idx = new Float64Array(n);
  const cut = new Float64Array(n).fill(NaN);
  let extra = 0;
  for (let k = 0; k < n; k++) {
    idx[k] = k + extra;
    if (flat && k + 1 < n) {
      const p = pos[k];
      const q = pos[k + 1];
      if ((p.x < 0 || q.x < 0) && (p.y < 0) !== (q.y < 0)) {
        cut[k] = p.y / (p.y - q.y);
        extra += 2;
      }
    }
  }
  return { idx, cut, last: Math.max(1, idx[n - 1]) };
}

export interface EngineOptions {
  tilesUrl?: string;
  ionToken?: string;
  onSelect?: (index: number | null) => void;
  onHover?: (index: number | null, x: number, y: number) => void;
}

export class SceneEngine {
  readonly viewer: Cesium.Viewer;
  private readonly opts: EngineOptions;
  private destroyed = false;

  private objects: SpaceObject[] = [];
  private prop: Propagator | null = null;
  sensor: SensorSimulation | null = null;
  private n = 0;

  // Points
  private points: Cesium.PointPrimitiveCollection;
  private pointList: Cesium.PointPrimitive[] = [];
  private filterMask = new Uint8Array(0);
  private filtered: number[] = [];
  private valid = new Uint8Array(0);
  private shown = new Uint8Array(0);
  private shownCount = 0;
  private colorKey = new Uint32Array(0);
  private baseKey = new Uint32Array(0);
  private sigmaKey = new Uint32Array(0);
  private sizeKey = new Float32Array(0);
  private dirtyColors: number[] = [];
  private allColorsDirty = false;
  private sigmaCursor = 0;

  // Display epoch
  private displayPV: Float32Array | null = null;
  private displayMs = 0;
  private positionsDirty = false;
  private readonly temeToFixed = Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY);
  private readonly identity = Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY);
  private viewMode: ViewMode = "3d";
  private rotC = 1;
  private rotS = 0;

  // Settings
  private display: DisplaySettings = {
    dotSize: 2,
    colorMode: "uniform",
    topCountries: [],
    orbitMode: "selected",
    lighting: true,
    sky: "realistic",
    baseMap: "ion",
    mapBrightness: 1,
  };
  private baseMapKind: BaseMap | null = null;
  private ionFailed = false;
  private sensorDisplay: SensorDisplaySettings = {
    showFor: true,
    forRangeKm: 6000,
    showRings: true,
    ellipsoidMode: "selected",
    ellipsoidScale: 50,
    ellipsoidSigma: 3,
    observedOnly: false,
    trackStyle: "orbit",
    maxTracks: 300,
  };

  // Sensor loop
  private sensorActive = false;
  private sensorRunning = false;
  private nextObsMs = 0;
  private sensorStartedMs = 0;
  private sampledMs = 0;
  private skippedMs = 0;
  private epochs = 0;
  private groundPick: ((latDeg: number, lonDeg: number) => void) | null = null;
  private lagMs = 0;

  // Selection & overlays
  private selected: number | null = null;
  private follow = false;
  private followEntity: Cesium.Entity;
  private selPoints: Cesium.PointPrimitiveCollection;
  private selMarker: Cesium.PointPrimitive;
  private selLabels: Cesium.LabelCollection;
  private selLabel: Cesium.Label;
  private tagged: number[] = [];
  private tagLabels: Cesium.Label[] = [];
  private tagDirty = false;
  private tagSeq = -1;
  /** Incremented by each applyPositions (positions or visibility changed). */
  private applySeq = 0;
  private orbits: Cesium.PolylineCollection;
  private orbitIds: number[] = [];
  private orbitTimeMs = 0;
  private orbitTimeWall = 0;
  private orbitsDirty = true;
  private trackShards: Cesium.PolylineCollection[] = [];
  private tracks = new Map<number, ObservedTrack>();
  private tracksDirty = true;
  private trackIdsWall = 0;
  private orbitLayer: OrbitLayer;
  private orbitBuild: OrbitBuild | null = null;
  private reach: ReachDisplay = { enabled: false, flags: null, live: false, onlyReachable: false, opacity: 0.25 };
  private reachRgba = new Uint8Array(0);
  private reachColorsDirty = true;
  /** Sensor simulation of each data set swapped out by setData, by its object array. */
  private sensorStash = new WeakMap<
    SpaceObject[],
    { sensor: SensorSimulation; sigmaKey: Uint32Array; active: boolean; startedMs: number; sampledMs: number; skippedMs: number; epochs: number }
  >();
  private reachColorsWall = 0;
  private savedAntialiasing: { msaa: number; fxaa: boolean } | null = null;
  private ellipsoids: Cesium.Primitive[] = [];
  private ellipsoidIds: number[] = [];
  private ellipsoidListTime = 0;
  private forEntities: Cesium.Entity[] = [];
  private forLines: Cesium.PolylineCollection;
  private forLabels: Cesium.LabelCollection;
  private ground: GroundSite | null = null;

  // Scenario
  private scenario: ScenarioId = "catalogue";
  private overlay: ScenarioOverlay | null = null;
  private scan: ScanJob | null = null;
  private loopRange: [number, number] | null = null;
  private appliedMs = NaN;
  private positionsChangedForOverlay = false;
  private postRenderWaiters: (() => void)[] = [];
  private captureCallbacks: { draw: (canvas: HTMLCanvasElement) => void; resolve: () => void }[] = [];

  // Pumping & stats
  private pumping = false;
  /** Propagate the display epoch again even if the clock has not moved (see refreshPositions). */
  private repropagate = false;
  private loopStarted = false;
  private frameWaiters: (() => void)[] = [];
  private frames = 0;
  private fpsWindowStart = performance.now();
  private fps = 0;
  private propMs = 0;
  private handler: Cesium.ScreenSpaceEventHandler;
  private lastHover = 0;
  private skyBoxes: Partial<Record<SkyMode, Cesium.SkyBox>> = {};

  constructor(container: HTMLElement, opts: EngineOptions) {
    this.opts = opts;
    if (opts.ionToken) Cesium.Ion.defaultAccessToken = opts.ionToken;

    // Satellite imagery (Cesium ion) by default; Natural Earth without a token.
    this.baseMapKind = this.availableBaseMaps.includes(this.display.baseMap) ? this.display.baseMap : "natural";
    const baseLayer = this.makeBaseLayer(this.baseMapKind);
    baseLayer.brightness = this.display.mapBrightness;

    this.viewer = new Cesium.Viewer(container, {
      animation: false,
      timeline: false,
      baseLayerPicker: false,
      geocoder: false,
      homeButton: false,
      sceneModePicker: false,
      navigationHelpButton: false,
      fullscreenButton: false,
      infoBox: false,
      selectionIndicator: false,
      shadows: false,
      terrainProvider: new Cesium.EllipsoidTerrainProvider(),
      baseLayer,
      skyBox: false,
      useBrowserRecommendedResolution: true,
      msaaSamples: 4,
    });

    const { viewer } = this;
    const scene = viewer.scene;
    scene.globe.enableLighting = true;
    // skyBox: false (the star background is set by applySky) also stops Cesium
    // from creating the Sun and Moon, so add them here. Cesium hides both in the 2D map.
    scene.sun = new Cesium.Sun();
    scene.moon = new Cesium.Moon();
    scene.fog.enabled = false;
    scene.screenSpaceCameraController.minimumZoomDistance = MIN_ZOOM_M;
    scene.screenSpaceCameraController.maximumZoomDistance = 5e8;
    viewer.clock.clockStep = Cesium.ClockStep.SYSTEM_CLOCK_MULTIPLIER;
    viewer.clock.clockRange = Cesium.ClockRange.UNBOUNDED;
    viewer.clock.multiplier = 60;
    viewer.clock.shouldAnimate = true;
    viewer.cesiumWidget.screenSpaceEventHandler.removeInputAction(Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
    this.applySky();

    // Below the dots: drawn first, so that the dots cover the lines.
    this.orbitLayer = scene.primitives.add(new OrbitLayer(scene));
    this.points = scene.primitives.add(
      new Cesium.PointPrimitiveCollection({ blendOption: Cesium.BlendOption.OPAQUE_AND_TRANSLUCENT })
    );
    keepPointBuffersStreaming(this.points);
    installFast2dPointProjection();
    this.orbits = scene.primitives.add(new Cesium.PolylineCollection());
    for (let k = 0; k < TRACK_SHARDS; k++) this.trackShards.push(scene.primitives.add(new Cesium.PolylineCollection()));
    this.forLines = scene.primitives.add(new Cesium.PolylineCollection());
    this.forLabels = scene.primitives.add(new Cesium.LabelCollection());
    this.selPoints = scene.primitives.add(new Cesium.PointPrimitiveCollection());
    this.selMarker = this.selPoints.add({
      pixelSize: 16,
      color: Cesium.Color.TRANSPARENT,
      outlineColor: C_SELECT,
      outlineWidth: 2,
      show: false,
    });
    this.selLabels = scene.primitives.add(new Cesium.LabelCollection());
    this.selLabel = this.selLabels.add({
      position: Cesium.Cartesian3.ZERO,
      text: "",
      font: "600 13px system-ui, sans-serif",
      fillColor: Cesium.Color.WHITE,
      showBackground: true,
      backgroundColor: Cesium.Color.fromCssColorString("rgba(10,16,28,0.8)"),
      backgroundPadding: new Cesium.Cartesian2(7, 4),
      pixelOffset: new Cesium.Cartesian2(14, -14),
      horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
      verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
      show: false,
    });

    const followPos = new Cesium.CallbackPositionProperty(
      (_t, result) => this.selectedFixedPosition(result),
      false,
      Cesium.ReferenceFrame.FIXED
    );
    this.followEntity = viewer.entities.add({
      position: followPos,
      point: { pixelSize: 1, color: Cesium.Color.TRANSPARENT },
    });

    this.handler = new Cesium.ScreenSpaceEventHandler(scene.canvas);
    this.handler.setInputAction((e: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
      if (this.groundPick) {
        // A point on the ground was asked for (e.g. a SATRAN site): not a selection.
        const at = this.viewer.camera.pickEllipsoid(e.position, this.viewer.scene.globe.ellipsoid);
        if (!at) return;
        const c = Cesium.Cartographic.fromCartesian(at);
        const cb = this.groundPick;
        this.pickGroundOnce(null);
        cb(Cesium.Math.toDegrees(c.latitude), Cesium.Math.toDegrees(c.longitude));
        return;
      }
      this.opts.onSelect?.(this.pickIndex(e.position));
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    this.handler.setInputAction((e: Cesium.ScreenSpaceEventHandler.MotionEvent) => {
      const now = performance.now();
      if (now - this.lastHover < 90) return;
      this.lastHover = now;
      this.opts.onHover?.(this.pickIndex(e.endPosition), e.endPosition.x, e.endPosition.y);
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

    scene.preRender.addEventListener(this.onPreRender);
    scene.postRender.addEventListener(this.onPostRender);
    this.flyHome(0);
  }

  // -------------------------------------------------------------------------
  // Data

  /**
   * Installs a data set: the objects and their propagator. Can be called again with
   * another set (the Fragmentations scenario shows an event's own objects); the
   * sensor simulation of the set being replaced is kept and comes back with it.
   */
  setData(catalog: Catalog, propagator: Propagator, sensorConfig: SensorConfig, startMs: number) {
    if (this.sensor && this.objects.length) {
      this.sensorStash.set(this.objects, {
        sensor: this.sensor,
        sigmaKey: this.sigmaKey,
        active: this.sensorActive,
        startedMs: this.sensorStartedMs,
        sampledMs: this.sampledMs,
        skippedMs: this.skippedMs,
        epochs: this.epochs,
      });
    }
    this.sensorRunning = false;
    this.cancelScan();
    this.prop = propagator;
    this.displayPV = null; // the previous set's positions: another length
    this.propMs = 0;
    this.selected = null;
    this.objects = catalog.objects;
    this.n = catalog.objects.length;
    const n = this.n;
    this.points.removeAll();
    this.pointList = new Array(n);
    for (let i = 0; i < n; i++) {
      this.pointList[i] = this.points.add({
        position: Cesium.Cartesian3.ZERO,
        pixelSize: this.display.dotSize,
        color: Cesium.Color.WHITE,
        id: i,
        show: false,
      });
    }
    this.filterMask = new Uint8Array(n).fill(1);
    this.filtered = Array.from({ length: n }, (_, i) => i);
    this.setTagged([]); // indices of the previous catalogue
    this.clearTracks();
    this.dropReachGeometry();
    this.reachColorsDirty = true;
    this.valid = new Uint8Array(n);
    this.shown = new Uint8Array(n);
    this.shownCount = 0;
    this.colorKey = new Uint32Array(n);
    this.baseKey = new Uint32Array(n);
    this.sigmaKey = new Uint32Array(n);
    this.sizeKey = new Float32Array(n);
    const kept = this.sensorStash.get(catalog.objects);
    if (kept) {
      this.sensor = kept.sensor;
      this.sensor.configure(sensorConfig);
      this.sigmaKey = kept.sigmaKey;
      this.sensorActive = kept.active;
      this.sensorStartedMs = kept.startedMs;
      this.sampledMs = kept.sampledMs;
      this.skippedMs = kept.skippedMs;
      this.epochs = kept.epochs;
    } else {
      this.sensor = new SensorSimulation(catalog.objects, sensorConfig);
      this.sensorActive = false;
      this.sensorStartedMs = 0;
      this.sampledMs = 0;
      this.skippedMs = 0;
      this.epochs = 0;
    }
    this.ellipsoidListTime = 0;
    this.tracksDirty = true;
    this.orbitsDirty = true;
    this.ground = this.sensor.ground;
    this.computeBaseColors();
    this.allColorsDirty = true;
    this.setTime(startMs);
    this.rebuildSensorOverlay();
    if (!this.loopStarted) {
      this.loopStarted = true;
      void this.runLoop();
    }
  }

  get ready() {
    return !!this.prop && !!this.displayPV;
  }

  // -------------------------------------------------------------------------
  // Frame loop

  private onPreRender = () => {
    if (!this.prop || this.destroyed) return;
    this.applyLoop();
    const pv = this.displayPV;
    if (this.positionsDirty && pv) {
      this.overlay?.beforeApply?.(this.overlayFrame(pv, true));
      this.applyPositions();
      this.positionsChangedForOverlay = true;
    }
    this.applyColors();
    this.updateSelection();
    this.updateTags();
    this.followOnMap();
    this.updateOrbits();
    this.updateTracks();
    this.updateReach();
    this.updateEllipsoids();
    if (pv && this.overlay?.update) {
      this.overlay.update(this.overlayFrame(pv, this.positionsChangedForOverlay));
      this.positionsChangedForOverlay = false;
    }
  };

  private overlayFrame(pv: Float32Array, positionsChanged: boolean): OverlayFrame {
    const theta = gmst(this.displayMs);
    return { pv, ms: this.displayMs, rotC: Math.cos(theta), rotS: Math.sin(theta), positionsChanged };
  }

  /** Repeat between the loop range's ends while playing. */
  private applyLoop() {
    const r = this.loopRange;
    const clock = this.viewer.clock;
    if (!r || !clock.shouldAnimate) return;
    const t = this.simMs();
    if (clock.multiplier > 0 && t > r[1]) this.setTime(r[0]);
    else if (clock.multiplier < 0 && t < r[0]) this.setTime(r[1]);
  }

  private onPostRender = () => {
    if (this.captureCallbacks.length) {
      // The WebGL drawing buffer is still valid inside postRender.
      const callbacks = this.captureCallbacks;
      this.captureCallbacks = [];
      for (const c of callbacks) {
        try {
          c.draw(this.viewer.scene.canvas);
        } finally {
          c.resolve();
        }
      }
    }
    if (this.postRenderWaiters.length) {
      const waiters = this.postRenderWaiters;
      this.postRenderWaiters = [];
      waiters.forEach((w) => w());
    }
    // Release the propagation loop after the frame, as a separate task: GPU
    // work submitted from inside the render callback is read back frames later.
    if (this.frameWaiters.length) {
      const waiters = this.frameWaiters;
      this.frameWaiters = [];
      setTimeout(() => waiters.forEach((w) => w()), 0);
    }
    this.frames++;
    const now = performance.now();
    if (now - this.fpsWindowStart >= 1000) {
      this.fps = (this.frames * 1000) / (now - this.fpsWindowStart);
      this.frames = 0;
      this.fpsWindowStart = now;
    }
  };

  simMs(): number {
    return Cesium.JulianDate.toDate(this.viewer.clock.currentTime).getTime();
  }

  private nextFrame() {
    return new Promise<void>((resolve) => this.frameWaiters.push(resolve));
  }

  /** Propagation loop: sensor epochs within a budget, then one display epoch per frame. */
  private async runLoop() {
    while (!this.destroyed) {
      const prop = this.prop;
      if (prop) {
        this.pumping = true;
        try {
          const now = this.simMs();
          // Sensor epochs due now, scan epochs and the display epoch, in one batch.
          // Running backwards, the sensor does not sample (observations only accumulate forwards).
          const backwards = this.viewer.clock.multiplier < 0 && this.viewer.clock.shouldAnimate;
          if (backwards && this.sensorRunning) this.nextObsMs = now;
          // The reach screen holds the simulation: its clock stands still or jumps to a dark window and back.
          const epochs = this.sensorRunning && this.sensor && !backwards && !this.reachShown ? this.dueSensorEpochs(now) : [];
          const scan = this.scan && !this.scan.pool ? this.scan : null;
          let scanTimes: number[] = [];
          if (scan) {
            const perEpoch = Math.max(1, this.propMs || 4);
            const k = Math.max(1, Math.min(16, Math.floor(24 / perEpoch)));
            scanTimes = scan.times.slice(scan.next, scan.next + k);
          }
          const needDisplay = this.repropagate || now !== this.displayMs || !this.displayPV;
          this.repropagate = false;
          if (epochs.length || needDisplay || scanTimes.length) {
            const outs = await prop.propagateMany([...epochs, ...scanTimes, ...(needDisplay ? [now] : [])]);
            if (!this.destroyed && prop === this.prop) {
              if (this.sensorRunning) this.evaluateSensorEpochs(epochs, outs);
              if (scan && scanTimes.length) this.evaluateScan(scan, scanTimes, outs.slice(epochs.length));
              if (needDisplay) {
                this.displayPV = outs[outs.length - 1];
                this.displayMs = now;
                this.positionsDirty = true;
              }
              this.propMs = this.propMs ? this.propMs * 0.9 + prop.lastDurationMs * 0.1 : prop.lastDurationMs;
            }
          }
          await this.stepOrbitBuild(prop);
        } catch (e) {
          console.error("Propagation failed", e);
          await new Promise((r) => setTimeout(r, 500));
        } finally {
          this.pumping = false;
        }
      }
      await this.nextFrame();
    }
  }

  /** A few propagation passes of the sensor-reach orbit geometry (all objects at once per pass). */
  private async stepOrbitBuild(prop: Propagator) {
    const build = this.orbitBuild;
    if (!build || build.cancelled) return;
    const start = performance.now();
    do {
      const k = build.next;
      const pv = await prop.propagateTimes(build.times(k));
      if (build.cancelled || this.destroyed || prop !== this.prop) return;
      build.ingest(k, pv);
      build.next++;
    } while (build.next < build.passes && performance.now() - start < REACH_BUILD_BUDGET_MS);
    if (build.next >= build.passes && this.orbitBuild === build) {
      this.orbitLayer.finishBuild(build);
      this.orbitBuild = null;
    }
  }

  private evaluateScan(scan: ScanJob, times: number[], outs: Float32Array[]) {
    if (scan.cancelled || this.scan !== scan) return;
    try {
      for (let k = 0; k < times.length; k++) scan.evaluate(times[k], outs[k]);
    } catch (e) {
      this.scan = null;
      scan.reject(e);
      return;
    }
    scan.next += times.length;
    scan.onProgress?.(scan.next / scan.times.length);
    if (scan.next >= scan.times.length) {
      this.scan = null;
      scan.resolve();
    }
  }

  /**
   * Propagates the whole catalogue to each of `times` in the background (a few
   * epochs per frame) and calls `evaluate` with the states. One scan at a time.
   * `preferPool`: on the CPU worker pool when there is one (see pumpPoolScan).
   */
  runScan(times: number[], evaluate: (t: number, pv: Float32Array) => void, onProgress?: (f: number) => void, preferPool = false) {
    this.cancelScan();
    let job: ScanJob;
    const promise = new Promise<void>((resolve, reject) => {
      job = { times, next: 0, evaluate, onProgress, resolve, reject, cancelled: false, pool: preferPool && !!this.prop?.cpuThreads };
      this.scan = job;
      if (!times.length) {
        this.scan = null;
        resolve();
      } else if (job.pool) {
        void this.pumpPoolScan(job);
      }
    });
    return {
      promise,
      cancel: () => {
        if (this.scan === job) {
          job.cancelled = true;
          this.scan = null;
          job.reject(new Error("cancelled"));
        }
      },
    };
  }

  /**
   * A scan on the CPU worker pool: SGP4 runs in the workers (the next batch while this one
   * is evaluated) and the evaluation on the main thread takes a few ms per frame. Long
   * scans propagate several times faster this way than on the GPU while it draws
   * thousands of orbits, and the display epochs keep the GPU to themselves.
   */
  private async pumpPoolScan(job: ScanJob) {
    const prop = this.prop;
    const live = () => !job.cancelled && this.scan === job && !this.destroyed && prop === this.prop;
    const fail = (e: unknown) => {
      if (this.scan === job) this.scan = null;
      job.reject(e);
    };
    const request = (from: number) => {
      const times = job.times.slice(from, from + POOL_SCAN_BATCH);
      return { times, outs: prop ? prop.propagateOnPool(times) : Promise.resolve(null) };
    };
    let cur = request(0);
    let next = 0;
    while (live()) {
      let outs: Float32Array[] | null;
      try {
        outs = await cur.outs;
      } catch (e) {
        if (live()) fail(e);
        return;
      }
      if (!live()) return;
      if (!outs) {
        job.pool = false; // no pool after all: the display loop takes the scan over
        return;
      }
      const times = cur.times;
      next += times.length;
      const ahead = next < job.times.length ? request(next) : null;
      let j = 0;
      while (j < times.length) {
        const start = performance.now();
        try {
          while (j < times.length && performance.now() - start < POOL_SCAN_EVAL_MS) {
            job.evaluate(times[j], outs[j]);
            j++;
          }
        } catch (e) {
          fail(e);
          return;
        }
        job.next = next - times.length + j;
        job.onProgress?.(job.next / job.times.length);
        if (j < times.length) {
          await this.nextFrame();
          if (!live()) return;
        }
      }
      if (job.next >= job.times.length || !ahead) {
        this.scan = null;
        job.resolve();
        return;
      }
      await this.nextFrame();
      cur = ahead;
    }
  }

  cancelScan() {
    const job = this.scan;
    if (!job) return;
    job.cancelled = true;
    this.scan = null;
    job.reject(new Error("cancelled"));
  }

  /** Sensor epochs (fixed cadence) that are due at `now`, at most a batch. */
  private dueSensorEpochs(now: number): number[] {
    const cadence = Math.max(1, this.sensor!.config.cadenceS) * 1000;
    if (this.nextObsMs - now > 2 * cadence) {
      // Time moved backwards: restart sampling from here.
      this.nextObsMs = now;
    } else if (now - this.nextObsMs > MAX_LAG_MS) {
      // Too far behind (large jump or very high speed): skip ahead.
      this.skippedMs += now - this.nextObsMs;
      this.nextObsMs = now;
    }
    const out: number[] = [];
    for (let t = this.nextObsMs; t <= now && out.length < MAX_EPOCHS_PER_BATCH; t += cadence) out.push(t);
    return out;
  }

  private evaluateSensorEpochs(epochs: number[], outs: Float32Array[]) {
    const sensor = this.sensor!;
    const cadence = Math.max(1, sensor.config.cadenceS) * 1000;
    for (let k = 0; k < epochs.length; k++) {
      for (const i of sensor.detectedList) this.dirtyColors.push(i);
      const r = sensor.evaluate(epochs[k], outs[k]);
      for (const i of sensor.detectedList) this.dirtyColors.push(i);
      if (r.newlyObserved && this.sensorDisplay.observedOnly) this.positionsDirty = !!this.displayPV;
      this.nextObsMs = epochs[k] + cadence;
      this.sampledMs += cadence;
      this.epochs++;
    }
    this.lagMs = Math.max(0, this.simMs() - this.nextObsMs);
  }

  private applyPositions() {
    const pv = this.displayPV!;
    const theta = gmst(this.displayMs);
    this.rotC = Math.cos(theta);
    this.rotS = Math.sin(theta);
    const m = this.temeToFixed as unknown as number[];
    // Column-major rotation Rz(theta): TEME -> Earth fixed
    m[0] = this.rotC;
    m[1] = -this.rotS;
    m[4] = this.rotS;
    m[5] = this.rotC;
    // 3D: TEME positions, rotated on the GPU by the model matrix. 2D: Cesium projects
    // every point on the CPU and rebuilds the whole buffer whenever the model matrix
    // changes, so the rotation is applied here and the matrix stays the identity.
    const flat = this.viewMode === "2d";
    const mm = flat ? this.identity : this.temeToFixed;
    this.points.modelMatrix = mm;
    this.orbits.modelMatrix = mm;
    for (const shard of this.trackShards) shard.modelMatrix = mm;
    this.selPoints.modelMatrix = mm;
    this.selLabels.modelMatrix = mm;
    const c = this.rotC;
    const s = this.rotS;

    const p = new Cesium.Cartesian3();
    const list = this.pointList;
    const vis = this.overlay?.visible?.bind(this.overlay);
    const force = this.overlay?.forceShow?.bind(this.overlay);
    const observedOnly = this.observedOnlyMask();
    let shownCount = 0;
    for (let i = 0; i < this.n; i++) {
      const o = i * 6;
      const x = pv[o];
      const ok = x === x ? 1 : 0;
      this.valid[i] = ok;
      const show =
        ok & (this.filterMask[i] | (force && force(i) ? 1 : 0)) & (vis && !vis(i) ? 0 : 1) & (observedOnly ? observedOnly[i] : 1);
      if (show) {
        const y = pv[o + 1];
        if (flat) {
          p.x = (c * x + s * y) * 1000;
          p.y = (-s * x + c * y) * 1000;
        } else {
          p.x = x * 1000;
          p.y = y * 1000;
        }
        p.z = pv[o + 2] * 1000;
        list[i].position = p;
        shownCount++;
      }
      if (show !== this.shown[i]) {
        list[i].show = show === 1;
        this.shown[i] = show;
      }
    }
    this.shownCount = shownCount;
    this.positionsDirty = false;
    this.appliedMs = this.displayMs;
    this.applySeq++;
  }

  private get sensorShown() {
    return this.sensorActive && this.scenario === "sensor";
  }

  /** Sensor scenario: the objects on show (1) with "only observed objects", or in the reach screen with "only within reach". */
  private observedOnlyMask(): Uint8Array | null {
    if (this.reachShown) return this.reach.onlyReachable ? this.reachFlags() : null;
    return this.scenario === "sensor" && this.sensorDisplay.observedOnly && this.sensor ? this.sensor.observed : null;
  }

  private reachFlags(): Uint8Array | null {
    const f = this.reach.flags;
    return f && f.length === this.n ? f : null;
  }

  private colorFor(i: number): number {
    const o = this.overlay?.color?.(i);
    if (o) return o;
    if (this.reachShown && this.reach.colorBy !== "dots") {
      const f = this.reachFlags();
      return f && f[i] ? KEY_REACH_IN : KEY_REACH_OUT;
    }
    if (this.sensorShown && this.sensor) {
      if (this.sensor.detectedNow[i]) return KEY_DETECTED;
      if (this.sensor.observed[i]) return this.sensor.odEnabled && this.sigmaKey[i] ? this.sigmaKey[i] : KEY_OBSERVED;
      return KEY_UNOBSERVED;
    }
    return this.baseKey[i];
  }

  private applyColor(i: number, scratch: Cesium.Color) {
    const key = this.colorFor(i);
    const pt = this.pointList[i];
    if (key !== this.colorKey[i]) {
      pt.color = unpack(key, scratch) as Cesium.Color;
      this.colorKey[i] = key;
    }
    const base = this.display.dotSize;
    const size = this.overlay?.size
      ? this.overlay.size(i, base)
      : this.sensorShown && this.sensor?.detectedNow[i]
        ? base + 2
        : base;
    if (size !== this.sizeKey[i]) {
      pt.pixelSize = size;
      this.sizeKey[i] = size;
    }
  }

  private applyColors() {
    const scratch = new Cesium.Color();
    if (this.allColorsDirty) {
      for (let i = 0; i < this.n; i++) this.applyColor(i, scratch);
      this.allColorsDirty = false;
      this.dirtyColors.length = 0;
    } else if (this.dirtyColors.length) {
      for (const i of this.dirtyColors) this.applyColor(i, scratch);
      this.dirtyColors.length = 0;
    }
    // Uncertainty-driven shading, refreshed round-robin.
    const sensor = this.sensor;
    if (this.sensorShown && sensor?.odEnabled && sensor.observedCount && this.displayPV) {
      const end = Math.min(this.n, this.sigmaCursor + SIGMA_CHUNK);
      for (let i = this.sigmaCursor; i < end; i++) {
        if (!sensor.observed[i]) continue;
        const sigma = sensor.positionSigmaKm(i, this.displayMs);
        if (sigma === sigma) this.sigmaKey[i] = pack(sigmaColor(sigma));
        this.applyColor(i, scratch);
      }
      this.sigmaCursor = end >= this.n ? 0 : end;
    }
  }

  private computeBaseColors() {
    const cache = new Map<string, number>();
    for (const o of this.objects) {
      const hex = baseColor(o, this.display.colorMode, this.display.topCountries);
      let key = cache.get(hex);
      if (key === undefined) {
        key = pack(hexToRgba(hex, 0.95));
        cache.set(hex, key);
      }
      this.baseKey[o.index] = key;
    }
  }

  // -------------------------------------------------------------------------
  // Display settings

  /** Which base maps can be offered (custom tiles and ion need configuration). */
  get availableBaseMaps(): BaseMap[] {
    const ion = this.opts.ionToken && !this.ionFailed;
    return [...(this.opts.tilesUrl ? (["tiles"] as BaseMap[]) : []), "natural", ...(ion ? (["ion"] as BaseMap[]) : [])];
  }

  private makeBaseLayer(kind: BaseMap): Cesium.ImageryLayer {
    if (kind === "tiles" && this.opts.tilesUrl) {
      return Cesium.ImageryLayer.fromProviderAsync(
        Promise.resolve(
          new Cesium.UrlTemplateImageryProvider({
            url: `${this.opts.tilesUrl}{z}/{x}/{y}.png`,
            tilingScheme: new Cesium.WebMercatorTilingScheme(),
            maximumLevel: 5,
            subdomains: ["a", "b", "c"],
          })
        ),
        {}
      );
    }
    if (kind === "ion" && this.opts.ionToken) {
      const layer = Cesium.ImageryLayer.fromWorldImagery({});
      // Invalid or expired token, or ion unreachable: fall back to Natural Earth.
      layer.errorEvent.addEventListener((err: unknown) => {
        console.warn("Cesium ion imagery unavailable, using Natural Earth instead:", err);
        this.ionFailed = true;
        if (!this.destroyed) this.applyBaseMap();
      });
      return layer;
    }
    return Cesium.ImageryLayer.fromProviderAsync(
      Cesium.TileMapServiceImageryProvider.fromUrl(Cesium.buildModuleUrl("Assets/Textures/NaturalEarthII")),
      {}
    );
  }

  private applyBaseMap() {
    const layers = this.viewer.imageryLayers;
    const kind = this.availableBaseMaps.includes(this.display.baseMap) ? this.display.baseMap : "natural";
    if (kind !== this.baseMapKind) {
      // Replace only the base layer: scenario overlays add layers above it.
      const old = layers.length ? layers.get(0) : undefined;
      layers.add(this.makeBaseLayer(kind), 0);
      if (old) layers.remove(old, true);
      this.baseMapKind = kind;
    }
    const layer = layers.length ? layers.get(0) : undefined;
    if (layer) layer.brightness = this.display.mapBrightness;
  }

  setDisplay(next: Partial<DisplaySettings>) {
    const prev = this.display;
    this.display = { ...prev, ...next };
    if (next.colorMode !== undefined || next.topCountries !== undefined) {
      this.computeBaseColors();
      this.allColorsDirty = true;
    }
    if (next.dotSize !== undefined && next.dotSize !== prev.dotSize) this.allColorsDirty = true;
    if (next.orbitMode !== undefined) {
      this.orbitsDirty = true;
      this.tracksDirty = true;
    }
    if (next.lighting !== undefined) this.viewer.scene.globe.enableLighting = next.lighting;
    if (next.sky !== undefined) this.applySky();
    if (next.baseMap !== undefined || next.mapBrightness !== undefined) this.applyBaseMap();
  }

  private applySky() {
    const scene = this.viewer.scene;
    const mode = this.display.sky;
    if (mode === "off") {
      if (scene.skyBox) scene.skyBox.show = false;
      return;
    }
    if (!this.skyBoxes[mode]) {
      const base = "/cesiumAssets/skybox/realistic/3840";
      this.skyBoxes[mode] =
        mode === "realistic"
          ? new Cesium.SkyBox({
              sources: {
                positiveX: `${base}/px.webp`,
                negativeX: `${base}/nx.webp`,
                positiveY: `${base}/py.webp`,
                negativeY: `${base}/ny.webp`,
                positiveZ: `${base}/pz.webp`,
                negativeZ: `${base}/nz.webp`,
              },
            })
          : Cesium.SkyBox.createEarthSkyBox();
    }
    scene.skyBox = this.skyBoxes[mode]!;
    scene.skyBox.show = true;
  }

  /** Filter from the UI: mask[i] = 1 keeps object i visible. */
  setFilter(mask: Uint8Array, indices: number[]) {
    this.filterMask = mask;
    this.filtered = indices;
    this.positionsDirty = !!this.displayPV;
    if (this.display.orbitMode === "filtered" || this.display.orbitMode === "scenario") this.orbitsDirty = true;
    this.tracksDirty = true;
    this.reachColorsDirty = true;
  }

  // -------------------------------------------------------------------------
  // Scenarios

  get currentScenario(): ScenarioId {
    return this.scenario;
  }

  setScenario(id: ScenarioId) {
    if (id === this.scenario) return;
    if (this.scenario === "sensor") this.sensorRunning = false; // results are kept
    this.scenario = id;
    this.cancelScan();
    this.unlockCamera();
    this.setSensorOverlayVisible(id === "sensor");
    this.allColorsDirty = true;
    this.ellipsoidListTime = 0;
    this.orbitsDirty = true;
    this.tracksDirty = true;
    this.reachColorsDirty = true;
    this.positionsDirty = !!this.displayPV;
  }

  /** Installs the scenario overlay (the previous one is destroyed). */
  setOverlay(overlay: ScenarioOverlay | null) {
    if (this.destroyed) {
      overlay?.destroy();
      return;
    }
    if (this.overlay && this.overlay !== overlay) this.overlay.destroy();
    this.overlay = overlay;
    this.allColorsDirty = true;
    this.positionsDirty = !!this.displayPV;
  }

  get currentOverlay(): ScenarioOverlay | null {
    return this.overlay;
  }

  /** For overlays: re-evaluate colours (all, or some objects). */
  markColorsDirty(indices?: number[]) {
    if (!indices) this.allColorsDirty = true;
    else for (const i of indices) this.dirtyColors.push(i);
    if (this.reach.colorBy === "dots") this.reachColorsDirty = true;
  }

  /** For overlays: recompute the orbit tracks (their set of objects changed). */
  markOrbitsDirty() {
    this.orbitsDirty = true;
  }

  /** For overlays: re-apply visibility. */
  refreshVisibility() {
    this.positionsDirty = !!this.displayPV;
  }

  /** For overlays: propagate again at the same time (an object's time shift changed while the clock stands still). */
  refreshPositions() {
    this.repropagate = true;
  }

  get catalogObjects(): SpaceObject[] {
    return this.objects;
  }

  /** Index of the selected object (it carries the engine's own label). */
  get selectedIndex(): number | null {
    return this.selected;
  }
  get propagator(): Propagator | null {
    return this.prop;
  }

  get basePacked(): Uint32Array {
    return this.baseKey;
  }

  get filterMaskView(): Uint8Array {
    return this.filterMask;
  }

  private setSensorOverlayVisible(show: boolean) {
    for (const e of this.forEntities) e.show = show;
    this.forLines.show = show;
    this.forLabels.show = show;
  }

  /** Repeat playback between two times (null: no loop). */
  setLoopRange(range: [number, number] | null) {
    this.loopRange = range && range[1] > range[0] ? range : null;
  }

  // -------------------------------------------------------------------------
  // Capture (screenshots and movies)

  /**
   * Calls `draw` with the WebGL canvas right after the next frame is rendered,
   * while its drawing buffer is still valid (copy it with drawImage).
   */
  captureFrame(draw: (canvas: HTMLCanvasElement) => void): Promise<void> {
    return new Promise((resolve) => {
      this.captureCallbacks.push({ draw, resolve });
      this.viewer.scene.requestRender();
    });
  }

  private nextPostRender() {
    return new Promise<void>((resolve) => this.postRenderWaiters.push(resolve));
  }

  /**
   * Pauses the clock, moves to `ms` and resolves once a frame with the
   * positions for `ms` has been rendered (and imagery has loaded, up to a limit).
   */
  async renderAt(ms: number, opts: { waitTilesMs?: number } = {}) {
    const clock = this.viewer.clock;
    clock.shouldAnimate = false;
    this.setTime(ms);
    // The clock stores Julian dates: compare with what it reads back, not `ms`.
    const target = this.simMs();
    const t0 = performance.now();
    while (!this.destroyed && !(this.appliedMs === target && this.displayMs === target && !this.positionsDirty)) {
      await this.nextPostRender();
      if (performance.now() - t0 > 15000) break;
    }
    const waitTiles = opts.waitTilesMs ?? 0;
    const t1 = performance.now();
    while (!this.destroyed && waitTiles > 0 && !this.viewer.scene.globe.tilesLoaded && performance.now() - t1 < waitTiles) {
      await this.nextPostRender();
    }
    await this.nextPostRender();
  }

  unlockCamera() {
    this.viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
  }

  /**
   * Lets the camera come within metres of what it is locked on (conjunctions). With a
   * camera transform, Cesium measures the zoom limit from the transform's origin, and
   * the usual 150 km limit (which keeps the camera off the ground) would stop it far away.
   */
  setCloseZoom(close: boolean) {
    this.viewer.scene.screenSpaceCameraController.minimumZoomDistance = close ? 2 : MIN_ZOOM_M;
  }

  setSensorDisplay(next: Partial<SensorDisplaySettings>) {
    this.sensorDisplay = { ...this.sensorDisplay, ...next };
    if (next.showFor !== undefined || next.forRangeKm !== undefined || next.showRings !== undefined) {
      this.rebuildSensorOverlay();
    }
    if (next.ellipsoidMode !== undefined) this.ellipsoidListTime = 0;
    if (next.observedOnly !== undefined) this.positionsDirty = !!this.displayPV;
    if (next.trackStyle !== undefined || next.maxTracks !== undefined) {
      this.orbitsDirty = true;
      this.tracksDirty = true;
    }
  }

  // -------------------------------------------------------------------------
  // Time

  setPlaying(playing: boolean) {
    this.viewer.clock.shouldAnimate = playing;
  }

  setMultiplier(multiplier: number) {
    this.viewer.clock.multiplier = multiplier;
  }

  setTime(ms: number) {
    this.viewer.clock.currentTime = Cesium.JulianDate.fromDate(new Date(ms));
    this.orbitsDirty = true;
  }

  /** Next time the site is dark enough for the current sensor settings. */
  findNextDarkTime(fromMs: number): number | null {
    if (!this.sensor) return null;
    return nextDarkTime(this.sensor.ground, fromMs, this.sensor.config.maxSunElevationDeg);
  }

  // -------------------------------------------------------------------------
  // Sensor

  setSensorConfig(cfg: SensorConfig) {
    if (!this.sensor) return;
    const prev = this.sensor.config;
    this.sensor.configure(cfg);
    this.ground = this.sensor.ground;
    if (
      prev.kind !== cfg.kind ||
      prev.mode !== cfg.mode ||
      prev.minElevationDeg !== cfg.minElevationDeg ||
      prev.maxElevationDeg !== cfg.maxElevationDeg ||
      prev.site !== cfg.site ||
      prev.telescope !== cfg.telescope
    ) {
      this.rebuildSensorOverlay();
    }
  }

  setOdEnabled(enabled: boolean) {
    this.sensor?.setOdEnabled(enabled);
    this.allColorsDirty = true;
  }

  startSensor() {
    if (!this.sensor) return;
    if (!this.sensorActive) {
      this.sensorActive = true;
      this.sensorStartedMs = this.simMs();
      this.sampledMs = 0;
      this.skippedMs = 0;
      this.epochs = 0;
      this.allColorsDirty = true;
    }
    this.nextObsMs = this.simMs();
    this.sensorRunning = true;
  }

  pauseSensor() {
    this.sensorRunning = false;
  }

  resetSensor() {
    this.sensorRunning = false;
    this.sensorActive = false;
    this.sensor?.reset();
    this.sigmaKey.fill(0);
    this.allColorsDirty = true;
    this.ellipsoidListTime = 0;
    this.positionsDirty = !!this.displayPV;
    this.tracksDirty = true;
    this.reachColorsDirty = true;
    if (this.display.orbitMode === "scenario") this.orbitsDirty = true;
  }

  private rebuildSensorOverlay() {
    this.buildSensorOverlay();
    this.setSensorOverlayVisible(this.scenario === "sensor");
  }

  private buildSensorOverlay() {
    for (const e of this.forEntities) this.viewer.entities.remove(e);
    this.forEntities = [];
    this.forLines.removeAll();
    this.forLabels.removeAll();
    const sensor = this.sensor;
    if (!sensor) return;
    const site = sensor.config.site;
    const pos = Cesium.Cartesian3.fromDegrees(site.lonDeg, site.latDeg, site.elevationM);

    this.forEntities.push(
      this.viewer.entities.add({
        position: pos,
        point: {
          pixelSize: 9,
          color: Cesium.Color.fromCssColorString("#ffd166"),
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 2,
        },
        label: {
          text: `${site.abbreviation} · ${site.name} (${site.stationNumber})`,
          font: "600 13px system-ui, sans-serif",
          fillColor: Cesium.Color.fromCssColorString("#ffd166"),
          showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString("rgba(10,16,28,0.8)"),
          pixelOffset: new Cesium.Cartesian2(0, -18),
        },
      })
    );
    if (!this.sensorDisplay.showFor) return;

    const half = sensor.coneHalfAngle();
    const keyhole = sensor.innerConeAngle(); // around the zenith, not observed (0: none)
    const range = Math.min(this.sensorDisplay.forRangeKm, site.maxRangeKm) * 1000;
    const inner = Math.min(site.minRangeKm * 1000, range * 0.5);
    this.forEntities.push(
      this.viewer.entities.add({
        position: pos,
        ellipsoid: {
          radii: new Cesium.Cartesian3(range, range, range),
          innerRadii: new Cesium.Cartesian3(inner, inner, inner),
          minimumCone: keyhole,
          maximumCone: half,
          material: C_ACCENT.withAlpha(0.09),
          outline: false,
          slicePartitions: 72,
          stackPartitions: 36,
        },
      })
    );

    // Cone edges: rim at the displayed range plus generator lines.
    const { east, north, up } = enuBasis(site.latDeg, site.lonDeg);
    const site0 = this.sensor!.ground.ecef;
    const dir = (az: number, coneAngle: number) => {
      const el = Math.PI / 2 - coneAngle;
      const ce = Math.cos(el);
      return [0, 1, 2].map((k) => ce * (Math.sin(az) * east[k] + Math.cos(az) * north[k]) + Math.sin(el) * up[k]);
    };
    const toCart = (v: number[]) => new Cesium.Cartesian3(v[0] * 1000, v[1] * 1000, v[2] * 1000);
    const edge = C_ACCENT.withAlpha(0.7);
    const rim: Cesium.Cartesian3[] = [];
    for (let a = 0; a <= 360; a += 4) {
      const d = dir(a * DEG, half);
      rim.push(toCart([0, 1, 2].map((k) => site0[k] + (d[k] * range) / 1000)));
    }
    this.forLines.add({ positions: rim, width: 1.5, material: Cesium.Material.fromType("Color", { color: edge }) });
    for (let a = 0; a < 360; a += 45) {
      const d = dir(a * DEG, half);
      this.forLines.add({
        positions: [toCart(Array.from(site0)), toCart([0, 1, 2].map((k) => site0[k] + (d[k] * range) / 1000))],
        width: 1,
        material: Cesium.Material.fromType("Color", { color: C_ACCENT.withAlpha(0.35) }),
      });
    }

    if (!this.sensorDisplay.showRings) return;
    // Where the FOR boundary cuts reference altitude shells: at the lowest elevation, or
    // nearer the zenith where the maximum range is reached first (a radar's 2,000 km).
    const r0 = Math.hypot(site0[0], site0[1], site0[2]);
    const maxR = site.maxRangeKm;
    let labelled = 0; // labels step 24° in azimuth, apart where range-limited rings nearly coincide
    for (const ring of ALT_RINGS) {
      const R = 6378.137 + ring.km;
      // Elevation at which the shell is at the maximum range (spherical geometry).
      const sinAtMax = (R * R - r0 * r0 - maxR * maxR) / (2 * r0 * maxR);
      if (sinAtMax > 1) continue; // the shell is beyond the range window everywhere
      const elEdge = Math.max(Math.PI / 2 - half, Math.asin(Math.max(-1, sinAtMax)));
      if (elEdge > Math.PI / 2 - keyhole) continue;
      const rangeLimited = elEdge > Math.PI / 2 - half + 1e-3;
      const pts: Cesium.Cartesian3[] = [];
      let ok = true;
      for (let a = 0; a <= 360; a += 3) {
        const d = dir(a * DEG, Math.PI / 2 - elEdge);
        const b = site0[0] * d[0] + site0[1] * d[1] + site0[2] * d[2];
        const s = -b + Math.sqrt(b * b - (r0 * r0 - R * R));
        if (!(s >= site.minRangeKm && s <= maxR * 1.005)) {
          ok = false;
          break;
        }
        pts.push(toCart([0, 1, 2].map((k) => site0[k] + d[k] * s)));
      }
      if (!ok) continue;
      this.forLines.add({
        positions: pts,
        width: 1.5,
        material: Cesium.Material.fromType("PolylineDash", {
          color: Cesium.Color.fromCssColorString("#ffd166").withAlpha(0.75),
          dashLength: 12,
        }),
      });
      this.forLabels.add({
        position: pts[(labelled++ * 8) % pts.length],
        text: `FOR @ ${ring.label}${rangeLimited ? ` (${fmtRangeKm(maxR)} range)` : ""}`,
        font: "500 11px system-ui, sans-serif",
        fillColor: Cesium.Color.fromCssColorString("#ffd166"),
        showBackground: true,
        backgroundColor: Cesium.Color.fromCssColorString("rgba(10,16,28,0.7)"),
        pixelOffset: new Cesium.Cartesian2(6, 0),
        horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
      });
    }
    // GEO belt for reference (Earth fixed: geostationary objects do not move in it).
    const geo: Cesium.Cartesian3[] = [];
    for (let a = 0; a <= 360; a += 2) {
      geo.push(new Cesium.Cartesian3(42164e3 * Math.cos(a * DEG), 42164e3 * Math.sin(a * DEG), 0));
    }
    this.forLines.add({
      positions: geo,
      width: 1,
      material: Cesium.Material.fromType("PolylineDash", {
        color: Cesium.Color.fromCssColorString(REGIME_COLORS.GEO).withAlpha(0.45),
        dashLength: 8,
      }),
    });
  }

  // -------------------------------------------------------------------------
  // Selection, orbits and uncertainty ellipsoids

  select(index: number | null) {
    this.selected = index;
    this.tagDirty = true;
    if (index === null) this.setFollow(false);
    if (this.display.orbitMode === "selected") this.orbitsDirty = true;
    this.ellipsoidListTime = 0;
  }

  setFollow(follow: boolean) {
    const start = follow && !this.follow;
    this.follow = follow && this.selected !== null;
    if (this.follow) this.unlockCamera();
    // 3D: Cesium's entity tracking (orbit around the object). 2D: its tracking zooms in
    // to street level, so the map is panned to the object instead (see followOnMap).
    const onMap = this.viewMode === "2d";
    this.viewer.trackedEntity = this.follow && !onMap ? this.followEntity : undefined;
    if (this.follow && onMap && start) {
      const c = this.selectedCartographic();
      if (c) this.viewer.camera.setView({ destination: Cesium.Cartesian3.fromRadians(c.longitude, c.latitude, 9e6) });
    }
  }

  private selectedCartographic(): Cesium.Cartographic | undefined {
    const p = this.selectedFixedPosition();
    return p ? Cesium.Cartographic.fromCartesian(p) : undefined;
  }

  /** 2D follow: keeps the map centred on the selected object at the user's zoom. */
  private followOnMap() {
    if (!this.follow || this.viewMode !== "2d") return;
    const c = this.selectedCartographic();
    if (!c) return;
    // The 2D camera position is in map coordinates (easting, northing, height); the
    // zoom lives in the frustum, so moving x and y pans without zooming.
    const proj = this.viewer.scene.mapProjection.project(c);
    const cam = this.viewer.camera;
    cam.position = new Cesium.Cartesian3(proj.x, proj.y, cam.position.z);
  }

  private selectedTeme(): [number, number, number, number, number, number] | null {
    const i = this.selected;
    const pv = this.displayPV;
    if (i === null || !pv) return null;
    const o = i * 6;
    if (pv[o] !== pv[o]) return null;
    return [pv[o], pv[o + 1], pv[o + 2], pv[o + 3], pv[o + 4], pv[o + 5]];
  }

  private selectedFixedPosition(result?: Cesium.Cartesian3): Cesium.Cartesian3 | undefined {
    const s = this.selectedTeme();
    if (!s) return undefined;
    const out = result ?? new Cesium.Cartesian3();
    out.x = (this.rotC * s[0] + this.rotS * s[1]) * 1000;
    out.y = (-this.rotS * s[0] + this.rotC * s[1]) * 1000;
    out.z = s[2] * 1000;
    return out;
  }

  /** Labels the user's own objects with their names (at most MAX_TAGGED); hidden objects get none. */
  setTagged(indices: number[]) {
    this.tagged = indices.filter((i) => i >= 0 && i < this.n).slice(0, MAX_TAGGED);
    while (this.tagLabels.length < this.tagged.length) {
      this.tagLabels.push(
        this.selLabels.add({
          // A valid point: the 2D map projects hidden labels too.
          position: new Cesium.Cartesian3(7e6, 0, 0),
          text: "",
          font: "600 11px system-ui, sans-serif",
          fillColor: Cesium.Color.fromCssColorString(TAG_HEX),
          showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString("rgba(10,16,28,0.65)"),
          backgroundPadding: new Cesium.Cartesian2(5, 3),
          pixelOffset: new Cesium.Cartesian2(8, -8),
          horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
          verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
          show: false,
        })
      );
    }
    for (let k = 0; k < this.tagLabels.length; k++) {
      const label = this.tagLabels[k];
      if (k < this.tagged.length) label.text = this.objects[this.tagged[k]]?.name ?? "";
      else label.show = false;
    }
    this.tagDirty = true;
  }

  private updateTags() {
    const pv = this.displayPV;
    if (!pv || (!this.tagDirty && this.tagSeq === this.applySeq)) return;
    this.tagDirty = false;
    this.tagSeq = this.applySeq;
    const flat = this.viewMode === "2d";
    const c = this.rotC;
    const s = this.rotS;
    for (let k = 0; k < this.tagged.length; k++) {
      const i = this.tagged[k];
      const label = this.tagLabels[k];
      // The selected object has its own label.
      const show = this.shown[i] === 1 && i !== this.selected;
      if (show) {
        const o = i * 6;
        const x = pv[o];
        const y = pv[o + 1];
        label.position = flat
          ? new Cesium.Cartesian3((c * x + s * y) * 1000, (-s * x + c * y) * 1000, pv[o + 2] * 1000)
          : new Cesium.Cartesian3(x * 1000, y * 1000, pv[o + 2] * 1000);
      }
      if (label.show !== show) label.show = show;
    }
  }

  private updateSelection() {
    const s = this.selectedTeme();
    if (!s) {
      this.selMarker.show = false;
      this.selLabel.show = false;
      return;
    }
    const p = this.viewMode === "2d" ? this.selectedFixedPosition()! : new Cesium.Cartesian3(s[0] * 1000, s[1] * 1000, s[2] * 1000);
    this.selMarker.position = p;
    this.selMarker.show = true;
    this.selLabel.position = p;
    this.selLabel.text = this.objects[this.selected!].name;
    this.selLabel.show = true;
  }

  private orbitCandidates(): number[] {
    // Sensor reach on show draws every orbit: only the selected one is highlighted.
    if (this.reachShown) return this.display.orbitMode === "none" || this.selected === null ? [] : [this.selected];
    switch (this.display.orbitMode) {
      case "selected":
        return this.selected === null ? [] : [this.selected];
      case "filtered":
        return this.filtered.length <= MAX_ORBITS ? this.filtered : [];
      case "scenario":
        // The Sensor scenario's observed objects are drawn by updateTracks.
        return this.overlay?.orbitCandidates ? this.overlay.orbitCandidates().slice(0, MAX_ORBITS) : [];
      default:
        return [];
    }
  }

  private updateOrbits() {
    const prop = this.prop;
    if (!prop || !this.displayPV) return;
    // 3D: inertial orbits (rotated with the Earth by the model matrix), redrawn when
    // hours old. 2D: ground tracks, which are tied to the times they cover: redrawn
    // after 10 min of simulated time (at most ~3 times a second).
    const flat = this.viewMode === "2d";
    const age = Math.abs(this.displayMs - this.orbitTimeMs);
    const stale = flat ? age > 10 * 60e3 && performance.now() - this.orbitTimeWall > 300 : age > 3 * 3600e3;
    if (!this.orbitsDirty && !stale) return;
    const ids = this.orbitCandidates();
    const same = ids.length === this.orbitIds.length && ids.every((v, k) => v === this.orbitIds[k]);
    this.orbitTimeWall = performance.now();
    if (same && !this.orbitsDirty && !stale) return;
    this.orbitsDirty = false;
    this.orbitTimeMs = this.displayMs;
    this.orbitIds = ids.slice();
    this.orbits.removeAll();
    // One material per polyline: a Polyline destroys its material when it is removed,
    // so a shared material would be destroyed twice and stop the renderer.
    const colors = new Map<number, Cesium.Color>();
    for (const i of ids) {
      const o = this.objects[i];
      const path = prop.orbitPath(i, this.displayMs, o.periodMin, ORBIT_SAMPLES);
      // Sample times of orbitPath: one period (at most 2 days) centred on now.
      const spanMs = Math.min(o.periodMin, 2880) * 60e3;
      const t0 = this.displayMs - spanMs / 2;
      const positions: Cesium.Cartesian3[] = [];
      for (let k = 0; k < ORBIT_SAMPLES; k++) {
        const x = path[k * 3];
        if (x !== x) continue;
        const y = path[k * 3 + 1];
        const z = path[k * 3 + 2];
        if (flat) {
          // Earth-fixed at the sample's own time: the ground track.
          const th = gmst(t0 + (spanMs * k) / (ORBIT_SAMPLES - 1));
          const c = Math.cos(th);
          const sn = Math.sin(th);
          positions.push(new Cesium.Cartesian3((c * x + sn * y) * 1000, (-sn * x + c * y) * 1000, z * 1000));
        } else {
          positions.push(new Cesium.Cartesian3(x * 1000, y * 1000, z * 1000));
        }
      }
      if (positions.length < 2) continue;
      const isSel = i === this.selected;
      const key = isSel ? -1 : this.colorKey[i] || this.baseKey[i];
      let c = colors.get(key);
      if (!c) {
        c = isSel ? C_SELECT.withAlpha(0.9) : (unpack(key, new Cesium.Color()) as Cesium.Color).withAlpha(0.4);
        colors.set(key, c);
      }
      this.orbits.add({ positions, width: (isSel ? 2 : 1) * (flat ? 1.25 : 1), material: Cesium.Material.fromType("Color", { color: c }) });
    }
  }
  /** Observed objects that pass the filter, most recently seen first (at most maxTracks). */
  private observedTrackIds(): number[] {
    const s = this.sensor;
    if (!s || this.scenario !== "sensor") return [];
    const ids = this.filtered.filter((i) => s.observed[i]);
    // Many objects share the latest detection epoch: among those, keep the ones already
    // drawn, so that the set does not reshuffle (and rebuild) every epoch.
    const drawn = this.tracks;
    ids.sort((a, b) => s.lastSeenMs[b] - s.lastSeenMs[a] || (drawn.has(b) ? 1 : 0) - (drawn.has(a) ? 1 : 0));
    return ids.slice(0, this.sensorDisplay.maxTracks);
  }

  private get tracksWanted(): boolean {
    return this.scenario === "sensor" && this.display.orbitMode === "scenario" && !this.reachShown;
  }

  // -------------------------------------------------------------------------
  // Sensor reach: every orbit, coloured by whether the sensor can detect the object

  /** Sensor reach (or the Fragmentations scenario's batched orbits) is on and can be drawn (WebGL 2). */
  private get reachShown(): boolean {
    return this.reach.enabled && (this.scenario === "sensor" || this.scenario === "fragmentation") && this.orbitLayer.supported;
  }

  setReach(next: Partial<ReachDisplay>) {
    const prev = this.reach;
    this.reach = { ...prev, ...next };
    this.reachColorsDirty = true;
    if (next.enabled !== undefined && next.enabled !== prev.enabled) {
      this.orbitsDirty = true;
      this.tracksDirty = true;
    }
    // The dots take the reach colours (and mask) in the reach screen.
    const r = this.reach;
    if (r.enabled !== prev.enabled || r.flags !== prev.flags || r.onlyReachable !== prev.onlyReachable || r.colorBy !== prev.colorBy || r.live) this.reachDotsChanged();
  }

  private reachDotsChanged() {
    this.allColorsDirty = true;
    if (this.displayPV) this.positionsDirty = true;
  }

  private dropReachGeometry() {
    this.orbitBuild?.dispose();
    this.orbitBuild = null;
    this.orbitLayer.clear();
  }

  /**
   * Multisampling multiplies the cost of tens of thousands of GL lines (measured: 60 fps
   * without, 23 with 4x MSAA, 45 with 2x): while the sensor-reach orbits are on show the
   * scene uses FXAA instead, which costs about the same with or without them.
   */
  private setLineFriendlyAntialiasing(on: boolean) {
    const scene = this.viewer.scene;
    const fxaa = scene.postProcessStages.fxaa;
    if (on && !this.savedAntialiasing) {
      this.savedAntialiasing = { msaa: scene.msaaSamples, fxaa: fxaa.enabled };
      scene.msaaSamples = 1;
      fxaa.enabled = true;
    } else if (!on && this.savedAntialiasing) {
      scene.msaaSamples = this.savedAntialiasing.msaa;
      fxaa.enabled = this.savedAntialiasing.fxaa;
      this.savedAntialiasing = null;
    }
  }

  private updateReach() {
    const layer = this.orbitLayer;
    if (!this.reachShown || !this.displayPV || !this.n) {
      layer.show = false;
      this.setLineFriendlyAntialiasing(false);
      if (this.orbitBuild || layer.state) this.dropReachGeometry();
      return;
    }
    const flat = this.viewMode === "2d";
    const now = this.displayMs;
    if (layer.state && (layer.state.flat !== flat || layer.state.n !== this.n)) layer.clear();
    const build = this.orbitBuild;
    if (build && (build.flat !== flat || build.n !== this.n || !build.covers(now))) {
      build.dispose();
      this.orbitBuild = null;
    }
    // A new geometry when there is none, or when the clock leaves the fresh part of the
    // current one (the current one is drawn until the new one is ready). With the clock
    // stopped (the reach screen), one revolution and a small margin.
    const st = layer.state;
    if (!this.orbitBuild && (!st || now < st.freshFrom || now > st.freshUntil)) {
      const clock = this.viewer.clock;
      const stopped = !clock.shouldAnimate || clock.multiplier === 0;
      const ahead = stopped ? 0.5 : clock.multiplier > 0 ? 1 : 0;
      const extraRev = stopped ? FROZEN_EXTRA_REV : LIVE_EXTRA_REV;
      this.orbitBuild = layer.startBuild(this.objects, now, { ahead, extraRev }, flat, gmst(now), Cesium.Ellipsoid.WGS84);
    }
    const wall = performance.now();
    if (this.reachColorsDirty || (this.reach.live && wall - this.reachColorsWall > 500)) {
      if (!this.reachColorsDirty) this.reachDotsChanged(); // flags filled in place
      this.reachColorsDirty = false;
      this.reachColorsWall = wall;
      this.applyReachColors();
    }
    layer.nowMs = now;
    layer.modelMatrix = flat ? this.identity : this.temeToFixed;
    layer.show = true;
    this.setLineFriendlyAntialiasing(!!layer.state);
  }

  /** Colour of each orbit: within reach, out of reach (or hidden), hidden when filtered out. */
  private applyReachColors() {
    const n = this.n;
    if (this.reachRgba.length !== n * 4) this.reachRgba = new Uint8Array(n * 4);
    const out = this.reachRgba;
    const r = this.reach;
    const flags = r.flags && r.flags.length === n ? r.flags : null;
    const inC = hexToRgba(REACH_IN_HEX);
    const outC = hexToRgba(REACH_OUT_HEX);
    const a = Math.round(255 * Math.min(1, Math.max(0, r.opacity)));
    const aOut = r.onlyReachable ? 0 : Math.round(a * REACH_OUT_ALPHA);
    const mask = this.filterMask;
    if (r.colorBy === "dots") {
      // Each orbit in its dot's colour; hidden with its dot (filter, overlay).
      const vis = this.overlay?.visible?.bind(this.overlay);
      const force = this.overlay?.forceShow?.bind(this.overlay);
      const c = { red: 0, green: 0, blue: 0, alpha: 0 };
      for (let i = 0; i < n; i++) {
        const o = i * 4;
        unpack(this.overlay?.color?.(i) || this.baseKey[i], c);
        const shown = (mask[i] || (force && force(i))) && (!vis || vis(i));
        out[o] = Math.round(c.red * 255);
        out[o + 1] = Math.round(c.green * 255);
        out[o + 2] = Math.round(c.blue * 255);
        out[o + 3] = shown ? Math.round(a * Math.min(1, c.alpha / 0.95)) : 0;
      }
      this.orbitLayer.setColors(out, n);
      return;
    }
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const reachable = flags ? flags[i] === 1 : false;
      const c = reachable ? inC : outC;
      out[o] = Math.round(c[0] * 255);
      out[o + 1] = Math.round(c[1] * 255);
      out[o + 2] = Math.round(c[2] * 255);
      out[o + 3] = !mask[i] ? 0 : reachable ? a : flags ? aOut : a;
    }
    this.orbitLayer.setColors(out, n);
  }

  private removeTrack(t: ObservedTrack) {
    // The polyline destroys its material.
    if (t.line) t.shard.remove(t.line);
    t.line = null;
    t.material = null;
  }

  private clearTracks() {
    for (const t of Array.from(this.tracks.values())) this.removeTrack(t);
    this.tracks.clear();
  }

  /** Part of a track on show at `now`, [from, to] in ms (nothing when to <= from). */
  private trackInterval(t: ObservedTrack, now: number, trail: boolean): [number, number] {
    // Trail: from the first detection (at most one revolution back) to now. Orbit: one revolution centred on now.
    return trail ? [Math.max(t.first, now - t.span), now] : [now - t.span / 2, now + t.span / 2];
  }

  /**
   * Orbits of the observed objects. The geometry of a track covers the part on show at
   * the time it was built plus TRACK_LEAD revolutions; every frame the shader clips it
   * to the part on show now, and it is rebuilt only when the clock leaves that window
   * (or jumps). Each track takes its object's current colour.
   */
  private updateTracks() {
    const prop = this.prop;
    const sensor = this.sensor;
    if (!prop || !sensor || !this.displayPV || !this.tracksWanted) {
      if (this.tracks.size) this.clearTracks();
      return;
    }
    const wall = performance.now();
    // Which objects: when something changed, and every second while observing.
    if (this.tracksDirty || (this.sensorRunning && wall - this.trackIdsWall > 1000)) {
      this.tracksDirty = false;
      this.trackIdsWall = wall;
      const ids = this.observedTrackIds();
      const keep = new Set(ids);
      for (const [i, t] of Array.from(this.tracks)) {
        // A track whose first detection changed (after a reset) starts again.
        if (!keep.has(i) || t.first !== sensor.firstSeenMs[i]) {
          this.removeTrack(t);
          this.tracks.delete(i);
        }
      }
      for (const i of ids) {
        if (this.tracks.has(i)) continue;
        const o = this.objects[i];
        this.tracks.set(i, {
          shard: this.trackShards[i % TRACK_SHARDS],
          line: null,
          material: null,
          first: sensor.firstSeenMs[i],
          span: Math.min(o.periodMin, 2880) * 60e3,
          perRev: Math.round(TRACK_SAMPLES_PER_REV * Math.min(4, 1 + 5 * Math.max(0, o.eccentricity - 0.05))),
          a: 0,
          step: 0,
          idx: new Float64Array(0),
          cut: new Float64Array(0),
          last: 1,
          flat: false,
          ends: false,
          failed: false,
        });
      }
    }

    const now = this.displayMs;
    const flat = this.viewMode === "2d";
    const trail = this.sensorDisplay.trackStyle === "trail";
    const color = new Cesium.Color();
    let budgetEnd = 0;
    for (const [i, t] of this.tracks) {
      const n = t.idx.length;
      const end = t.a + t.step * (n - 1);
      const [v0, v1] = this.trackInterval(t, now, trail);
      if (!t.failed) {
        // Needed now (no geometry, wrong view, part on show outside the window), or soon
        // (the part on show nears the window's end): built within the frame's budget.
        const need = !t.line || t.flat !== flat || v0 < t.a - t.step || (v1 > end && !t.ends);
        const soon = v1 > end - 0.15 * t.span && !t.ends;
        if (need || soon) {
          if (!budgetEnd) budgetEnd = performance.now() + TRACK_BUILD_BUDGET_MS;
          if (performance.now() < budgetEnd) this.buildTrack(i, t, flat, v0, v1);
        }
      }
      const line = t.line;
      const mat = t.material;
      if (!line || !mat) continue;
      const range = mat.uniforms.trackRange as Cesium.Cartesian2;
      if (v1 <= v0 || t.flat !== flat) {
        range.x = 1;
        range.y = 0;
      } else {
        range.x = this.trackTexCoordAt(t, v0);
        range.y = this.trackTexCoordAt(t, v1);
      }
      mat.uniforms.trackFade = trail ? 0.45 : 1;
      const isSel = i === this.selected;
      if (isSel) Cesium.Color.clone(C_SELECT, color).alpha = 0.95;
      else {
        unpack(this.colorKey[i] || KEY_OBSERVED, color);
        color.alpha = trail ? 0.7 : 0.4;
      }
      Cesium.Color.clone(color, mat.uniforms.trackColor as Cesium.Color);
      const width = (isSel ? 2 : trail ? 1.25 : 1) * (flat ? 1.25 : 1);
      if (line.width !== width) line.width = width;
    }
  }

  /** Texture coordinate of time `ms` along a track (clamped to its window). */
  private trackTexCoordAt(t: ObservedTrack, ms: number): number {
    const n = t.idx.length;
    const f = Math.min(n - 1, Math.max(0, (ms - t.a) / t.step));
    const k = Math.min(n - 2, Math.floor(f));
    const u = f - k;
    const c = t.cut[k];
    // Across the antimeridian: sample k, two vertices at the crossing, sample k + 1.
    const i = c === c ? (u < c ? t.idx[k] + u / c : t.idx[k] + 2 + (u - c) / (1 - c)) : t.idx[k] + u;
    return i / t.last;
  }

  /** New geometry for a track: samples over [from, to + TRACK_LEAD rev]. */
  private buildTrack(i: number, t: ObservedTrack, flat: boolean, from: number, to: number) {
    const prop = this.prop!;
    const step = t.span / t.perRev;
    // Samples on a grid anchored at the first detection, so that a trail starts exactly there.
    const k0 = Math.floor((from - t.first) / step);
    const a = t.first + k0 * step;
    // The count depends only on the length of the part on show, so a rebuilt track usually
    // keeps it: Cesium then rewrites that one line instead of its whole collection.
    const n = Math.round(Math.max(0, to - from) / step) + Math.ceil(TRACK_LEAD * t.perRev) + 2;
    const path = prop.samplePath(i, a, step, n);
    const positions: Cesium.Cartesian3[] = [];
    for (let k = 0; k < n; k++) {
      const x = path[k * 3];
      if (x !== x) break; // decayed: the track ends here
      const y = path[k * 3 + 1];
      const z = path[k * 3 + 2];
      if (flat) {
        // Earth-fixed at the sample's own time: the ground track.
        const th = gmst(a + k * step);
        const c = Math.cos(th);
        const sn = Math.sin(th);
        positions.push(new Cesium.Cartesian3((c * x + sn * y) * 1000, (-sn * x + c * y) * 1000, z * 1000));
      } else {
        positions.push(new Cesium.Cartesian3(x * 1000, y * 1000, z * 1000));
      }
    }
    if (positions.length < 2) {
      this.removeTrack(t);
      t.failed = true;
      return;
    }
    const ix = trackIndices(positions, flat);
    t.a = a;
    t.step = step;
    t.idx = ix.idx;
    t.cut = ix.cut;
    t.last = ix.last;
    t.flat = flat;
    t.ends = positions.length < n;
    if (t.line) {
      t.line.positions = positions;
    } else {
      t.material = new Cesium.Material({
        fabric: {
          type: "SscTrack",
          uniforms: { trackColor: new Cesium.Color(1, 1, 1, 0), trackRange: new Cesium.Cartesian2(1, 0), trackFade: 1 },
          source: TRACK_SHADER,
        },
        translucent: true,
      });
      t.line = t.shard.add({ positions, width: 1, material: t.material });
    }
  }

  private ellipsoidCandidates(): number[] {
    const s = this.sensor;
    const mode = this.sensorDisplay.ellipsoidMode;
    // Uncertainty ellipsoids are volumes around the object: 3D only.
    if (!s || !s.odEnabled || !s.covTimeMs || mode === "off" || !this.sensorShown || this.viewMode === "2d") return [];
    const has = (i: number) => s.covTimeMs![i] === s.covTimeMs![i];
    if (mode === "selected") return this.selected !== null && has(this.selected) ? [this.selected] : [];
    const ids: number[] = [];
    for (const i of this.filtered) if (s.observed[i] && has(i)) ids.push(i);
    ids.sort((a, b) => s.lastSeenMs[b] - s.lastSeenMs[a]);
    const top = ids.slice(0, MAX_ELLIPSOIDS);
    if (this.selected !== null && has(this.selected) && !top.includes(this.selected)) top[top.length ? top.length - 1 : 0] = this.selected;
    return top;
  }

  private makeEllipsoidPrimitive(): Cesium.Primitive {
    const prim = new Cesium.Primitive({
      geometryInstances: new Cesium.GeometryInstance({
        geometry: new Cesium.EllipsoidGeometry({
          radii: new Cesium.Cartesian3(1, 1, 1),
          stackPartitions: 16,
          slicePartitions: 24,
          vertexFormat: Cesium.PerInstanceColorAppearance.VERTEX_FORMAT,
        }),
        attributes: {
          color: Cesium.ColorGeometryInstanceAttribute.fromColor(Cesium.Color.fromCssColorString("#3ddc84").withAlpha(0.3)),
        },
      }),
      appearance: new Cesium.PerInstanceColorAppearance({ translucent: true, closed: true }),
      asynchronous: false,
      allowPicking: false,
      show: false,
    });
    return this.viewer.scene.primitives.add(prim);
  }

  private updateEllipsoids() {
    const sensor = this.sensor;
    const pv = this.displayPV;
    const now = performance.now();
    if (now - this.ellipsoidListTime > 500) {
      this.ellipsoidIds = this.ellipsoidCandidates();
      this.ellipsoidListTime = now;
    }
    const ids = this.ellipsoidIds;
    while (this.ellipsoids.length < ids.length) this.ellipsoids.push(this.makeEllipsoidPrimitive());
    for (let k = ids.length; k < this.ellipsoids.length; k++) this.ellipsoids[k].show = false;
    if (!sensor || !pv || !sensor.cov || !sensor.covTimeMs) return;

    const C = new Float64Array(9);
    const vals = new Float64Array(3);
    const vecs = new Float64Array(9);
    const mat = new Cesium.Matrix4();
    const m = mat as unknown as number[];
    const scale = this.sensorDisplay.ellipsoidScale * this.sensorDisplay.ellipsoidSigma * 1000;
    const { rotC: c, rotS: s } = this;
    for (let k = 0; k < ids.length; k++) {
      const i = ids[k];
      const prim = this.ellipsoids[k];
      const o = i * 6;
      const x = pv[o];
      if (x !== x || !this.filterMask[i]) {
        prim.show = false;
        continue;
      }
      const y = pv[o + 1];
      const z = pv[o + 2];
      const vx = pv[o + 3];
      const vy = pv[o + 4];
      const vz = pv[o + 5];
      positionCovarianceAfter(
        sensor.cov,
        i * 36,
        sensor.meanMotionRadS(i),
        (this.displayMs - sensor.covTimeMs[i]) / 1000,
        sensor.config.od.processNoise,
        C
      );
      eigenSym3(C, vals, vecs);
      // RTN basis in TEME
      const r = Math.hypot(x, y, z);
      const R = [x / r, y / r, z / r];
      let h = [y * vz - z * vy, z * vx - x * vz, x * vy - y * vx];
      const hn = Math.hypot(h[0], h[1], h[2]);
      h = h.map((v) => v / hn);
      const T = [h[1] * R[2] - h[2] * R[1], h[2] * R[0] - h[0] * R[2], h[0] * R[1] - h[1] * R[0]];
      for (let j = 0; j < 3; j++) {
        const er = vecs[j];
        const et = vecs[3 + j];
        const en = vecs[6 + j];
        const tx = er * R[0] + et * T[0] + en * h[0];
        const ty = er * R[1] + et * T[1] + en * h[1];
        const tz = er * R[2] + et * T[2] + en * h[2];
        // Cap at 3,000 km: beyond that the linearised covariance means nothing.
        const a = Math.min(3e6, scale * Math.sqrt(Math.max(vals[j], 1e-12)));
        m[j * 4] = (c * tx + s * ty) * a;
        m[j * 4 + 1] = (-s * tx + c * ty) * a;
        m[j * 4 + 2] = tz * a;
        m[j * 4 + 3] = 0;
      }
      m[12] = (c * x + s * y) * 1000;
      m[13] = (-s * x + c * y) * 1000;
      m[14] = z * 1000;
      m[15] = 1;
      // Copy, not assign: each primitive needs its own matrix instance.
      Cesium.Matrix4.clone(mat, prim.modelMatrix);
      prim.show = true;
    }
  }

  // -------------------------------------------------------------------------
  // 3D globe or 2D map

  get currentViewMode(): ViewMode {
    return this.viewMode;
  }

  /** Switches between the globe and the flat map (instantly: a morph animation of 33,000 moving points is not worth its cost). */
  setViewMode(mode: ViewMode) {
    if (mode === this.viewMode || this.destroyed) return;
    this.setFollow(false);
    this.unlockCamera();
    this.viewMode = mode;
    const scene = this.viewer.scene;
    if (mode === "2d") scene.morphTo2D(0);
    else scene.morphTo3D(0);
    this.positionsDirty = true;
    this.orbitsDirty = true;
    this.ellipsoidListTime = 0;
    this.rebuildSensorOverlay();
    this.overlay?.setViewMode?.(mode);
  }

  // -------------------------------------------------------------------------
  // Camera

  flyHome(duration = 1.5) {
    this.setFollow(false);
    this.unlockCamera();
    if (this.viewMode === "2d") this.viewer.camera.flyTo({ destination: Cesium.Rectangle.fromDegrees(-180, -82, 180, 82), duration });
    else this.viewer.camera.flyTo({ destination: Cesium.Cartesian3.fromDegrees(15, -25, 3.2e7), duration });
  }

  flyToSensor() {
    if (!this.sensor) return;
    this.setFollow(false);
    this.unlockCamera();
    const site = this.sensor.config.site;
    if (this.viewMode === "2d") {
      // 60° of latitude around the site, kept on the map (a polar site sits near its
      // bottom edge), with the screen's aspect ratio so that nothing beyond the map shows.
      const canvas = this.viewer.scene.canvas;
      const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
      let south = site.latDeg - 30;
      let north = site.latDeg + 30;
      if (south < -89.9) [south, north] = [-89.9, -29.9];
      if (north > 89.9) [south, north] = [29.9, 89.9];
      const halfLon = Math.min(180, (aspect * (north - south)) / 2);
      this.viewer.camera.flyTo({
        destination: Cesium.Rectangle.fromDegrees(site.lonDeg - halfLon, south, site.lonDeg + halfLon, north),
        duration: 1.8,
      });
      return;
    }
    const center = Cesium.Cartesian3.fromDegrees(site.lonDeg, site.latDeg, 0);
    // Far enough to see the field of regard: a radar's reaches 2,000 km, a telescope's GEO.
    const distance = Math.min(1.6e7, Math.max(6e6, site.maxRangeKm * 4000));
    this.viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(center, 1), {
      offset: new Cesium.HeadingPitchRange(0, -40 * DEG, distance),
      duration: 1.8,
    });
  }

  flyToSelected() {
    const p = this.selectedFixedPosition();
    if (!p) return;
    this.unlockCamera();
    if (this.viewMode === "2d") {
      const carto = Cesium.Cartographic.fromCartesian(p);
      if (!carto) return;
      this.viewer.camera.flyTo({ destination: Cesium.Cartesian3.fromRadians(carto.longitude, carto.latitude, 7e6), duration: 1.5 });
      return;
    }
    this.viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(p, 1), {
      offset: new Cesium.HeadingPitchRange(0, -35 * DEG, 4e6),
      duration: 1.5,
    });
  }

  /** The next click on the globe or map reports its ground point instead of selecting (null: cancel). */
  pickGroundOnce(cb: ((latDeg: number, lonDeg: number) => void) | null) {
    this.groundPick = cb;
    this.viewer.scene.canvas.style.cursor = cb ? "crosshair" : "";
  }

  get pickingGround(): boolean {
    return !!this.groundPick;
  }

  private pickIndex(pos: Cesium.Cartesian2): number | null {
    const scene = this.viewer.scene;
    const isDot = (p: { collection?: unknown; id?: unknown } | undefined): p is { id: number } => !!p && p.collection === this.points && typeof p.id === "number";
    const picked = scene.pick(pos, 7, 7);
    if (isDot(picked)) return picked.id;
    if (!picked) return null;
    const own = this.overlay?.pick?.(picked) ?? null;
    if (own !== null) return own;
    // Something else in front (the translucent field of regard, a label): the first dot behind it.
    const behind = scene.drillPick(pos, PICK_BEHIND, 7, 7).find(isDot);
    return behind ? behind.id : null;
  }

  async setBackend(pref: BackendPreference) {
    const prop = this.prop;
    if (!prop) return;
    this.prop = null; // pause the loop
    while (this.pumping) await new Promise((r) => setTimeout(r, 5));
    try {
      await prop.setBackend(pref);
    } finally {
      this.prop = prop;
      this.propMs = 0;
    }
  }

  // -------------------------------------------------------------------------
  // Snapshot for the UI

  getSnapshot(): EngineSnapshot {
    const sensor = this.sensor;
    const simMs = this.simMs();
    let selected: SelectedDetails | null = null;
    const st = this.selectedTeme();
    if (st && sensor && this.selected !== null) {
      const i = this.selected;
      const fixed = this.selectedFixedPosition()!;
      const carto = Cesium.Cartographic.fromCartesian(fixed);
      const geo = sensor.geometry(this.displayMs, st[0], st[1], st[2], sensor.brightnessTerm(i));
      const radar = sensor.config.kind === "radar";
      selected = {
        index: i,
        altitudeKm: carto ? carto.height / 1000 : NaN,
        latDeg: carto ? carto.latitude / DEG : NaN,
        lonDeg: carto ? carto.longitude / DEG : NaN,
        speedKmS: Math.hypot(st[3], st[4], st[5]),
        rangeKm: geo.rangeKm,
        elevationDeg: geo.elevationDeg,
        sunlit: geo.sunlit,
        phaseDeg: geo.phaseDeg,
        magnitude: geo.magnitude,
        rcsM2: radar ? sensor.rcsOf(i) : NaN,
        minRcsM2: radar ? minDetectableRcs(sensor.config.radar, geo.rangeKm) : NaN,
        observed: !!sensor.observed[i],
        detectedNow: !!sensor.detectedNow[i],
        detections: sensor.detections[i],
        firstSeenMs: sensor.firstSeenMs[i],
        lastSeenMs: sensor.lastSeenMs[i],
        sigmaKm: sensor.positionSigmaKm(i, this.displayMs),
      };
    }
    const sunEl = this.ground ? sunElevationAt(this.ground, simMs) / DEG : NaN;
    const total = this.sampledMs + this.skippedMs;
    return {
      viewMode: this.viewMode,
      ready: this.ready,
      scenario: this.scenario,
      backend: this.backendLabel(),
      objects: this.n,
      shown: this.shownCount,
      fps: this.fps,
      propMs: this.propMs,
      simMs,
      multiplier: this.viewer.clock.multiplier,
      playing: this.viewer.clock.shouldAnimate,
      scanning: this.scan ? this.scan.next / Math.max(1, this.scan.times.length) : null,
      sensor: {
        active: this.sensorActive,
        running: this.sensorRunning,
        odEnabled: !!sensor?.odEnabled,
        observed: sensor?.observedCount ?? 0,
        detectedNow: sensor?.detectedList.length ?? 0,
        siteSunElevationDeg: sunEl,
        // "Can observe": a radar always can.
        siteDark: sensor ? sensor.config.kind === "radar" || sunEl <= sensor.config.maxSunElevationDeg : false,
        coverage: total > 0 ? this.sampledMs / total : 1,
        lagS: this.lagMs / 1000,
        epochs: this.epochs,
        startedMs: this.sensorStartedMs,
        medianSigmaKm: this.medianSigma(),
      },
      selected,
      reach: {
        supported: this.orbitLayer.supported,
        shown: this.orbitLayer.show && !!this.orbitLayer.state,
        building: this.orbitBuild ? this.orbitBuild.progress : null,
        drawn: this.orbitLayer.state?.drawn ?? 0,
      },
    };
  }

  private backendLabel(): string {
    const p = this.prop;
    if (!p) return "—";
    const cpu = p.cpuThreads ? `CPU ×${p.cpuThreads}` : "CPU";
    if (p.lastUsed !== "CPU") return p.lastUsed;
    return p.kind === "CPU" ? cpu : `${cpu} (> 69 d from epoch)`;
  }

  private medianCache = { t: 0, v: NaN };
  private medianSigma(): number {
    const s = this.sensor;
    if (!s?.odEnabled || !s.observedCount) return NaN;
    const now = performance.now();
    if (now - this.medianCache.t < 2000) return this.medianCache.v;
    const vals: number[] = [];
    for (let i = 0; i < this.n; i++) if (s.observed[i]) vals.push(s.positionSigmaKm(i, this.displayMs));
    vals.sort((a, b) => a - b);
    this.medianCache = { t: now, v: vals.length ? vals[vals.length >> 1] : NaN };
    return this.medianCache.v;
  }

  /** Objects observed so far, most recent first (for lists). */
  observedIndices(): number[] {
    const s = this.sensor;
    if (!s) return [];
    const ids: number[] = [];
    for (let i = 0; i < this.n; i++) if (s.observed[i]) ids.push(i);
    return ids;
  }

  destroy() {
    this.destroyed = true;
    this.cancelScan();
    this.orbitBuild?.dispose();
    this.orbitBuild = null;
    this.overlay?.destroy();
    this.overlay = null;
    this.frameWaiters.forEach((w) => w());
    this.postRenderWaiters.forEach((w) => w());
    this.captureCallbacks.forEach((c) => c.resolve());
    this.handler.destroy();
    this.viewer.scene.preRender.removeEventListener(this.onPreRender);
    this.viewer.scene.postRender.removeEventListener(this.onPostRender);
    this.prop?.dispose();
    this.viewer.destroy();
  }
}
