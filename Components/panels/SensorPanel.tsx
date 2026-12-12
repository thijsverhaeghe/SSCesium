import React from "react";
import type { EllipsoidMode, EngineSnapshot, SensorDisplaySettings } from "@/lib/engine";
import { buildTelescopeModel } from "@/lib/photometry";
import type { PointingMode, SensorConfig } from "@/lib/sensor";
import { fmtDeg, fmtDuration, fmtInt, fmtKm, fmtSigma, fmtUtc } from "@/lib/format";
import { Button, Field, KeyValue, Note, Section, Segmented, Slider, Stat, Toggle } from "../ui/controls";
import { SigmaRamp } from "../Legend";

export function SensorPanel({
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
}: {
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
}) {
  const tel = React.useMemo(() => buildTelescopeModel(cfg.telescope), [cfg.telescope]);
  const site = cfg.site;
  const s = snap?.sensor;
  const darkRequired = cfg.maxSunElevationDeg < 90;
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
  const pct = snap && snap.objects ? ((s?.observed ?? 0) / snap.objects) * 100 : 0;

  return (
    <>
      <div className="sensor-card">
        <div className="sensor-card__title">
          <span className="sensor-card__badge">{site.stationNumber}</span>
          <div>
            <strong>
              {site.abbreviation} · {site.name}
            </strong>
            <small>
              {site.operator} · {site.phenomenology} · PlaneWave Delta Rho 500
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
        <div className={`sensor-card__sun ${s?.siteDark ? "is-dark" : "is-bright"}`}>
          <span className="ui-dot" />
          Sun at site {fmtDeg(sunEl)} · {condition}
          {s?.siteDark ? " · observing" : darkRequired ? " · too bright" : ""}
        </div>
      </div>

      {!s?.siteDark && darkRequired && (
        <Note tone="warn">
          <p>
            The Sun is above the {cfg.maxSunElevationDeg}° limit at Utsteinen, so no optical observations are possible.
            Around the austral summer (roughly mid-November to early March) the Sun never gets that low.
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

      <Section title="Field of regard">
        <Segmented<PointingMode>
          value={cfg.mode}
          onChange={(mode) => set({ mode })}
          options={[
            { value: "for", label: "Zenith-centred FOR", title: "Anything above the elevation mask" },
            { value: "staring", label: "Staring at zenith", title: "Only the telescope field of view at zenith" },
          ]}
        />
        {cfg.mode === "for" ? (
          <Slider
            label="Minimum elevation"
            value={cfg.minElevationDeg}
            min={0}
            max={80}
            step={1}
            format={(v) => `${v}° (cone ±${90 - v}°)`}
            onChange={(minElevationDeg) => set({ minElevationDeg })}
          />
        ) : (
          <p className="ui-muted small">
            Field of view {tel.fovXDeg.toFixed(2)}° × {tel.fovYDeg.toFixed(2)}° (modelled as a cone of radius{" "}
            {tel.fovEquivalentRadiusDeg.toFixed(2)}° around the zenith).
          </p>
        )}
        <Toggle label="Show FOR volume" checked={view.showFor} onChange={(showFor) => onView({ showFor })} />
        <Slider
          label="Drawn out to"
          value={view.forRangeKm}
          min={500}
          max={site.maxRangeKm}
          log
          format={(v) => fmtKm(v)}
          onChange={(forRangeKm) => onView({ forRangeKm })}
          disabled={!view.showFor}
        />
        <Toggle
          label="FOR edge at reference altitudes"
          hint="550 km, 1,200 km, GNSS, GEO and the GEO belt"
          checked={view.showRings}
          onChange={(showRings) => onView({ showRings })}
          disabled={!view.showFor}
        />
        {cfg.mode === "for" && cfg.minElevationDeg >= 10 && (
          <p className="ui-muted small">
            From 72° S the GEO belt never rises above about 9.5°, so geostationary objects stay outside this FOR.
          </p>
        )}
      </Section>

      <Section title="Detection model">
        <Toggle
          label="Site must be dark"
          hint="Sun below the limit at Utsteinen"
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
            <Slider
              label="Astrometric accuracy"
              value={cfg.od.angularSigmaArcsec}
              min={0.2}
              max={5}
              step={0.1}
              format={(v) => `${v.toFixed(1)}″`}
              onChange={(angularSigmaArcsec) => set({ od: { ...cfg.od, angularSigmaArcsec } })}
            />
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
              Each detection is an angles-only measurement (σ = range × accuracy) fused in a covariance-only Kalman filter.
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
