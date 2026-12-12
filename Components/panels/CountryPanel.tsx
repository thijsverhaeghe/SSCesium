import React from "react";
import type { SpaceObject } from "@/lib/catalog";
import { fmtDuration, fmtInt, fmtUtc } from "@/lib/format";
import { CountryUnit, countryList } from "@/lib/geo/countries";
import { CountryOverlay, CountryPass, CountrySettings, INSIDE_HEX, OthersMode } from "@/lib/scenarios/countryOverlay";
import type { OrbitMode } from "@/lib/engine";
import { Button, Field, Note, Section, Segmented, Slider, Stat, Toggle } from "../ui/controls";
import { OrbitControl } from "./OrbitControl";

const QUICK = ["BE", "NL", "LU", "FR", "DE", "GB"];
const STEPS = [10, 30, 60];

export interface CountryPanelProps {
  /** 2D map: no side view, camera lock, profile or column. */
  flat: boolean;
  units: CountryUnit[] | null;
  unitsError: string | null;
  unitId: string;
  onUnit: (id: string) => void;
  settings: CountrySettings;
  onSettings: (s: Partial<CountrySettings>) => void;
  overlay: CountryOverlay | null;
  objects: SpaceObject[];
  tick: number;
  selected: number | null;
  onSelect: (i: number | null) => void;
  onTime: (ms: number) => void;
  // Camera
  locked: boolean;
  onLocked: (v: boolean) => void;
  onView: (v: "top" | "side") => void;
  showProfile: boolean;
  onProfile: (v: boolean) => void;
  // Scan
  scanRange: [number, number];
  scanning: number | null;
  onScan: (stepS: number) => void;
  onCancelScan: () => void;
  scanPasses: CountryPass[] | null;
  scanRangeDone: [number, number] | null;
  orbitMode: OrbitMode;
  onOrbitMode: (v: OrbitMode) => void;
}

function PassRow({ p, o, onClick, active }: { p: CountryPass; o: SpaceObject | undefined; onClick: () => void; active: boolean }) {
  return (
    <button type="button" className={`list-row${active ? " is-active" : ""}`} onClick={onClick}>
      <span className="list-row__main">
        <b>{o?.name ?? `#${p.i}`}</b>
        <small>
          {o?.norad} · {fmtUtc(p.startMs, false).slice(5)} · {fmtDuration(p.endMs - p.startMs)}
        </small>
      </span>
      <span className="list-row__aside">{Math.round(p.minAltKm).toLocaleString("en-US")} km</span>
    </button>
  );
}

