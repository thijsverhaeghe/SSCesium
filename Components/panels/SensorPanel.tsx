import React from "react";
import { MAX_OBSERVED_TRACKS, type EllipsoidMode, type EngineSnapshot, type OrbitMode, type SensorDisplaySettings, type TrackStyle } from "@/lib/engine";
import { buildTelescopeModel } from "@/lib/photometry";
import { detectionRangeKm, minDetectableRcs, rcsForSize, sphereDiameterCm } from "@/lib/radar";
import { SENSORS, type PointingMode, type SensorConfig, type SensorId } from "@/lib/sensor";
import { describeReach, type ReachCriterion, type ReachView } from "@/lib/sensorReach";
import { fmtDeg, fmtDuration, fmtInt, fmtKm, fmtSigma, fmtUtc } from "@/lib/format";
import { Button, Field, KeyValue, Note, Section, Segmented, Slider, Stat, Toggle } from "../ui/controls";
import { SigmaRamp } from "../Legend";
import { OrbitControl } from "./OrbitControl";

/** Sensor reach: a screen of its own (clock stopped) with the orbits of the objects the sensor can detect. */
export interface ReachProps {
  on: boolean;
  onOpen: () => void;
  onClose: () => void;
  view: ReachView;
  onView: (v: Partial<ReachView>) => void;
  /** The stopped time: the window starts here. */
  startMs: number;
  /** The scan behind the flags (not for "observed"). */
  scan: { startMs: number; hours: number; stepS: number; epochs: number; darkEpochs: number; done: boolean } | null;
  /** Objects that pass the filter, and those within reach: in total and per orbit regime. */
  stats: { total: number; inReach: number; rows: { label: string; inReach: number; total: number }[] } | null;
  /** Moves the stopped time (and the window) to the next dark window at the site. */
  onJumpDark: () => void;
}

const REACH_WORDS: Record<ReachCriterion, string> = { for: "in the field of regard", model: "detectable", observed: "observed" };

/** Which sensor the Sensor tab (and the sensor reach screens) use. */
export function SensorSwitch({ value, onChange }: { value: SensorId; onChange: (id: SensorId) => void }) {
  return (
    <Field label="Sensor">
      <Segmented<SensorId>
        value={value}
        onChange={onChange}
        options={SENSORS.map((x) => ({
          value: x.id,
          label: x.label,
          title: x.config.kind === "radar" ? "Proposed LEO radar at Camp Elsenborn, Belgium" : "Optical sensor at Utsteinen, Antarctica (priority)",
        }))}
      />
    </Field>
  );
}

const fmtRcs = (m2: number) => `${m2 >= 0.1 ? m2.toFixed(m2 >= 10 ? 0 : m2 >= 1 ? 1 : 2) : m2.toPrecision(1)} m²`;
const fmtCm = (cm: number) => (cm >= 100 ? `${(cm / 100).toFixed(1)} m` : `${Math.round(cm)} cm`);

