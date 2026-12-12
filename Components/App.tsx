"use client";

import React from "react";
import "cesium/Build/Cesium/Widgets/widgets.css";
import { DEG, sunElevationAt } from "@/lib/astro";
import { Catalog, countCountries, subsetCatalog } from "@/lib/catalog";
import { baseColor } from "@/lib/colors";
import {
  DisplaySettings,
  EngineSnapshot,
  OrbitMode,
  SceneEngine,
  SensorDisplaySettings,
  ViewMode,
} from "@/lib/engine";
import { RISK_COLORS, ReentryEvent, RiskTone, riskLabel, riskTone } from "@/lib/eusst";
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
import { SCENARIOS, ScenarioId } from "@/lib/scenarios/types";
import { DEFAULT_SENSOR, SensorConfig } from "@/lib/sensor";
import { Legend, legendEntries } from "./Legend";
import { MapTools } from "./MapTools";
import { ObjectCard } from "./ObjectCard";
import { ProfilePanel } from "./ProfilePanel";
import { RecordDialog } from "./RecordDialog";
import { CaptureGuide } from "./CaptureGuide";
import { ScenarioBar } from "./ScenarioBar";
import { SPEEDS, TimeBar, TimeTrack } from "./TimeBar";
import { CountryPanel } from "./panels/CountryPanel";
import { DataPanel } from "./panels/DataPanel";
import { DisplayPanel } from "./panels/DisplayPanel";
import { ObjectsPanel } from "./panels/ObjectsPanel";
import { DEFAULT_REENTRY_FILTERS, EusstState, ReentryFilters, ReentryPanel, eusstAgeTone, keepEvent } from "./panels/ReentryPanel";
import { SensorPanel } from "./panels/SensorPanel";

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
  minUpdateMinutes: 30,
  nextUpdateMs: null,
  scheduledRefresh: false,
};

const CATALOG_OLD_MS = 3 * 86400e3; // warn when the element sets are older than this
const VIEW_KEY = "ssc-view-mode";

