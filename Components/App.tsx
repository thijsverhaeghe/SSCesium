"use client";

import React from "react";
import "cesium/Build/Cesium/Widgets/widgets.css";
import { apiMessage, readApiJson } from "@/lib/apiJson";
import { DEG, gmst, sunElevationAt } from "@/lib/astro";
import { Catalog, REGIMES, countCountries, subsetCatalog } from "@/lib/catalog";
import { baseColor, unpack } from "@/lib/colors";
import {
  DisplaySettings,
  EngineSnapshot,
  MAX_OBSERVED_TRACKS,
  OrbitMode,
  REACH_IN_HEX,
  REACH_OUT_HEX,
  SceneEngine,
  SensorDisplaySettings,
  ViewMode,
} from "@/lib/engine";
import { ConjunctionEvent, ConjunctionObject, RISK_COLORS, ReentryEvent, RiskTone, riskLabel, riskTone } from "@/lib/eusst";
import { EMPTY_FILTERS, Filters, applyFilters } from "@/lib/filters";
import { fmtDate, fmtDuration, fmtInt, fmtUtc } from "@/lib/format";
import { CountryUnit, findUnit, loadCountries } from "@/lib/geo/countries";
import { loadCatalog } from "@/lib/loadCatalog";
import { BackendPreference, Propagator } from "@/lib/propagator";
import { LegendEntry, LiveRecorder, OverlaySpec, downloadBlob, fileStamp, screenshot } from "@/lib/recorder";
import { rampCss, rampStops } from "@/lib/reentry/corridor";
import {
  CountryOverlay,
  CountryPass,
  CountrySettings,
  DEFAULT_COUNTRY_SETTINGS,
  INSIDE_HEX,
} from "@/lib/scenarios/countryOverlay";
import {
  AOI_HEX,
  DEFAULT_REENTRY_SETTINGS,
  MatchedEvent,
  ReentryOverlay,
  ReentrySettings,
} from "@/lib/scenarios/reentryOverlay";
import {
  ConjunctionOverlay,
  ConjunctionSettings,
  ConjunctionSetup,
  DEFAULT_CONJUNCTION_SETTINGS,
  PRIMARY_HEX,
  RicView,
  secondaryHex,
} from "@/lib/scenarios/conjunctionOverlay";
import { DEFAULT_GEO_SETTINGS, DRIFT_HEX, GeoOverlay, GeoSettings, INTEREST_HEX, Waterfall } from "@/lib/scenarios/geoOverlay";
import { OverlayAnchor, OverlayRing, SITE_HEX, SatranOthers, SatranOverlay, StripMode } from "@/lib/scenarios/satranOverlay";
import { AreaShape, areaRings, areaShape } from "@/lib/satranArea";
import {
  DEFAULT_SATRAN_FILTER,
  DEFAULT_SATRAN_MODEL,
  KIND_HEX,
  KIND_LABEL,
  KIND_SHORT,
  MarginWindow,
  OVERRIDES_KEY,
  PassWindow,
  SATRAN_KINDS,
  SatOverride,
  SATRAN_SETTINGS_KEY,
  SITES_KEY,
  SatranFilter,
  SatranKind,
  SatranModel,
  SatranPayloadList,
  SatranResult,
  SatranSite,
  accessRing,
  buildCandidates,
  effectiveCandidates,
  inputKey,
  ownPassBefore,
  parseOverrides,
  parseSites,
  passWindows,
  sanitizeFilter,
  sanitizeModel,
  referenceAltitudeKm,
  scanStepS,
  selectSats,
  sensorRing,
  siteSummary,
  trackSummary,
  union,
  withMargin,
} from "@/lib/satran";
import { runSatranScan } from "@/lib/satranScan";
import {
  ANCHOR_MAX_KM,
  BREAKUP_HEX,
  DEFAULT_FRAG_SETTINGS,
  FRAGMENT_HEX,
  FragAnchor,
  FragSettings,
  FragmentationOverlay,
  INTACT_HEX,
  LONGER_HEX,
  OTHER_HEX,
  PARENT_HEX,
  SAME_HEX,
  SHORTER_HEX,
  anchorFragments,
  fmtShiftMin,
  periodRampCss,
} from "@/lib/scenarios/fragmentationOverlay";
import { SCENARIOS, ScenarioId } from "@/lib/scenarios/types";
import type { SantaOverlay } from "@/lib/scenarios/santaOverlay";
import type { SantaApproach, SantaRoute } from "@/lib/santa";
import { SANTA_AHEAD_HEX, SANTA_GIFT_HEX, SANTA_PAST_HEX } from "@/lib/santaSeason";
import {
  FragHistory,
  FragSnapshotId,
  FragStoreIndex,
  ROLE_FRAGMENT,
  ROLE_OTHER,
  ROLE_PARENT,
  availableSnapshots,
  buildEventSet,
  epochSpan,
  fragEventName,
  rolesFor,
  snapshotLabel,
} from "@/lib/fragmentation";
import { DEFAULT_SENSOR, SENSORS, SensorConfig, SensorId } from "@/lib/sensor";
import { DEFAULT_REACH_VIEW, ReachScan, ReachView, reachConfig, startReachScan } from "@/lib/sensorReach";
import { Legend, legendEntries } from "./Legend";
import { MapTools } from "./MapTools";
import { ObjectCard } from "./ObjectCard";
import { ProfilePanel } from "./ProfilePanel";
import { RicPlot, fmtKm, overallClosest } from "./RicPlot";
import { WaterfallPlot, fmtLon } from "./WaterfallPlot";
import { GabbardPlot, GabbardView } from "./GabbardPlot";
import { DataSource, DataSources } from "./DataSources";
import { RecordDialog } from "./RecordDialog";
import { CaptureGuide } from "./CaptureGuide";
import { ScenarioBar } from "./ScenarioBar";
import { ReachBar } from "./ReachBar";
import { SPEEDS, TimeBar, TimeTrack } from "./TimeBar";
import { ConjListMode, ConjunctionPanel, MatchedConjunction, keepConjunction } from "./panels/ConjunctionPanel";
import { CountryPanel } from "./panels/CountryPanel";
import { DEFAULT_GEO_WINDOW, GeoPanel, GeoWindowSpec } from "./panels/GeoPanel";
import { DataPanel } from "./panels/DataPanel";
import { FragSetInfo, FragmentationPanel, ReplaySpan } from "./panels/FragmentationPanel";
import { FragCloudPlot, FragPlotKind } from "./FragCloudPlot";
import { DisplayPanel } from "./panels/DisplayPanel";
import { ObjectsPanel } from "./panels/ObjectsPanel";
import { DEFAULT_REENTRY_FILTERS, EusstState, ReentryFilters, ReentryPanel, eusstAgeTone, keepEvent } from "./panels/ReentryPanel";
import { SensorPanel } from "./panels/SensorPanel";
import { SatranDataState, SatranFreshH, SatranMode, SatranPanel, SatranSpanH } from "./panels/SatranPanel";
import dynamic from "next/dynamic";
import type { SantaPanelProps } from "./panels/SantaPanel";

// The Santa tab (seasonal) is loaded only when it is opened.
const SantaPanel = dynamic<SantaPanelProps>(() => import("./panels/SantaPanel"), { ssr: false });

type Tab = "scenario" | "objects" | "display" | "data";
const STALE_MS = 14 * 86400000;
const HOUR = 3600e3;
const MAX_TRACK_ROWS = 150;

const BASE_TABS: { id: Tab; label: string }[] = [
  { id: "objects", label: "Objects" },
  { id: "display", label: "Display" },
  { id: "data", label: "Data" },
];

const EMPTY_EUSST: EusstState = {
  loading: false,
  error: null,
  dataset: null,
  storage: null,
  clientConfigured: false,
  storageConfigured: true,
  updateTokenRequired: true, // shown until the server says otherwise
  minUpdateMinutes: 30,
  nextUpdateMs: null,
  scheduledRefresh: false,
};

const CATALOG_OLD_MS = 3 * 86400e3; // warn when the element sets are older than this
// Rows of the reach counts in a fragmentation event, by role (ROLE_OTHER, ROLE_PARENT, ROLE_FRAGMENT).
const ROLE_GROUPS = ["Parent", "Fragments", "Other pieces"];
const ROLE_GROUP_OF = [2, 0, 1];

/** A fragmentation event's own objects, loaded for one snapshot (see lib/fragmentation.ts). */
interface FragSetState {
  key: string;
  eventId: string;
  catalog: Catalog;
  propagator: Propagator;
  roles: Uint8Array;
  parents: number[];
  info: FragSetInfo;
  epochMs: number;
  clockMs: number;
  /** At the event: the fragments' shifts to the breakup point (see anchorFragments). */
  anchor: FragAnchor | null;
}
const VIEW_KEY = "ssc-view-mode";
/** "My objects" (Objects tab): NORAD ids, remembered in this browser. */
const MY_OBJECTS_KEY = "ssc-my-objects";
/** Sensor scenario: "only observed objects", the orbit style and how many, remembered in this browser. */
const SENSOR_VIEW_KEY = "ssc-sensor-view";

/** Sensor reach choices (criterion, window, only reachable, opacity), remembered in this browser. */
const REACH_VIEW_KEY = "ssc-sensor-reach-2";

function storedReachView(): ReachView {
  const out = { ...DEFAULT_REACH_VIEW };
  try {
    const v = JSON.parse(localStorage.getItem(REACH_VIEW_KEY) ?? "{}") as Partial<ReachView>;
    if (v.criterion === "for" || v.criterion === "model" || v.criterion === "observed") out.criterion = v.criterion;
    if (v.hours === 24 || v.hours === 168) out.hours = v.hours;
    if (typeof v.onlyReachable === "boolean") out.onlyReachable = v.onlyReachable;
    if (typeof v.opacity === "number" && v.opacity > 0) out.opacity = Math.min(1, Math.max(0.01, v.opacity));
  } catch {
    /* defaults */
  }
  return out;
}

function storedSensorView(): Pick<SensorDisplaySettings, "observedOnly" | "trackStyle" | "maxTracks"> {
  const out: Pick<SensorDisplaySettings, "observedOnly" | "trackStyle" | "maxTracks"> = { observedOnly: false, trackStyle: "orbit", maxTracks: 300 };
  try {
    const v = JSON.parse(localStorage.getItem(SENSOR_VIEW_KEY) ?? "{}") as Partial<SensorDisplaySettings>;
    out.observedOnly = v.observedOnly === true;
    out.trackStyle = v.trackStyle === "trail" ? "trail" : "orbit";
    if (typeof v.maxTracks === "number" && v.maxTracks >= 1) out.maxTracks = Math.min(MAX_OBSERVED_TRACKS, Math.round(v.maxTracks));
  } catch {
    /* defaults */
  }
  return out;
}

/** A coverage ring's ground radius (km), e.g. "within 495 km" or "120–950 km". */
const ringText = (innerRad: number, outerRad: number) => {
  const km = (rad: number) => Math.round((rad * 6371.0088) / 5) * 5;
  return innerRad > 1e-4 ? `${km(innerRad)}–${km(outerRad)} km` : `within ${km(outerRad)} km`;
};

