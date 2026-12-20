import React from "react";
import type { SpaceObject } from "@/lib/catalog";
import type { OrbitMode } from "@/lib/engine";
import { fmtUtc } from "@/lib/format";
import { DRIFT_HEX, DRIFT_LABEL, DriftClass, GeoOthers, GeoSettings, Waterfall, lonAt } from "@/lib/scenarios/geoOverlay";
import { fmtLon } from "../WaterfallPlot";
import { Button, Field, Note, Section, Segmented, Toggle } from "../ui/controls";
import { OrbitControl } from "./OrbitControl";
import { ObjectPicker } from "./ObjectPicker";

export interface GeoWindowSpec {
  backDays: number;
  aheadDays: number;
}

export const DEFAULT_GEO_WINDOW: GeoWindowSpec = { backDays: 7, aheadDays: 1 };

export const GEO_REGIONS: { label: string; range: [number, number] }[] = [
  { label: "Whole belt", range: [-180, 180] },
  { label: "Europe & Africa", range: [-40, 60] },
  { label: "Indian Ocean", range: [30, 110] },
  { label: "Asia & Pacific", range: [70, 180] },
  { label: "Americas", range: [-150, -30] },
];

export function GeoPanel(p: {
  waterfall: Waterfall | null;
  progress: number | null;
  error: string | null;
  computedFor: [number, number] | null;
  spec: GeoWindowSpec;
  onSpec: (s: GeoWindowSpec) => void;
  onCompute: () => void;
  objects: SpaceObject[];
  geoMask: Uint8Array | null;
  geoCount: number;
  interest: number[];
  onInterest: (ids: number[]) => void;
  selected: number | null;
  onSelect: (i: number) => void;
  settings: GeoSettings;
  onSettings: (s: Partial<GeoSettings>) => void;
  lonRange: [number, number];
  onLonRange: (r: [number, number]) => void;
  onShow3d: () => void;
  showPlot: boolean;
  onShowPlot: (v: boolean) => void;
  orbitMode: OrbitMode;
  onOrbitMode: (m: OrbitMode) => void;
  simMs: number;
}) {
  const wf = p.waterfall;
  const counts = React.useMemo(() => {
    const c: Record<DriftClass, number> = { kept: 0, east: 0, west: 0, unknown: 0 };
    if (wf) for (const k of wf.cls) c[k]++;
    return c;
  }, [wf]);
  const add = (i: number) => {
    if (!p.interest.includes(i)) p.onInterest([...p.interest, i]);
  };
  const outside = p.computedFor && (p.simMs < p.computedFor[0] || p.simMs > p.computedFor[1]);
  const isGeo = p.selected !== null && !!p.geoMask?.[p.selected];

  return (
    <>
      <Section title="GEO belt">
        <p className="small">
          <b>{p.geoCount.toLocaleString("en-US")}</b> objects in the GEO regime (period 1,300–1,800 min) are shown; the Objects tab is filtered
          to them while this tab is open.
        </p>
        {wf && (
          <div className="chip-row">
            {(["kept", "east", "west"] as DriftClass[]).map((k) => (
              <span key={k} className="ui-chip ui-chip--static" title={DRIFT_LABEL[k]}>
                <span className="ui-dot" style={{ background: DRIFT_HEX[k] }} />
                {k === "kept" ? "Station-kept" : k === "east" ? "Drifting east" : "Drifting west"}
                <span className="ui-chip__count">{counts[k]}</span>
              </span>
            ))}
          </div>
        )}
        <Field label="Colours" hint="globe and plot alike">
          <Segmented<GeoSettings["colorBy"]>
            size="sm"
            value={p.settings.colorBy}
            onChange={(colorBy) => p.onSettings({ colorBy })}
            options={[
              { value: "drift", label: "Drift", title: "Longitude drift over the waterfall window" },
              { value: "display", label: "As in Display", title: "The colour mode of the Display tab (type, country, …)" },
            ]}
          />
        </Field>
      </Section>

      <Section title="Waterfall">
        <Toggle label="Waterfall plot" hint="longitude against time, with the clock" checked={p.showPlot} onChange={p.onShowPlot} />
        <Field label="Window" hint={p.computedFor ? `${fmtUtc(p.computedFor[0], false).slice(0, 10)} – ${fmtUtc(p.computedFor[1], false).slice(0, 10)}` : undefined}>
          <div className="geo-window">
            <span className="ui-muted small">Back</span>
            <Segmented<number>
              size="sm"
              value={p.spec.backDays}
              onChange={(backDays) => p.onSpec({ ...p.spec, backDays })}
              options={[3, 7, 14, 30].map((d) => ({ value: d, label: `${d} d` }))}
            />
            <span className="ui-muted small">Ahead</span>
            <Segmented<number>
              size="sm"
              value={p.spec.aheadDays}
              onChange={(aheadDays) => p.onSpec({ ...p.spec, aheadDays })}
              options={[0, 1, 3].map((d) => ({ value: d, label: `${d} d` }))}
            />
          </div>
        </Field>
        <div className="conj-actions">
          <Button variant={outside ? "primary" : "default"} onClick={p.onCompute} disabled={p.progress !== null}>
            {p.progress !== null ? `Computing… ${Math.round(p.progress * 100)}%` : wf ? "Recompute around the clock" : "Compute"}
          </Button>
        </div>
        {outside && <Note tone="warn">The clock is outside the waterfall window: recompute to see it in the plot.</Note>}
        {p.error && <Note tone="warn">{p.error}</Note>}
        <Field label="Longitudes" hint={`${fmtLon(p.lonRange[0])} – ${fmtLon(p.lonRange[1])}`}>
          <div className="chip-row">
            {GEO_REGIONS.map((r) => (
              <button
                key={r.label}
                type="button"
                className={`ui-chip${p.lonRange[0] === r.range[0] && p.lonRange[1] === r.range[1] ? " is-active" : ""}`}
                onClick={() => p.onLonRange(r.range)}
              >
                {r.label}
              </button>
            ))}
          </div>
          <div className="conj-actions">
            <Button onClick={p.onShow3d} title="Point the camera at these longitudes of the belt">
              Show these longitudes in 3D
            </Button>
          </div>
        </Field>
        <p className="ui-muted small">
          In the plot: scroll to zoom in longitude, drag to pan, click a trace to add or remove an object of interest. To move the clock, click or
          drag in the date strip on the left, drag the clock line, or hold Shift. The marked arc on the ring is the plot&apos;s longitude range.
        </p>
      </Section>

      <Section title="Objects of interest" aside={<span className="ui-muted small">{p.interest.length}</span>}>
        {p.interest.length === 0 && <p className="ui-muted small">None yet: click traces in the plot, objects on the globe, or search below.</p>}
        <div className="conj-list">
          {p.interest.map((i) => {
            const o = p.objects[i];
            const j = wf ? wf.slot[i] : -1;
            const lon = wf && j >= 0 ? lonAt(wf, j, p.simMs) : NaN;
            const drift = wf && j >= 0 ? wf.drift[j] : NaN;
            const cls = wf && j >= 0 ? wf.cls[j] : "unknown";
            return (
              <div key={i} className={`conj-obj conj-obj--click${p.selected === i ? " is-selected" : ""}`} onClick={() => p.onSelect(i)}>
                <span className="ui-dot" style={{ background: DRIFT_HEX[cls] }} />
                <span className="conj-obj__name">
                  {o?.name} <span className="ui-muted small">{o?.norad}</span>
                </span>
                <span className="ui-muted small conj-obj__num">
                  {Number.isFinite(lon) ? fmtLon(lon, 2) : "—"}
                  {Number.isFinite(drift) ? ` · ${drift >= 0 ? "+" : ""}${drift.toFixed(2)}°/d` : ""}
                </span>
                <button
                  type="button"
                  className="ui-close"
                  onClick={(e) => {
                    e.stopPropagation();
                    p.onInterest(p.interest.filter((x) => x !== i));
                  }}
                  aria-label={`Remove ${o?.name}`}
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
        <div className="conj-pick">
          <ObjectPicker objects={p.objects} onPick={add} limitTo={p.geoMask ?? undefined} exclude={(i) => p.interest.includes(i)} placeholder="Add a GEO object: name, NORAD, COSPAR" />
          <Button onClick={() => p.selected !== null && add(p.selected)} disabled={!isGeo || p.interest.includes(p.selected!)} title="Add the selected object">
            Add selected
          </Button>
        </div>
        {p.interest.length > 0 && (
          <div className="conj-actions">
            <Button onClick={() => p.onInterest([])}>Clear</Button>
          </div>
        )}
        <Field label="Other objects" hint="globe and plot alike">
          <Segmented<GeoOthers>
            size="sm"
            value={p.settings.others}
            onChange={(others) => p.onSettings({ others })}
            options={[
              { value: "show", label: "Show" },
              { value: "dim", label: "Dim" },
              { value: "hide", label: "Hide", title: "Only the objects of interest" },
            ]}
          />
        </Field>
      </Section>

      <Section title="View">
        <Toggle label="GEO ring" hint="geostationary radius, longitudes every 10°" checked={p.settings.showRing} onChange={(v) => p.onSettings({ showRing: v })} />
        <Field label="Orbits">
          <OrbitControl scenario="geo" value={p.orbitMode} onChange={p.onOrbitMode} />
        </Field>
      </Section>
    </>
  );
}