export function CountryPanel(p: CountryPanelProps) {
  const [step, setStep] = React.useState(30);
  const [query, setQuery] = React.useState("");
  const list = React.useMemo(() => (p.units ? countryList(p.units) : []), [p.units]);
  const unit = list.find((u) => u.id === p.unitId) ?? null;
  const ov = p.overlay;
  // `tick` refreshes the live lists.
  const inside = React.useMemo(() => (ov ? ov.nowInside().slice().sort((a, b) => a.altKm - b.altKm) : []), [ov, p.tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const log = React.useMemo(() => (ov ? ov.passLog().slice(0, 200) : []), [ov, p.tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const seen = ov?.uniqueSeen ?? 0;
  const filtered = query
    ? list.filter((u) => u.name.toLowerCase().includes(query.toLowerCase()) || u.codes.some((c) => c.toLowerCase() === query.toLowerCase()))
    : list;
  const scanObjects = React.useMemo(() => (p.scanPasses ? new Set(p.scanPasses.map((x) => x.i)).size : 0), [p.scanPasses]);

  if (p.unitsError) return <Note tone="warn">Country borders could not be loaded: {p.unitsError}</Note>;
  if (!p.units) {
    return (
      <p className="ui-muted">
        <span className="spinner" /> Loading country borders…
      </p>
    );
  }

  return (
    <>
      <Section title="Country">
        <div className="chip-row">
          {QUICK.map((id) => {
            const u = list.find((x) => x.id === id);
            if (!u) return null;
            return (
              <button key={id} type="button" className={`ui-chip${p.unitId === id ? " is-active" : ""}`} onClick={() => p.onUnit(id)}>
                {u.name}
              </button>
            );
          })}
        </div>
        <div className="ui-row">
          <input className="ui-input" placeholder="Search a country…" value={query} onChange={(e) => setQuery(e.target.value)} />
          <select className="ui-input ui-select" value={p.unitId} onChange={(e) => p.onUnit(e.target.value)} aria-label="Country">
            {filtered.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
            {unit && !filtered.includes(unit) && <option value={unit.id}>{unit.name}</option>}
          </select>
        </div>
        {p.flat ? (
          <>
            <div className="btn-row">
              <Button onClick={() => p.onView("top")} variant="primary" title="Show the country on the map">
                Show the country
              </Button>
            </div>
            <p className="ui-muted small">
              Flat map: objects are shown at the point beneath them, with their altitude in the label. The side view, the camera lock, the
              altitude profile and the column need the 3D globe.
            </p>
          </>
        ) : (
          <>
            <div className="btn-row">
              <Button onClick={() => p.onView("top")} title="Look straight down at the country">
                Top view
              </Button>
              <Button onClick={() => p.onView("side")} variant="primary" title="Look at the column from the side: altitudes become visible">
                Side view
              </Button>
            </div>
            <Toggle label="Keep the camera on the country" hint="rotate and zoom around it; cannot pan away" checked={p.locked} onChange={p.onLocked} />
            <Toggle label="Altitude profile" hint="2D side view across the country, as seen from the camera" checked={p.showProfile} onChange={p.onProfile} />
          </>
        )}
      </Section>

      <Section title="Now over the country" aside={<span className="ui-muted small">{fmtInt(inside.length)}</span>}>
        <div className="stat-row">
          <Stat label="Now inside" value={fmtInt(inside.length)} />
          <Stat label="Seen while playing" value={fmtInt(seen)} />
        </div>
        {/* Fixed height: the panel does not jump as objects come and go. */}
        <div className="list list--fixed">
          {inside.length === 0 && (
            <p className="list__empty">No object below {fmtInt(p.settings.columnKm)} km over {unit?.name ?? "the country"} right now.</p>
          )}
          {inside.slice(0, 200).map((it) => {
              const o = p.objects[it.i];
              return (
                <button key={it.i} type="button" className={`list-row${p.selected === it.i ? " is-active" : ""}`} onClick={() => p.onSelect(it.i)}>
                  <span className="ui-dot" style={{ background: INSIDE_HEX }} />
                  <span className="list-row__main">
                    <b>{o?.name}</b>
                    <small>
                      {o?.norad} · {o?.type?.toLowerCase()} · {o?.country || "—"}
                    </small>
                  </span>
                  <span className="list-row__aside">{Math.round(it.altKm).toLocaleString("en-US")} km</span>
                </button>
              );
            })}
        </div>
      </Section>

      <Section title="Passes while playing" defaultOpen={false} aside={log.length ? <button type="button" className="ui-link small" onClick={() => ov?.clearLog()}>Clear</button> : undefined}>
        <div className="list list--fixed">
          {log.length === 0 && <p className="list__empty">Play the scenario: every object that crosses the country is logged here.</p>}
          {log.map((x, k) => (
            <PassRow key={`${x.i}-${x.startMs}-${k}`} p={x} o={p.objects[x.i]} active={p.selected === x.i} onClick={() => p.onSelect(x.i)} />
          ))}
        </div>
      </Section>

      <Section title="All passes in a time range">
        <p className="ui-muted small">
          Finds every pass between {fmtUtc(p.scanRange[0], false)} and {fmtUtc(p.scanRange[1], false)} (the In/Out marks, or the visible part
          of the time bar). Results appear as tracks in the time bar.
        </p>
        <Field label="Time step" hint="shorter finds brief LEO passes">
          <Segmented<number> size="sm" value={step} onChange={setStep} options={STEPS.map((s) => ({ value: s, label: `${s} s` }))} />
        </Field>
        {p.scanning !== null ? (
          <div className="modal__progress">
            <div className="ui-progress">
              <span style={{ width: `${(p.scanning * 100).toFixed(1)}%` }} />
            </div>
            <Button variant="danger" onClick={p.onCancelScan}>
              Cancel
            </Button>
          </div>
        ) : (
          <Button
            variant="primary"
            onClick={() => p.onScan(step)}
            disabled={p.scanRange[1] - p.scanRange[0] > 14 * 86400e3}
            title={p.scanRange[1] - p.scanRange[0] > 14 * 86400e3 ? "At most 14 days" : undefined}
          >
            Find passes ({fmtDuration(p.scanRange[1] - p.scanRange[0])})
          </Button>
        )}
        {p.scanPasses && p.scanRangeDone && (
          <>
            <p className="small">
              <b>{fmtInt(p.scanPasses.length)}</b> passes by <b>{fmtInt(scanObjects)}</b> objects ({fmtUtc(p.scanRangeDone[0], false)} –{" "}
              {fmtUtc(p.scanRangeDone[1], false).slice(11)}).
            </p>
            <div className="list list--tall">
              {p.scanPasses.slice(0, 300).map((x, k) => (
                <PassRow
                  key={`${x.i}-${x.startMs}-${k}`}
                  p={x}
                  o={p.objects[x.i]}
                  active={p.selected === x.i}
                  onClick={() => {
                    p.onSelect(x.i);
                    p.onTime(Math.round((x.startMs + x.endMs) / 2));
                  }}
                />
              ))}
            </div>
            {p.scanPasses.length > 300 && <p className="ui-muted small">First 300 shown.</p>}
          </>
        )}
      </Section>

      <Section title="Settings">
        <Slider
          label="Altitude limit (column height)"
          value={p.settings.columnKm}
          min={200}
          max={40000}
          log
          format={(v) => `${fmtInt(v)} km`}
          onChange={(v) => p.onSettings({ columnKm: v })}
        />
        <div className="chip-row">
          {[
            [600, "LEO 600"],
            [2000, "LEO"],
            [36000, "Up to GEO"],
          ].map(([v, l]) => (
            <button key={v} type="button" className={`ui-chip${p.settings.columnKm === v ? " is-active" : ""}`} onClick={() => p.onSettings({ columnKm: v as number })}>
              {l}
            </button>
          ))}
        </div>
        <Slider
          label="Margin around the border"
          value={p.settings.marginKm}
          min={0}
          max={500}
          step={10}
          format={(v) => (v ? `${v} km` : "borders only")}
          onChange={(v) => p.onSettings({ marginKm: v })}
        />
        <Field label="Other objects">
          <Segmented<OthersMode>
            size="sm"
            value={p.settings.others}
            onChange={(v) => p.onSettings({ others: v })}
            options={[
              { value: "normal", label: "Normal" },
              { value: "dim", label: "Dimmed" },
              { value: "hide", label: "Hidden" },
            ]}
          />
        </Field>
        <Toggle
          label="Column"
          hint={p.flat ? "translucent volume up to the altitude limit (3D globe only)" : "translucent volume up to the altitude limit"}
          checked={p.settings.showColumn}
          onChange={(v) => p.onSettings({ showColumn: v })}
        />
        <Toggle label="Labels" hint="name and altitude of objects over the country" checked={p.settings.showLabels} onChange={(v) => p.onSettings({ showLabels: v })} />
        <Field label="Orbits">
          <OrbitControl scenario="country" value={p.orbitMode} onChange={p.onOrbitMode} />
        </Field>
        <p className="ui-muted small">
          An object is <i>over</i> the country when its ground point is inside the borders (plus the margin) and it is below the altitude
          limit. Colours, dot size and filters come from the Objects and Display tabs.
        </p>
      </Section>
    </>
  );
}