export default function App() {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const engineRef = React.useRef<SceneEngine | null>(null);
  const [status, setStatus] = React.useState<{ phase: "loading" | "ready" | "error"; text: string }>({
    phase: "loading",
    text: "Downloading the catalogue…",
  });
  // The main catalogue (Space-Track GP). In an event of the Fragmentations tab the engine
  // shows that event's own objects instead: `catalog` below is whichever is on show.
  const [mainCatalog, setMainCatalog] = React.useState<Catalog | null>(null);
  const mainPropRef = React.useRef<Propagator | null>(null);
  const [snap, setSnap] = React.useState<EngineSnapshot | null>(null);
  const [scenario, setScenario] = React.useState<ScenarioId>("catalogue");
  const [tab, setTab] = React.useState<Tab>("objects");
  const [panelOpen, setPanelOpen] = React.useState(true);
  const [selected, setSelected] = React.useState<number | null>(null);
  const [follow, setFollow] = React.useState(false);
  const [hover, setHover] = React.useState<{ i: number; x: number; y: number } | null>(null);
  const [banner, setBanner] = React.useState<string | null>(null);
  const [filters, setFilters] = React.useState<Filters>(EMPTY_FILTERS);
  const [myNorads, setMyNorads] = React.useState<number[]>(() => {
    try {
      const v: unknown = JSON.parse(localStorage.getItem(MY_OBJECTS_KEY) ?? "[]");
      return Array.isArray(v) ? v.filter((x): x is number => Number.isInteger(x)) : [];
    } catch {
      return [];
    }
  });
  React.useEffect(() => {
    try {
      localStorage.setItem(MY_OBJECTS_KEY, JSON.stringify(myNorads));
    } catch {
      /* private mode: not remembered */
    }
  }, [myNorads]);
  const mySet = React.useMemo(() => new Set(myNorads), [myNorads]);
  const [myLabels, setMyLabels] = React.useState(true);
  const [display, setDisplay] = React.useState<DisplaySettings>({
    dotSize: 2,
    colorMode: "uniform",
    topCountries: [],
    orbitMode: "selected",
    lighting: true,
    sky: "realistic",
    baseMap: "ion", // Satellite; the engine falls back to Natural Earth without an ion token
    mapBrightness: 1,
  });
  // The sensors of the Sensor tab, each with its own settings; Utsteinen (optical) is the default.
  const [sensorId, setSensorId] = React.useState<SensorId>("utsteinen");
  const [sensorCfgs, setSensorCfgs] = React.useState<Record<SensorId, SensorConfig>>(
    () => Object.fromEntries(SENSORS.map((x) => [x.id, x.config])) as Record<SensorId, SensorConfig>
  );
  const sensorCfg = sensorCfgs[sensorId];
  const setSensorCfg = React.useCallback((c: SensorConfig) => setSensorCfgs((prev) => ({ ...prev, [sensorId]: c })), [sensorId]);
  const [sensorView, setSensorView] = React.useState<SensorDisplaySettings>(() => ({
    showFor: true,
    forRangeKm: 6000,
    showRings: true,
    ellipsoidMode: "selected",
    ellipsoidScale: 50,
    ellipsoidSigma: 3,
    ...storedSensorView(),
  }));
  React.useEffect(() => {
    try {
      const { observedOnly, trackStyle, maxTracks } = sensorView;
      localStorage.setItem(SENSOR_VIEW_KEY, JSON.stringify({ observedOnly, trackStyle, maxTracks }));
    } catch {
      /* private mode: not remembered */
    }
  }, [sensorView]);
  // Sensor reach: a screen of its own, with the clock stopped at reachStartMs, showing the
  // orbits of the objects the sensor can detect in the window that starts then.
  const [reachOn, setReachOn] = React.useState(false);
  const [reachStartMs, setReachStartMs] = React.useState(0);
  const reachReturn = React.useRef<{ playing: boolean; ms: number } | null>(null); // the clock when the screen opened
  const [reachView, setReachView] = React.useState<ReachView>(storedReachView);
  React.useEffect(() => {
    try {
      localStorage.setItem(REACH_VIEW_KEY, JSON.stringify(reachView));
    } catch {
      /* private mode: not remembered */
    }
  }, [reachView]);
  const [reachScan, setReachScan] = React.useState<{ key: string; scan: ReachScan; done: boolean } | null>(null);
  const reachJob = React.useRef<{ cancel: () => void } | null>(null);
  const [odEnabled, setOdEnabled] = React.useState(true);
  const [backendPref, setBackendPref] = React.useState<BackendPreference>("gpu");
  const [nextDark, setNextDark] = React.useState<number | null | undefined>(undefined);

  // Time bar, capture
  const [range, setRange] = React.useState<[number, number] | null>(null);
  const [inOut, setInOut] = React.useState<[number | null, number | null]>([null, null]);
  const [loop, setLoop] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [movieOpen, setMovieOpen] = React.useState(false);
  const [live, setLive] = React.useState<{ rec: LiveRecorder; since: number } | null>(null);
  const [toast, setToast] = React.useState<{ ok: boolean; text: string } | null>(null);

  // Country scenario
  const [units, setUnits] = React.useState<CountryUnit[] | null>(null);
  const [unitsError, setUnitsError] = React.useState<string | null>(null);
  const [countryId, setCountryId] = React.useState("BE");
  const [countrySettings, setCountrySettings] = React.useState<CountrySettings>(DEFAULT_COUNTRY_SETTINGS);
  const [countryLocked, setCountryLocked] = React.useState(true);
  const [showProfile, setShowProfile] = React.useState(true);
  const [countryOv, setCountryOv] = React.useState<CountryOverlay | null>(null);
  const [scanResult, setScanResult] = React.useState<{ passes: CountryPass[]; range: [number, number] } | null>(null);
  const scanJob = React.useRef<{ cancel: () => void } | null>(null);

  // Orbit tracks: one choice per scenario.
  const [orbitModes, setOrbitModes] = React.useState<Record<ScenarioId, OrbitMode>>({
    catalogue: "selected",
    sensor: "selected",
    country: "selected",
    reentry: "selected",
    conjunction: "scenario",
    geo: "selected",
    fragmentation: "scenario",
    satran: "scenario",
    santa: "none",
  });
  const orbitMode = orbitModes[scenario];
  const setOrbitMode = React.useCallback((m: OrbitMode) => setOrbitModes((prev) => ({ ...prev, [scenario]: m })), [scenario]);

  // 3D globe or 2D map, remembered in this browser.
  const [viewMode, setViewMode] = React.useState<ViewMode>(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === "2d" ? "2d" : "3d";
    } catch {
      return "3d";
    }
  });
  const flat = viewMode === "2d";
  React.useEffect(() => {
    try {
      localStorage.setItem(VIEW_KEY, viewMode);
    } catch {
      /* private mode: not remembered */
    }
  }, [viewMode]);
  /** Frames the current scenario for the current view (set below, once its inputs exist). */
  const frameScenario = React.useRef<() => void>(() => undefined);

  // Re-entry scenario
  const [eusst, setEusst] = React.useState<EusstState>(EMPTY_EUSST);
  const [reFilters, setReFilters] = React.useState<ReentryFilters>(DEFAULT_REENTRY_FILTERS);
  const [reSettings, setReSettings] = React.useState<ReentrySettings>(DEFAULT_REENTRY_SETTINGS);
  const [selectedEvent, setSelectedEvent] = React.useState<string | null>(null);
  const [reentryOv, setReentryOv] = React.useState<ReentryOverlay | null>(null);
  const [, setCorridorTick] = React.useState(0);
  const autoSelected = React.useRef(false);

  // Conjunction scenario
  const [conjSetup, setConjSetup] = React.useState<ConjunctionSetup>({ primary: null, secondaries: [], window: [0, 0] });
  const [conjSettings, setConjSettings] = React.useState<ConjunctionSettings>(DEFAULT_CONJUNCTION_SETTINGS);
  const [conjOv, setConjOv] = React.useState<ConjunctionOverlay | null>(null);
  const [conjRev, setConjRev] = React.useState(0);
  const [showRic, setShowRic] = React.useState(true);
  const [camLocked, setCamLocked] = React.useState(false);
  const [conjList, setConjList] = React.useState<ConjListMode>("upcoming");
  const [activeConj, setActiveConj] = React.useState<string | null>(null);
  const [sourceEvent, setSourceEvent] = React.useState<ConjunctionEvent | null>(null);
  const focusAfterAnalysis = React.useRef(false);

  // GEO scenario
  const [geoOv, setGeoOv] = React.useState<GeoOverlay | null>(null);
  const [geoSettings, setGeoSettings] = React.useState<GeoSettings>(DEFAULT_GEO_SETTINGS);
  const [geoInterest, setGeoInterest] = React.useState<number[]>([]);
  const [geoSpec, setGeoSpec] = React.useState<GeoWindowSpec>(DEFAULT_GEO_WINDOW);
  const [geoWf, setGeoWf] = React.useState<Waterfall | null>(null);
  const [geoFor, setGeoFor] = React.useState<[number, number] | null>(null);
  const [geoProgress, setGeoProgress] = React.useState<number | null>(null);
  const [geoError, setGeoError] = React.useState<string | null>(null);
  const [geoLon, setGeoLon] = React.useState<[number, number]>([-180, 180]);
  const [showWaterfall, setShowWaterfall] = React.useState(true);
  const savedRegimes = React.useRef<Filters["regimes"] | null>(null);

  // SATRAN scenario (the sites stay in this browser: local storage only)
  const [satranData, setSatranData] = React.useState<SatranDataState>({ list: null, loading: false, error: null, tokenRequired: false, storage: true, nextUpdateMs: null });
  const [satranSites, setSatranSitesState] = React.useState<SatranSite[]>([]);
  const [satranFilter, setSatranFilter] = React.useState<SatranFilter>(DEFAULT_SATRAN_FILTER);
  const [satranModel, setSatranModel] = React.useState<SatranModel>(DEFAULT_SATRAN_MODEL);
  const [satranSpanH, setSatranSpanH] = React.useState<SatranSpanH>(24);
  const [satranOthers, setSatranOthers] = React.useState<SatranOthers>("dim");
  /** Warnings (their satellites over our sites) or our sensors on their satellites. */
  const [satranMode, setSatranMode] = React.useState<SatranMode>("warn");
  const [satranShown, setSatranShown] = React.useState<SensorId[]>(() => SENSORS.map((x) => x.id));
  const [satranLines, setSatranLines] = React.useState(true);
  const [satranFreshH, setSatranFreshH] = React.useState<SatranFreshH>(12);
  const [satranRings, setSatranRings] = React.useState(true);
  const [satranStrips, setSatranStrips] = React.useState<StripMode>("now");
  /** The user's own settings per satellite (this browser only). */
  const [satranOverrides, setSatranOverridesState] = React.useState<SatOverride[]>([]);
  const [satranRun, setSatranRun] = React.useState<{ result: SatranResult; key: string } | null>(null);
  const [satranProgress, setSatranProgress] = React.useState<number | null>(null);
  const [satranError, setSatranError] = React.useState<string | null>(null);
  const [satranOv, setSatranOv] = React.useState<SatranOverlay | null>(null);
  const [groundPicking, setGroundPicking] = React.useState(false);
  const satranJob = React.useRef<{ cancel: () => void } | null>(null);

  // Fragmentations scenario
  const [fragStore, setFragStore] = React.useState<FragStoreIndex | null>(null);
  const [fragEventId, setFragEventId] = React.useState<string | null>(null);
  const [fragHistory, setFragHistory] = React.useState<{ eventId: string | null; loading: boolean; error: string | null; file: FragHistory | null }>({
    eventId: null,
    loading: false,
    error: null,
    file: null,
  });
  const [fragSnapshot, setFragSnapshot] = React.useState<FragSnapshotId>("event");
  const [fragSet, setFragSet] = React.useState<FragSetState | null>(null);
  const fragSetRef = React.useRef<FragSetState | null>(null);
  fragSetRef.current = fragSet;
  const [fragBuilding, setFragBuilding] = React.useState(false);
  const [fragError, setFragError] = React.useState<string | null>(null);
  const [fragSettings, setFragSettings] = React.useState<FragSettings>(DEFAULT_FRAG_SETTINGS);
  const [fragOvState, setFragOvState] = React.useState<{ ov: FragmentationOverlay; cat: Catalog } | null>(null);
  const [showGabbard, setShowGabbard] = React.useState(true);
  // The fragmentation plot: the cloud around the parent, or the Gabbard diagram.
  const [fragPlot, setFragPlot] = React.useState<FragPlotKind>("cloud");
  const [gabbardView, setGabbardView] = React.useState<GabbardView>({ x: "period", elements: "osculating" });
  /** Event propagators replaced by another: disposed once the engine no longer uses them. */
  const retiredProps = React.useRef<Propagator[]>([]);
  const eventActive = scenario === "fragmentation" && !!fragSet && fragSet.eventId === fragEventId && !!mainCatalog;
  const catalog = eventActive ? fragSet!.catalog : mainCatalog;
  // The overlay of the data set on show (one render late after a swap).
  const fragOv = fragOvState && fragOvState.cat === catalog ? fragOvState.ov : null;

  // ---- Boot: viewer, catalogue, propagator --------------------------------
  React.useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let cancelled = false;
    const engine = new SceneEngine(container, {
      tilesUrl: process.env.NEXT_PUBLIC_TILES_URL || undefined,
      ionToken: process.env.NEXT_PUBLIC_CESIUM_TOKEN || undefined,
      onSelect: (i) => setSelected(i),
      onHover: (i, x, y) => setHover(i === null ? null : { i, x, y }),
    });
    engineRef.current = engine;
    if (process.env.NODE_ENV !== "production") (window as unknown as { __engine: SceneEngine }).__engine = engine;

    (async () => {
      const raw = await loadCatalog();
      if (cancelled) return;
      setStatus({ phase: "loading", text: `Preparing SGP4 for ${fmtInt(raw.objects.length)} objects…` });
      const { propagator, kept } = await Propagator.create(raw.objects, "gpu");
      if (cancelled) {
        propagator.dispose();
        return;
      }
      const cat = subsetCatalog(raw, (o) => kept[o.index] === 1);
      const stale = Math.abs(Date.now() - cat.medianEpochMs) > STALE_MS;
      const startMs = stale ? cat.medianEpochMs : Date.now();
      engine.setData(cat, propagator, DEFAULT_SENSOR, startMs); // the selected sensor follows (effect below)
      if (stale) {
        setBanner(
          `The catalogue's element sets are from ${fmtDate(cat.medianEpochMs)} (${fmtDuration(
            Date.now() - cat.medianEpochMs
          )} old), so the clock starts at the catalogue epoch. Update the catalogue in the Data tab for live positions.`
        );
      }
      setRange([startMs - 3 * HOUR, startMs + 3 * HOUR]);
      mainPropRef.current = propagator;
      setMainCatalog(cat);
      setStatus({ phase: "ready", text: "" });
    })().catch((e) => {
      console.error(e);
      if (!cancelled) setStatus({ phase: "error", text: e instanceof Error ? e.message : String(e) });
    });

    const timer = window.setInterval(() => setSnap(engine.getSnapshot()), 250);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      // The engine disposes the propagator it holds; the others are disposed here.
      const held = engine.propagator;
      for (const p of [mainPropRef.current, fragSetRef.current?.propagator, ...retiredProps.current]) if (p && p !== held) p.dispose();
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  const engine = engineRef.current;
  const simNow = React.useCallback(() => engineRef.current?.simMs() ?? Date.now(), []);

  // ---- Data set: the main catalogue, or a fragmentation event's own objects ----
  // Swapped in the engine (its sensor simulation is kept per set). Entering an event stops the
  // clock and puts it at the event; leaving it puts the clock and the time bar back as they were.
  const engineData = React.useRef<Catalog | null>(null);
  const fragReturn = React.useRef<{ ms: number; playing: boolean; range: [number, number] | null; inOut: [number | null, number | null]; loop: boolean } | null>(null);
  const swapState = React.useRef({ selected, range, inOut, loop, sensorCfg, scenario });
  swapState.current = { selected, range, inOut, loop, sensorCfg, scenario };
  /** Set when an event's objects come on show: the camera goes to the breakup point. */
  const fragEntered = React.useRef(false);
  React.useEffect(() => {
    if (!engine || !catalog || engineData.current === catalog) return;
    const prev = engineData.current;
    engineData.current = catalog;
    if (!prev) return; // the boot installed the main catalogue
    const toMain = catalog === mainCatalog;
    const set = fragSetRef.current;
    const prop = toMain ? mainPropRef.current : set?.propagator;
    if (!prop || (!toMain && !set)) return;
    const st = swapState.current;
    // Back to the list of events: no selection (clicking a parent there opens its event).
    const selNorad = st.selected !== null && !(toMain && st.scenario === "fragmentation") ? prev.objects[st.selected]?.norad : undefined;
    let back: typeof fragReturn.current = null;
    if (!toMain) {
      if (prev === mainCatalog) {
        fragReturn.current = { ms: engine.simMs(), playing: engine.viewer.clock.shouldAnimate, range: st.range, inOut: st.inOut, loop: st.loop };
      }
      engine.setPlaying(false);
    } else {
      back = fragReturn.current;
      fragReturn.current = null;
    }
    engine.setData(catalog, prop, st.sensorCfg, toMain ? (back?.ms ?? engine.simMs()) : set!.clockMs);
    const mapped = selNorad !== undefined ? (catalog.objects.find((o) => o.norad === selNorad)?.index ?? null) : null;
    const sel = mapped ?? (!toMain ? (set!.parents[0] ?? null) : null);
    engine.select(sel);
    setSelected(sel);
    setHover(null);
    setFollow(false);
    if (!toMain) {
      fragEntered.current = true;
      const c = set!.clockMs;
      const E = set!.epochMs;
      setRange(set!.info.snapshot === "event" ? [E - 2 * HOUR, E + 24 * HOUR] : [c - 6 * HOUR, c + 6 * HOUR]);
      setInOut([null, null]);
      setLoop(false);
    } else if (back) {
      if (back.range) setRange(back.range);
      setInOut(back.inOut);
      setLoop(back.loop);
      if (back.playing) engine.setPlaying(true);
    }
  }, [engine, catalog, mainCatalog]);
  // Event propagators that were replaced: disposed once the engine has let go of them.
  // (After a pause: the engine's loop may still be finishing a step with the old one.)
  React.useEffect(() => {
    const held = engine?.propagator;
    retiredProps.current = retiredProps.current.filter((p) => {
      if (p === held) return true;
      window.setTimeout(() => {
        if (engineRef.current?.propagator !== p) p.dispose();
      }, 3000);
      return false;
    });
  }, [engine, catalog, fragSet]);
  const objects = React.useMemo(() => catalog?.objects ?? [], [catalog]);
  const countries = React.useMemo(() => (catalog ? countCountries(catalog.objects) : []), [catalog]);
  const topCountries = React.useMemo(() => countries.slice(0, 10).map((c) => c.code), [countries]);

  const flash = React.useCallback((text: string, ok = true) => {
    setToast({ ok, text });
    window.setTimeout(() => setToast((t) => (t?.text === text ? null : t)), 4500);
  }, []);

  // ---- Push settings to the engine ------------------------------------------
  React.useEffect(() => engine?.setDisplay({ ...display, topCountries, orbitMode }), [engine, display, topCountries, orbitMode]);
  React.useEffect(() => engine?.setSensorDisplay(sensorView), [engine, sensorView]);
  React.useEffect(() => engine?.setSensorConfig(sensorCfg), [engine, sensorCfg, catalog]);
  /** Another sensor: its own site, so the coverage simulation starts over. */
  const selectSensor = React.useCallback(
    (id: SensorId) => {
      if (id === sensorId) return;
      engine?.resetSensor();
      setSensorId(id);
    },
    [engine, sensorId]
  );
  const sensorKindLabel = sensorCfg.kind === "radar" ? "Radar" : "Optical sensor";
  const sensorPlace = `${sensorCfg.site.name}, ${sensorCfg.site.place}`;
  React.useEffect(() => engine?.setOdEnabled(odEnabled), [engine, odEnabled, catalog]);
  React.useEffect(() => {
    engine?.select(selected);
    if (selected === null) setFollow(false);
  }, [engine, selected]);
  React.useEffect(() => engine?.setFollow(follow), [engine, follow]);

  const observedCount = snap?.sensor.observed ?? 0;
  const filterResult = React.useMemo(
    () => (catalog ? applyFilters(catalog.objects, filters, engine?.sensor?.observed, mySet) : null),
    // observedCount: re-run the "observed only" filter as new objects are seen
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [catalog, filters, engine, filters.observedOnly ? observedCount : 0, filters.mineOnly ? mySet : null]
  );
  React.useEffect(() => {
    if (engine && filterResult) engine.setFilter(filterResult.mask, filterResult.indices);
  }, [engine, filterResult]);

  // ---- Sensor reach ------------------------------------------------------------
  // The scan behind "could see" / "could detect": rerun when its inputs change (after a
  // pause, so that dragging a slider does not start a scan per step), kept otherwise.
  const reachKey = React.useMemo(
    () =>
      reachOn && reachView.criterion !== "observed"
        ? JSON.stringify([reachView.criterion, reachView.hours, reachStartMs, reachConfig(sensorCfg, reachView.criterion)])
        : null,
    [reachOn, reachView.criterion, reachView.hours, reachStartMs, sensorCfg]
  );
  const startReach = React.useCallback(() => {
    const crit = reachView.criterion;
    if (!engine || !catalog || !reachKey || crit === "observed") return;
    reachJob.current?.cancel();
    const job = startReachScan(engine, catalog.objects, sensorCfg, crit, reachStartMs, reachView.hours);
    reachJob.current = job;
    setReachScan({ key: reachKey, scan: job.scan, done: false });
    job.promise
      .then(() => {
        if (reachJob.current !== job) return;
        reachJob.current = null;
        setReachScan((e) => (e && e.scan === job.scan ? { ...e, done: true } : e));
      })
      .catch(() => {
        // Cancelled (another scan, or another scenario): scanned again when needed.
        if (reachJob.current === job) reachJob.current = null;
        setReachScan((e) => (e && e.scan === job.scan ? null : e));
      });
  }, [engine, catalog, reachKey, reachView.criterion, reachView.hours, reachStartMs, sensorCfg]);
  React.useEffect(() => {
    if (!reachKey || !(scenario === "sensor" || (scenario === "fragmentation" && eventActive)) || !engine || !catalog) return;
    if (reachScan && reachScan.key === reachKey) return;
    const id = window.setTimeout(startReach, 400);
    return () => window.clearTimeout(id);
  }, [reachKey, scenario, eventActive, engine, catalog, reachScan, startReach]);
  // Turned off: stop a scan in progress (a finished one is kept).
  React.useEffect(() => {
    if (reachOn) return;
    if (reachJob.current) {
      reachJob.current.cancel();
      reachJob.current = null;
    }
    setReachScan((e) => (e && !e.done ? null : e));
  }, [reachOn]);
  // A new catalogue: the flags of the old one do not apply.
  React.useEffect(() => {
    reachJob.current?.cancel();
    reachJob.current = null;
    setReachScan(null);
  }, [catalog]);
  // Opening stops the clock (the screen shows one moment); closing puts it back as it was
  // (time, and running or not), so that the sensor view carries on where it left off.
  const openReach = React.useCallback(() => {
    if (!engine) return;
    const ms = engine.simMs();
    reachReturn.current = { playing: engine.viewer.clock.shouldAnimate, ms };
    engine.setPlaying(false);
    setReachStartMs(Math.round(ms));
    if (scenario === "fragmentation") setReachView((v) => (v.criterion === "observed" ? { ...v, criterion: "model" } : v));
    setReachOn(true);
  }, [engine, scenario]);
  const closeReach = React.useCallback(() => {
    setReachOn(false);
    const back = reachReturn.current;
    reachReturn.current = null;
    if (!engine || !back) return;
    if (engine.simMs() !== back.ms) engine.setTime(back.ms);
    if (back.playing) engine.setPlaying(true);
  }, [engine]);
  const reachJumpDark = React.useCallback(() => {
    if (!engine || typeof nextDark !== "number") return;
    engine.setTime(nextDark);
    setReachStartMs(nextDark);
  }, [engine, nextDark]);
  // "Detected": the simulation's flags, which do not change while the clock is stopped.
  const reachFlags = reachView.criterion === "observed" ? (engine?.sensor?.observed ?? null) : (reachScan?.scan.flags ?? null);
  const reachLive = reachView.criterion !== "observed" && !!reachScan && !reachScan.done;
  // A fragmentation event's "All orbits" uses the same batched orbits, in the dots' colours.
  const fragAllOrbits = scenario === "fragmentation" && eventActive && fragSettings.allOrbits && !reachOn;
  React.useEffect(() => {
    if (fragAllOrbits) engine?.setReach({ enabled: true, flags: null, live: false, onlyReachable: false, opacity: fragSettings.orbitOpacity, colorBy: "dots" });
    else engine?.setReach({ enabled: reachOn, flags: reachFlags, live: reachLive, onlyReachable: reachView.onlyReachable, opacity: reachView.opacity, colorBy: "reach" });
  }, [engine, reachOn, reachFlags, reachLive, reachView.onlyReachable, reachView.opacity, fragAllOrbits, fragSettings.orbitOpacity]);
  // Counts for the panel: refreshed with the snapshot while the flags fill in.
  const reachTick = reachOn && reachLive ? Math.floor((snap?.simMs ?? 0) / 1000) + (snap?.sensor.observed ?? 0) + (snap?.scanning ?? 0) : 0;
  const reachStats = React.useMemo(() => {
    if (!reachOn || !catalog || !filterResult) return null;
    const flags = reachFlags && reachFlags.length === catalog.objects.length ? reachFlags : null;
    // In a fragmentation event: per role (parent, fragments, other pieces) instead of per regime.
    const roles = eventActive && fragSet && fragSet.roles.length === catalog.objects.length ? fragSet.roles : null;
    const groups = roles ? ROLE_GROUPS : (REGIMES as readonly string[]);
    const rows = groups.map((label) => ({ label, inReach: 0, total: 0 }));
    const row = new Map(rows.map((r) => [r.label, r]));
    let inReach = 0;
    for (const i of filterResult.indices) {
      const r = row.get(roles ? ROLE_GROUPS[ROLE_GROUP_OF[roles[i]]] : catalog.objects[i].regime);
      const hit = flags ? flags[i] === 1 : false;
      if (hit) inReach++;
      if (r) {
        r.total++;
        if (hit) r.inReach++;
      }
    }
    return { total: filterResult.indices.length, inReach, rows };
    // reachTick: the flags change in place while a scan runs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reachOn, catalog, filterResult, reachFlags, reachScan?.done, reachTick, eventActive, fragSet]);
  // Legend of the reach screen (orbits and dots share the colours), on screen and in screenshots.
  const reachLegend: LegendEntry[] = [
    { color: REACH_IN_HEX, label: reachView.criterion === "for" ? "Could see" : reachView.criterion === "model" ? "Could detect" : "Detected" },
    ...(reachView.onlyReachable ? [] : [{ color: REACH_OUT_HEX, label: reachView.criterion === "observed" ? "Not yet detected" : "Out of reach" }]),
  ];

  // Next dark window for the current site settings: refreshed per simulated
  // day, and as soon as the window found has started while the site is not dark.
  const simDay = snap ? Math.floor(snap.simMs / 86400000) : 0;
  const darkStale = !!snap && !snap.sensor.siteDark && typeof nextDark === "number" && snap.simMs > nextDark;
  React.useEffect(() => {
    if (!engine || !catalog || !snap) return;
    setNextDark(undefined);
    const id = window.setTimeout(() => setNextDark(engine.findNextDarkTime(snap.simMs)), 30);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, catalog, simDay, darkStale, sensorCfg.maxSunElevationDeg, sensorCfg.site, sensorCfg.kind]);

  // ---- Scenario --------------------------------------------------------------
  const changeScenario = (id: ScenarioId) => {
    if (id === scenario) return;
    if (scenario === "santa") restoreSantaClock();
    if (reachOn) closeReach();
    // The GEO tab filters the catalogue to the GEO regime while it is open.
    if (scenario === "geo" && savedRegimes.current) {
      const back = savedRegimes.current;
      savedRegimes.current = null;
      setFilters((f) => ({ ...f, regimes: back }));
    }
    if (id === "geo") {
      savedRegimes.current = filters.regimes;
      setFilters((f) => ({ ...f, regimes: ["GEO"] }));
    }
    if (id === "fragmentation") setTab("scenario");
    if (id === "conjunction" && conjSetup.window[1] <= conjSetup.window[0]) {
      const t = engine?.simMs() ?? Date.now();
      setConjSetup((c) => ({ ...c, window: [t - 1800e3, t + 23.5 * 3600e3] }));
    }
    setScenario(id);
    setTab(id === "catalogue" ? "objects" : "scenario");
    setPanelOpen(true);
  };

  React.useEffect(() => {
    if (!engine || !catalog) return;
    engine.setScenario(scenario);
    if (scenario === "sensor") engine.flyToSensor();
  }, [engine, catalog, scenario]);

  // Another sensor in the Sensors tab: frame its site (the config effect above has already moved it).
  const framedSensor = React.useRef(sensorId);
  React.useEffect(() => {
    if (framedSensor.current === sensorId) return;
    framedSensor.current = sensorId;
    if (engine && catalog && scenario === "sensor") engine.flyToSensor();
  }, [engine, catalog, scenario, sensorId]);

  // Switch the view and frame the scenario again (a globe view makes no sense on the map and vice versa).
  React.useEffect(() => {
    if (!engine || !catalog || engine.currentViewMode === viewMode) return;
    setFollow(false);
    engine.setViewMode(viewMode);
    frameScenario.current();
  }, [engine, catalog, viewMode]);

  // Country borders: needed by the country and re-entry scenarios.
  React.useEffect(() => {
    if ((scenario === "country" || scenario === "reentry" || scenario === "satran") && !units && !unitsError) {
      loadCountries()
        .then(setUnits)
        .catch((e) => setUnitsError(e instanceof Error ? e.message : String(e)));
    }
  }, [scenario, units, unitsError]);

  // EU SST data: fetched once the catalogue is up (small; shows the badge).
  const loadEusst = React.useCallback(async () => {
    setEusst((s) => ({ ...s, loading: true, error: null }));
    try {
      const res = await fetch("/api/eusst-data", { cache: "no-store" });
      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j.message || `HTTP ${res.status}`);
      setEusst({
        loading: false,
        error: null,
        dataset: j.dataset,
        storage: j.storage,
        clientConfigured: !!j.clientConfigured,
        storageConfigured: j.storageConfigured !== false,
        updateTokenRequired: j.updateTokenRequired !== false,
        minUpdateMinutes: typeof j.minUpdateMinutes === "number" ? j.minUpdateMinutes : 30,
        nextUpdateMs: typeof j.nextUpdateMs === "number" ? j.nextUpdateMs : null,
        scheduledRefresh: !!j.scheduledRefresh,
      });
    } catch (e) {
      setEusst((s) => ({ ...s, loading: false, error: `Could not load the EU SST data: ${e instanceof Error ? e.message : String(e)}` }));
    }
  }, []);
  React.useEffect(() => {
    if (mainCatalog) void loadEusst();
  }, [mainCatalog, loadEusst]);

  // ---- Country overlay -------------------------------------------------------
  const countrySettingsRef = React.useRef(countrySettings);
  countrySettingsRef.current = countrySettings;
  const countryLockedRef = React.useRef(countryLocked);
  countryLockedRef.current = countryLocked;
  const countryUnit = React.useMemo(() => (units ? (findUnit(units, countryId) ?? findUnit(units, "BE")) : null), [units, countryId]);

  React.useEffect(() => {
    if (!engine || !catalog || scenario !== "country" || !countryUnit) return;
    const ov = new CountryOverlay(engine, countryUnit, countrySettingsRef.current);
    engine.setOverlay(ov);
    setCountryOv(ov);
    setScanResult(null);
    ov.flyTo("side", countryLockedRef.current);
    return () => {
      scanJob.current?.cancel();
      scanJob.current = null;
      if (engine.currentOverlay === ov) engine.setOverlay(null);
      setCountryOv(null);
    };
  }, [engine, catalog, scenario, countryUnit]);
  React.useEffect(() => countryOv?.setSettings(countrySettings), [countryOv, countrySettings]);

  // ---- Re-entry overlay ------------------------------------------------------
  const nowMin = Math.floor(Date.now() / 60000);
  const lookups = React.useMemo(() => {
    const norad = new Map<number, number>();
    const cospar = new Map<string, number>();
    for (const o of objects) {
      norad.set(o.norad, o.index);
      if (o.cospar) cospar.set(o.cospar.toUpperCase(), o.index);
    }
    return { norad, cospar };
  }, [objects]);
  // "My objects" in this catalogue (indices); the others stay in the list.
  const myObjects = React.useMemo(() => myNorads.map((n) => lookups.norad.get(n)).filter((i): i is number => i !== undefined), [myNorads, lookups]);
  const myMissing = myNorads.length - myObjects.length;
  const setMyObjects = React.useCallback(
    (indices: number[]) =>
      setMyNorads((prev) => [...prev.filter((n) => !lookups.norad.has(n)), ...indices.map((i) => objects[i].norad)]),
    [lookups, objects]
  );
  React.useEffect(() => engine?.setTagged(myLabels ? myObjects : []), [engine, myObjects, myLabels, catalog]);
  const allMatched = React.useMemo<MatchedEvent[]>(
    () =>
      (eusst.dataset?.events ?? []).map((ev) => ({
        ev,
        index: (ev.norad !== null ? lookups.norad.get(ev.norad) : undefined) ?? (ev.cospar ? lookups.cospar.get(ev.cospar.toUpperCase()) : undefined) ?? null,
      })),
    [eusst.dataset, lookups]
  );
  const shownEvents = React.useMemo(() => {
    const nowMs = nowMin * 60000;
    const list = allMatched.filter((m) => keepEvent(m.ev, reFilters, nowMs));
    return reFilters.mode === "current"
      ? list.sort((a, b) => a.ev.windowStartMs - b.ev.windowStartMs)
      : list.sort((a, b) => b.ev.windowStartMs - a.ev.windowStartMs);
  }, [allMatched, reFilters, nowMin]);
  const currentEventCount = React.useMemo(
    () => allMatched.filter((m) => m.ev.windowEndMs >= nowMin * 60000).length,
    [allMatched, nowMin]
  );
  const selectedMatch = shownEvents.find((m) => m.ev.eventId === selectedEvent) ?? null;

  const reSettingsRef = React.useRef(reSettings);
  reSettingsRef.current = reSettings;
  React.useEffect(() => {
    if (!engine || !catalog || scenario !== "reentry") return;
    const ov = new ReentryOverlay(engine, reSettingsRef.current, () => setCorridorTick((t) => t + 1));
    engine.setOverlay(ov);
    setReentryOv(ov);
    return () => {
      if (engine.currentOverlay === ov) engine.setOverlay(null);
      setReentryOv(null);
    };
  }, [engine, catalog, scenario]);
  React.useEffect(() => {
    if (reentryOv && units) reentryOv.setUnits(units);
  }, [reentryOv, units]);
  React.useEffect(() => reentryOv?.setEvents(shownEvents), [reentryOv, shownEvents]);
  React.useEffect(() => reentryOv?.setSettings(reSettings), [reentryOv, reSettings]);
  React.useEffect(() => reentryOv?.select(selectedEvent), [reentryOv, selectedEvent]);
  // A selected event that is filtered out is deselected.
  React.useEffect(() => {
    if (selectedEvent && eusst.dataset && !shownEvents.some((m) => m.ev.eventId === selectedEvent)) setSelectedEvent(null);
  }, [selectedEvent, shownEvents, eusst.dataset]);

  const fitTo = React.useCallback((a: number, b: number) => {
    const pad = Math.max(20 * 60e3, (b - a) * 0.15);
    setRange([a - pad, b + pad]);
  }, []);

  const selectEvent = React.useCallback(
    (id: string | null, opts: { fly?: boolean } = {}) => {
      setSelectedEvent(id);
      const m = id ? allMatched.find((x) => x.ev.eventId === id) : null;
      if (!m) return;
      if (m.index !== null) setSelected(m.index);
      fitTo(m.ev.windowStartMs, m.ev.windowEndMs);
      if (opts.fly !== false) window.setTimeout(() => engineRef.current?.currentOverlay === reentryOv && reentryOv?.flyToSelected(), 80);
    },
    [allMatched, fitTo, reentryOv]
  );

  // First visit: select the first upcoming re-entry report.
  React.useEffect(() => {
    if (scenario !== "reentry" || !reentryOv || autoSelected.current || !shownEvents.length) return;
    autoSelected.current = true;
    const first = shownEvents.find((m) => m.ev.productType === "report" && m.ev.windowEndMs >= Date.now()) ?? shownEvents[0];
    selectEvent(first.ev.eventId);
  }, [scenario, reentryOv, shownEvents, selectEvent]);

  // Clicking an event object on the globe selects its event.
  React.useEffect(() => {
    if (scenario !== "reentry" || selected === null) return;
    const m = shownEvents.find((x) => x.index === selected);
    if (m && m.ev.eventId !== selectedEvent) setSelectedEvent(m.ev.eventId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, scenario]);

  // ---- Conjunction overlay ----------------------------------------------------
  const conjSettingsRef = React.useRef(conjSettings);
  conjSettingsRef.current = conjSettings;
  React.useEffect(() => {
    if (!engine || !catalog || scenario !== "conjunction") return;
    const ov = new ConjunctionOverlay(engine, conjSettingsRef.current, setCamLocked);
    engine.setOverlay(ov);
    setConjOv(ov);
    return () => {
      if (engine.currentOverlay === ov) engine.setOverlay(null);
      setConjOv(null);
      setCamLocked(false);
    };
  }, [engine, catalog, scenario]);
  React.useEffect(() => {
    if (!conjOv) return;
    conjOv.setSetup(conjSetup);
    setConjRev(conjOv.revision);
  }, [conjOv, conjSetup]);
  React.useEffect(() => conjOv?.setSettings(conjSettings), [conjOv, conjSettings]);
  const analyses = React.useMemo(() => (conjOv && conjRev ? conjOv.analyses : []), [conjOv, conjRev]);

  // EU SST Large vs. Large conjunctions (stored with the re-entry data), matched to the catalogue.
  const conjEvents = React.useMemo<MatchedConjunction[]>(() => {
    const find = (o: ConjunctionObject) =>
      (o.norad !== null ? lookups.norad.get(o.norad) : undefined) ?? (o.cospar ? lookups.cospar.get(o.cospar.toUpperCase()) : undefined) ?? null;
    return (eusst.dataset?.lvsl ?? []).map((ev) => ({ ev, p: find(ev.primary), s: find(ev.secondary) }));
  }, [eusst.dataset, lookups]);
  const shownConj = React.useMemo(() => {
    const nowMs = nowMin * 60000;
    const list = conjEvents.filter((m) => keepConjunction(m.ev, conjList, nowMs));
    return conjList === "upcoming" ? list.sort((a, b) => a.ev.tcaMs - b.ev.tcaMs) : list.sort((a, b) => b.ev.tcaMs - a.ev.tcaMs);
  }, [conjEvents, conjList, nowMin]);
  const upcomingConj = React.useMemo(() => conjEvents.filter((m) => m.ev.tcaMs >= nowMin * 60000).length, [conjEvents, nowMin]);

  /** The camera rides with the primary, at a range that shows the closest approach. */
  const lockRic = React.useCallback(
    (view: RicView, rangeKm?: number) => {
      if (!conjOv) return;
      const c = overallClosest(conjOv.analyses);
      const r = rangeKm ?? (c ? Math.min(20000, Math.max(2, c.ap.rangeKm * 6)) : 300);
      setFollow(false);
      conjOv.lockCamera(view, r);
    },
    [conjOv]
  );

  const analyseEvent = (m: MatchedConjunction) => {
    if (m.p === null || m.s === null || !engine) return;
    const tca = m.ev.tcaMs;
    setActiveConj(m.ev.eventId);
    setSourceEvent(m.ev);
    setConjSetup({ primary: m.p, secondaries: [m.s], window: [tca - 3 * HOUR, tca + 3 * HOUR] });
    fitTo(tca - 3 * HOUR, tca + 3 * HOUR);
    setInOut([null, null]);
    setLoop(false);
    engine.setPlaying(false);
    engine.setTime(tca);
    setShowRic(true);
    focusAfterAnalysis.current = true;
  };

  // After "Analyse": the clock at the closest approach found here, the camera riding with the primary.
  React.useEffect(() => {
    if (!focusAfterAnalysis.current || !conjOv || !engine) return;
    focusAfterAnalysis.current = false;
    const c = overallClosest(analyses);
    if (c) engine.setTime(c.ap.tMs);
    window.setTimeout(() => {
      if (engineRef.current?.currentOverlay !== conjOv) return;
      if (engine.currentViewMode === "3d") lockRic("ir");
      else conjOv.flyToPrimary();
    }, 60);
  }, [analyses, conjOv, engine, lockRic]);

  const setConjSetupManual = (next: ConjunctionSetup) => {
    if (sourceEvent && (next.primary !== conjSetup.primary || next.secondaries.join() !== conjSetup.secondaries.join())) {
      setSourceEvent(null);
      setActiveConj(null);
    }
    setConjSetup(next);
  };

  // ---- GEO overlay ---------------------------------------------------------------
  const geoRef = React.useRef({ geoSettings, geoInterest, geoLon, geoWf, geoFor, geoSpec });
  geoRef.current = { geoSettings, geoInterest, geoLon, geoWf, geoFor, geoSpec };
  const computeGeo = React.useCallback(
    (ov: GeoOverlay) => {
      if (!engine) return;
      const t = engine.simMs();
      const { geoSpec: spec } = geoRef.current;
      const a = t - spec.backDays * 86400e3;
      const b = t + Math.max(spec.aheadDays * 86400e3, 3600e3);
      setGeoProgress(0);
      setGeoError(null);
      ov.computeWaterfall(a, b, (f) => setGeoProgress(f))
        .then((wf) => {
          if (engineRef.current?.currentOverlay !== ov) return;
          setGeoWf(wf);
          setGeoFor([a, b]);
          setGeoProgress(null);
        })
        .catch((e) => {
          setGeoProgress(null);
          if (!(e instanceof Error && e.message === "cancelled")) setGeoError(`The waterfall could not be computed: ${e instanceof Error ? e.message : String(e)}`);
        });
    },
    [engine]
  );
  React.useEffect(() => {
    if (!engine || !catalog || scenario !== "geo") return;
    const r = geoRef.current;
    const ov = new GeoOverlay(engine, r.geoSettings);
    engine.setOverlay(ov);
    ov.setInterest(r.geoInterest);
    ov.setLonRange(r.geoLon);
    setGeoOv(ov);
    // Reuse the last waterfall while the clock is inside it.
    const t = engine.simMs();
    if (r.geoWf && r.geoFor && t >= r.geoFor[0] && t <= r.geoFor[1]) {
      ov.waterfall = r.geoWf;
      ov.revision++;
      engine.markColorsDirty();
    } else {
      computeGeo(ov);
    }
    ov.flyToLonRange(r.geoLon, engine.currentViewMode === "2d");
    return () => {
      ov.cancelWaterfall();
      if (engine.currentOverlay === ov) engine.setOverlay(null);
      setGeoOv(null);
      setGeoProgress(null);
    };
  }, [engine, catalog, scenario, computeGeo]);
  React.useEffect(() => geoOv?.setSettings(geoSettings), [geoOv, geoSettings]);
  React.useEffect(() => geoOv?.setInterest(geoInterest), [geoOv, geoInterest]);
  React.useEffect(() => geoOv?.setLonRange(geoLon), [geoOv, geoLon]);

  // ---- Santa (seasonal, just for fun) ------------------------------------------------
  // The route model and the overlay are loaded only when the tab is opened. The tab sets
  // the clock (live, or a replay of the night); leaving it puts the clock back as it
  // would have been.
  const [santaRoute, setSantaRoute] = React.useState<SantaRoute | null>(null);
  const [santaError, setSantaError] = React.useState<string | null>(null);
  const [santaOv, setSantaOv] = React.useState<SantaOverlay | null>(null);
  const [santaFollow, setSantaFollow] = React.useState(false);
  const [santaSats, setSantaSats] = React.useState(false);
  const [santaAhead, setSantaAhead] = React.useState(true);
  const [santaIss, setSantaIss] = React.useState<SantaApproach | null | undefined>(undefined);
  const santaLib = React.useRef<typeof import("@/lib/santa") | null>(null);
  const santaClock = React.useRef<{ simMs: number; wall: number; multiplier: number; playing: boolean; range: [number, number] | null } | null>(null);

  React.useEffect(() => {
    if (scenario !== "santa" || santaRoute || santaError) return;
    let off = false;
    Promise.all([
      import("@/lib/santa"),
      fetch("/santa/stops.json").then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      }),
    ])
      .then(([lib, file]) => {
        if (off) return;
        santaLib.current = lib;
        setSantaRoute(lib.buildRoute(file, lib.seasonYear(Date.now())));
      })
      .catch((e) => {
        if (!off) setSantaError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      off = true;
    };
  }, [scenario, santaRoute, santaError]);

  const santaLive = React.useCallback(() => {
    if (!engine) return;
    engine.setTime(Date.now());
    engine.setMultiplier(1);
    engine.setPlaying(true);
  }, [engine]);
  const santaReplay = React.useCallback(
    (m: number) => {
      if (!engine || !santaRoute) return;
      engine.setTime(santaRoute.departMs - 2 * 60e3);
      engine.setMultiplier(m);
      engine.setPlaying(true);
      santaOv?.flyToSanta(santaRoute.departMs + 20 * 60e3, true);
    },
    [engine, santaRoute, santaOv]
  );
  const santaBelgium = React.useCallback(() => {
    const s = santaRoute?.stops.find((x) => x.country === "Belgium");
    if (!engine || !s) return;
    engine.setTime(s.arriveMs - 3 * 60e3);
    engine.setMultiplier(10);
    engine.setPlaying(true);
    santaOv?.flyTo(s.latDeg, s.lonDeg);
  }, [engine, santaRoute, santaOv]);
  const restoreSantaClock = () => {
    const c = santaClock.current;
    santaClock.current = null;
    if (!c || !engine) return;
    engine.setTime(c.playing ? c.simMs + (performance.now() - c.wall) * c.multiplier : c.simMs);
    engine.setMultiplier(c.multiplier);
    engine.setPlaying(c.playing);
    if (c.range) setRange(c.range);
  };

  // Opening the tab: live while the night is still to come or under way, else a replay.
  React.useEffect(() => {
    if (scenario !== "santa" || !engine || !santaRoute || santaClock.current) return;
    const clock = engine.viewer.clock;
    santaClock.current = { simMs: engine.simMs(), wall: performance.now(), multiplier: clock.multiplier, playing: clock.shouldAnimate, range };
    if (Date.now() < santaRoute.landMs) santaLive();
    else santaReplay(300);
    fitTo(santaRoute.departMs, santaRoute.landMs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scenario, engine, santaRoute]);

  React.useEffect(() => {
    if (!engine || !catalog || scenario !== "santa" || !santaRoute) return;
    let ov: SantaOverlay | null = null;
    let off = false;
    import("@/lib/scenarios/santaOverlay")
      .then(({ SantaOverlay: Overlay }) => {
        if (off) return;
        ov = new Overlay(engine, santaRoute);
        engine.setOverlay(ov);
        setSantaOv(ov);
        ov.flyToSanta(undefined, engine.simMs() < santaRoute.departMs + 3600e3);
      })
      .catch((e) => {
        if (!off) setSantaError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      off = true;
      if (ov) {
        if (engine.currentOverlay === ov) engine.setOverlay(null);
        else ov.destroy();
      }
      setSantaOv(null);
      setSantaFollow(false);
    };
  }, [engine, catalog, scenario, santaRoute]);
  React.useEffect(() => santaOv?.setShowSatellites(santaSats), [santaOv, santaSats]);
  React.useEffect(() => santaOv?.setShowAhead(santaAhead), [santaOv, santaAhead]);
  React.useEffect(() => santaOv?.setFollow(santaFollow), [santaOv, santaFollow]);

  // Santa's closest approach to the ISS (SGP4, from the loaded catalogue).
  React.useEffect(() => {
    if (scenario !== "santa" || !engine || !catalog || !santaRoute || santaIss !== undefined) return;
    const lib = santaLib.current;
    const prop = engine.propagator;
    if (!lib || !prop) return;
    const i = engine.catalogObjects.findIndex((o) => o.norad === 25544);
    if (i < 0) {
      setSantaIss(null);
      return;
    }
    const id = window.setTimeout(() => {
      const sample = (t0: number, step: number, n: number) => {
        const teme = prop.samplePath(i, t0, step, n);
        const out = new Float64Array(n * 3);
        for (let k = 0; k < n; k++) {
          const th = gmst(t0 + k * step);
          const c = Math.cos(th);
          const sn = Math.sin(th);
          const x = teme[k * 3];
          const y = teme[k * 3 + 1];
          out[k * 3] = c * x + sn * y;
          out[k * 3 + 1] = -sn * x + c * y;
          out[k * 3 + 2] = teme[k * 3 + 2];
        }
        return out;
      };
      setSantaIss(lib.closestApproach(santaRoute, sample));
    }, 100);
    return () => window.clearTimeout(id);
  }, [scenario, engine, catalog, santaRoute, santaIss]);

  // ---- SATRAN ----------------------------------------------------------------------
  // Sites and settings are kept in this browser (local storage), never sent anywhere.
  const satranLoaded = React.useRef(false);
  React.useEffect(() => {
    try {
      const raw = localStorage.getItem(SITES_KEY);
      if (raw) setSatranSitesState(parseSites(JSON.parse(raw)));
    } catch {
      // none, or unreadable
    }
    try {
      const v = JSON.parse(localStorage.getItem(SATRAN_SETTINGS_KEY) ?? "null") as Record<string, unknown> | null;
      if (v && typeof v === "object") {
        setSatranFilter(sanitizeFilter(v.filter));
        setSatranModel(sanitizeModel(v.model));
        if (v.spanH === 24 || v.spanH === 72 || v.spanH === 168) setSatranSpanH(v.spanH);
        if (v.others === "dim" || v.others === "hide" || v.others === "show") setSatranOthers(v.others);
        if (v.mode === "warn" || v.mode === "track") setSatranMode(v.mode);
        if (Array.isArray(v.sensors)) setSatranShown(SENSORS.map((x) => x.id).filter((id) => (v.sensors as unknown[]).includes(id)));
        if (typeof v.lines === "boolean") setSatranLines(v.lines);
        if (v.freshH === 6 || v.freshH === 12 || v.freshH === 24) setSatranFreshH(v.freshH);
        if (typeof v.rings === "boolean") setSatranRings(v.rings);
        if (v.strips === "off" || v.strips === "now" || v.strips === "next") setSatranStrips(v.strips);
      }
    } catch {
      // defaults
    }
    try {
      const raw = localStorage.getItem(OVERRIDES_KEY);
      if (raw) setSatranOverridesState(parseOverrides(JSON.parse(raw)));
    } catch {
      // none, or unreadable
    }
    satranLoaded.current = true;
  }, []);
  React.useEffect(() => {
    if (!satranLoaded.current) return;
    try {
      localStorage.setItem(
        SATRAN_SETTINGS_KEY,
        JSON.stringify({
          filter: satranFilter,
          model: satranModel,
          spanH: satranSpanH,
          others: satranOthers,
          mode: satranMode,
          sensors: satranShown,
          lines: satranLines,
          freshH: satranFreshH,
          rings: satranRings,
          strips: satranStrips,
        })
      );
    } catch {
      // private mode: not kept
    }
  }, [satranFilter, satranModel, satranSpanH, satranOthers, satranMode, satranShown, satranLines, satranFreshH, satranRings, satranStrips]);
  const setSatranOverrides = React.useCallback((list: SatOverride[]) => {
    setSatranOverridesState(list);
    try {
      if (list.length) localStorage.setItem(OVERRIDES_KEY, JSON.stringify(list));
      else localStorage.removeItem(OVERRIDES_KEY);
    } catch {
      // private mode: kept until the page closes
    }
  }, []);
  const setSatranSites = React.useCallback((sites: SatranSite[]) => {
    setSatranSitesState(sites);
    try {
      if (sites.length) localStorage.setItem(SITES_KEY, JSON.stringify(sites));
      else localStorage.removeItem(SITES_KEY);
    } catch {
      // private mode: kept until the page closes
    }
  }, []);

  // The stored GCAT purposes (behind the site password; nothing about the sites is sent).
  const loadSatranData = React.useCallback(async () => {
    setSatranData((d) => ({ ...d, loading: true, error: null }));
    try {
      const res = await fetch("/api/gcat-data", { cache: "no-store" });
      const j = await readApiJson(res);
      if (!res.ok) throw new Error(apiMessage(j, "The satellite purposes could not be loaded"));
      setSatranData({
        list: (j.list as SatranPayloadList | null) ?? null,
        loading: false,
        error: null,
        tokenRequired: !!j.updateTokenRequired,
        storage: j.storage !== false,
        nextUpdateMs: typeof j.nextUpdateMs === "number" ? j.nextUpdateMs : null,
      });
    } catch (e) {
      setSatranData((d) => ({ ...d, loading: false, error: e instanceof Error ? e.message : String(e) }));
    }
  }, []);
  const satranAsked = React.useRef(false);
  React.useEffect(() => {
    if (scenario !== "satran" || satranAsked.current) return;
    satranAsked.current = true;
    void loadSatranData();
  }, [scenario, loadSatranData]);

  const satranGcat = React.useMemo(() => buildCandidates(satranData.list, objects), [satranData.list, objects]);
  // With the user's own settings: types, model values, left out or always included.
  const satranCands = React.useMemo(() => effectiveCandidates(satranGcat, satranOverrides, objects), [satranGcat, satranOverrides, objects]);
  const satranSats = React.useMemo(() => selectSats(satranCands, satranFilter), [satranCands, satranFilter]);
  // Country sites: their borders, simplified for the scan, and as drawn.
  const satranAreaUnits = React.useMemo(() => {
    const m = new Map<string, CountryUnit>();
    if (!units) return m;
    for (const site of satranSites) {
      if (!site.area) continue;
      const u = units.find((x) => x.id === site.area);
      if (u) m.set(site.id, u);
    }
    return m;
  }, [units, satranSites]);
  const satranAreas = React.useMemo(() => {
    const m = new Map<string, AreaShape>();
    for (const site of satranSites) {
      const u = satranAreaUnits.get(site.id);
      if (u && site.enabled) m.set(site.id, areaShape(u.polygons, !!site.mainOnly));
    }
    return m;
  }, [satranAreaUnits, satranSites]);
  const satranOutlines = React.useMemo(() => {
    const m = new Map<string, Float64Array[]>();
    for (const site of satranSites) {
      const u = satranAreaUnits.get(site.id);
      if (!u) continue;
      m.set(site.id, areaRings(u.polygons, !!site.mainOnly));
    }
    return m;
  }, [satranAreaUnits, satranSites]);
  /** Every enabled country site has its borders (they load with the tab). */
  const satranAreasReady = satranSites.every((x) => !x.enabled || !x.area || satranAreas.has(x.id));
  // Our sensors with the Sensor tab's settings: both are always scanned; the panel chooses which to show.
  const satranSensorInputs = React.useMemo(() => SENSORS.map((x) => ({ id: x.id, config: sensorCfgs[x.id] })), [sensorCfgs]);
  const satranKey = React.useMemo(
    () => inputKey(satranSites, satranSats, satranModel, satranSpanH, satranSensorInputs),
    [satranSites, satranSats, satranModel, satranSpanH, satranSensorInputs]
  );
  const satranWindows = React.useMemo<MarginWindow[]>(() => (satranRun ? withMargin(satranRun.result) : []), [satranRun]);
  const satranPasses = React.useMemo<PassWindow[]>(() => (satranRun ? passWindows(satranRun.result, satranShown) : []), [satranRun, satranShown]);
  const satranBefore = React.useMemo(() => ownPassBefore(satranWindows, satranPasses), [satranWindows, satranPasses]);
  /** On the globe in the "our sensors" view: the sensors shown, as markers. */
  const satranSensorMarks = React.useMemo<SatranSite[]>(
    () =>
      SENSORS.filter((x) => satranShown.includes(x.id)).map((x) => {
        const c = sensorCfgs[x.id];
        return { id: `sensor-${x.id}`, name: `${c.site.name} · ${c.kind === "radar" ? "radar" : "telescope"}`, latDeg: c.site.latDeg, lonDeg: c.site.lonDeg, radiusKm: 0, enabled: true };
      }),
    [satranShown, sensorCfgs]
  );
  const satranTrack = satranMode === "track";
  // Another catalogue: the windows refer to its indices, so they are dropped.
  React.useEffect(() => {
    satranJob.current?.cancel();
    satranJob.current = null;
    setSatranRun(null);
    setSatranProgress(null);
  }, [objects]);

  const computeSatran = React.useCallback(() => {
    if (!engine) return;
    const sites = satranSites.filter((x) => x.enabled);
    if (!satranSats.length) return;
    satranJob.current?.cancel();
    const t0 = Math.floor(engine.simMs() / 60000) * 60000;
    const t1 = t0 + satranSpanH * 3600e3;
    const key = satranKey;
    let shown = -1;
    setSatranProgress(0);
    setSatranError(null);
    if (!satranAreasReady) return;
    const job = runSatranScan({ sats: satranSats, objects, sites, areas: satranAreas, sensors: satranSensorInputs, t0, t1, stepS: scanStepS(t1 - t0), model: satranModel }, (f) => {
      const pct = Math.floor(f * 40);
      if (pct === shown) return;
      shown = pct;
      setSatranProgress(f);
    });
    satranJob.current = job;
    job.promise
      .then((result) => {
        if (satranJob.current !== job) return;
        satranJob.current = null;
        setSatranRun({ result, key });
        setSatranProgress(null);
      })
      .catch((e) => {
        if (satranJob.current === job) satranJob.current = null;
        if (e instanceof Error && e.message === "cancelled") return;
        setSatranProgress(null);
        setSatranError(`The windows could not be computed: ${e instanceof Error ? e.message : String(e)}`);
      });
  }, [engine, satranSites, satranSats, satranSpanH, satranModel, satranKey, objects, satranSensorInputs, satranAreas, satranAreasReady]);
  const cancelSatran = React.useCallback(() => {
    satranJob.current?.cancel();
    satranJob.current = null;
    setSatranProgress(null);
  }, []);
  // Computed when the tab opens and again (shortly after) when the sites or settings change.
  React.useEffect(() => {
    if (scenario !== "satran" || !engine || !satranData.list || !satranAreasReady) return;
    if (satranRun?.key === satranKey) return;
    const id = window.setTimeout(computeSatran, satranRun ? 900 : 150);
    return () => window.clearTimeout(id);
  }, [scenario, engine, satranData.list, satranRun, satranKey, computeSatran, satranAreasReady]);

  // What the globe shows: the sites and the windows, or our sensors and their passes.
  const satranMarks = satranTrack ? satranSensorMarks : satranSites;
  const satranOvWindows = satranTrack ? satranPasses : satranWindows;
  const satranAnchors = React.useMemo<OverlayAnchor[]>(() => {
    const r = satranRun?.result;
    if (!r) return [];
    return satranTrack ? r.sensors.filter((x) => satranShown.includes(x.id)) : r.sites;
  }, [satranRun, satranTrack, satranShown]);
  const satranRef = React.useRef({ satranMarks, satranSats, satranOvWindows, satranAnchors, satranOthers, satranLines });
  satranRef.current = { satranMarks, satranSats, satranOvWindows, satranAnchors, satranOthers, satranLines };
  // (Rings, strips and outlines reach a new overlay through their own effects below.)
  React.useEffect(() => {
    if (!engine || !catalog || scenario !== "satran") return;
    const r = satranRef.current;
    const ov = new SatranOverlay(engine);
    engine.setOverlay(ov);
    ov.setSites(r.satranMarks);
    ov.setThreats(r.satranSats);
    ov.setWindows(r.satranOvWindows);
    ov.setAnchors(r.satranAnchors);
    ov.setOthers(r.satranOthers);
    ov.setLinesOfSight(r.satranLines);
    setSatranOv(ov);
    ov.flyToSites(engine.currentViewMode === "2d");
    return () => {
      engine.pickGroundOnce(null);
      setGroundPicking(false);
      if (engine.currentOverlay === ov) engine.setOverlay(null);
      setSatranOv(null);
    };
  }, [engine, catalog, scenario]);
  React.useEffect(() => satranOv?.setSites(satranMarks, satranOutlines), [satranOv, satranMarks, satranOutlines]);
  // Coverage rings: around each point site per type (warnings), or each sensor of ours, for the
  // median altitude of the selected satellites below 2,000 km.
  const satranRingList = React.useMemo<OverlayRing[]>(() => {
    if (!satranRings) return [];
    const out: OverlayRing[] = [];
    if (satranTrack) {
      const alt = referenceAltitudeKm(satranSats, objects, null);
      if (alt === null) return out;
      for (const x of SENSORS) {
        if (!satranShown.includes(x.id)) continue;
        const c = sensorCfgs[x.id];
        const ring = sensorRing(c.minElevationDeg, c.maxElevationDeg, c.site.maxRangeKm, alt);
        out.push({ latDeg: c.site.latDeg, lonDeg: c.site.lonDeg, ...ring, color: "#4cc9f0", label: `${c.site.name} · ${ringText(ring.innerRad, ring.outerRad)} (satellites at ${Math.round(alt)} km)` });
      }
      return out;
    }
    for (const k of satranFilter.kinds) {
      const alt = referenceAltitudeKm(satranSats, objects, k);
      if (alt === null) continue;
      const ring = accessRing(k, satranModel, alt);
      for (const site of satranSites) {
        if (!site.enabled || site.area) continue;
        const disc = site.radiusKm / 6371.0088;
        const outerRad = ring.outerRad + disc;
        const innerRad = Math.max(0, ring.innerRad - disc);
        out.push({ latDeg: site.latDeg, lonDeg: site.lonDeg, outerRad, innerRad, color: KIND_HEX[k], label: `${KIND_SHORT[k]} · ${ringText(innerRad, outerRad)} (satellites at ${Math.round(alt)} km)` });
      }
    }
    return out;
  }, [satranRings, satranTrack, satranSats, objects, satranShown, sensorCfgs, satranFilter.kinds, satranModel, satranSites]);
  React.useEffect(() => satranOv?.setRings(satranRingList), [satranOv, satranRingList]);
  React.useEffect(() => satranOv?.setStrips(satranStrips, !satranTrack, satranModel), [satranOv, satranStrips, satranTrack, satranModel]);
  // Another view: frame what it shows (the sites, or our sensors).
  const satranModeShown = React.useRef(satranMode);
  React.useEffect(() => {
    if (satranModeShown.current === satranMode) return;
    satranModeShown.current = satranMode;
    satranOv?.flyToSites(flat);
  }, [satranMode, satranOv, flat]);
  // Sensors switched on or off in that view: frame those shown.
  const satranShownKey = satranShown.join(",");
  const satranShownFramed = React.useRef(satranShownKey);
  React.useEffect(() => {
    if (satranShownFramed.current === satranShownKey) return;
    satranShownFramed.current = satranShownKey;
    if (satranTrack && satranSensorMarks.length) satranOv?.flyToSites(flat);
  }, [satranShownKey, satranTrack, satranSensorMarks.length, satranOv, flat]);
  // The first site added: frame it (the tab opened on the home view without sites).
  const satranSiteCount = React.useRef(0);
  React.useEffect(() => {
    if (satranSiteCount.current === 0 && satranSites.length > 0 && !satranTrack) satranOv?.flyToSites(flat);
    satranSiteCount.current = satranSites.length;
  }, [satranSites.length, satranOv, flat, satranTrack]);
  React.useEffect(() => satranOv?.setThreats(satranSats), [satranOv, satranSats]);
  React.useEffect(() => satranOv?.setWindows(satranOvWindows), [satranOv, satranOvWindows]);
  React.useEffect(() => satranOv?.setAnchors(satranAnchors), [satranOv, satranAnchors]);
  React.useEffect(() => satranOv?.setOthers(satranOthers), [satranOv, satranOthers]);
  React.useEffect(() => satranOv?.setLinesOfSight(satranLines), [satranOv, satranLines]);

  /** The next click on the globe or map gives a site's position (null: cancel). */
  const pickGround = React.useCallback(
    (cb: ((latDeg: number, lonDeg: number) => void) | null) => {
      if (!engine) return;
      if (!cb) {
        engine.pickGroundOnce(null);
        setGroundPicking(false);
        return;
      }
      setGroundPicking(true);
      engine.pickGroundOnce((lat, lon) => {
        setGroundPicking(false);
        cb(lat, lon);
      });
    },
    [engine]
  );
  const goToSatranWindow = (w: { i: number; a: number; b: number }) => {
    if (!engine) return;
    engine.setPlaying(false);
    // A second into the window: the clock keeps time to about a millisecond.
    engine.setTime(Math.min(w.b, w.a + 1000));
    setSelected(w.i);
  };
  const geoCssCache = React.useRef(new Map<number, string>());
  const geoColorOf = React.useCallback(
    (i: number, slot: number) => {
      if (geoSettings.colorBy === "drift" && geoWf) return DRIFT_HEX[geoWf.cls[slot] ?? "unknown"];
      const packed = engine?.basePacked[i] ?? 0;
      let css = geoCssCache.current.get(packed);
      if (!css) {
        const c = unpack(packed, { red: 0, green: 0, blue: 0, alpha: 0 });
        css = `rgb(${Math.round(c.red * 255)},${Math.round(c.green * 255)},${Math.round(c.blue * 255)})`;
        geoCssCache.current.set(packed, css);
      }
      return css;
    },
    [geoSettings.colorBy, geoWf, engine]
  );
  const toggleInterest = (i: number) => setGeoInterest((l) => (l.includes(i) ? l.filter((x) => x !== i) : [...l, i]));

  // ---- Fragmentations -------------------------------------------------------------
  // The list comes with the EU SST data. Choosing an event loads its objects: from the
  // Space-Track history stored for it (element sets at the time of the event), else from
  // today's catalogue (the pieces still in orbit), and the engine shows them instead of the
  // catalogue (see "Data set" above).
  const fragEvents = React.useMemo(() => eusst.dataset?.fg ?? [], [eusst.dataset]);
  const fragEvent = fragEventId ? (fragEvents.find((e) => e.eventId === fragEventId) ?? null) : null;
  const loadFragStore = React.useCallback(async () => {
    try {
      const res = await fetch("/api/frag-data", { cache: "no-store" });
      const j = await res.json();
      if (res.ok && j.success) setFragStore({ history: j.history ?? [], pdfs: j.pdfs ?? [] });
    } catch {
      // the list shows without the "stored" marks
    }
  }, []);
  React.useEffect(() => {
    if (scenario === "fragmentation" && !fragStore) void loadFragStore();
  }, [scenario, fragStore, loadFragStore]);

  /** `justStored`: right after a download, retried a few times before concluding it is not there. */
  const loadFragHistory = React.useCallback(async (eventId: string, justStored = false) => {
    setFragHistory({ eventId, loading: true, error: null, file: null });
    try {
      let file: FragHistory | null = null;
      for (let attempt = 0; ; attempt++) {
        const res = await fetch(`/api/frag-data?eventId=${encodeURIComponent(eventId)}`, { cache: "no-store" });
        const j = await readApiJson(res);
        if (!res.ok || !j.success) throw new Error(apiMessage(j, `HTTP ${res.status}`));
        file = (j.history as FragHistory | null) ?? null;
        if (file || !justStored || attempt >= 3) break;
        await new Promise((r) => setTimeout(r, 2000));
      }
      if (!file && justStored) throw new Error("the download was stored, but the server cannot read it back yet. Reload the page in a minute");
      setFragHistory((h) => (h.eventId === eventId ? { eventId, loading: false, error: null, file } : h));
    } catch (e) {
      const text = `Could not load the stored orbits: ${e instanceof Error ? e.message : String(e)}`;
      setFragHistory((h) => (h.eventId === eventId ? { eventId, loading: false, error: text, file: null } : h));
    }
  }, []);
  React.useEffect(() => {
    if (fragEventId) void loadFragHistory(fragEventId);
    else setFragHistory({ eventId: null, loading: false, error: null, file: null });
  }, [fragEventId, loadFragHistory]);

  const fragFile = fragHistory.eventId === fragEventId ? fragHistory.file : null;
  const fragSnaps = availableSnapshots(fragFile);
  const fragSnap: FragSnapshotId = fragSnaps.includes(fragSnapshot) ? fragSnapshot : fragSnaps[0];

  // Builds the event's data set (and its propagator) for the chosen snapshot.
  React.useEffect(() => {
    if (scenario !== "fragmentation" || !fragEvent || !mainCatalog || fragHistory.loading || fragHistory.eventId !== fragEvent.eventId) return;
    const file = fragHistory.file;
    const key = `${fragEvent.eventId}|${fragSnap}|${file?.downloaded ?? "today"}`;
    if (fragSetRef.current?.key === key) return;
    let cancelled = false;
    setFragBuilding(true);
    setFragError(null);
    (async () => {
      const draft = buildEventSet(fragEvent, file, mainCatalog.objects, fragSnap);
      if (!draft.catalog.objects.length) {
        throw new Error(
          file
            ? "No element sets for this snapshot."
            : "None of this event's objects is in today's catalogue (all decayed?): download the orbits at the time of the event from Space-Track."
        );
      }
      // Always the CPU's f64 SGP4: the GPU kernels compute in f32, which at weeks from the element sets
      // (the fragments' first sets are days to weeks after the event) quantises time to about 0.2 s, a
      // kilometre or two along the orbit: as large as the whole cloud in its first hour. Event sets are small.
      const { propagator, kept } = await Propagator.create(draft.catalog.objects, "cpu");
      if (cancelled) {
        propagator.dispose();
        return;
      }
      const cat = subsetCatalog(draft.catalog, (o) => kept[o.index] === 1);
      const roles = rolesFor(cat, draft.roleOf);
      // At the event: each fragment's shift along its orbit to the breakup point. A piece whose
      // orbit never comes near it is not from this breakup (older debris of the launch): it is
      // counted with the other pieces, in the later snapshots too.
      const parent0 = roles.indexOf(ROLE_PARENT);
      const histKey = file ? `${fragEvent.eventId}|${file.downloaded}` : null;
      let anchor: FragAnchor | null = null;
      if (draft.snapshot === "event" && parent0 >= 0) {
        anchor = anchorFragments(propagator, cat.objects, roles, parent0, fragEvent.epochMs);
        if (anchor && histKey) fragRejected.current = { key: histKey, norads: new Set(anchor.rejected.map((i) => cat.objects[i].norad)) };
      }
      const rejectedNorads = histKey && fragRejected.current?.key === histKey ? fragRejected.current.norads : null;
      let reclassified = 0;
      if (rejectedNorads) {
        cat.objects.forEach((o, i) => {
          if (roles[i] === ROLE_FRAGMENT && rejectedNorads.has(o.norad)) {
            roles[i] = ROLE_OTHER;
            reclassified++;
          }
        });
      }
      const count = [0, 0, 0];
      const parents: number[] = [];
      roles.forEach((r, i) => {
        count[r]++;
        if (r === ROLE_PARENT) parents.push(i);
      });
      const prev = fragSetRef.current;
      if (prev) retiredProps.current.push(prev.propagator);
      setFragSet({
        key,
        eventId: fragEvent.eventId,
        catalog: cat,
        propagator,
        roles,
        parents,
        epochMs: fragEvent.epochMs,
        clockMs: draft.clockMs,
        anchor,
        info: {
          snapshot: draft.snapshot,
          source: draft.source,
          parents: count[ROLE_PARENT],
          fragments: count[ROLE_FRAGMENT],
          other: count[ROLE_OTHER],
          noOrbit: draft.noOrbit + (draft.catalog.objects.length - cat.objects.length),
          fromToday: draft.fromToday,
          span: epochSpan(cat),
          anchor: anchor && anchor.indices.length ? { anchored: anchor.indices.length, maxShiftMin: anchor.maxShiftMin, medianShiftMin: anchor.medianShiftMin, medianResidualKm: anchor.medianResidualKm } : null,
          reclassified,
          anchorMaxKm: ANCHOR_MAX_KM,
        },
      });
    })()
      .catch((e) => {
        if (!cancelled) setFragError(`Could not load the event's objects: ${e instanceof Error ? e.message : String(e)}`);
      })
      .finally(() => {
        if (!cancelled) setFragBuilding(false);
      });
    return () => {
      cancelled = true;
    };
  }, [scenario, fragEvent, mainCatalog, fragHistory, fragSnap]);
  // Back to the list: the event's objects are let go.
  React.useEffect(() => {
    if (fragEventId !== null || !fragSetRef.current) return;
    retiredProps.current.push(fragSetRef.current.propagator);
    setFragSet(null);
  }, [fragEventId]);

  const fragSettingsRef = React.useRef(fragSettings);
  fragSettingsRef.current = fragSettings;
  // Pieces of a stored history found not to come from its breakup (NORAD numbers), by history.
  const fragRejected = React.useRef<{ key: string; norads: Set<number> } | null>(null);
  React.useEffect(() => {
    if (!engine || !catalog || scenario !== "fragmentation") return;
    const ov = new FragmentationOverlay(engine, fragSettingsRef.current);
    engine.setOverlay(ov);
    setFragOvState({ ov, cat: catalog });
    return () => {
      if (engine.currentOverlay === ov) engine.setOverlay(null);
      setFragOvState(null);
    };
  }, [engine, catalog, scenario]);
  // The list: the parents of the events that are still in today's catalogue stand out.
  const fragParentsInMain = React.useMemo(() => {
    if (!mainCatalog) return [];
    const byNorad = new Map(mainCatalog.objects.map((o) => [o.norad, o.index]));
    const out: number[] = [];
    for (const e of fragEvents) {
      for (const p of e.parents) {
        const i = p.norad !== null ? byNorad.get(p.norad) : undefined;
        if (i !== undefined) out.push(i);
      }
    }
    return out;
  }, [mainCatalog, fragEvents]);
  React.useEffect(() => {
    if (!fragOv) return;
    if (eventActive && fragSet) {
      fragOv.setEvent(fragSet.roles, fragSet.epochMs, fragSet.info.snapshot === "event", fragSet.anchor);
      if (fragEntered.current) {
        // The camera: on the breakup point at the event, else on the parent (or the cloud).
        fragEntered.current = false;
        const flat = engineRef.current?.currentViewMode === "2d";
        let tries = 0;
        const go = () => {
          const e = engineRef.current;
          if (!e || e.currentOverlay !== fragOv) return;
          // The parent's position comes with the first propagation of the new data set.
          if (!fragOv.breakup && !e.ready && tries++ < 20) return void window.setTimeout(go, 200);
          if (fragOv.breakup) fragOv.flyToBreakup(flat);
          else e.flyToSelected();
        };
        window.setTimeout(go, 150);
      }
    } else fragOv.setOverview(fragParentsInMain);
  }, [fragOv, eventActive, fragSet, fragParentsInMain]);
  const fragAtEvent = eventActive && fragSet?.info.snapshot === "event";
  React.useEffect(() => {
    fragOv?.setSettings({ ...fragSettings, showBreakup: fragSettings.showBreakup && fragAtEvent });
  }, [fragOv, fragSettings, fragAtEvent]);
  React.useEffect(() => fragOv?.setReachMode(reachOn), [fragOv, reachOn]);

  // The list: clicking a highlighted parent on the globe opens its event.
  React.useEffect(() => {
    if (scenario !== "fragmentation" || fragEventId || selected === null || !mainCatalog || catalog !== mainCatalog) return;
    const norad = mainCatalog.objects[selected]?.norad;
    const ev = fragEvents.filter((e) => e.parents.some((p) => p.norad === norad)).sort((a, b) => b.epochMs - a.epochMs)[0];
    if (ev) setFragEventId(ev.eventId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, scenario]);

  const selectFragEvent = (id: string | null) => {
    if (id === fragEventId) return;
    if (reachOn) closeReach();
    setFragEventId(id);
    setFragSnapshot("event");
    setFragError(null);
  };
  // Replays and "go to the event" need the element sets at the event: run once they are loaded.
  const fragPending = React.useRef<ReplaySpan | "goto" | null>(null);
  const runFragAction = React.useCallback(
    (action: ReplaySpan | "goto") => {
      const set = fragSetRef.current;
      if (!engine || !set) return;
      const E = set.epochMs;
      const parent = set.parents[0];
      if (parent !== undefined) setSelected(parent);
      if (action === "goto") {
        engine.setPlaying(false);
        setLoop(false);
        setInOut([null, null]);
        setRange([E - 2 * HOUR, E + 24 * HOUR]);
        engine.setTime(E);
        return;
      }
      const periodMs = parent !== undefined ? set.catalog.objects[parent].periodMin * 60e3 : 0;
      const len = action === "orbit" ? Math.max(30 * 60e3, (Number.isFinite(periodMs) ? periodMs : 100 * 60e3) * 1.2) : action === "day" ? 86400e3 : 7 * 86400e3;
      const t0 = E - 10 * 60e3;
      const t1 = E + len;
      fitTo(t0, t1);
      setInOut([t0, t1]);
      setLoop(true);
      engine.setTime(t0);
      // In about half a minute: the speed step nearest (on a log scale) to that.
      const target = (t1 - t0) / 30000;
      engine.setMultiplier(SPEEDS.reduce((b, v) => (Math.abs(Math.log(v / target)) < Math.abs(Math.log(b / target)) ? v : b), SPEEDS[0]));
      engine.setPlaying(true);
    },
    [engine, fitTo]
  );
  const fragAction = (action: ReplaySpan | "goto") => {
    if (fragAtEvent) return runFragAction(action);
    fragPending.current = action;
    setFragSnapshot("event");
  };
  React.useEffect(() => {
    if (!fragPending.current || !fragAtEvent) return;
    const a = fragPending.current;
    fragPending.current = null;
    runFragAction(a);
  }, [fragAtEvent, fragSet, runFragAction]);

  // ---- Time ------------------------------------------------------------------
  const play = React.useCallback(
    (dir: 1 | -1) => {
      if (!engine) return;
      const mag = Math.abs(engine.viewer.clock.multiplier) || 1;
      engine.setMultiplier(dir * mag);
      engine.setPlaying(true);
    },
    [engine]
  );

  React.useEffect(() => {
    if (!engine) return;
    if (!loop || !range) {
      engine.setLoopRange(null);
      return;
    }
    const a = inOut[0] ?? range[0];
    const b = inOut[1] ?? range[1];
    engine.setLoopRange([Math.min(a, b), Math.max(a, b)]);
  }, [engine, loop, inOut, range]);

  const markRange: [number, number] = range ? [inOut[0] ?? range[0], inOut[1] ?? range[1]] : [0, 0];

  const fitRange = React.useCallback(() => {
    const t = engine?.simMs() ?? Date.now();
    if (scenario === "reentry" && shownEvents.length) {
      const list = selectedMatch ? [selectedMatch] : shownEvents;
      const a = Math.min(...list.map((m) => m.ev.windowStartMs));
      const b = Math.min(a + 45 * 86400e3, Math.max(...list.map((m) => m.ev.windowEndMs)));
      return fitTo(a, b);
    }
    if (scenario === "country" && scanResult) return fitTo(scanResult.range[0], scanResult.range[1]);
    if (scenario === "satran" && satranRun) return fitTo(satranRun.result.t0, Math.min(satranRun.result.t1, satranRun.result.t0 + 24 * HOUR));
    if (scenario === "conjunction" && conjSetup.window[1] > conjSetup.window[0]) return fitTo(conjSetup.window[0], conjSetup.window[1]);
    if (scenario === "geo" && geoFor) return fitTo(geoFor[0], geoFor[1]);
    if (scenario === "fragmentation" && fragEvent) {
      const E = fragEvent.epochMs;
      return Math.abs(t - E) < 7 * 86400e3 ? fitTo(Math.min(t, E - HOUR), Math.max(t, E + 12 * HOUR)) : setRange([t - 6 * HOUR, t + 6 * HOUR]);
    }
    if (scenario === "sensor" && snap?.sensor.startedMs) return fitTo(snap.sensor.startedMs, Math.max(t, snap.sensor.startedMs + HOUR));
    if (scenario === "santa" && santaRoute) return fitTo(santaRoute.departMs, santaRoute.landMs);
    setRange([t - 3 * HOUR, t + 3 * HOUR]);
  }, [engine, scenario, shownEvents, selectedMatch, scanResult, snap?.sensor.startedMs, fitTo, conjSetup.window, geoFor, fragEvent, satranRun, santaRoute]);

  const focusEvent = (e: ReentryEvent) => {
    if (!engine) return;
    const w = Math.max(60e3, e.windowEndMs - e.windowStartMs);
    selectEvent(e.eventId, { fly: true });
    setInOut([e.windowStartMs, e.windowEndMs]);
    setLoop(true);
    engine.setTime(e.windowStartMs);
    const target = w / 45000; // the window in about 45 s
    engine.setMultiplier([...SPEEDS].reverse().find((s) => s <= target) ?? 1);
    engine.setPlaying(true);
  };

  /** Loops slowly through the closest approach (about 20 s per pass). */
  const playEncounter = () => {
    if (!engine) return;
    const c = overallClosest(analyses);
    if (!c) return;
    const a = analyses[c.k];
    const half = a.zooms.find((z) => z.tMs === c.ap.tMs)?.halfWidthMs ?? 60e3;
    const t0 = c.ap.tMs - half;
    const t1 = c.ap.tMs + half;
    setInOut([t0, t1]);
    setLoop(true);
    engine.setTime(t0);
    const target = (t1 - t0) / 20000;
    engine.setMultiplier([...SPEEDS].reverse().find((v) => v <= target) ?? 1);
    engine.setPlaying(true);
  };

  const goToConj = (ms: number) => {
    if (!engine) return;
    engine.setPlaying(false);
    engine.setTime(ms);
  };

  // ---- Country scan ------------------------------------------------------------
  const startScan = (stepS: number) => {
    if (!countryOv) return;
    scanJob.current?.cancel();
    const a = Math.min(markRange[0], markRange[1]);
    const b = Math.max(markRange[0], markRange[1]);
    const job = countryOv.scan(a, b, stepS);
    scanJob.current = job;
    job.promise
      .then((passes) => {
        if (scanJob.current !== job) return;
        scanJob.current = null;
        setScanResult({ passes, range: [a, b] });
        flash(`${fmtInt(passes.length)} passes found over ${countryUnit?.name ?? "the country"}.`);
      })
      .catch(() => {
        if (scanJob.current === job) scanJob.current = null;
      });
  };

  // ---- Tracks in the time bar --------------------------------------------------
  const countryTick = scenario === "country" && !scanResult ? Math.floor((snap?.simMs ?? 0) / 2000) : 0;
  const tracks = React.useMemo<TimeTrack[]>(() => {
    if (scenario === "reentry") {
      return shownEvents.slice(0, MAX_TRACK_ROWS).map((m) => {
        const e = m.ev;
        const color = RISK_COLORS[riskTone(e.risk)];
        const items: TimeTrack["items"] = e.history
          .filter((h) => h.productId !== e.productId)
          .map((h, k) => ({
            key: `${h.productId}-${k}`,
            start: h.windowStartMs,
            end: h.windowEndMs,
            color,
            faint: true,
            title: `Earlier EU SST prediction${h.publishMs ? ` (${fmtUtc(h.publishMs, false)})` : ""}: ${fmtUtc(h.windowStartMs, false)} – ${fmtUtc(h.windowEndMs, false)}`,
          }));
        items.push({
          key: "current",
          start: e.windowStartMs,
          end: e.windowEndMs,
          peak: e.epochMs,
          color,
          title: `${e.objectName}: ${fmtUtc(e.windowStartMs)} – ${fmtUtc(e.windowEndMs)}${e.epochMs ? `, nominal ${fmtUtc(e.epochMs)}` : ""} (double-click to jump)`,
        });
        return {
          id: e.eventId,
          label: e.objectName || e.cospar || e.eventId,
          sublabel: `${riskLabel(e.risk)} · ${e.cospar}${e.productType === "30drl" ? " · 30DRL" : ""}`,
          color,
          items,
          active: e.eventId === selectedEvent,
          onSelect: () => selectEvent(e.eventId, { fly: false }),
        };
      });
    }
    if (scenario === "country" && countryOv) {
      const passes = scanResult?.passes ?? countryOv.passLog();
      const byObject = new Map<number, CountryPass[]>();
      for (const p of passes) {
        const l = byObject.get(p.i);
        if (l) l.push(p);
        else byObject.set(p.i, [p]);
      }
      return Array.from(byObject.entries())
        .map(([i, list]) => ({ i, list, first: Math.min(...list.map((p) => p.startMs)) }))
        .sort((a, b) => a.first - b.first)
        .slice(0, MAX_TRACK_ROWS)
        .map(({ i, list }) => {
          const o = objects[i];
          return {
            id: `o${i}`,
            label: o?.name ?? `#${i}`,
            sublabel: `${o?.norad ?? ""} · ${list.length} pass${list.length > 1 ? "es" : ""}`,
            color: INSIDE_HEX,
            active: i === selected,
            onSelect: () => setSelected(i),
            items: list.map((p, k) => ({
              key: `${p.startMs}-${k}`,
              start: p.startMs,
              end: Math.max(p.endMs, p.startMs + 1000),
              color: INSIDE_HEX,
              title: `${o?.name}: ${fmtUtc(p.startMs)} – ${fmtUtc(p.endMs).slice(11)}, ${Math.round(p.minAltKm)}–${Math.round(p.maxAltKm)} km`,
            })),
          };
        });
    }
    if (scenario === "conjunction") {
      const rows: TimeTrack[] = analyses.map((a, k) => {
        const color = secondaryHex(k);
        const c = a.closest;
        const limit = c ? Math.max(100, c.rangeKm * 10) : 0;
        const w = Math.max(30e3, (a.endMs - a.startMs) / 500);
        const o = objects[a.secondary];
        return {
          id: `s${a.secondary}`,
          label: o?.name ?? `#${a.secondary}`,
          sublabel: c ? `closest ${fmtKm(c.rangeKm)}` : "no approach in the window",
          color,
          active: false,
          onSelect: () => c && goToConj(c.tMs),
          items: a.approaches
            .filter((ap) => ap.rangeKm <= limit)
            .slice(0, 200)
            .map((ap, j) => ({
              key: `${ap.tMs}-${j}`,
              start: ap.tMs - w,
              end: ap.tMs + w,
              peak: ap.tMs,
              color,
              faint: ap !== c,
              title: `${o?.name}: ${fmtKm(ap.rangeKm)} from the primary at ${fmtUtc(ap.tMs)} (double-click to jump)`,
            })),
        };
      });
      for (const m of shownConj.slice(0, 40)) {
        const e = m.ev;
        const color = "#ffd166";
        rows.push({
          id: `eu-${e.source}-${e.eventId}`,
          label: `${e.primary.name} ↔ ${e.secondary.name}`,
          sublabel: `EU SST L vs L · ${e.missKm === null ? "—" : fmtKm(e.missKm)}`,
          color,
          active: e.eventId === activeConj,
          onSelect: () => analyseEvent(m),
          items: [
            ...e.history
              .filter((h) => h.productId !== e.productId)
              .map((h, j) => ({
                key: `${h.productId}-${j}`,
                start: h.tcaMs - 10 * 60e3,
                end: h.tcaMs + 10 * 60e3,
                color,
                faint: true,
                title: `Earlier EU SST TCA${h.publishMs ? ` (${fmtUtc(h.publishMs, false)})` : ""}: ${fmtUtc(h.tcaMs)}, ${h.missKm === null ? "—" : fmtKm(h.missKm)}`,
              })),
            {
              key: "tca",
              start: e.tcaMs - 10 * 60e3,
              end: e.tcaMs + 10 * 60e3,
              peak: e.tcaMs,
              color,
              title: `EU SST TCA ${fmtUtc(e.tcaMs)}, miss ${e.missKm === null ? "—" : fmtKm(e.missKm)} (double-click to jump)`,
            },
          ],
        });
      }
      return rows;
    }
    if (scenario === "geo" && geoFor) {
      return [
        {
          id: "wf",
          label: "Waterfall window",
          sublabel: `${geoWf?.ids.length ?? 0} GEO objects`,
          color: "#4cc9f0",
          items: [{ key: "wf", start: geoFor[0], end: geoFor[1], color: "#4cc9f0", title: "Time span of the waterfall plot" }],
        },
      ];
    }
    if (scenario === "fragmentation" && fragEvent) {
      const E = fragEvent.epochMs;
      const rows: TimeTrack[] = [
        {
          id: "event",
          label: "Fragmentation",
          sublabel: `${fragEventName(fragEvent)} · EU SST`,
          color: BREAKUP_HEX,
          items: [{ key: "E", start: E - 5 * 60e3, end: E + 5 * 60e3, peak: E, color: BREAKUP_HEX, title: `Event epoch (EU SST): ${fmtUtc(E)} (double-click to jump)` }],
        },
      ];
      if (eventActive && fragSet) {
        const [a, b] = fragSet.info.span;
        rows.push({
          id: "sets",
          label: "Element sets",
          sublabel: `${snapshotLabel(fragSet.info.snapshot)} · Space-Track`,
          color: FRAGMENT_HEX,
          items: [
            {
              key: "sets",
              start: a,
              end: Math.max(b, a + 10 * 60e3),
              color: FRAGMENT_HEX,
              faint: true,
              title: `Epochs of the element sets on show: ${fmtUtc(a, false)} – ${fmtUtc(b, false)}. Positions are most accurate near them.`,
            },
          ],
        });
      }
      const reports = fragEvent.products.filter((r) => r.publishMs);
      if (reports.length) {
        rows.push({
          id: "reports",
          label: "EU SST reports",
          sublabel: `${reports.length} published`,
          color: OTHER_HEX,
          items: reports.map((r) => ({
            key: String(r.id),
            start: r.publishMs! - 30 * 60e3,
            end: r.publishMs! + 30 * 60e3,
            peak: r.publishMs!,
            color: OTHER_HEX,
            title: `${r.type ? `${r.type[0]}${r.type.slice(1).toLowerCase()}-term report` : "Report"} published ${fmtUtc(r.publishMs!, false)}${r.fragments !== null ? `: ${r.fragments} fragments` : ""}`,
          })),
        });
      }
      return rows;
    }
    if (scenario === "satran" && satranRun) {
      // One row per site (or per sensor of ours): the windows merged per kind (a SIGINT row is nearly continuous).
      const r = satranRun.result;
      const hm = (ms: number) => fmtUtc(ms).slice(11, 19);
      const mergedItems = (mine: { i: number; a: number; b: number; kind: SatranKind }[], verb: string) => {
        const items: TimeTrack["items"] = [];
        for (const k of SATRAN_KINDS) {
          const list = mine.filter((w) => w.kind === k);
          let p = 0;
          for (const [a, b] of union(list.map((w) => [w.a, w.b]))) {
            const names: string[] = [];
            let n = 0;
            for (; p < list.length && list[p].a <= b; p++) {
              n++;
              if (names.length < 3) names.push(objects[list[p].i]?.name ?? "");
            }
            items.push({
              key: `${k}-${a}`,
              start: a,
              end: Math.max(b, a + 1000),
              color: KIND_HEX[k],
              title: `${KIND_LABEL[k]} ${verb}: ${names.join(", ")}${n > names.length ? ` and ${n - names.length} more` : ""}, ${fmtUtc(a)} – ${hm(b)} (double-click to jump)`,
            });
          }
        }
        return items;
      };
      if (satranTrack) {
        const shown = r.sensors.filter((x) => satranShown.includes(x.id));
        const sum = trackSummary(r, satranPasses);
        return shown.map((sensor, j) => {
          const k = r.sensors.indexOf(sensor);
          return {
            id: `sensor-${sensor.id}`,
            label: sensor.name,
            sublabel:
              sensor.kind === "optical" && !sensor.darkSteps
                ? "never dark enough in the span"
                : `${fmtInt(sum.perSensor[k].passes)} passes · ${fmtInt(sum.perSensor[k].satellites)} satellites`,
            color: SITE_HEX,
            items: mergedItems(
              satranPasses.filter((w) => w.site === j),
              `seen by ${sensor.name}`
            ),
          };
        });
      }
      return r.sites.slice(0, MAX_TRACK_ROWS).map((site, j) => {
        const mine = satranWindows.filter((w) => w.site === j);
        const items = mergedItems(mine, `over ${site.name}`);
        const sum = siteSummary(mine, r.t0, r.t1, 30 * 60e3);
        return {
          id: `site-${j}`,
          label: site.name,
          sublabel: `${fmtInt(mine.length)} windows · ${Math.round(sum.coveredFraction * 100)}% observable`,
          color: SITE_HEX,
          items,
        };
      });
    }
    if (scenario === "sensor" && engine?.sensor && range && sensorCfg.kind === "radar") {
      // A radar observes day and night: only when the simulation runs.
      return snap?.sensor.startedMs
        ? [
            {
              id: "obs",
              label: "Observing",
              sublabel: "day and night",
              color: "#3ddc84",
              items: [{ key: "obs", start: snap.sensor.startedMs, end: Math.max(snap.simMs, snap.sensor.startedMs + 1000), color: "#3ddc84", title: "Sensor simulation running since" }],
            },
          ]
        : [];
    }
    if (scenario === "sensor" && engine?.sensor && range) {
      const ground = engine.sensor.ground;
      const limit = sensorCfg.maxSunElevationDeg * DEG;
      const span = range[1] - range[0];
      const step = Math.max(120e3, span / 500);
      const a = Math.floor((range[0] - span) / step) * step;
      const b = range[1] + span;
      const items: TimeTrack["items"] = [];
      let start: number | null = null;
      for (let t = a; t <= b; t += step) {
        const dark = sunElevationAt(ground, t) <= limit;
        if (dark && start === null) start = t;
        if (!dark && start !== null) {
          items.push({ key: `${start}`, start, end: t, color: "#4361ee", title: `Dark enough: ${fmtUtc(start, false)} – ${fmtUtc(t, false)}` });
          start = null;
        }
      }
      if (start !== null) items.push({ key: `${start}`, start, end: b, color: "#4361ee", title: `Dark enough from ${fmtUtc(start, false)}` });
      const rows: TimeTrack[] = [{ id: "dark", label: "Site dark", sublabel: `Sun below ${sensorCfg.maxSunElevationDeg}°`, color: "#4361ee", items }];
      if (snap?.sensor.startedMs) {
        rows.push({
          id: "obs",
          label: "Observing",
          color: "#3ddc84",
          items: [{ key: "obs", start: snap.sensor.startedMs, end: Math.max(snap.simMs, snap.sensor.startedMs + 1000), color: "#3ddc84", title: "Sensor simulation running since" }],
        });
      }
      return rows;
    }
    return [];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scenario, shownEvents, selectedEvent, selectEvent, countryOv, scanResult, countryTick, objects, selected, engine, range, sensorCfg.maxSunElevationDeg, sensorCfg.kind, sensorCfg.site, snap?.sensor.startedMs, analyses, shownConj, activeConj, geoFor, geoWf, fragEvent, eventActive, fragSet, satranRun, satranWindows, satranTrack, satranShown, satranPasses]);

  const tracksTitle =
    scenario === "reentry"
      ? "Re-entry windows (EU SST)"
      : scenario === "country"
        ? scanResult
          ? `Passes over ${countryUnit?.name ?? ""}`
          : `Passes over ${countryUnit?.name ?? ""} while playing`
        : scenario === "sensor"
          ? sensorCfg.site.name
          : scenario === "conjunction"
            ? "Close approaches to the primary · EU SST conjunctions"
            : scenario === "geo"
              ? "GEO"
              : scenario === "fragmentation"
                ? "Fragmentation (EU SST) · element sets (Space-Track)"
                : scenario === "satran" && satranRun
                  ? satranTrack
                    ? "Passes through our sensors' detection models (simulated)"
                    : `SATRAN windows per site (margin ±${satranRun.result.model.marginS} s)`
                  : undefined;

  // ---- Legend and capture caption -----------------------------------------------
  const scenarioLegend = React.useMemo<LegendEntry[] | null>(() => {
    if (scenario === "santa") {
      return [
        { color: SANTA_PAST_HEX, label: "Santa's route so far" },
        { color: SANTA_AHEAD_HEX, label: "Still to come (dashed)" },
        { color: SANTA_GIFT_HEX, label: "Presents delivered" },
      ];
    }
    if (scenario === "satran") {
      const out: LegendEntry[] = satranFilter.kinds.map((k) => ({
        color: KIND_HEX[k],
        label: `${KIND_LABEL[k]} (larger: ${satranTrack ? "our sensors detect it now" : "can observe a site now"})`,
      }));
      out.push({ color: SITE_HEX, label: satranTrack ? "Our sensors" : "Sites" });
      if (satranOthers === "dim") out.push({ color: "#8b98ab", label: "Other objects (dimmed)" });
      return out;
    }
    if (scenario === "country") {
      return [
        { color: INSIDE_HEX, label: `Over ${countryUnit?.name ?? "the country"} (< ${fmtInt(countrySettings.columnKm)} km)` },
        ...(countrySettings.others !== "hide" ? [{ color: "#8b98ab", label: countrySettings.others === "dim" ? "Other objects (dimmed)" : "Other objects" }] : []),
      ];
    }
    if (scenario === "reentry") {
      const tones = new Set<RiskTone>(shownEvents.map((m) => riskTone(m.ev.risk)));
      const out: LegendEntry[] = (["major", "medium", "minor", "na"] as RiskTone[])
        .filter((t) => tones.has(t))
        .map((t) => ({ color: RISK_COLORS[t], label: t === "na" ? "Risk n/a" : `${t[0].toUpperCase()}${t.slice(1)} risk` }));
      if (reSettings.showAois && selectedMatch) out.push({ color: AOI_HEX, label: "EU SST area of interest" });
      return out;
    }
    if (scenario === "conjunction" && conjSetup.primary !== null) {
      const out: LegendEntry[] = [{ color: PRIMARY_HEX, label: `${objects[conjSetup.primary]?.name ?? ""} (primary)` }];
      conjSetup.secondaries.forEach((i, k) => out.push({ color: secondaryHex(k), label: objects[i]?.name ?? String(i) }));
      return out;
    }
    if (scenario === "geo") {
      const out: LegendEntry[] =
        geoSettings.colorBy === "drift"
          ? [
              { color: DRIFT_HEX.kept, label: "Station-kept" },
              { color: DRIFT_HEX.east, label: "Drifting east" },
              { color: DRIFT_HEX.west, label: "Drifting west" },
            ]
          : legendEntries(display.colorMode, topCountries);
      if (geoInterest.length) out.push({ color: INTEREST_HEX, label: "Objects of interest (labelled)" });
      return out;
    }
    if (scenario === "fragmentation") {
      if (!eventActive || !fragSet) {
        return [
          { color: PARENT_HEX, label: "Parents of EU SST fragmentations (in orbit)" },
          { color: OTHER_HEX, label: "Other objects (dimmed)" },
        ];
      }
      // The colours change at the breakup: the parent's before and after, the fragments from it on.
      const parent = fragSet.parents[0] !== undefined ? objects[fragSet.parents[0]]?.name : null;
      const out: LegendEntry[] = parent
        ? [
            { color: INTACT_HEX, label: `${parent} before the breakup` },
            { color: PARENT_HEX, label: `${parent} after it (parent)` },
          ]
        : [];
      // (By period: the gradient below the legend, and in screenshots.)
      if (fragSettings.colorBy === "role") out.push({ color: FRAGMENT_HEX, label: "Fragments (white-hot at the breakup)" });
      if (fragSettings.others !== "hide" && fragSet.info.other) out.push({ color: OTHER_HEX, label: "Other pieces of the launch (dimmed after it)" });
      if (fragSettings.showBreakup && fragAtEvent) out.push({ color: BREAKUP_HEX, label: "Breakup point" });
      return out;
    }
    return null;
  }, [scenario, countryUnit, countrySettings.columnKm, countrySettings.others, shownEvents, reSettings.showAois, selectedMatch, conjSetup, objects, geoSettings.colorBy, geoInterest.length, display.colorMode, topCountries, eventActive, fragSet, fragSettings, fragAtEvent, satranFilter.kinds, satranOthers, satranTrack]);

  const captureSpec = (): OverlaySpec => {
    const t = SCENARIOS.find((s) => s.id === scenario)!;
    let title = t.label;
    let subtitle = "";
    let legend: LegendEntry[] = scenarioLegend ?? legendEntries(display.colorMode, topCountries);
    let gradient: OverlaySpec["gradient"] = null;
    if (scenario === "catalogue") {
      title = "Space object catalogue";
      subtitle = `${fmtInt(snap?.shown ?? 0)} objects · orbital data: Space-Track.org`;
    } else if ((scenario === "sensor" || scenario === "fragmentation") && reachOn) {
      const crit = reachView.criterion;
      const days = reachView.hours >= 48 ? `${Math.round(reachView.hours / 24)} days` : `${reachView.hours} h`;
      const counts = reachStats ? `${fmtInt(reachStats.inReach)} of ${fmtInt(reachStats.total)} objects` : "Objects";
      title = scenario === "fragmentation" && fragEvent ? `Sensor reach · ${sensorCfg.site.name} · ${fragEventName(fragEvent)}` : `Sensor reach · ${sensorPlace}`;
      subtitle =
        crit === "observed"
          ? `${counts} detected by the simulation up to ${fmtUtc(reachStartMs, false)} · orbital data: Space-Track.org`
          : `${counts} ${crit === "for" ? "in the field of regard" : "detectable"} in ${days} from ${fmtUtc(reachStartMs, false)} · orbital data: Space-Track.org`;
      legend = reachLegend;
    } else if (scenario === "sensor") {
      title = `${sensorKindLabel} · ${sensorPlace}${sensorCfg.kind === "radar" ? " (proposed)" : ""}`;
      subtitle = `${fmtInt(observedCount)} objects observed`;
      legend = [
        { color: "#5d6878", label: "Not yet observed" },
        { color: "#ffe066", label: "Detectable now" },
        { color: "#3ddc84", label: "Observed" },
      ];
    } else if (scenario === "santa") {
      title = `Santa's flight · Christmas Eve ${santaRoute?.year ?? ""}`;
      subtitle = "Just for fun: a route of our own (Natural Earth towns and cities, each after its local midnight), not NORAD's data";
    } else if (scenario === "satran") {
      const names = satranTrack ? satranSensorMarks.map((x) => x.name) : satranSites.filter((x) => x.enabled).map((x) => x.name);
      title = `SATRAN${satranTrack ? " · our sensors" : ""}${names.length ? ` · ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` +${names.length - 3}` : ""}` : ""}`;
      subtitle = `${fmtInt(satranSats.length)} satellites (${satranFilter.kinds.map((k) => KIND_LABEL[k]).join(", ")}) · indicative, open sources: GCAT purposes, Space-Track orbits${satranTrack ? "; simulated sensors, not real observations" : ""}`;
    } else if (scenario === "country") {
      title = `Overflights · ${countryUnit?.name ?? ""}`;
      subtitle = `Objects below ${fmtInt(countrySettings.columnKm)} km over ${countryUnit?.name ?? "the country"} · orbital data: Space-Track.org`;
    } else if (scenario === "reentry") {
      const e = selectedMatch?.ev;
      title = e ? `Re-entry · ${e.objectName}` : "Re-entry predictions";
      subtitle = e
        ? `${e.cospar} | ${e.norad ?? "—"} · window ${fmtUtc(e.windowStartMs, false)} – ${fmtUtc(e.windowEndMs, false).slice(11)} · ${riskLabel(e.risk)} · data: EU SST`
        : `${shownEvents.length} events · data: EU SST`;
      if (e && reSettings.showCorridor) gradient = { css: rampStops(), from: "lower", to: "higher", label: "re-entry probability" };
    } else if (scenario === "conjunction") {
      const pName = conjSetup.primary !== null ? (objects[conjSetup.primary]?.name ?? "") : "";
      const c = overallClosest(analyses);
      title = pName ? `Conjunction · ${pName}${conjSetup.secondaries.length === 1 ? ` ↔ ${objects[conjSetup.secondaries[0]]?.name ?? ""}` : ""}` : "Conjunctions";
      subtitle = c
        ? `closest approach ${fmtKm(c.ap.rangeKm)} at ${fmtUtc(c.ap.tMs)} · SGP4, orbital data: Space-Track.org${sourceEvent ? " · event: EU SST" : ""}`
        : "orbital data: Space-Track.org";
    } else if (scenario === "geo") {
      title = "GEO belt";
      subtitle = `${fmtInt(snap?.shown ?? 0)} objects · ${fmtLon(geoLon[0])} – ${fmtLon(geoLon[1])} · orbital data: Space-Track.org`;
    } else if (scenario === "fragmentation") {
      if (fragEvent && eventActive && fragSet) {
        const i = fragSet.info;
        title = `Fragmentation · ${fragEventName(fragEvent)}`;
        subtitle = `${fragEvent.parents[0]?.cospar ?? ""} · event ${fmtUtc(fragEvent.epochMs, false)} · ${fmtInt(i.fragments)} fragments${
          fragEvent.fragments !== null ? ` (EU SST: ${fmtInt(fragEvent.fragments)})` : ""
        } · ${i.source === "history" ? `element sets ${snapshotLabel(i.snapshot).toLowerCase()}` : "today's element sets"}: Space-Track.org · event: EU SST`;
        if (fragSettings.colorBy === "period") gradient = { css: [SHORTER_HEX, SAME_HEX, LONGER_HEX], from: "shorter", to: "longer", label: "fragment period vs. parent" };
      } else {
        title = "Fragmentation events";
        subtitle = `${fmtInt(fragEvents.length)} events · data: EU SST · orbital data: Space-Track.org`;
      }
    }
    return { enabled: true, title, subtitle, legend, gradient };
  };

  const takeScreenshot = async () => {
    if (!engine || busy) return;
    setBusy("Saving screenshot…");
    try {
      const blob = await screenshot(engine, captureSpec(), "window");
      const name = `ssc-${scenario}-${fileStamp(engine.simMs())}.png`;
      downloadBlob(blob, name);
      flash(`Saved ${name}`);
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e), false);
    } finally {
      setBusy(null);
    }
  };

  const stopLive = async () => {
    if (!live) return;
    try {
      const { blob, extension } = await live.rec.stop();
      const name = `ssc-${scenario}-${fileStamp(Date.now())}-live.${extension}`;
      downloadBlob(blob, name);
      flash(`Saved ${name} (${(blob.size / 1e6).toFixed(1)} MB)`);
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e), false);
    } finally {
      setLive(null);
    }
  };

  // ---- Keyboard ------------------------------------------------------------------
  const reachScreen = (scenario === "sensor" || (scenario === "fragmentation" && eventActive)) && reachOn;
  const keyState = React.useRef({ movieOpen, busy, play, reachScreen });
  keyState.current = { movieOpen, busy, play, reachScreen };
  React.useEffect(() => {
    if (!engine) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = keyState.current;
      if (k.movieOpen || k.busy) return;
      if (k.reachScreen && e.key !== "Escape") return; // the reach screen keeps the clock stopped
      const clock = engine.viewer.clock;
      const step = Math.max(1000, Math.abs(clock.multiplier) * 1000) * (e.shiftKey ? 10 : 1);
      const now = engine.simMs();
      switch (e.key) {
        case " ":
          if (t.tagName === "BUTTON") return;
          e.preventDefault();
          engine.setPlaying(!clock.shouldAnimate);
          break;
        case "k":
        case "K":
          engine.setPlaying(false);
          break;
        case "l":
        case "L":
          k.play(1);
          break;
        case "j":
        case "J":
          k.play(-1);
          break;
        case "ArrowRight":
          e.preventDefault();
          engine.setTime(now + step);
          break;
        case "ArrowLeft":
          e.preventDefault();
          engine.setTime(now - step);
          break;
        case "i":
        case "I":
          setInOut(([, o]) => [now, o !== null && o > now ? o : null]);
          break;
        case "o":
        case "O":
          setInOut(([i]) => [i !== null && i < now ? i : null, now]);
          break;
        case "Escape":
          setSelected(null);
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [engine]);

  // ---- Render ----------------------------------------------------------------------
  const sensorActive = !!snap?.sensor.active;
  const sensorShown = sensorActive && scenario === "sensor";
  const swatch = React.useCallback(
    (o: Catalog["objects"][number]) => {
      const s = engine?.sensor;
      if (sensorShown && s) return s.detectedNow[o.index] ? "#ffe066" : s.observed[o.index] ? "#3ddc84" : "#5d6878";
      return baseColor(o, display.colorMode, topCountries);
    },
    [engine, sensorShown, display.colorMode, topCountries]
  );

  const selectedObj = catalog && selected !== null ? catalog.objects[selected] : null;
  const hoverObj = catalog && hover ? catalog.objects[hover.i] : null;
  const scenarioInfo = SCENARIOS.find((s) => s.id === scenario)!;
  const tabs = scenario === "catalogue" ? BASE_TABS : [{ id: "scenario" as Tab, label: scenarioInfo.short }, ...BASE_TABS];
  const profileShown = scenario === "country" && !!countryOv && showProfile && !flat;
  const ricShown = scenario === "conjunction" && !!conjOv && showRic && conjSetup.primary !== null;
  const waterfallShown = scenario === "geo" && !!geoOv && showWaterfall;
  const gabbardShown = scenario === "fragmentation" && eventActive && !!fragOv && showGabbard && !reachOn;
  const plotShown = ricShown || waterfallShown || gabbardShown;
  // The main catalogue's age (an event's element sets are meant to be old).
  const catalogAgeMs = mainCatalog && !eventActive ? nowMin * 60000 - mainCatalog.medianEpochMs : 0;
  const eusstTone = eusstAgeTone(eusst.dataset, nowMin * 60000);

  // Where the data on screen comes from, and how old it is (bottom left, every screen).
  const dataSources: DataSource[] = [];
  const eusstMs = eusst.dataset ? Date.parse(eusst.dataset.generated) : null;
  if (scenario === "fragmentation" && eventActive && fragSet) {
    const i = fragSet.info;
    if (i.source === "history" && fragFile) {
      dataSources.push({
        key: "orbits",
        label: "Orbits",
        value: `Space-Track element-set history, ${snapshotLabel(i.snapshot).toLowerCase()}`,
        short: "Space-Track history",
        timeMs: Date.parse(fragFile.downloaded),
        detail: `Element sets from ${fmtUtc(i.span[0], false)} to ${fmtUtc(i.span[1], false)}; the age is that of the download, stored on this site.${
          i.fromToday ? ` ${fmtInt(i.fromToday)} fragments catalogued later use today's element sets.` : ""
        }${
          i.anchor && fragSettings.anchor
            ? ` Model: near the event, ${fmtInt(i.anchor.anchored)} fragments are shifted along their own orbits (up to ${fmtShiftMin(i.anchor.maxShiftMin)}) to start at the breakup point.`
            : ""
        }`,
      });
    } else {
      dataSources.push({
        key: "orbits",
        label: "Orbits",
        value: "Today's Space-Track catalogue (fallback: not the orbits at the time of the event)",
        short: "Space-Track today (fallback)",
        timeMs: mainCatalog?.generated ? Date.parse(mainCatalog.generated) : null,
        detail: "Download the event's element-set history from Space-Track in the Fragmentations tab for the orbits as they were.",
        tone: "warn",
      });
    }
  } else if (mainCatalog) {
    dataSources.push({
      key: "orbits",
      label: "Orbits",
      value: "Space-Track GP catalogue",
      short: "Space-Track",
      timeMs: mainCatalog.medianEpochMs,
      detail: `${fmtInt(mainCatalog.objects.length)} objects${mainCatalog.generated ? `, downloaded ${fmtUtc(Date.parse(mainCatalog.generated), false)}` : ""}. The age is that of the median element-set epoch.`,
      tone: catalogAgeMs > CATALOG_OLD_MS ? "warn" : "ok",
    });
  }
  if (scenario === "reentry" || scenario === "conjunction" || scenario === "fragmentation") {
    const what = scenario === "reentry" ? "Re-entry predictions" : scenario === "conjunction" ? "Large vs. Large conjunctions" : "Fragmentation events";
    const service = scenario === "reentry" ? "EU SST Re-entry service" : scenario === "conjunction" ? "EU SST Large vs. Large service" : "EU SST Fragmentation service";
    dataSources.push({
      key: "eusst",
      label: what,
      value: service,
      short: "EU SST",
      timeMs: eusstMs,
      detail: eusst.dataset ? "Stored on this site; the age is that of the last EU SST update." : "Not loaded.",
      tone: !eusst.dataset ? "bad" : eusstTone,
    });
  }
  if (scenario === "santa") {
    dataSources.push({
      key: "santa",
      label: "Santa's route",
      value: "A model of our own: Natural Earth populated places (public domain), each visited after its local midnight. Not NORAD's data.",
      short: "Santa model",
      timeMs: null,
    });
  }
  if (scenario === "satran") {
    const l = satranData.list;
    dataSources.push({
      key: "gcat",
      label: "Satellite purposes",
      value: "GCAT payload catalogue (J. McDowell, planet4589.org, CC-BY-4.0)",
      short: "GCAT",
      timeMs: l ? Date.parse(l.generated) : null,
      detail: l
        ? `${fmtInt(l.rows.length)} operating imaging, radar, SIGINT and early-warning payloads${l.gcatUpdated ? ` (GCAT of ${l.gcatUpdated})` : ""}; stored on this site, the age is that of the download.`
        : "Not downloaded yet: Update at the top of the SATRAN tab.",
      tone: l ? "ok" : "bad",
    });
    dataSources.push(
      satranTrack
        ? {
            key: "satran",
            label: "Passes",
            value: "The Sensor tab's models of our sensors (simulated, not real observations) and SGP4, computed in this browser",
            short: "Sensor models",
          }
        : {
            key: "satran",
            label: "Windows",
            value: "Generic sensor models and SGP4, computed in this browser (indicative, not an official SATRAN product)",
            short: "SATRAN model",
          }
    );
  }
  if (scenario === "country" || scenario === "reentry") dataSources.push({ key: "borders", label: "Borders", value: "Natural Earth 1:10m (simplified)", short: "Natural Earth" });
  if (scenario === "sensor" || reachScreen) {
    dataSources.push({
      key: "sensor",
      label: "Sensor",
      value:
        sensorCfg.kind === "radar"
          ? `Simulated radar at ${sensorCfg.site.name}, a proposed design (a model, not real observations)`
          : `Simulated optical sensor at ${sensorCfg.site.name} (a model, not real observations)`,
      short: "Sensor model",
    });
  }

  frameScenario.current = () => {
    if (!engine) return;
    if (scenario === "country") countryOv?.flyTo(flat ? "top" : "side", countryLocked);
    else if (scenario === "sensor") engine.flyToSensor();
    else if (scenario === "reentry" && selectedMatch) reentryOv?.flyToSelected();
    else if (scenario === "conjunction" && conjSetup.primary !== null) conjOv?.flyToPrimary();
    else if (scenario === "geo") geoOv?.flyToLonRange(geoLon, flat);
    else if (scenario === "fragmentation" && fragAtEvent && fragOv?.breakup) fragOv.flyToBreakup(flat);
    else if (scenario === "satran" && satranMarks.length) satranOv?.flyToSites(flat);
    else if (scenario === "santa" && santaOv) santaOv.flyToSanta();
    else engine.flyHome();
  };

  const mapSecond =
    scenario === "country"
      ? { icon: "flag" as const, title: `View ${countryUnit?.name ?? "the country"}`, onClick: () => countryOv?.flyTo("side", countryLocked) }
      : scenario === "reentry"
        ? { icon: "target" as const, title: "Fly to the selected re-entry", onClick: () => reentryOv?.flyToSelected(), disabled: !selectedMatch }
        : scenario === "conjunction"
          ? { icon: "target" as const, title: "Fly to the primary", onClick: () => conjOv?.flyToPrimary(), disabled: conjSetup.primary === null }
          : scenario === "geo"
            ? { icon: "target" as const, title: "Show the plot's longitudes of the GEO belt", onClick: () => geoOv?.flyToLonRange(geoLon, flat) }
            : scenario === "fragmentation"
              ? { icon: "target" as const, title: "View the breakup point", onClick: () => fragOv?.flyToBreakup(flat), disabled: !fragAtEvent || !fragOv?.breakup }
              : scenario === "satran"
                ? { icon: "target" as const, title: satranTrack ? "View our sensors" : "View the SATRAN sites", onClick: () => satranOv?.flyToSites(flat), disabled: !satranMarks.length }
                : scenario === "santa"
                  ? { icon: "target" as const, title: "Fly to Santa", onClick: () => santaOv?.flyToSanta(), disabled: !santaOv }
                  : { icon: "telescope" as const, title: `Sensor view (${sensorCfg.site.name})`, onClick: () => engine?.flyToSensor() };

  return (
    <div className={`app${movieOpen ? " app--framing" : ""}${plotShown ? " app--plot" : ""}`}>
      <div ref={containerRef} className="viewer" />

      {status.phase !== "ready" && (
        <div className="splash">
          <div className="splash__card glass">
            {/* eslint-disable-next-line @next/next/no-img-element -- tiny static logo */}
            <img src="/ssc-logo.png" alt="" width={72} height={72} />
            <h1>Belgian Space Security Centre</h1>
            {status.phase === "loading" ? (
              <p>
                <span className="spinner" /> {status.text}
              </p>
            ) : (
              <p className="ui-warn">Could not start: {status.text}</p>
            )}
          </div>
        </div>
      )}

      {catalog && (
        <>
          <ScenarioBar
            value={scenario}
            onChange={changeScenario}
            badges={{
              ...(currentEventCount ? { reentry: String(currentEventCount) } : {}),
              ...(upcomingConj ? { conjunction: String(upcomingConj) } : {}),
            }}
          />

          <aside className={`sidebar glass${panelOpen ? "" : " is-collapsed"}`}>
            <header className="sidebar__head">
              {/* eslint-disable-next-line @next/next/no-img-element -- tiny static logo */}
              <img src="/ssc-logo.png" alt="SSC logo" width={44} height={44} />
              <div className="sidebar__title">
                <h1>{scenario === "catalogue" ? "Space Object Catalogue" : scenarioInfo.label}</h1>
                <p>Belgian Space Security Centre</p>
              </div>
              <button
                type="button"
                className="sidebar__collapse"
                onClick={() => setPanelOpen(!panelOpen)}
                aria-label={panelOpen ? "Collapse panel" : "Expand panel"}
              >
                {panelOpen ? "‹" : "›"}
              </button>
            </header>
            {panelOpen && (
              <>
                <div className="sidebar__status">
                  <span>
                    <b>{fmtInt(snap?.shown ?? 0)}</b> objects
                  </span>
                  <span>{snap?.backend ?? "—"}</span>
                  <span>{snap ? `${Math.round(snap.fps)} fps` : ""}</span>
                  {sensorShown && (
                    <span className="sidebar__status-sensor">
                      <span className={`ui-dot ${snap?.sensor.running ? "is-live" : ""}`} />
                      {fmtInt(observedCount)} observed
                    </span>
                  )}
                  {catalogAgeMs > CATALOG_OLD_MS && (
                    <button
                      type="button"
                      className="sidebar__status-warn"
                      onClick={() => setTab("data")}
                      title={`The median element set epoch is ${fmtUtc(mainCatalog?.medianEpochMs ?? 0, false)}: positions get less accurate with age. Update the catalogue in the Data tab.`}
                    >
                      ⚠ elements {fmtDuration(catalogAgeMs)} old
                    </button>
                  )}
                  {(scenario === "reentry" || scenario === "conjunction" || scenario === "fragmentation") && eusst.dataset && eusstTone !== "ok" && (
                    <button
                      type="button"
                      className={`sidebar__status-warn${eusstTone === "bad" ? " is-bad" : ""}`}
                      onClick={() => setTab("scenario")}
                      title="EU SST predictions change with every new product. Update them at the top of this tab."
                    >
                      ⚠ EU SST data {fmtDuration(Date.now() - Date.parse(eusst.dataset.generated))} old
                    </button>
                  )}
                  {scenario === "country" && countryOv && (
                    <span className="sidebar__status-country">
                      <span className="ui-dot" style={{ background: INSIDE_HEX }} />
                      {fmtInt(countryOv.nowInside().length)} over {countryUnit?.id}
                    </span>
                  )}
                  {scenario === "satran" && satranOv && satranRun && (
                    <span
                      className="sidebar__status-country"
                      title={satranTrack ? "Selected satellites one of our sensors can detect now (simulated)" : "Selected satellites that can observe one of the sites now"}
                    >
                      <span className="ui-dot" style={{ background: KIND_HEX[satranFilter.kinds[0] ?? "optical"] }} />
                      {fmtInt(satranOv.inViewNow().length)} {satranTrack ? "detectable" : "in view"}
                    </span>
                  )}
                </div>
                <nav className="tabs" role="tablist" style={{ gridTemplateColumns: `repeat(${tabs.length}, 1fr)` }}>
                  {tabs.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      role="tab"
                      aria-selected={tab === t.id}
                      className={`${tab === t.id ? "is-active" : ""}${t.id === "scenario" ? " tabs__scenario" : ""}`}
                      onClick={() => setTab(t.id)}
                    >
                      {t.label}
                    </button>
                  ))}
                </nav>
                <div className={`sidebar__body sidebar__body--${tab === "scenario" ? scenario : tab}`}>
                  {tab === "scenario" && scenario === "sensor" && (
                    <SensorPanel
                      sensorId={sensorId}
                      onSensor={selectSensor}
                      cfg={sensorCfg}
                      onCfg={setSensorCfg}
                      view={sensorView}
                      onView={(v) => setSensorView((prev) => ({ ...prev, ...v }))}
                      odEnabled={odEnabled}
                      onOd={setOdEnabled}
                      snap={snap}
                      nextDarkMs={nextDark}
                      onStart={() => engine?.startSensor()}
                      onPause={() => engine?.pauseSensor()}
                      onReset={() => engine?.resetSensor()}
                      onJumpDark={() => nextDark && engine?.setTime(nextDark)}
                      onViewSensor={() => engine?.flyToSensor()}
                      orbitMode={orbitMode}
                      onOrbitMode={setOrbitMode}
                      reach={{
                        on: reachOn,
                        onOpen: openReach,
                        onClose: closeReach,
                        view: reachView,
                        onView: (v) => setReachView((prev) => ({ ...prev, ...v })),
                        startMs: reachStartMs,
                        scan: reachScan ? { ...reachScan.scan, done: reachScan.done } : null,
                        stats: reachStats,
                        onJumpDark: reachJumpDark,
                      }}
                    />
                  )}
                  {tab === "scenario" && scenario === "country" && (
                    <CountryPanel
                      flat={flat}
                      units={units}
                      unitsError={unitsError}
                      unitId={countryUnit?.id ?? countryId}
                      onUnit={setCountryId}
                      settings={countrySettings}
                      onSettings={(s) => setCountrySettings((prev) => ({ ...prev, ...s }))}
                      overlay={countryOv}
                      objects={objects}
                      tick={countryOv?.revision ?? 0}
                      selected={selected}
                      onSelect={setSelected}
                      onTime={(ms) => engine?.setTime(ms)}
                      locked={countryLocked}
                      onLocked={(v) => {
                        setCountryLocked(v);
                        countryOv?.setLocked(v);
                      }}
                      onView={(v) => countryOv?.flyTo(v, countryLocked)}
                      showProfile={showProfile}
                      onProfile={setShowProfile}
                      scanRange={[Math.min(...markRange), Math.max(...markRange)]}
                      scanning={snap?.scanning ?? null}
                      onScan={startScan}
                      onCancelScan={() => {
                        scanJob.current?.cancel();
                        scanJob.current = null;
                      }}
                      scanPasses={scanResult?.passes ?? null}
                      scanRangeDone={scanResult?.range ?? null}
                      orbitMode={orbitMode}
                      onOrbitMode={setOrbitMode}
                    />
                  )}
                  {tab === "scenario" && scenario === "satran" && (
                    <SatranPanel
                      data={satranData}
                      onReloadData={loadSatranData}
                      candidates={satranCands}
                      selectedSats={satranSats}
                      filter={satranFilter}
                      onFilter={(f) => setSatranFilter((prev) => ({ ...prev, ...f }))}
                      model={satranModel}
                      onModel={(m) => setSatranModel((prev) => ({ ...prev, ...m }))}
                      sites={satranSites}
                      onSites={setSatranSites}
                      spanH={satranSpanH}
                      onSpanH={setSatranSpanH}
                      result={satranRun?.result ?? null}
                      windows={satranWindows}
                      stale={!!satranRun && satranRun.key !== satranKey}
                      progress={satranProgress}
                      error={satranError}
                      onCompute={computeSatran}
                      onCancel={cancelSatran}
                      objects={objects}
                      simMs={snap?.simMs ?? Date.now()}
                      onWindow={goToSatranWindow}
                      picking={groundPicking}
                      onPick={pickGround}
                      others={satranOthers}
                      onOthers={setSatranOthers}
                      onViewSites={() => satranOv?.flyToSites(flat)}
                      inViewNow={satranOv?.inViewNow().length ?? 0}
                      mode={satranMode}
                      onMode={setSatranMode}
                      sensors={SENSORS.map((x) => ({ id: x.id, config: sensorCfgs[x.id] }))}
                      shownSensors={satranShown}
                      onShownSensors={setSatranShown}
                      onEditSensor={(id) => {
                        selectSensor(id);
                        changeScenario("sensor");
                      }}
                      passes={satranPasses}
                      before={satranBefore}
                      freshH={satranFreshH}
                      onFreshH={setSatranFreshH}
                      lines={satranLines}
                      onLines={setSatranLines}
                      rings={satranRings}
                      onRings={setSatranRings}
                      strips={satranStrips}
                      onStrips={setSatranStrips}
                      units={units}
                      unitsError={unitsError}
                      areasReady={satranAreasReady}
                      overrides={satranOverrides}
                      onOverrides={setSatranOverrides}
                      gcatSats={satranGcat}
                      selectedIndex={selected}
                    />
                  )}
                  {tab === "scenario" && scenario === "santa" && (
                    <SantaPanel
                      route={santaRoute}
                      error={santaError}
                      simMs={snap?.simMs ?? Date.now()}
                      playing={snap?.playing ?? false}
                      multiplier={snap?.multiplier ?? 1}
                      overhead={santaOv ? santaOv.overhead : null}
                      iss={santaIss}
                      follow={santaFollow}
                      onFollow={setSantaFollow}
                      showSats={santaSats}
                      onShowSats={setSantaSats}
                      showAhead={santaAhead}
                      onShowAhead={setSantaAhead}
                      onLive={santaLive}
                      onReplay={santaReplay}
                      onSpeed={(m) => engine?.setMultiplier(m)}
                      onBelgium={santaBelgium}
                      onFly={() => santaOv?.flyToSanta()}
                    />
                  )}
                  {tab === "scenario" && scenario === "reentry" && (
                    <ReentryPanel
                      state={eusst}
                      onReload={loadEusst}
                      events={shownEvents}
                      totalEvents={allMatched.length}
                      filters={reFilters}
                      onFilters={setReFilters}
                      selectedId={selectedEvent}
                      onSelect={(id) => selectEvent(id)}
                      settings={reSettings}
                      onSettings={(s) => setReSettings((prev) => ({ ...prev, ...s }))}
                      info={reentryOv?.corridorInfo() ?? null}
                      objects={objects}
                      onFocus={focusEvent}
                      onFly={() => reentryOv?.flyToSelected()}
                      orbitMode={orbitMode}
                      onOrbitMode={setOrbitMode}
                    />
                  )}
                  {tab === "scenario" && scenario === "conjunction" && (
                    <ConjunctionPanel
                      state={eusst}
                      onReload={loadEusst}
                      events={shownConj}
                      totalEvents={conjEvents.length}
                      listMode={conjList}
                      onListMode={setConjList}
                      activeEvent={activeConj}
                      onAnalyse={analyseEvent}
                      objects={objects}
                      selected={selected}
                      setup={conjSetup}
                      onSetup={setConjSetupManual}
                      analyses={analyses}
                      sourceEvent={sourceEvent}
                      onGoTo={goToConj}
                      onPlayEncounter={playEncounter}
                      markRange={[Math.min(...markRange), Math.max(...markRange)]}
                      settings={conjSettings}
                      onSettings={(v) => setConjSettings((prev) => ({ ...prev, ...v }))}
                      showPlot={showRic}
                      onShowPlot={setShowRic}
                      cameraLocked={camLocked}
                      onCamera={(view) => {
                        if (view) lockRic(view);
                        else {
                          conjOv?.unlockCamera();
                          conjOv?.flyToPrimary();
                        }
                      }}
                      onFlyPrimary={() => conjOv?.flyToPrimary()}
                      flat={flat}
                      orbitMode={orbitMode}
                      onOrbitMode={setOrbitMode}
                      simMs={snap?.simMs ?? Date.now()}
                    />
                  )}
                  {tab === "scenario" && scenario === "geo" && (
                    <GeoPanel
                      waterfall={geoWf}
                      progress={geoProgress}
                      error={geoError}
                      computedFor={geoFor}
                      spec={geoSpec}
                      onSpec={setGeoSpec}
                      onCompute={() => geoOv && computeGeo(geoOv)}
                      objects={objects}
                      geoMask={geoOv?.isGeo ?? null}
                      geoCount={geoOv?.geoIds.length ?? 0}
                      interest={geoInterest}
                      onInterest={setGeoInterest}
                      selected={selected}
                      onSelect={setSelected}
                      settings={geoSettings}
                      onSettings={(v) => setGeoSettings((prev) => ({ ...prev, ...v }))}
                      lonRange={geoLon}
                      onLonRange={setGeoLon}
                      onShow3d={() => geoOv?.flyToLonRange(geoLon, flat)}
                      showPlot={showWaterfall}
                      onShowPlot={setShowWaterfall}
                      orbitMode={orbitMode}
                      onOrbitMode={setOrbitMode}
                      simMs={snap?.simMs ?? Date.now()}
                    />
                  )}
                  {tab === "scenario" && scenario === "fragmentation" && (
                    <FragmentationPanel
                      state={eusst}
                      onReload={loadEusst}
                      events={fragEvents}
                      store={fragStore}
                      onStoreReload={loadFragStore}
                      selectedId={fragEventId}
                      onSelect={selectFragEvent}
                      history={fragHistory.eventId === fragEventId ? fragHistory : { loading: !!fragEventId, error: null, file: null }}
                      onHistoryDownloaded={() => {
                        void loadFragStore();
                        if (fragEventId) void loadFragHistory(fragEventId, true);
                      }}
                      set={eventActive && fragSet ? fragSet.info : null}
                      building={fragBuilding}
                      setError={fragError}
                      snapshot={fragSnap}
                      onSnapshot={setFragSnapshot}
                      catalogAgeText={mainCatalog ? `element sets ${fmtDuration(nowMin * 60000 - mainCatalog.medianEpochMs)} old` : ""}
                      settings={fragSettings}
                      onSettings={(v) => setFragSettings((prev) => ({ ...prev, ...v }))}
                      breakup={fragAtEvent ? (fragOv?.breakup ?? null) : null}
                      onGoToEvent={() => fragAction("goto")}
                      onReplay={(span) => fragAction(span)}
                      onFlyBreakup={() => fragOv?.flyToBreakup(flat)}
                      follow={follow}
                      onFollow={(v) => {
                        if (v && fragSet?.parents[0] !== undefined && selected !== fragSet.parents[0]) setSelected(fragSet.parents[0]);
                        setFollow(v);
                      }}
                      showPlot={showGabbard}
                      onShowPlot={setShowGabbard}
                      plotKind={fragPlot}
                      onPlotKind={setFragPlot}
                      orbitMode={orbitMode}
                      onOrbitMode={setOrbitMode}
                      reach={{
                        on: reachOn,
                        onOpen: openReach,
                        onClose: closeReach,
                        view: reachView,
                        onView: (v) => setReachView((prev) => ({ ...prev, ...v })),
                        startMs: reachStartMs,
                        scan: reachScan ? { ...reachScan.scan, done: reachScan.done } : null,
                        stats: reachStats,
                        onJumpDark: reachJumpDark,
                      }}
                      snap={snap}
                      sensorCfg={sensorCfg}
                      sensorId={sensorId}
                      onSensor={selectSensor}
                      nextDarkMs={nextDark}
                    />
                  )}
                  {tab === "objects" && filterResult && (
                    <ObjectsPanel
                      catalog={catalog}
                      countries={countries}
                      filters={filters}
                      onFilters={setFilters}
                      indices={filterResult.indices}
                      selected={selected}
                      onSelect={setSelected}
                      observed={engine?.sensor?.observed}
                      lastSeen={engine?.sensor?.lastSeenMs}
                      sensorActive={sensorShown}
                      swatch={swatch}
                      tick={observedCount}
                      mine={myObjects}
                      onMine={setMyObjects}
                      mineLabels={myLabels}
                      onMineLabels={setMyLabels}
                      mineMissing={myMissing}
                    />
                  )}
                  {tab === "display" && (
                    <DisplayPanel
                      display={display}
                      baseMaps={engine?.availableBaseMaps ?? ["natural"]}
                      onDisplay={(d) => setDisplay((prev) => ({ ...prev, ...d }))}
                      onHome={() => engine?.flyHome()}
                      view={{ label: mapSecond.title, onClick: mapSecond.onClick }}
                      scenario={scenario}
                      orbitMode={orbitMode}
                      onOrbitMode={setOrbitMode}
                      viewMode={viewMode}
                      onViewMode={setViewMode}
                    />
                  )}
                  {tab === "data" && (
                    <DataPanel
                      tokenRequired={eusst.updateTokenRequired}
                      catalog={mainCatalog ?? catalog}
                      snap={snap}
                      backendPref={backendPref}
                      onBackend={(b) => {
                        setBackendPref(b);
                        // The main catalogue only: an event's objects stay on the CPU (see the event set's build).
                        const main = mainPropRef.current;
                        if (main && engine?.propagator === main) void engine.setBackend(b);
                        else if (main) void main.setBackend(b);
                      }}
                    />
                  )}
                </div>
              </>
            )}
          </aside>

          <MapTools
            onHome={() => {
              engine?.flyHome();
              if (scenario === "country") setCountryLocked(false);
            }}
            second={mapSecond}
            viewMode={viewMode}
            onViewMode={setViewMode}
          />

          {banner && (
            <div className="banner glass" role="status">
              <span>{banner}</span>
              <button type="button" className="ui-close" onClick={() => setBanner(null)} aria-label="Dismiss">
                ×
              </button>
            </div>
          )}

          {selectedObj && (
            <ObjectCard
              object={selectedObj}
              details={snap?.selected ?? null}
              simMs={snap?.simMs ?? Date.now()}
              follow={follow}
              onFollow={(v) => {
                if (v && scenario === "country") setCountryLocked(false);
                setFollow(v);
              }}
              onFlyTo={() => engine?.flyToSelected()}
              onClose={() => setSelected(null)}
              showSensor={scenario === "sensor" || scenario === "catalogue"}
              sensorName={sensorCfg.site.name}
              sensorRangeKm={[sensorCfg.site.minRangeKm, sensorCfg.site.maxRangeKm]}
            />
          )}

          {profileShown && countryOv && (
            <ProfilePanel overlay={countryOv} objects={objects} selected={selected} onSelect={setSelected} onClose={() => setShowProfile(false)} />
          )}

          {ricShown && engine && conjSetup.primary !== null && (
            <RicPlot
              analyses={analyses}
              objects={objects}
              primary={conjSetup.primary}
              window={conjSetup.window}
              getTime={simNow}
              onTime={(ms) => engine.setTime(ms)}
              onClose={() => setShowRic(false)}
              onView3d={flat ? null : (view, rangeKm) => lockRic(view, rangeKm)}
              cameraLocked={camLocked}
              revision={conjRev}
            />
          )}

          {waterfallShown && engine && (
            <WaterfallPlot
              waterfall={geoWf}
              revision={geoOv?.revision ?? 0}
              progress={geoProgress}
              objects={objects}
              interest={geoInterest}
              selected={selected}
              colorOf={geoColorOf}
              colorKey={`${geoSettings.colorBy}|${display.colorMode}|${topCountries.join(",")}`}
              others={geoSettings.others}
              onOthers={(others) => setGeoSettings((prev) => ({ ...prev, others }))}
              lonRange={geoLon}
              onLonRange={setGeoLon}
              getTime={simNow}
              onTime={(ms) => engine.setTime(ms)}
              onPick={(i) => {
                toggleInterest(i);
                setSelected(i);
              }}
              onClose={() => setShowWaterfall(false)}
              onShow3d={() => geoOv?.flyToLonRange(geoLon, flat)}
            />
          )}

          {gabbardShown && fragOv && fragSet && fragPlot === "gabbard" && (
            <GabbardPlot
              overlay={fragOv}
              objects={objects}
              selected={selected}
              setKey={fragSet.key}
              view={gabbardView}
              onView={(v) => setGabbardView((prev) => ({ ...prev, ...v }))}
              getTime={simNow}
              onPick={setSelected}
              onClose={() => setShowGabbard(false)}
              onSwitch={setFragPlot}
            />
          )}
          {gabbardShown && fragOv && fragSet && fragPlot === "cloud" && (
            <FragCloudPlot
              overlay={fragOv}
              objects={objects}
              selected={selected}
              setKey={fragSet.key}
              getTime={simNow}
              onPick={setSelected}
              onClose={() => setShowGabbard(false)}
              onSwitch={setFragPlot}
            />
          )}

          {!reachScreen && !movieOpen && <DataSources sources={dataSources} nowMs={nowMin * 60000} />}

          {snap && reachScreen && (
            <ReachBar
              site={scenario === "fragmentation" && fragEvent ? `${sensorCfg.site.name} · ${fragEventName(fragEvent)}` : sensorCfg.site.name}
              criterion={reachView.criterion}
              startMs={reachStartMs}
              hours={reachView.hours}
              scanning={reachScan && !reachScan.done ? snap.scanning : null}
              building={snap.reach.building}
              stats={reachStats}
              onScreenshot={takeScreenshot}
              busy={!!busy}
              onClose={closeReach}
            />
          )}
          {snap && range && !reachScreen && (
            <TimeBar
              simMs={snap.simMs}
              playing={snap.playing}
              multiplier={snap.multiplier}
              range={range}
              onRange={setRange}
              onFit={fitRange}
              inOut={inOut}
              onInOut={setInOut}
              loop={loop}
              onLoop={setLoop}
              tracks={tracks}
              tracksTitle={tracksTitle}
              catalogEpochMs={catalog.medianEpochMs}
              onPlay={play}
              onPause={() => engine?.setPlaying(false)}
              onSpeed={(m) => engine?.setMultiplier((snap.multiplier < 0 ? -1 : 1) * m)}
              onTime={(ms) => engine?.setTime(ms)}
              onScreenshot={takeScreenshot}
              onMovie={() => setMovieOpen(true)}
              recording={live ? { since: live.since } : null}
              onStopRecording={stopLive}
              busy={busy}
            />
          )}

          <Legend
            scenario={scenario}
            mode={display.colorMode}
            topCountries={topCountries}
            sensorActive={sensorActive && !reachScreen}
            observedOnly={sensorView.observedOnly}
            odEnabled={odEnabled}
            extra={reachScreen ? reachLegend : scenarioLegend}
            className={profileShown ? "legend--above-profile" : plotShown ? "legend--beside-plot" : ""}
            wide={
              scenario === "reentry" && selectedMatch && reSettings.showCorridor ? (
                <div className="sigma-ramp">
                  <div className="sigma-ramp__bar" style={{ background: rampCss() }} />
                  <div className="sigma-ramp__labels">
                    <span>lower</span>
                    <span>re-entry probability</span>
                    <span>higher</span>
                  </div>
                </div>
              ) : scenario === "fragmentation" && eventActive && fragSettings.colorBy === "period" && !reachScreen ? (
                <div className="sigma-ramp">
                  <div className="sigma-ramp__bar" style={{ background: periodRampCss() }} />
                  <div className="sigma-ramp__labels">
                    <span>shorter</span>
                    <span>fragment period vs. parent</span>
                    <span>longer</span>
                  </div>
                </div>
              ) : undefined
            }
          />

          {toast && (
            <div className={`toast glass${toast.ok ? "" : " toast--bad"}`} role="status">
              {toast.text}
            </div>
          )}

          {live && !movieOpen && live.rec.dims[0] > 0 && <CaptureGuide dims={live.rec.dims} dim={false} />}

          {movieOpen && engine && range && (
            <RecordDialog
              engine={engine}
              scenario={scenario}
              defaultRange={[inOut[0] ?? range[0], inOut[1] ?? range[1]]}
              baseSpec={captureSpec()}
              onClose={() => setMovieOpen(false)}
              onBusy={setBusy}
              onLiveStarted={(rec) => setLive({ rec, since: performance.now() })}
            />
          )}

          {hoverObj && hover && hover.i !== selected && (
            <div className="hover-tip" style={{ left: hover.x + 14, top: hover.y + 14 }}>
              <b>{hoverObj.name}</b>
              <span>
                {hoverObj.norad} · {hoverObj.regime} · {hoverObj.country || "—"}
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
}