const pctText = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(a / b < 0.1 ? 1 : 0)}%` : "—");

/** In the sensor view: what the reach screen is, and the way in. */
function ReachEntry({ reach, snap }: { reach: ReachProps; snap: EngineSnapshot | null }) {
  const supported = snap?.reach.supported ?? true;
  return (
    <Section title="Sensor reach">
      <p className="ui-muted small">
        A separate view of what this sensor can cover: the orbits of every object that passes over the site and can be
        detected in the next 24 hours or 7 days, all at once. The clock stops while it is open; it is computed when it
        opens (a few seconds).
      </p>
      <div className="ui-row">
        <Button variant="primary" onClick={reach.onOpen} disabled={!supported || !snap}>
          Open sensor reach
        </Button>
      </div>
      {!supported && (
        <Note tone="warn">
          <p>Drawing every orbit at once needs WebGL 2, which this browser does not offer.</p>
        </Note>
      )}
    </Section>
  );
}

const CRITERION_OPTIONS: { value: ReachCriterion; label: string; title: string }[] = [
  { value: "for", label: "Could see", title: "Passes through the field of regard (geometry only, any time of day)" },
  { value: "model", label: "Could detect", title: "Detected by the full model: darkness, sunlit, brightness" },
  { value: "observed", label: "Detected", title: "Detected by the coverage simulation up to now" },
];

/** The reach screen's controls (in place of the sensor view's sections; also used by the Fragmentations tab). */
export function ReachScreen({
  reach,
  cfg,
  snap,
  nextDarkMs,
  criteria = ["for", "model", "observed"],
  backLabel = "Back to the sensor view",
  intro,
  sensorId,
  onSensor,
}: {
  reach: ReachProps;
  cfg: SensorConfig;
  /** Shown as a switch at the top when given (the Fragmentations tab's reach screen). */
  sensorId?: SensorId;
  onSensor?: (id: SensorId) => void;
  snap: EngineSnapshot | null;
  nextDarkMs: number | null | undefined;
  criteria?: ReachCriterion[];
  backLabel?: string;
  intro?: React.ReactNode;
}) {
  const { view, scan, stats } = reach;
  const building = snap?.reach.building ?? null;
  const scanning = scan && !scan.done ? (snap?.scanning ?? 0) : null;
  const windowText = (h: number) => (h >= 48 ? `${Math.round(h / 24)} days` : `${h} h`);
  return (
    <Section title="Sensor reach">
      <p className="ui-muted small">
        {intro ?? "The orbits of the objects that pass the filter and are within the sensor\u2019s reach"}, one revolution each at{" "}
        {fmtUtc(reach.startMs, false)}, when the clock stopped. On the globe they are drawn in the inertial frame, on the map as
        ground tracks.
      </p>
      <div className="ui-row">
        <Button onClick={reach.onClose}>{backLabel}</Button>
      </div>
      {sensorId && onSensor && <SensorSwitch value={sensorId} onChange={onSensor} />}
      <Field label="Within reach">
        <Segmented<ReachCriterion>
          value={view.criterion}
          onChange={(criterion) => reach.onView({ criterion })}
          options={CRITERION_OPTIONS.filter((o) => criteria.includes(o.value))}
        />
      </Field>
      {view.criterion !== "observed" && (
        <Field label="Window">
          <Segmented<number>
            value={view.hours}
            onChange={(hours) => reach.onView({ hours })}
            options={[
              { value: 24, label: "24 hours" },
              { value: 168, label: "7 days" },
            ]}
          />
        </Field>
      )}
      <Toggle
        label="Only objects within reach"
        hint="Hide the orbits and dots of the other objects (grey when shown)"
        checked={view.onlyReachable}
        onChange={(onlyReachable) => reach.onView({ onlyReachable })}
      />
      <Slider
        label="Line opacity"
        value={view.opacity}
        min={0.01}
        max={1}
        step={0.01}
        format={(v) => `${Math.round(v * 100)}%`}
        onChange={(opacity) => reach.onView({ opacity })}
      />
      {stats && (
        <>
          <div className="ui-stats">
            <Stat
              label={`${REACH_WORDS[view.criterion]} · ${pctText(stats.inReach, stats.total)}`}
              value={fmtInt(stats.inReach)}
              tone={stats.inReach ? "good" : undefined}
            />
            <Stat label="objects (filter)" value={fmtInt(stats.total)} />
          </div>
          <KeyValue
            rows={stats.rows
              .filter((r) => r.total > 0)
              .map((r) => [r.label, `${fmtInt(r.inReach)} of ${fmtInt(r.total)} · ${pctText(r.inReach, r.total)}`])}
          />
        </>
      )}
      <p className="ui-muted small">
        {building !== null ? `Computing the orbits… ${Math.round(building * 100)}%. ` : ""}
        {scanning !== null
          ? `Scanning the ${windowText(view.hours)} window… ${Math.round(scanning * 100)}% (objects appear as they are found). `
          : scan
            ? `Window ${fmtUtc(scan.startMs, false)} + ${windowText(scan.hours)}, every ${scan.stepS} s. `
            : ""}
        {describeReach(cfg, view.criterion)}
      </p>
      {view.criterion === "model" && cfg.kind === "optical" && scan && scan.darkEpochs === 0 && (
        <Note tone="warn">
          <p>
            The Sun stays above the {cfg.maxSunElevationDeg}° limit at the site for the whole window, so nothing is detectable.
            {typeof nextDarkMs === "number" ? ` The next dark window starts ${fmtUtc(nextDarkMs, false)}.` : ""} Choose &ldquo;Could
            see&rdquo; for the geometry alone, or the darkness limit in the sensor view&rsquo;s Detection model.
          </p>
          <div className="ui-row">
            <Button variant="primary" onClick={reach.onJumpDark} disabled={typeof nextDarkMs !== "number"}>
              Start at the next dark window
            </Button>
          </div>
        </Note>
      )}
      {view.criterion === "model" && cfg.kind === "optical" && scan && scan.darkEpochs > 0 && scan.darkEpochs < scan.epochs && (
        <p className="ui-muted small">The site is dark enough for {pctText(scan.darkEpochs, scan.epochs)} of the window.</p>
      )}
      {view.criterion === "observed" && !snap?.sensor.observed && (
        <p className="ui-muted small">
          The coverage simulation has detected nothing yet: run it in the sensor view, then open this view again.
        </p>
      )}
      <p className="ui-muted small">
        The selected object keeps its own orbit. Edges are smoothed by FXAA instead of multisampling here, which would cost
        most of the frame rate with this many lines.
      </p>
    </Section>
  );
}

/** The radar's detection model: its sensitivity against range, and what it means per size class. */
function RadarDetection({ cfg, setRadar }: { cfg: SensorConfig; setRadar: (patch: Partial<SensorConfig["radar"]>) => void }) {
  const r = cfg.radar;
  const maxR = cfg.site.maxRangeKm;
  const classes: { label: string; size: "SMALL" | "" | "MEDIUM" | "LARGE" }[] = [
    { label: "SMALL", size: "SMALL" },
    { label: "Not given", size: "" },
    { label: "MEDIUM", size: "MEDIUM" },
    { label: "LARGE", size: "LARGE" },
  ];
  return (
    <Section title="Detection model">
      <p className="ui-muted small">
        A radar needs neither darkness nor a sunlit object: it observes day and night. It detects an object when its radar
        cross-section (RCS) is at least what the radar picks up at that range; by the radar equation that grows with
        range⁴.
      </p>
      <Toggle
        label="Radar sensitivity"
        hint="RCS from the object's size class against range; off: geometry only"
        checked={r.useSensitivity}
        onChange={(useSensitivity) => setRadar({ useSensitivity })}
      />
      {r.useSensitivity && (
        <>
          <Slider
            label={`Smallest RCS at ${fmtInt(r.refRangeKm)} km`}
            value={r.refRcsM2}
            min={0.0005}
            max={0.5}
            log
            format={(v) => `${fmtRcs(v)} (≈ ${fmtCm(sphereDiameterCm(v))})`}
            onChange={(refRcsM2) => setRadar({ refRcsM2 })}
          />
          <div className="ui-stats">
            <Stat label="at 500 km" value={fmtRcs(minDetectableRcs(r, 500))} />
            <Stat label={`at ${fmtInt(r.refRangeKm)} km`} value={fmtRcs(r.refRcsM2)} />
            <Stat label={`at ${fmtInt(maxR)} km`} value={fmtRcs(minDetectableRcs(r, maxR))} />
          </div>
          <KeyValue
            rows={classes.map((c) => {
              const rcs = rcsForSize(c.size);
              const d = Math.min(detectionRangeKm(r, rcs), maxR);
              return [`${c.label} (${fmtRcs(rcs)})`, d >= maxR ? `the whole window (to ${fmtInt(maxR)} km)` : `up to ${fmtInt(d)} km`];
            })}
          />
          <p className="ui-muted small">
            Space-Track gives a size class, not an RCS: each class is assigned the middle of its span (SMALL below 0.1 m²,
            MEDIUM 0.1–1 m², LARGE above). Sizes are those of a sphere with that RCS, as a rough guide.
          </p>
        </>
      )}
    </Section>
  );
}

/** The proposed radar's design, as modelled (see the README for the sources and the cost benchmarks). */
function RadarDesign({ cfg }: { cfg: SensorConfig }) {
  const site = cfg.site;
  return (
    <Section title="Radar (proposed design)" defaultOpen={false}>
      <KeyValue
        rows={[
          ["Design", "S-band active phased array on a two-axis positioner"],
          ["Band", cfg.radar.band],
          ["Modes", "surveillance (electronic scan) and tracking of cued objects"],
          ["Coverage", `azimuth 0–360°, elevation ${cfg.minElevationDeg}–${cfg.maxElevationDeg}°, range ${fmtInt(site.minRangeKm)}–${fmtInt(site.maxRangeKm)} km`],
          ["Sensitivity", `${fmtRcs(cfg.radar.refRcsM2)} (≈ ${fmtCm(sphereDiameterCm(cfg.radar.refRcsM2))}) at ${fmtInt(cfg.radar.refRangeKm)} km`],
          ["Noise (OD)", `range ${Math.round(cfg.od.rangeSigmaKm * 1000)} m, angles ${(cfg.od.angularSigmaArcsec / 3600).toFixed(4)}°`],
          ["Budget class", "≈ €10 million"],
          ["Site", `Camp Elsenborn (Army training area), ${fmtInt(site.elevationM)} m`],
        ]}
      />
      <p className="ui-muted small">
        Range window, elevation limits and noise follow the AS27 entry of the land-based NLD SMART-L MM radar. The
        sensitivity is set for a radar of this budget: Greece&apos;s €9.9 million LEO tracking radar is specified for 2.5 cm
        at 1,000 km (tracking only); commercial S-band surveillance radars claim objects under 10 cm in LEO. Station
        number {site.stationNumber} is a placeholder.
      </p>
    </Section>
  );
}

export function SensorPanel({
  sensorId,
  onSensor,
  cfg,
  onCfg,
  view,
  onView,
  odEnabled,
  onOd,
  snap,
  nextDarkMs,
  onStart,
  onPause,
  onReset,
  onJumpDark,
  onViewSensor,
  orbitMode,
  onOrbitMode,
  reach,
}: {
  sensorId: SensorId;
  onSensor: (id: SensorId) => void;
  cfg: SensorConfig;
  onCfg: (c: SensorConfig) => void;
  view: SensorDisplaySettings;
  onView: (v: Partial<SensorDisplaySettings>) => void;
  odEnabled: boolean;
  onOd: (v: boolean) => void;
  snap: EngineSnapshot | null;
  nextDarkMs: number | null | undefined;
  onStart: () => void;
  onPause: () => void;
  onReset: () => void;
  onJumpDark: () => void;
  onViewSensor: () => void;
  orbitMode: OrbitMode;
  onOrbitMode: (m: OrbitMode) => void;
  reach: ReachProps;
}) {
  const tel = React.useMemo(() => buildTelescopeModel(cfg.telescope), [cfg.telescope]);
  const site = cfg.site;
  const s = snap?.sensor;
  const radar = cfg.kind === "radar";
  const darkRequired = !radar && cfg.maxSunElevationDeg < 90;
  const lastLimit = React.useRef(cfg.maxSunElevationDeg < 90 ? cfg.maxSunElevationDeg : -12);
  if (darkRequired) lastLimit.current = cfg.maxSunElevationDeg;
  const sunEl = s?.siteSunElevationDeg ?? NaN;
  const condition = !Number.isFinite(sunEl)
    ? "—"
    : sunEl > 0
      ? "Daylight"
      : sunEl > -6
        ? "Civil twilight"
        : sunEl > -12
          ? "Nautical twilight"
          : sunEl > -18
            ? "Astronomical twilight"
            : "Night";
  const set = (patch: Partial<SensorConfig>) => onCfg({ ...cfg, ...patch });
  const setTel = (patch: Partial<SensorConfig["telescope"]>) => onCfg({ ...cfg, telescope: { ...cfg.telescope, ...patch } });
  const setRadar = (patch: Partial<SensorConfig["radar"]>) => onCfg({ ...cfg, radar: { ...cfg.radar, ...patch } });
  const pct = snap && snap.objects ? ((s?.observed ?? 0) / snap.objects) * 100 : 0;

  const card = (
    <>
    <SensorSwitch value={sensorId} onChange={onSensor} />
    <div className="sensor-card">
      <div className="sensor-card__title">
        <span className="sensor-card__badge">{site.stationNumber}</span>
        <div>
          <strong>
            {site.abbreviation} · {site.name}
          </strong>
          <small>
            {site.operator} · {site.phenomenology} · {radar ? cfg.radar.name : "PlaneWave Delta Rho 500"}
          </small>
        </div>
        <button type="button" className="ui-link" onClick={onViewSensor}>
          view
        </button>
      </div>
      <div className="sensor-card__grid">
        <span>Lat</span>
        <b>{site.latDeg.toFixed(3)}°</b>
        <span>Lon</span>
        <b>{site.lonDeg.toFixed(3)}°</b>
        <span>Elev.</span>
        <b>{fmtInt(site.elevationM)} m</b>
        <span>Range</span>
        <b>
          {fmtInt(site.minRangeKm)}–{fmtInt(site.maxRangeKm)} km
        </b>
      </div>
      {radar ? (
        <div className="sensor-card__sun is-dark">
          <span className="ui-dot" />
          Observes day and night · Sun at site {fmtDeg(sunEl)}
        </div>
      ) : (
        <div className={`sensor-card__sun ${s?.siteDark ? "is-dark" : "is-bright"}`}>
          <span className="ui-dot" />
          Sun at site {fmtDeg(sunEl)} · {condition}
          {s?.siteDark ? " · observing" : darkRequired ? " · too bright" : ""}
        </div>
      )}
    </div>
    </>
  );

  // The reach screen replaces the sensor view's sections (its clock is stopped).
  if (reach.on)
    return (
      <>
        {card}
        <ReachScreen reach={reach} cfg={cfg} snap={snap} nextDarkMs={nextDarkMs} />
      </>
    );

  return (
    <>
      {card}

      {!s?.siteDark && darkRequired && (
        <Note tone="warn">
          <p>
            The Sun is above the {cfg.maxSunElevationDeg}° limit at {site.name}, so no optical observations are possible.
            {site.latDeg < -60 ? " Around the austral summer (roughly mid-November to early March) the Sun never gets that low." : ""}
          </p>
          <p>
            {nextDarkMs === undefined
              ? "Searching for the next dark window…"
              : nextDarkMs === null
                ? "No dark window in the next year."
                : `Next dark window: ${fmtUtc(nextDarkMs, false)}${snap ? ` (in ${fmtDuration(nextDarkMs - snap.simMs)})` : ""}.`}
          </p>
          <div className="ui-row">
            <Button variant="primary" onClick={onJumpDark} disabled={!nextDarkMs}>
              Jump to dark window
            </Button>
            <Button onClick={() => set({ maxSunElevationDeg: 90 })}>Ignore daylight</Button>
          </div>
        </Note>
      )}

      <Section title="Coverage simulation">
        <div className="ui-row">
          {s?.running ? (
            <Button onClick={onPause}>Pause</Button>
          ) : (
            <Button variant="primary" onClick={onStart}>
              {s?.active ? "Resume" : "Start colouring"}
            </Button>
          )}
          <Button variant="ghost" onClick={onReset} disabled={!s?.active}>
            Reset
          </Button>
        </div>
        <div className="ui-stats">
          <Stat label={`observed · ${pct.toFixed(1)}%`} value={fmtInt(s?.observed ?? 0)} tone={s?.observed ? "good" : undefined} />
          <Stat label="detectable now" value={fmtInt(s?.detectedNow ?? 0)} />
          <Stat
            label="time sampled"
            value={`${Math.round((s?.coverage ?? 1) * 100)}%`}
            tone={(s?.coverage ?? 1) < 0.95 ? "warn" : undefined}
          />
        </div>
        {s?.active && (
          <p className="ui-muted small">
            Started {fmtUtc(s.startedMs, false)} · {fmtInt(s.epochs)} epochs every {cfg.cadenceS} s
            {s.lagS > 2 * cfg.cadenceS ? ` · catching up (${fmtDuration(s.lagS * 1000)} behind)` : ""}
            {s.odEnabled && Number.isFinite(s.medianSigmaKm) ? ` · median 1σ ${fmtSigma(s.medianSigmaKm)}` : ""}
          </p>
        )}
        {(s?.coverage ?? 1) < 0.95 && (
          <p className="ui-warn small">
            The simulation runs faster than the sensor epochs can be computed, so some time was skipped. Lower the speed
            or increase the cadence for complete coverage.
          </p>
        )}
        <Slider
          label="Detection cadence"
          value={cfg.cadenceS}
          min={2}
          max={60}
          step={1}
          format={(v) => `every ${v} s`}
          onChange={(cadenceS) => set({ cadenceS })}
        />
      </Section>

      <ReachEntry reach={reach} snap={snap} />

      <Section title="Display">
        <Toggle
          label="Only observed objects"
          hint="Hide the objects the sensor has not detected yet"
          checked={view.observedOnly}
          onChange={(observedOnly) => onView({ observedOnly })}
        />
        {view.observedOnly && !s?.observed && (
          <p className="ui-muted small">Nothing observed yet: objects appear as the coverage simulation detects them.</p>
        )}
        <Field label="Orbits">
          <OrbitControl scenario="sensor" value={orbitMode} onChange={onOrbitMode} />
        </Field>
        {orbitMode === "scenario" && (
          <>
            <Field label="Observed orbits">
              <Segmented<TrackStyle>
                value={view.trackStyle}
                onChange={(trackStyle) => onView({ trackStyle })}
                options={[
                  { value: "orbit", label: "Full orbit", title: "One revolution around the current time" },
                  { value: "trail", label: "From detection", title: "Traced from the first detection onwards" },
                ]}
              />
            </Field>
            <Slider
              label="Orbits drawn"
              value={Math.min(view.maxTracks, MAX_OBSERVED_TRACKS)}
              min={50}
              max={MAX_OBSERVED_TRACKS}
              log
              format={(v) => `${fmtInt(v)} most recently observed`}
              onChange={(maxTracks) => onView({ maxTracks })}
            />
          </>
        )}
        <p className="ui-muted small">
          {orbitMode === "scenario" && view.trackStyle === "trail"
            ? "Each track starts where the sensor first detected the object and grows with the clock, brightest at the object. After one revolution it shows the last revolution. "
            : ""}
          &ldquo;Observed&rdquo; draws the orbits of the most recently observed objects that pass the filter. Each orbit is a separate line
          to draw, so above about 1,000 the frame rate drops. On the globe orbits are in the inertial frame, on the map they are
          ground tracks.
        </p>
      </Section>

      <Section title="Field of regard">
        {!radar && (
          <Segmented<PointingMode>
            value={cfg.mode}
            onChange={(mode) => set({ mode })}
            options={[
              { value: "for", label: "Zenith-centred FOR", title: "Anything above the elevation mask" },
              { value: "staring", label: "Staring at zenith", title: "Only the telescope field of view at zenith" },
            ]}
          />
        )}
        {radar && (
          <p className="ui-muted small">
            All azimuths, between the elevation limits and within the {fmtInt(site.minRangeKm)}–{fmtInt(site.maxRangeKm)} km range window
            (the AS27 modelling of the land-based NLD radar).
          </p>
        )}
        {radar || cfg.mode === "for" ? (
          <Slider
            label="Minimum elevation"
            value={cfg.minElevationDeg}
            min={0}
            max={80}
            step={1}
            format={(v) => `${v}° (cone ±${90 - v}°)`}
            onChange={(minElevationDeg) => set({ minElevationDeg: Math.min(minElevationDeg, cfg.maxElevationDeg - 5) })}
          />
        ) : (
          <p className="ui-muted small">
            Field of view {tel.fovXDeg.toFixed(2)}° × {tel.fovYDeg.toFixed(2)}° (modelled as a cone of radius{" "}
            {tel.fovEquivalentRadiusDeg.toFixed(2)}° around the zenith).
          </p>
        )}
        {radar && (
          <Slider
            label="Maximum elevation"
            value={cfg.maxElevationDeg}
            min={60}
            max={90}
            step={1}
            format={(v) => (v >= 90 ? "90° (none)" : `${v}° (keyhole ±${90 - v}° at the zenith)`)}
            onChange={(maxElevationDeg) => set({ maxElevationDeg: Math.max(maxElevationDeg, cfg.minElevationDeg + 5) })}
          />
        )}
        <Toggle label="Show FOR volume" checked={view.showFor} onChange={(showFor) => onView({ showFor })} />
        <Slider
          label="Drawn out to"
          value={Math.min(view.forRangeKm, site.maxRangeKm)}
          min={500}
          max={site.maxRangeKm}
          log
          format={(v) => fmtKm(v)}
          onChange={(forRangeKm) => onView({ forRangeKm })}
          disabled={!view.showFor}
        />
        <Toggle
          label="FOR edge at reference altitudes"
          hint={radar ? "550 km and 1,200 km (where the range limit cuts them), and the GEO belt" : "550 km, 1,200 km, GNSS, GEO and the GEO belt"}
          checked={view.showRings}
          onChange={(showRings) => onView({ showRings })}
          disabled={!view.showFor}
        />
        {!radar && site.latDeg < -60 && cfg.mode === "for" && cfg.minElevationDeg >= 10 && (
          <p className="ui-muted small">
            From 72° S the GEO belt never rises above about 9.5°, so geostationary objects stay outside this FOR.
          </p>
        )}
      </Section>

      {radar ? (
        <RadarDetection cfg={cfg} setRadar={setRadar} />
      ) : (
      <Section title="Detection model">
        <Toggle
          label="Site must be dark"
          hint={`Sun below the limit at ${site.name}`}
          checked={darkRequired}
          onChange={(v) => set({ maxSunElevationDeg: v ? lastLimit.current : 90 })}
        />
        {darkRequired && (
          <Slider
            label="Sun elevation limit"
            value={cfg.maxSunElevationDeg}
            min={-18}
            max={0}
            step={1}
            format={(v) => `${v}°`}
            onChange={(maxSunElevationDeg) => set({ maxSunElevationDeg })}
          />
        )}
        <Toggle
          label="Object must be sunlit"
          hint="Earth shadow test with R⊕ + 20 km"
          checked={cfg.requireSunlit}
          onChange={(requireSunlit) => set({ requireSunlit })}
        />
        <Toggle
          label="Brightness limit (diffuse sphere)"
          hint="Lambertian sphere, area from RCS size, albedo from object type"
          checked={cfg.usePhotometry}
          onChange={(usePhotometry) => set({ usePhotometry })}
        />
      </Section>
      )}

      {radar ? (
        <RadarDesign cfg={cfg} />
      ) : (
      <Section title="Telescope" defaultOpen={false}>
        <KeyValue
          rows={[
            ["Telescope", "PlaneWave Delta Rho 500, f/3"],
            ["Aperture", `${cfg.telescope.apertureM * 1000} mm (${Math.round(cfg.telescope.obstruction * 100)}% obstruction)`],
            ["Focal length", `${cfg.telescope.focalLengthM * 1000} mm`],
            ["Camera (assumed)", cfg.telescope.camera],
            ["Pixel scale", `${tel.pixelScaleArcsec.toFixed(2)}″ / px`],
            ["Field of view", `${tel.fovXDeg.toFixed(2)}° × ${tel.fovYDeg.toFixed(2)}°`],
          ]}
        />
        <Slider
          label="Exposure"
          value={cfg.telescope.exposureS}
          min={0.1}
          max={10}
          log
          format={(v) => `${v} s`}
          onChange={(exposureS) => setTel({ exposureS })}
        />
        <Slider
          label="Seeing (FWHM)"
          value={cfg.telescope.seeingArcsec}
          min={1}
          max={4}
          step={0.1}
          format={(v) => `${v.toFixed(1)}″`}
          onChange={(seeingArcsec) => setTel({ seeingArcsec })}
        />
        <Slider
          label="Sky background"
          value={cfg.telescope.skyMagArcsec2}
          min={17}
          max={22}
          step={0.1}
          format={(v) => `${v.toFixed(1)} mag/″²`}
          onChange={(skyMagArcsec2) => setTel({ skyMagArcsec2 })}
        />
        <Slider
          label="Detection threshold"
          value={cfg.telescope.snrThreshold}
          min={3}
          max={10}
          step={0.5}
          format={(v) => `SNR ${v}`}
          onChange={(snrThreshold) => setTel({ snrThreshold })}
        />
        <div className="ui-stats">
          <Stat label="limit, static" value={tel.limitingMagnitude(0).toFixed(1)} />
          <Stat label={'GEO-like, 15″/s'} value={tel.limitingMagnitude(15).toFixed(1)} />
          <Stat label={'LEO-like, 1000″/s'} value={tel.limitingMagnitude(1000).toFixed(1)} />
        </div>
        <p className="ui-muted small">
          V-band CCD equation with sidereal tracking: a moving object&apos;s light is spread along its streak, which
          raises the background it competes with.
        </p>
      </Section>
      )}

      <Section title="Orbit determination (indicative)">
        <Toggle
          label="Track orbit uncertainty"
          hint="Darker green = better constrained orbit"
          checked={odEnabled}
          onChange={onOd}
        />
        {odEnabled && (
          <>
            <SigmaRamp />
            {radar ? (
              <>
                <Slider
                  label="Angle accuracy (az, el)"
                  value={cfg.od.angularSigmaArcsec / 3600}
                  min={0.001}
                  max={0.05}
                  log
                  format={(v) => `${v.toFixed(v < 0.01 ? 4 : 3)}°`}
                  onChange={(deg) => set({ od: { ...cfg.od, angularSigmaArcsec: deg * 3600 } })}
                />
                <Slider
                  label="Range accuracy"
                  value={cfg.od.rangeSigmaKm * 1000}
                  min={5}
                  max={200}
                  log
                  format={(v) => `${Math.round(v)} m`}
                  onChange={(m) => set({ od: { ...cfg.od, rangeSigmaKm: m / 1000 } })}
                />
              </>
            ) : (
              <Slider
                label="Astrometric accuracy"
                value={cfg.od.angularSigmaArcsec}
                min={0.2}
                max={5}
                step={0.1}
                format={(v) => `${v.toFixed(1)}″`}
                onChange={(angularSigmaArcsec) => set({ od: { ...cfg.od, angularSigmaArcsec } })}
              />
            )}
            <Field label="Uncertainty ellipsoids">
              <Segmented<EllipsoidMode>
                value={view.ellipsoidMode}
                onChange={(ellipsoidMode) => onView({ ellipsoidMode })}
                options={[
                  { value: "off", label: "Off" },
                  { value: "selected", label: "Selected" },
                  { value: "recent", label: "Latest 100" },
                ]}
              />
            </Field>
            {snap?.viewMode === "2d" && <p className="ui-muted small">Uncertainty ellipsoids are volumes: they are drawn on the 3D globe only.</p>}
            <Slider
              label="Ellipsoid exaggeration"
              value={view.ellipsoidScale}
              min={1}
              max={1000}
              log
              format={(v) => `×${v}`}
              onChange={(ellipsoidScale) => onView({ ellipsoidScale })}
            />
            <Field label="Ellipsoid size">
              <Segmented<number>
                value={view.ellipsoidSigma}
                onChange={(ellipsoidSigma) => onView({ ellipsoidSigma })}
                options={[
                  { value: 1, label: "1σ" },
                  { value: 3, label: "3σ" },
                ]}
              />
            </Field>
            <p className="ui-muted small">
              {radar
                ? "Each detection measures range (σ as set) and two angles (σ = range × accuracy), fused in a covariance-only Kalman filter; the AS27 values for the NLD radar are 25 m and 0.003°. "
                : "Each detection is an angles-only measurement (σ = range × accuracy) fused in a covariance-only Kalman filter. "}
              The filter works in the object&apos;s radial / along-track / cross-track frame, propagates with
              Clohessy–Wiltshire dynamics and adds about 1 km/day of process noise. The prior is 10 km and 10 m/s per axis.
              The colour shows the uncertainty propagated to the current time, so it fades again between passes.
            </p>
          </>
        )}
      </Section>
    </>
  );
}