export default function App() {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const engineRef = React.useRef<SceneEngine | null>(null);
  const [status, setStatus] = React.useState<{ phase: "loading" | "ready" | "error"; text: string }>({
    phase: "loading",
    text: "Downloading the catalogue…",
  });
  const [catalog, setCatalog] = React.useState<Catalog | null>(null);
  const [snap, setSnap] = React.useState<EngineSnapshot | null>(null);
  const [scenario, setScenario] = React.useState<ScenarioId>("catalogue");
  const [tab, setTab] = React.useState<Tab>("objects");
  const [panelOpen, setPanelOpen] = React.useState(true);
  const [selected, setSelected] = React.useState<number | null>(null);
  const [follow, setFollow] = React.useState(false);
  const [hover, setHover] = React.useState<{ i: number; x: number; y: number } | null>(null);
  const [banner, setBanner] = React.useState<string | null>(null);
  const [filters, setFilters] = React.useState<Filters>(EMPTY_FILTERS);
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
  const [sensorCfg, setSensorCfg] = React.useState<SensorConfig>(DEFAULT_SENSOR);
  const [sensorView, setSensorView] = React.useState<SensorDisplaySettings>({
    showFor: true,
    forRangeKm: 6000,
    showRings: true,
    ellipsoidMode: "selected",
    ellipsoidScale: 50,
    ellipsoidSigma: 3,
  });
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
      engine.setData(cat, propagator, DEFAULT_SENSOR, startMs);
      if (stale) {
        setBanner(
          `The catalogue's element sets are from ${fmtDate(cat.medianEpochMs)} (${fmtDuration(
            Date.now() - cat.medianEpochMs
          )} old), so the clock starts at the catalogue epoch. Update the catalogue in the Data tab for live positions.`
        );
      }
      setRange([startMs - 3 * HOUR, startMs + 3 * HOUR]);
      setCatalog(cat);
      setStatus({ phase: "ready", text: "" });
    })().catch((e) => {
      console.error(e);
      if (!cancelled) setStatus({ phase: "error", text: e instanceof Error ? e.message : String(e) });
    });

    const timer = window.setInterval(() => setSnap(engine.getSnapshot()), 250);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  const engine = engineRef.current;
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
  React.useEffect(() => engine?.setOdEnabled(odEnabled), [engine, odEnabled, catalog]);
  React.useEffect(() => {
    engine?.select(selected);
    if (selected === null) setFollow(false);
  }, [engine, selected]);
  React.useEffect(() => engine?.setFollow(follow), [engine, follow]);

  const observedCount = snap?.sensor.observed ?? 0;
  const filterResult = React.useMemo(
    () => (catalog ? applyFilters(catalog.objects, filters, engine?.sensor?.observed) : null),
    // observedCount: re-run the "observed only" filter as new objects are seen
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [catalog, filters, engine, filters.observedOnly ? observedCount : 0]
  );
  React.useEffect(() => {
    if (engine && filterResult) engine.setFilter(filterResult.mask, filterResult.indices);
  }, [engine, filterResult]);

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
  }, [engine, catalog, simDay, darkStale, sensorCfg.maxSunElevationDeg]);

  // ---- Scenario --------------------------------------------------------------
  const changeScenario = (id: ScenarioId) => {
    if (id === scenario) return;
    setScenario(id);
    setTab(id === "catalogue" ? "objects" : "scenario");
    setPanelOpen(true);
  };

  React.useEffect(() => {
    if (!engine || !catalog) return;
    engine.setScenario(scenario);
    if (scenario === "sensor") engine.flyToSensor();
  }, [engine, catalog, scenario]);

  // Switch the view and frame the scenario again (a globe view makes no sense on the map and vice versa).
  React.useEffect(() => {
    if (!engine || !catalog || engine.currentViewMode === viewMode) return;
    setFollow(false);
    engine.setViewMode(viewMode);
    frameScenario.current();
  }, [engine, catalog, viewMode]);

  // Country borders: needed by the country and re-entry scenarios.
  React.useEffect(() => {
    if ((scenario === "country" || scenario === "reentry") && !units && !unitsError) {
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
        minUpdateMinutes: typeof j.minUpdateMinutes === "number" ? j.minUpdateMinutes : 30,
        nextUpdateMs: typeof j.nextUpdateMs === "number" ? j.nextUpdateMs : null,
        scheduledRefresh: !!j.scheduledRefresh,
      });
    } catch (e) {
      setEusst((s) => ({ ...s, loading: false, error: `Could not load the EU SST data: ${e instanceof Error ? e.message : String(e)}` }));
    }
  }, []);
  React.useEffect(() => {
    if (catalog) void loadEusst();
  }, [catalog, loadEusst]);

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
    if (scenario === "sensor" && snap?.sensor.startedMs) return fitTo(snap.sensor.startedMs, Math.max(t, snap.sensor.startedMs + HOUR));
    setRange([t - 3 * HOUR, t + 3 * HOUR]);
  }, [engine, scenario, shownEvents, selectedMatch, scanResult, snap?.sensor.startedMs, fitTo]);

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
  }, [scenario, shownEvents, selectedEvent, selectEvent, countryOv, scanResult, countryTick, objects, selected, engine, range, sensorCfg.maxSunElevationDeg, snap?.sensor.startedMs]);

  const tracksTitle =
    scenario === "reentry"
      ? "Re-entry windows (EU SST)"
      : scenario === "country"
        ? scanResult
          ? `Passes over ${countryUnit?.name ?? ""}`
          : `Passes over ${countryUnit?.name ?? ""} while playing`
        : scenario === "sensor"
          ? "Utsteinen"
          : undefined;

  // ---- Legend and capture caption -----------------------------------------------
  const scenarioLegend = React.useMemo<LegendEntry[] | null>(() => {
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
    return null;
  }, [scenario, countryUnit, countrySettings.columnKm, countrySettings.others, shownEvents, reSettings.showAois, selectedMatch]);

  const captureSpec = (): OverlaySpec => {
    const t = SCENARIOS.find((s) => s.id === scenario)!;
    let title = t.label;
    let subtitle = "";
    let legend: LegendEntry[] = scenarioLegend ?? legendEntries(display.colorMode, topCountries);
    let gradient: OverlaySpec["gradient"] = null;
    if (scenario === "catalogue") {
      title = "Space object catalogue";
      subtitle = `${fmtInt(snap?.shown ?? 0)} objects · orbital data: Space-Track.org`;
    } else if (scenario === "sensor") {
      title = "Optical sensor · Utsteinen, Antarctica";
      subtitle = `${fmtInt(observedCount)} objects observed`;
      legend = [
        { color: "#5d6878", label: "Not yet observed" },
        { color: "#ffe066", label: "Detectable now" },
        { color: "#3ddc84", label: "Observed" },
      ];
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
  const keyState = React.useRef({ movieOpen, busy, play });
  keyState.current = { movieOpen, busy, play };
  React.useEffect(() => {
    if (!engine) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = keyState.current;
      if (k.movieOpen || k.busy) return;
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
  const catalogAgeMs = catalog ? nowMin * 60000 - catalog.medianEpochMs : 0;
  const eusstTone = eusstAgeTone(eusst.dataset, nowMin * 60000);

  frameScenario.current = () => {
    if (!engine) return;
    if (scenario === "country") countryOv?.flyTo(flat ? "top" : "side", countryLocked);
    else if (scenario === "sensor") engine.flyToSensor();
    else if (scenario === "reentry" && selectedMatch) reentryOv?.flyToSelected();
    else engine.flyHome();
  };

  const mapSecond =
    scenario === "country"
      ? { icon: "flag" as const, title: `View ${countryUnit?.name ?? "the country"}`, onClick: () => countryOv?.flyTo("side", countryLocked) }
      : scenario === "reentry"
        ? { icon: "target" as const, title: "Fly to the selected re-entry", onClick: () => reentryOv?.flyToSelected(), disabled: !selectedMatch }
        : { icon: "telescope" as const, title: "Sensor view (Utsteinen)", onClick: () => engine?.flyToSensor() };

  return (
    <div className={`app${movieOpen ? " app--framing" : ""}`}>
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
          <ScenarioBar value={scenario} onChange={changeScenario} badges={currentEventCount ? { reentry: String(currentEventCount) } : undefined} />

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
                      title={`The median element set epoch is ${fmtUtc(catalog.medianEpochMs, false)}: positions get less accurate with age. Update the catalogue in the Data tab.`}
                    >
                      ⚠ elements {fmtDuration(catalogAgeMs)} old
                    </button>
                  )}
                  {scenario === "reentry" && eusst.dataset && eusstTone !== "ok" && (
                    <button
                      type="button"
                      className={`sidebar__status-warn${eusstTone === "bad" ? " is-bad" : ""}`}
                      onClick={() => setTab("scenario")}
                      title="Re-entry predictions change with every EU SST report. Update them at the top of the Re-entries tab."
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
                      catalog={catalog}
                      snap={snap}
                      backendPref={backendPref}
                      onBackend={(b) => {
                        setBackendPref(b);
                        void engine?.setBackend(b);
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
            />
          )}

          {profileShown && countryOv && (
            <ProfilePanel overlay={countryOv} objects={objects} selected={selected} onSelect={setSelected} onClose={() => setShowProfile(false)} />
          )}

          {snap && range && (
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
            sensorActive={sensorActive}
            odEnabled={odEnabled}
            extra={scenarioLegend}
            className={profileShown ? "legend--above-profile" : ""}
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
