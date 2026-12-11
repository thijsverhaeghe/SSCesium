"use client";

import React from "react";
import "cesium/Build/Cesium/Widgets/widgets.css";
import { Catalog, countCountries, subsetCatalog } from "@/lib/catalog";
import { baseColor } from "@/lib/colors";
import {
  DisplaySettings,
  EngineSnapshot,
  SceneEngine,
  SensorDisplaySettings,
} from "@/lib/engine";
import { EMPTY_FILTERS, Filters, applyFilters } from "@/lib/filters";
import { fmtDate, fmtDuration, fmtInt } from "@/lib/format";
import { loadCatalog } from "@/lib/loadCatalog";
import { BackendPreference, Propagator } from "@/lib/propagator";
import { DEFAULT_SENSOR, SensorConfig } from "@/lib/sensor";
import { Legend } from "./Legend";
import { ObjectCard } from "./ObjectCard";
import { MapTools } from "./MapTools";
import { TimeBar } from "./TimeBar";
import { DataPanel } from "./panels/DataPanel";
import { DisplayPanel } from "./panels/DisplayPanel";
import { ObjectsPanel } from "./panels/ObjectsPanel";
import { SensorPanel } from "./panels/SensorPanel";

type Tab = "objects" | "display" | "sensor" | "data";
const STALE_MS = 14 * 86400000;

const TABS: { id: Tab; label: string }[] = [
  { id: "objects", label: "Objects" },
  { id: "display", label: "Display" },
  { id: "sensor", label: "Sensor" },
  { id: "data", label: "Data" },
];

export default function App() {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const engineRef = React.useRef<SceneEngine | null>(null);
  const [status, setStatus] = React.useState<{ phase: "loading" | "ready" | "error"; text: string }>({
    phase: "loading",
    text: "Downloading the catalogue…",
  });
  const [catalog, setCatalog] = React.useState<Catalog | null>(null);
  const [snap, setSnap] = React.useState<EngineSnapshot | null>(null);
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
      engine.setData(cat, propagator, DEFAULT_SENSOR, stale ? cat.medianEpochMs : Date.now());
      if (stale) {
        setBanner(
          `The catalogue's element sets are from ${fmtDate(cat.medianEpochMs)} (${fmtDuration(
            Date.now() - cat.medianEpochMs
          )} old), so the clock starts at the catalogue epoch. Update the catalogue in the Data tab for live positions.`
        );
      }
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
  const countries = React.useMemo(() => (catalog ? countCountries(catalog.objects) : []), [catalog]);
  const topCountries = React.useMemo(() => countries.slice(0, 10).map((c) => c.code), [countries]);

  // ---- Push settings to the engine ------------------------------------------
  React.useEffect(() => engine?.setDisplay({ ...display, topCountries }), [engine, display, topCountries]);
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

  // Keyboard: space toggles play, Escape clears the selection.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === "INPUT" || t.tagName === "TEXTAREA") return;
      if (e.key === " ") {
        e.preventDefault();
        engine?.setPlaying(!engine.viewer.clock.shouldAnimate);
      } else if (e.key === "Escape") setSelected(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [engine]);

  const sensorActive = !!snap?.sensor.active;
  const swatch = React.useCallback(
    (o: Catalog["objects"][number]) => {
      const s = engine?.sensor;
      if (sensorActive && s) return s.detectedNow[o.index] ? "#ffe066" : s.observed[o.index] ? "#3ddc84" : "#5d6878";
      return baseColor(o, display.colorMode, topCountries);
    },
    [engine, sensorActive, display.colorMode, topCountries]
  );

  const selectedObj = catalog && selected !== null ? catalog.objects[selected] : null;
  const hoverObj = catalog && hover ? catalog.objects[hover.i] : null;

  return (
    <div className="app">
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
          <aside className={`sidebar glass${panelOpen ? "" : " is-collapsed"}`}>
            <header className="sidebar__head">
              {/* eslint-disable-next-line @next/next/no-img-element -- tiny static logo */}
              <img src="/ssc-logo.png" alt="SSC logo" width={44} height={44} />
              <div className="sidebar__title">
                <h1>Space Object Catalogue</h1>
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
                  {sensorActive && (
                    <span className="sidebar__status-sensor">
                      <span className={`ui-dot ${snap?.sensor.running ? "is-live" : ""}`} />
                      {fmtInt(observedCount)} observed
                    </span>
                  )}
                </div>
                <nav className="tabs" role="tablist">
                  {TABS.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      role="tab"
                      aria-selected={tab === t.id}
                      className={tab === t.id ? "is-active" : ""}
                      onClick={() => setTab(t.id)}
                    >
                      {t.label}
                    </button>
                  ))}
                </nav>
                <div className={`sidebar__body sidebar__body--${tab}`}>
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
                      sensorActive={sensorActive}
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
                      onSensorView={() => engine?.flyToSensor()}
                    />
                  )}
                  {tab === "sensor" && (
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

          <MapTools onHome={() => engine?.flyHome()} onSensor={() => engine?.flyToSensor()} />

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
              onFollow={setFollow}
              onFlyTo={() => engine?.flyToSelected()}
              onClose={() => setSelected(null)}
            />
          )}

          {snap && (
            <TimeBar
              simMs={snap.simMs}
              playing={snap.playing}
              multiplier={snap.multiplier}
              catalogEpochMs={catalog.medianEpochMs}
              onPlaying={(v) => engine?.setPlaying(v)}
              onMultiplier={(v) => engine?.setMultiplier(v)}
              onTime={(ms) => engine?.setTime(ms)}
            />
          )}

          <Legend mode={display.colorMode} topCountries={topCountries} sensorActive={sensorActive} odEnabled={odEnabled} />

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
