import React from "react";
import { makeGroundSite, nextDarkTime } from "@/lib/astro";
import type { Regime, SpaceObject } from "@/lib/catalog";
import { REGIMES, countryName } from "@/lib/catalog";
import { apiMessage, readApiJson } from "@/lib/apiJson";
import { CountryUnit, countryList, unitContains } from "@/lib/geo/countries";
import { fmtDuration, fmtInt, fmtUtc } from "@/lib/format";
import type { SensorConfig, SensorId } from "@/lib/sensor";
import {
  CLASS_LABEL,
  KIND_HEX,
  KIND_LABEL,
  KIND_SHORT,
  MAX_OVERRIDES,
  MAX_SITES,
  MIN_LEAD_MS,
  MarginWindow,
  OPERATOR_CLASSES,
  PassWindow,
  OperatorClass,
  SATRAN_KINDS,
  SatOverride,
  SatranFilter,
  SatranKind,
  SatranModel,
  SatranPayloadList,
  SatranResult,
  SatranSat,
  SatranSite,
  aheadSummary,
  compass,
  freeIcs,
  icsFile,
  newSiteId,
  overrideIsEmpty,
  overrideSummary,
  overridesFile,
  parseOverrides,
  parseSites,
  passesCsv,
  passesIcs,
  siteSummary,
  sitesFile,
  trackSummary,
  windowsCsv,
  windowsIcs,
} from "@/lib/satran";
import type { SatranOthers, StripMode } from "@/lib/scenarios/satranOverlay";
import { Button, Chip, Field, KeyValue, Note, Section, Segmented, Slider, Stat, Toggle } from "../ui/controls";
import { VirtualList } from "../ui/VirtualList";

export interface SatranDataState {
  list: SatranPayloadList | null;
  loading: boolean;
  error: string | null;
  tokenRequired: boolean;
  storage: boolean;
  nextUpdateMs: number | null;
}

export type SatranSpanH = 24 | 72 | 168;
/** Warnings: their satellites over our sites. Track: our sensors on their satellites. */
export type SatranMode = "warn" | "track";
/** How recent our own pass must be before a warning window. */
export type SatranFreshH = 6 | 12 | 24;

export interface SatranPanelProps {
  data: SatranDataState;
  onReloadData: () => void;
  candidates: SatranSat[];
  selectedSats: SatranSat[];
  filter: SatranFilter;
  onFilter: (f: Partial<SatranFilter>) => void;
  model: SatranModel;
  onModel: (m: Partial<SatranModel>) => void;
  sites: SatranSite[];
  onSites: (s: SatranSite[]) => void;
  spanH: SatranSpanH;
  onSpanH: (h: SatranSpanH) => void;
  result: SatranResult | null;
  windows: MarginWindow[];
  /** The inputs changed since the result was computed. */
  stale: boolean;
  progress: number | null;
  error: string | null;
  onCompute: () => void;
  onCancel: () => void;
  objects: SpaceObject[];
  simMs: number;
  onWindow: (w: { i: number; a: number; b: number }) => void;
  picking: boolean;
  onPick: (cb: ((latDeg: number, lonDeg: number) => void) | null) => void;
  others: SatranOthers;
  onOthers: (o: SatranOthers) => void;
  onViewSites: () => void;
  inViewNow: number;
  mode: SatranMode;
  onMode: (m: SatranMode) => void;
  /** Our sensors with the Sensor tab's current settings. */
  sensors: { id: SensorId; config: SensorConfig }[];
  shownSensors: SensorId[];
  onShownSensors: (ids: SensorId[]) => void;
  /** Open the Sensor tab on this sensor (its settings). */
  onEditSensor: (id: SensorId) => void;
  /** The passes of the sensors shown. */
  passes: PassWindow[];
  /** Per warning window: our last pass of the satellite before it (see lib/satran.ts). */
  before: (PassWindow | null)[];
  freshH: SatranFreshH;
  onFreshH: (h: SatranFreshH) => void;
  lines: boolean;
  onLines: (on: boolean) => void;
  rings: boolean;
  onRings: (on: boolean) => void;
  strips: StripMode;
  onStrips: (m: StripMode) => void;
  /** Country borders (for country sites), loaded with the tab. */
  units: CountryUnit[] | null;
  unitsError: string | null;
  /** Every enabled country site has its borders. */
  areasReady: boolean;
  /** The user's own settings per satellite (this browser only). */
  overrides: SatOverride[];
  onOverrides: (list: SatOverride[]) => void;
  /** GCAT's candidates without the user's settings (their GCAT type). */
  gcatSats: SatranSat[];
  /** The object selected on the globe or in a list (catalogue index). */
  selectedIndex: number | null;
}

const GAP_OPTIONS = [15, 30, 60, 120] as const;
const hhmm = (ms: number) => fmtUtc(ms).slice(11, 19);
const day = (ms: number) => fmtUtc(ms).slice(5, 10);
const fmtDeg = (v: number) => `${v < 0 ? "−" : ""}${Math.abs(v)}°`;

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------- data card

function GcatStatus({ data, onReload }: { data: SatranDataState; onReload: () => void }) {
  const list = data.list;
  const nowMs = Date.now();
  const generatedMs = list ? Date.parse(list.generated) : NaN;
  const age = nowMs - generatedMs;
  const tone = !list ? "bad" : age > 30 * 86400e3 ? "warn" : "ok";
  const [open, setOpen] = React.useState(false);
  const [token, setToken] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState<{ ok: boolean; text: string } | null>(null);
  const waitUntil = data.nextUpdateMs && data.nextUpdateMs > nowMs ? data.nextUpdateMs : null;

  const update = async () => {
    setBusy(true);
    setStatus({ ok: true, text: "Downloading GCAT's payload catalogue (about 5 MB, a few seconds)…" });
    try {
      const res = await fetch("/api/gcat-update", { method: "POST", headers: token ? { "x-update-token": token } : {} });
      const r = await readApiJson(res);
      if (!res.ok) throw new Error(apiMessage(r, "Update failed"));
      setStatus({ ok: true, text: apiMessage(r, "Updated.") });
      setOpen(false);
    } catch (e) {
      setStatus({ ok: false, text: e instanceof Error ? e.message : "Update failed" });
    } finally {
      setBusy(false);
      onReload();
    }
  };

  return (
    <div className={`data-status data-status--${tone}`}>
      <div className="data-status__row">
        <span className="ui-dot" />
        <div className="data-status__text">
          <b>Satellite purposes (GCAT)</b>
          <span>
            {list
              ? `updated ${fmtDuration(age)} ago${list.gcatUpdated ? ` · GCAT of ${list.gcatUpdated}` : ""}`
              : data.loading
                ? "loading…"
                : data.error
                  ? "could not be loaded"
                  : "not downloaded yet"}
          </span>
        </div>
        <button
          type="button"
          className={`ui-btn ui-btn--small${list && !open ? "" : " ui-btn--primary"}`}
          onClick={() => (data.tokenRequired ? setOpen(!open) : void update())}
          disabled={busy || !!waitUntil}
          title={waitUntil ? `GCAT changes every few days: the next update is possible from ${fmtUtc(waitUntil, false)}` : "Download the latest list from GCAT"}
        >
          {busy ? "Updating…" : data.tokenRequired && open ? "Close" : "Update"}
        </button>
      </div>
      {data.error && <p className="small ui-warn">{data.error}</p>}
      {!data.storage && <p className="small ui-warn">This server has no storage connected, so the list cannot be kept (see the README, Deploying on Vercel).</p>}
      {open && data.tokenRequired && (
        <div className="data-status__form">
          <input className="ui-input" type="password" placeholder="Update token" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />
          <Button variant="primary" onClick={() => void update()} disabled={busy || !token}>
            Download from GCAT
          </Button>
        </div>
      )}
      {status && <p className={`small ${status.ok ? "ui-muted" : "ui-warn"}`}>{status.text}</p>}
      <p className="small ui-muted">
        Purposes from GCAT (J. McDowell, planet4589.org/space/gcat, CC-BY-4.0): optical and radar imaging, SIGINT and early warning, still operating. The
        orbits are this site&apos;s Space-Track elements.
      </p>
    </div>
  );
}

// -------------------------------------------------------------------- sites

function SiteForm({
  initial,
  onSave,
  onCancel,
  picking,
  onPick,
  units,
}: {
  initial: SatranSite | null;
  onSave: (s: SatranSite) => void;
  onCancel: () => void;
  picking: boolean;
  onPick: SatranPanelProps["onPick"];
  units: CountryUnit[] | null;
}) {
  const [mode, setMode] = React.useState<"point" | "country">(initial?.area ? "country" : "point");
  const [name, setName] = React.useState(initial?.name ?? "");
  const [lat, setLat] = React.useState(initial ? String(initial.latDeg) : "");
  const [lon, setLon] = React.useState(initial ? String(initial.lonDeg) : "");
  const [radius, setRadius] = React.useState(String(initial?.radiusKm ?? 2));
  const [area, setArea] = React.useState(initial?.area ?? "");
  const [mainOnly, setMainOnly] = React.useState(initial?.mainOnly ?? false);
  const [query, setQuery] = React.useState("");
  const [err, setErr] = React.useState<string | null>(null);
  React.useEffect(() => () => onPick(null), [onPick]);
  const list = React.useMemo(() => (units ? countryList(units) : []), [units]);
  const unit = list.find((u) => u.id === area) ?? null;
  const shown = query.trim()
    ? list.filter((u) => u.name.toLowerCase().includes(query.trim().toLowerCase()) || u.codes.some((c) => c.toLowerCase() === query.trim().toLowerCase()))
    : list;

  const save = () => {
    if (mode === "country") {
      if (!unit) return setErr("Choose a country");
      onSave({
        id: initial?.id ?? newSiteId(),
        name: name.trim().slice(0, 60) || unit.name,
        latDeg: Math.round(unit.center.lat * 1e4) / 1e4,
        lonDeg: Math.round(unit.center.lon * 1e4) / 1e4,
        radiusKm: 0,
        enabled: initial?.enabled ?? true,
        area: unit.id,
        ...(mainOnly ? { mainOnly: true } : {}),
      });
      return;
    }
    const la = Number(lat.replace(",", "."));
    const lo = Number(lon.replace(",", "."));
    const r = Number(radius.replace(",", "."));
    if (!Number.isFinite(la) || Math.abs(la) > 90) return setErr("Latitude: −90 to 90 (degrees north)");
    if (!Number.isFinite(lo) || Math.abs(lo) > 180) return setErr("Longitude: −180 to 180 (degrees east)");
    if (!Number.isFinite(r) || r < 0 || r > 500) return setErr("Radius: 0 to 500 km");
    onSave({ id: initial?.id ?? newSiteId(), name: name.trim().slice(0, 60) || "Site", latDeg: la, lonDeg: lo, radiusKm: r, enabled: initial?.enabled ?? true });
  };

  return (
    <form
      className="ui-form satran-form"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <Segmented<"point" | "country">
        size="sm"
        value={mode}
        onChange={(m) => {
          setMode(m);
          setErr(null);
        }}
        options={[
          { value: "point", label: "Point" },
          { value: "country", label: "Country" },
        ]}
      />
      <input className="ui-input" placeholder={mode === "country" ? (unit?.name ?? "Name") : "Name"} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
      {mode === "point" ? (
        <div className="satran-form__grid">
          <label>
            <span className="small ui-muted">Latitude (°N)</span>
            <input className="ui-input" inputMode="decimal" value={lat} onChange={(e) => setLat(e.target.value)} placeholder="50.85" />
          </label>
          <label>
            <span className="small ui-muted">Longitude (°E)</span>
            <input className="ui-input" inputMode="decimal" value={lon} onChange={(e) => setLon(e.target.value)} placeholder="4.35" />
          </label>
          <label>
            <span className="small ui-muted">Radius (km)</span>
            <input className="ui-input" inputMode="decimal" value={radius} onChange={(e) => setRadius(e.target.value)} />
          </label>
        </div>
      ) : !units ? (
        <p className="small ui-muted">
          <span className="spinner" /> Loading the country borders…
        </p>
      ) : (
        <>
          <div className="ui-row">
            <input className="ui-input" placeholder="Search a country…" value={query} onChange={(e) => setQuery(e.target.value)} />
            <select className="ui-input ui-select" value={area} onChange={(e) => setArea(e.target.value)} aria-label="Country">
              <option value="">Choose…</option>
              {shown.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
              {unit && !shown.includes(unit) && <option value={unit.id}>{unit.name}</option>}
            </select>
          </div>
          <Toggle
            label="Main territory only"
            hint="Its largest part: the mainland, without islands or overseas parts"
            checked={mainOnly}
            onChange={setMainOnly}
          />
          <p className="small ui-muted">A window starts when a satellite can observe any point of the country (Natural Earth borders, simplified to about a kilometre).</p>
        </>
      )}
      <div className="ui-row">
        <Button
          onClick={() =>
            picking
              ? onPick(null)
              : onPick((la, lo) => {
                  setErr(null);
                  if (mode === "country") {
                    const hit = list.find((u) => unitContains(u, lo, la));
                    if (hit) setArea(hit.id);
                    else setErr("No country there");
                    return;
                  }
                  setLat(la.toFixed(4));
                  setLon(lo.toFixed(4));
                })
          }
        >
          {picking ? "Click the globe or map… (cancel)" : "Pick on the map"}
        </Button>
        <span style={{ flex: 1 }} />
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary">
          {initial ? "Save" : "Add"}
        </Button>
      </div>
      {err && <p className="small ui-warn">{err}</p>}
    </form>
  );
}

function SitesSection(p: SatranPanelProps) {
  const [editing, setEditing] = React.useState<string | "new" | null>(p.sites.length ? null : "new");
  const [msg, setMsg] = React.useState<{ ok: boolean; text: string } | null>(null);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const save = (s: SatranSite) => {
    const i = p.sites.findIndex((x) => x.id === s.id);
    p.onSites(i >= 0 ? p.sites.map((x) => (x.id === s.id ? s : x)) : [...p.sites, s]);
    setEditing(null);
  };
  const enabled = p.sites.filter((s) => s.enabled).length;

  return (
    <Section title="Sites" aside={<span className="ui-muted small">{p.sites.length ? `${enabled} of ${p.sites.length} on` : ""}</span>}>
      <p className="small ui-muted">
        The places to warn for: a point and a radius within which anything counts, or a whole country. Kept in this browser only, never sent to the server:
        export them to share or keep them.
      </p>
      {!p.areasReady && (p.unitsError ? <p className="small ui-warn">Country borders could not be loaded: {p.unitsError}</p> : <p className="small ui-muted">Loading the country borders…</p>)}
      {p.sites.length > 0 && (
        <div className="satran-sites">
          {p.sites.map((s) =>
            editing === s.id ? (
              <SiteForm key={s.id} initial={s} onSave={save} onCancel={() => setEditing(null)} picking={p.picking} onPick={p.onPick} units={p.units} />
            ) : (
              <div key={s.id} className={`satran-site${s.enabled ? "" : " is-off"}`}>
                <input
                  type="checkbox"
                  checked={s.enabled}
                  aria-label={`Use ${s.name}`}
                  onChange={(e) => p.onSites(p.sites.map((x) => (x.id === s.id ? { ...x, enabled: e.target.checked } : x)))}
                />
                <div className="satran-site__name">
                  <b>{s.name}</b>
                  <small>
                    {s.area
                      ? `country (${s.area})${s.mainOnly ? ", main territory" : ""}${p.units && !p.units.some((u) => u.id === s.area) ? " · not found in the borders" : ""}`
                      : `${s.latDeg.toFixed(3)}°, ${s.lonDeg.toFixed(3)}° · ${s.radiusKm ? `${s.radiusKm} km radius` : "point"}`}
                  </small>
                </div>
                <button type="button" className="ui-btn ui-btn--small ui-btn--ghost" onClick={() => setEditing(s.id)} title="Edit">
                  Edit
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn--small ui-btn--ghost"
                  title="Remove"
                  onClick={() => {
                    if (window.confirm(`Remove the site "${s.name}" from this browser?`)) p.onSites(p.sites.filter((x) => x.id !== s.id));
                  }}
                >
                  ✕
                </button>
              </div>
            )
          )}
        </div>
      )}
      {editing === "new" ? (
        <SiteForm initial={null} onSave={save} onCancel={() => setEditing(null)} picking={p.picking} onPick={p.onPick} units={p.units} />
      ) : (
        <div className="ui-row">
          <Button onClick={() => setEditing("new")} disabled={p.sites.length >= MAX_SITES}>
            Add a site
          </Button>
          <Button onClick={() => fileRef.current?.click()}>Import…</Button>
          <Button onClick={() => download("satran-sites.json", sitesFile(p.sites), "application/json")} disabled={!p.sites.length}>
            Export
          </Button>
          <Button variant="ghost" onClick={p.onViewSites} disabled={!p.sites.length}>
            View
          </Button>
        </div>
      )}
      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          try {
            const added = parseSites(JSON.parse(await f.text()));
            const ids = new Set(p.sites.map((s) => s.id));
            const merged = [...p.sites, ...added.map((s) => (ids.has(s.id) ? { ...s, id: newSiteId() } : s))].slice(0, MAX_SITES);
            p.onSites(merged);
            setMsg({ ok: true, text: `${added.length} site${added.length > 1 ? "s" : ""} imported.` });
          } catch (err) {
            setMsg({ ok: false, text: err instanceof Error ? err.message : "The file could not be read" });
          }
        }}
      />
      {msg && <p className={`small ${msg.ok ? "ui-muted" : "ui-warn"}`}>{msg.text}</p>}
    </Section>
  );
}

// --------------------------------------------------------------- satellites

function SatellitesSection(p: SatranPanelProps) {
  const f = p.filter;
  const passes = (s: SatranSat, skip: "kinds" | "classes" | "countries") =>
    (skip === "kinds" || f.kinds.includes(s.kind)) &&
    (skip === "classes" || f.classes.includes(s.cls)) &&
    (skip === "countries" || !f.countries.length || f.countries.includes(s.country)) &&
    (f.uncertain || !s.uncertain);
  const count = <K extends string>(skip: "kinds" | "classes" | "countries", key: (s: SatranSat) => K) => {
    const m = new Map<K, number>();
    for (const s of p.candidates) if (passes(s, skip)) m.set(key(s), (m.get(key(s)) ?? 0) + 1);
    return m;
  };
  const byKind = count("kinds", (s) => s.kind);
  const byClass = count("classes", (s) => s.cls);
  const byOwner = count("countries", (s) => s.country || "?");
  const owners = Array.from(byOwner.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([c]) => c);
  const shownOwners = Array.from(new Set([...owners.slice(0, 9), ...f.countries]));
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  return (
    <Section title="Satellites" aside={<span className="ui-muted small">{fmtInt(p.selectedSats.length)} selected</span>}>
      <Field label="Type">
        <div className="chip-row">
          {SATRAN_KINDS.map((k) => (
            <Chip key={k} active={f.kinds.includes(k)} color={KIND_HEX[k]} count={byKind.get(k) ?? 0} onClick={() => p.onFilter({ kinds: toggle(f.kinds, k) })}>
              {KIND_LABEL[k]}
            </Chip>
          ))}
        </div>
      </Field>
      <Field label="Operator">
        <div className="chip-row">
          {OPERATOR_CLASSES.map((c: OperatorClass) => (
            <Chip key={c} active={f.classes.includes(c)} count={byClass.get(c) ?? 0} onClick={() => p.onFilter({ classes: toggle(f.classes, c) })}>
              {CLASS_LABEL[c]}
            </Chip>
          ))}
        </div>
      </Field>
      <Field label="Owner" hint={f.countries.length ? `${f.countries.length} chosen` : "all"}>
        <div className="chip-row">
          <Chip active={!f.countries.length} onClick={() => p.onFilter({ countries: [] })}>
            All
          </Chip>
          {shownOwners.map((c) => (
            <Chip
              key={c}
              active={!f.countries.length || f.countries.includes(c)}
              count={byOwner.get(c) ?? 0}
              onClick={() => p.onFilter({ countries: !f.countries.length ? [c] : toggle(f.countries, c) })}
            >
              <span title={countryName(c)}>{c}</span>
            </Chip>
          ))}
        </div>
      </Field>
      <Toggle label="Include uncertain purposes" hint="GCAT marks some categories with a question mark" checked={f.uncertain} onChange={(v) => p.onFilter({ uncertain: v })} />
      <p className="small ui-muted">
        {fmtInt(p.selectedSats.length)} of {fmtInt(p.candidates.length)} operating payloads with current elements. Owners are Space-Track&apos;s codes (PRC: China,
        CIS: Russia and the former USSR).
      </p>
      {f.kinds.includes("sigint") && (
        <Note>SIGINT satellites listen almost continuously: plan emission control rather than timing. Their windows fill most of the span.</Note>
      )}
      {!f.classes.includes("commercial") && (
        <p className="small ui-muted">Commercial imagery can be bought by anyone: include it for the full picture (the gaps then shrink to an hour or less).</p>
      )}
    </Section>
  );
}

function AssumptionsSection({ model, onModel }: { model: SatranModel; onModel: (m: Partial<SatranModel>) => void }) {
  return (
    <Section title="Assumptions" defaultOpen={false}>
      <p className="small ui-muted">
        Generic sensor models, the same for every satellite of a type (unless set under Satellite settings): not the capabilities of particular satellites.
        For a country the Sun is taken beneath the satellite.
      </p>
      <Slider label="Optical: largest off-nadir angle" value={model.opticalOffNadirDeg} min={10} max={60} format={(v) => `${v}°`} onChange={(v) => onModel({ opticalOffNadirDeg: v })} />
      <Slider label="Optical: Sun at the site at least" value={model.opticalMinSunDeg} min={-6} max={30} format={(v) => `${v}°`} onChange={(v) => onModel({ opticalMinSunDeg: v })} />
      <Slider
        label="Radar: smallest incidence angle"
        value={model.sarIncidenceMinDeg}
        min={5}
        max={40}
        format={(v) => `${v}°`}
        onChange={(v) => onModel({ sarIncidenceMinDeg: Math.min(v, model.sarIncidenceMaxDeg - 5) })}
      />
      <Slider
        label="Radar: largest incidence angle"
        value={model.sarIncidenceMaxDeg}
        min={20}
        max={70}
        format={(v) => `${v}°`}
        onChange={(v) => onModel({ sarIncidenceMaxDeg: Math.max(v, model.sarIncidenceMinDeg + 5) })}
      />
      <Slider label="SIGINT: lowest elevation" value={model.sigintMinElDeg} min={0} max={30} format={(v) => `${v}°`} onChange={(v) => onModel({ sigintMinElDeg: v })} />
      <Slider label="Early warning: lowest elevation" value={model.ewMinElDeg} min={0} max={30} format={(v) => `${v}°`} onChange={(v) => onModel({ ewMinElDeg: v })} />
      <Slider label="Margin before and after each window" value={model.marginS} min={0} max={300} step={15} format={(v) => `±${v} s`} onChange={(v) => onModel({ marginS: v })} />
      <p className="small ui-muted">
        The margin covers orbit errors: element sets are a few days old and SGP4 drifts by kilometres a day, more for low or manoeuvring satellites. Prefer the
        next 24–72 hours.
      </p>
    </Section>
  );
}

// ------------------------------------------------------------------ results

function WindowRow({
  w,
  objects,
  sats,
  siteName,
  simMs,
  onWindow,
  own,
}: {
  w: MarginWindow;
  objects: SpaceObject[];
  sats: Map<number, SatranSat>;
  siteName: string | null;
  simMs: number;
  onWindow: SatranPanelProps["onWindow"];
  own: string;
}) {
  const o = objects[w.i];
  const s = sats.get(w.i);
  const now = w.a <= simMs && simMs <= w.b;
  const long = w.b - w.a > 3 * 3600e3;
  return (
    <button type="button" className={`satran-row${now ? " is-now" : ""}`} onClick={() => onWindow(w)} title={`${o?.name ?? ""}: ${fmtUtc(w.a)} – ${fmtUtc(w.b)} (with the margin)${own}`}>
      <span className="satran-row__time">
        <b>{hhmm(w.a)}</b>
        <small>
          {day(w.a)} · {fmtDuration(w.b - w.a)}
        </small>
      </span>
      <span className="satran-row__name">
        <b>{o?.name ?? `#${w.i}`}</b>
        <small>
          {s ? `${s.country || "?"} · ` : ""}
          {long ? "persistent" : `max ${Math.round(w.maxElDeg)}° · ${compass(w.azStartDeg)}→${compass(w.azEndDeg)}`}
          {siteName ? ` · ${siteName}` : ""}
        </small>
      </span>
      <span className="satran-badge" style={{ borderColor: KIND_HEX[w.kind], color: KIND_HEX[w.kind] }}>
        {KIND_SHORT[w.kind]}
      </span>
    </button>
  );
}

/** The span, Compute / Cancel and the state of the result (shared by both views: one scan computes both). */
function ScanControls(p: SatranPanelProps) {
  const r = p.result;
  const outside = !!r && (p.simMs < r.t0 || p.simMs > r.t1);
  const enabledSites = p.sites.filter((s) => s.enabled).length;
  const busy = p.progress !== null;
  const track = p.mode === "track";
  return (
    <>
      <div className="ui-row">
        <Segmented<SatranSpanH>
          value={p.spanH}
          onChange={p.onSpanH}
          options={[
            { value: 24, label: "24 h" },
            { value: 72, label: "72 h" },
            { value: 168, label: "7 days" },
          ]}
        />
        {busy ? (
          <Button onClick={p.onCancel}>Cancel ({Math.round((p.progress ?? 0) * 100)}%)</Button>
        ) : (
          <Button variant={p.stale || outside || !r ? "primary" : "default"} onClick={p.onCompute} disabled={!p.selectedSats.length || (!track && !enabledSites)}>
            {r ? "Compute again" : "Compute"}
          </Button>
        )}
      </div>
      {!track && !enabledSites && <p className="small ui-warn">Add a site (or switch one on) to compute its windows.</p>}
      {(track || enabledSites > 0) && !p.selectedSats.length && <p className="small ui-warn">No satellites selected: choose a type, an operator and an owner above.</p>}
      {p.error && <p className="small ui-warn">{p.error}</p>}
      {r && !busy && (p.stale || outside) && (
        <p className="small ui-warn">{outside ? "The clock is outside the computed span: compute again from the current time." : "The settings changed since this was computed."}</p>
      )}
      {r && (
        <p className="small ui-muted">
          {fmtUtc(r.t0, false)} to {fmtUtc(r.t1, false).slice(5)}, {fmtInt(r.sats.length)} satellites, every {r.stepS} s
          {track ? "" : `, margin ±${r.model.marginS} s`} · computed in {(r.durationMs / 1000).toFixed(1)} s in this browser.
        </p>
      )}
    </>
  );
}

function ResultsSection(p: SatranPanelProps) {
  const r = p.result;
  const [site, setSite] = React.useState(-1);
  const [gapMin, setGapMin] = React.useState<(typeof GAP_OPTIONS)[number]>(30);
  const siteCount = r?.sites.length ?? 0;
  const siteSel = site < siteCount ? site : -1;
  const ws = React.useMemo(() => (siteSel < 0 ? p.windows : p.windows.filter((w) => w.site === siteSel)), [p.windows, siteSel]);
  const sats = React.useMemo(() => new Map((r?.sats ?? []).map((s) => [s.i, s])), [r]);
  const upcoming = React.useMemo(() => ws.filter((w) => w.b >= p.simMs), [ws, p.simMs]);
  const calSites = r ? (siteSel < 0 ? r.sites.map((x) => x.name).join(", ") : (r.sites[siteSel]?.name ?? "")) : "";
  const nowList = upcoming.filter((w) => w.a <= p.simMs);
  const next = upcoming.find((w) => w.a > p.simMs) ?? null;
  const summaries = React.useMemo(
    () => (r ? r.sites.map((_, j) => siteSummary(p.windows.filter((w) => w.site === j), r.t0, r.t1, gapMin * 60e3)) : []),
    [r, p.windows, gapMin]
  );
  // Our last pass of each window's satellite, for the tooltips.
  const ownText = React.useMemo(() => {
    const m = new Map<MarginWindow, string>();
    p.windows.forEach((w, k) => {
      const own = p.before[k];
      if (own) m.set(w, ` · our last pass before: ${r?.sensors[own.sensor]?.name ?? ""}, ${fmtDuration(w.a - own.b)} before`);
    });
    return m;
  }, [p.windows, p.before, r]);

  return (
    <Section title="Warnings" aside={p.inViewNow ? <span className="small ui-yes">{p.inViewNow} in view now</span> : undefined}>
      <ScanControls {...p} />
      {r && siteCount > 1 && (
        <Segmented<number> size="sm" value={siteSel} onChange={setSite} options={[{ value: -1, label: "All sites" }, ...r.sites.map((s, j) => ({ value: j, label: s.name }))]} />
      )}
      {r && (
        <>
          <div className={`satran-now${nowList.length ? " is-now" : ""}`}>
            {nowList.length ? (
              <>
                <b>In view now:</b> {nowList.slice(0, 3).map((w) => `${p.objects[w.i]?.name ?? w.i} (${KIND_SHORT[w.kind]})`).join(", ")}
                {nowList.length > 3 ? ` and ${nowList.length - 3} more` : ""} · free from{" "}
                {(() => {
                  const end = Math.max(...nowList.map((w) => w.b));
                  return `${hhmm(end)} UTC at the earliest`;
                })()}
              </>
            ) : next ? (
              <>
                <b>Next in {fmtDuration(next.a - p.simMs)}:</b> {p.objects[next.i]?.name ?? next.i} ({KIND_LABEL[next.kind]}), {hhmm(next.a)}–{hhmm(next.b)} UTC
              </>
            ) : (
              <>No more windows in the computed span.</>
            )}
          </div>
          {siteSel < 0 && siteCount > 1 ? (
            <KeyValue
              rows={r.sites.map((s, j) => [
                s.name,
                `${fmtInt(summaries[j].windows)} windows · ${Math.round(summaries[j].coveredFraction * 100)}% observable · gap ≤ ${fmtDuration(summaries[j].longestGapMs)}`,
              ])}
            />
          ) : (
            summaries[Math.max(0, siteSel)] && (
              <div className="ui-stats">
                <Stat label="windows" value={fmtInt(summaries[Math.max(0, siteSel)].windows)} />
                <Stat label="of the time observable" value={`${Math.round(summaries[Math.max(0, siteSel)].coveredFraction * 100)}%`} />
                <Stat label="longest gap" value={fmtDuration(summaries[Math.max(0, siteSel)].longestGapMs)} />
              </div>
            )
          )}
          <div className="satran-list">
            {upcoming.length ? (
              <VirtualList
                items={upcoming}
                rowHeight={44}
                renderRow={(w) => (
                  <WindowRow
                    w={w}
                    objects={p.objects}
                    sats={sats}
                    siteName={siteSel < 0 && siteCount > 1 ? (r.sites[w.site]?.name ?? null) : null}
                    simMs={p.simMs}
                    onWindow={p.onWindow}
                    own={ownText.get(w) ?? ""}
                  />
                )}
              />
            ) : (
              <p className="small ui-muted">No windows from the current time to the end of the span.</p>
            )}
          </div>
          <p className="small ui-muted">
            {fmtInt(upcoming.length)} windows from now on (with the margin): start, date and duration, then the highest elevation and the direction the
            satellite appears and disappears, seen from the site. EO optical, SAR radar, SIG SIGINT, EW early warning. Click one to go to its start and select
            the satellite; its tooltip gives the end and our last pass before it.
          </p>
          <Field label="Gaps without any window" hint={`at least ${gapMin < 60 ? `${gapMin} min` : `${gapMin / 60} h`}`}>
            <Segmented<(typeof GAP_OPTIONS)[number]>
              size="sm"
              value={gapMin}
              onChange={setGapMin}
              options={GAP_OPTIONS.map((g) => ({ value: g, label: g < 60 ? `${g} min` : `${g / 60} h` }))}
            />
          </Field>
          {(siteSel < 0 ? r.sites.map((_, j) => j) : [siteSel]).map((j) => {
            const free = summaries[j]?.free.filter((g) => g[1] > p.simMs) ?? [];
            return (
              <div key={j} className="satran-gaps">
                {siteCount > 1 && <b className="small">{r.sites[j].name}</b>}
                {free.length ? (
                  free.slice(0, 40).map(([a, b]) => (
                    <span key={a} className="satran-gap">
                      {day(a)} {hhmm(Math.max(a, p.simMs)).slice(0, 5)}–{a === b ? "" : `${day(b) !== day(a) ? `${day(b)} ` : ""}${hhmm(b).slice(0, 5)}`} ·{" "}
                      {fmtDuration(b - Math.max(a, p.simMs))}
                    </span>
                  ))
                ) : (
                  <span className="small ui-muted">None from now on: the site is observable at least every {gapMin < 60 ? `${gapMin} min` : `${gapMin / 60} h`}.</span>
                )}
              </div>
            );
          })}
          <div className="ui-row">
            <Button
              onClick={() => {
                const stamp = new Date(r.t0).toISOString().slice(0, 16).replace(/[-:T]/g, "");
                download(`satran-${stamp}.csv`, windowsCsv(r, p.windows, p.objects, p.before), "text/csv");
              }}
              disabled={!p.windows.length}
            >
              Export CSV
            </Button>
            <Button
              onClick={() => {
                const keep = (w: MarginWindow) => w.b >= p.simMs && (siteSel < 0 || w.site === siteSel);
                const events = windowsIcs(r, p.windows.filter(keep), p.objects, p.before.length ? p.before.filter((_, k) => keep(p.windows[k])) : undefined);
                if (events.length > 3000 && !window.confirm(`${fmtInt(events.length)} events: calendars can be slow with that many. Export them?`)) return;
                download(`satran-windows-${stampOf(r.t0)}.ics`, icsFile(`SATRAN windows · ${calSites}`, events), "text/calendar");
              }}
              disabled={!upcoming.length}
              title="The windows from now on, as calendar events (iCalendar)"
            >
              Calendar
            </Button>
            <Button
              onClick={() => download(`satran-free-${stampOf(r.t0)}.ics`, icsFile(`SATRAN free periods · ${calSites}`, freeIcs(r, p.windows, gapMin * 60e3, p.simMs, siteSel)), "text/calendar")}
              title={`The gaps of at least ${gapMin < 60 ? `${gapMin} min` : `${gapMin / 60} h`} from now on, as calendar events`}
            >
              Free periods
            </Button>
          </div>
          <p className="small ui-muted">
            Made in this browser; nothing is uploaded. The calendar files (.ics) take the windows or the free periods from now on{siteCount > 1 ? ", of the site chosen above" : ""}.
          </p>
        </>
      )}
    </Section>
  );
}

const stampOf = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace(/[-:T]/g, "");

// --------------------------------------------------- our sensors on their satellites

/** A sensor's detection settings in a line (from the Sensor tab). */
function sensorLine(c: SensorConfig): string {
  const sky =
    c.kind === "optical" && c.mode === "staring"
      ? "staring at the zenith"
      : c.maxElevationDeg < 90
        ? `elevation ${c.minElevationDeg}–${c.maxElevationDeg}°`
        : `elevation ≥ ${c.minElevationDeg}°`;
  const range = `${fmtInt(c.site.minRangeKm)}–${fmtInt(c.site.maxRangeKm)} km`;
  if (c.kind === "radar") {
    const sens = c.radar.useSensitivity ? `${c.radar.refRcsM2} m² at ${fmtInt(c.radar.refRangeKm)} km` : "sensitivity off";
    return `${sky}, ${range}, ${sens}, day and night`;
  }
  const dark = c.maxSunElevationDeg >= 90 ? "any light" : `Sun ≤ ${fmtDeg(c.maxSunElevationDeg)}`;
  return `${sky}, ${range}, ${dark}${c.requireSunlit ? ", satellite sunlit" : ""}${c.usePhotometry ? ", brightness limit" : ""}`;
}

function SensorsSection(p: SatranPanelProps) {
  return (
    <Section title="Our sensors" aside={<span className="ui-muted small">{`${p.shownSensors.length} of ${p.sensors.length} shown`}</span>}>
      <p className="small ui-muted">
        The Sensor tab&apos;s models, with that tab&apos;s settings: a satellite counts when the sensor would detect it. Simulated from the published orbits, not
        real observations.
      </p>
      <div className="satran-sites">
        {p.sensors.map(({ id, config: c }) => {
          const on = p.shownSensors.includes(id);
          return (
            <div key={id} className={`satran-site satran-site--wrap${on ? "" : " is-off"}`}>
              <input
                type="checkbox"
                checked={on}
                aria-label={`Show ${c.site.name}`}
                onChange={(e) => p.onShownSensors(e.target.checked ? p.sensors.map((x) => x.id).filter((x) => x === id || p.shownSensors.includes(x)) : p.shownSensors.filter((x) => x !== id))}
              />
              <div className="satran-site__name">
                <b>
                  {c.site.name} · {c.kind === "radar" ? "radar" : "telescope"}, {c.site.place}
                </b>
                <small>{sensorLine(c)}</small>
              </div>
              <button type="button" className="ui-btn ui-btn--small ui-btn--ghost" onClick={() => p.onEditSensor(id)} title={`Open the Sensor tab on ${c.site.name}`}>
                Settings
              </button>
            </div>
          );
        })}
      </div>
    </Section>
  );
}

function PassRow({
  w,
  objects,
  sats,
  sensorAbbr,
  radar,
  simMs,
  onWindow,
}: {
  w: PassWindow;
  objects: SpaceObject[];
  sats: Map<number, SatranSat>;
  sensorAbbr: string;
  radar: boolean;
  simMs: number;
  onWindow: SatranPanelProps["onWindow"];
}) {
  const o = objects[w.i];
  const s = sats.get(w.i);
  const now = w.a <= simMs && simMs <= w.b;
  // Radar: the best margin above the detection threshold; telescope: the brightest magnitude.
  const quality = !Number.isFinite(w.best) ? "" : radar ? ` · ${w.best >= 0 ? "+" : ""}${w.best.toFixed(0)} dB` : ` · mag ${w.best.toFixed(1)}`;
  return (
    <button type="button" className={`satran-row${now ? " is-now" : ""}`} onClick={() => onWindow(w)} title={`${o?.name ?? ""}: ${fmtUtc(w.a)} – ${fmtUtc(w.b)}, highest ${Math.round(w.maxElDeg)}° at ${hhmm(w.tMaxMs)}, closest ${fmtInt(w.minRangeKm)} km`}>
      <span className="satran-row__time">
        <b>{hhmm(w.a)}</b>
        <small>
          {day(w.a)} · {fmtDuration(w.b - w.a)}
        </small>
      </span>
      <span className="satran-row__name">
        <b>{o?.name ?? `#${w.i}`}</b>
        <small>
          {s ? `${s.country || "?"} · ` : ""}
          {sensorAbbr} · max {Math.round(w.maxElDeg)}°{quality} · {compass(w.azStartDeg)}→{compass(w.azEndDeg)}
        </small>
      </span>
      <span className="satran-badge" style={{ borderColor: KIND_HEX[w.kind], color: KIND_HEX[w.kind] }}>
        {KIND_SHORT[w.kind]}
      </span>
    </button>
  );
}

function TrackSection(p: SatranPanelProps) {
  const r = p.result;
  const [sensor, setSensor] = React.useState(-1); // index among the sensors shown
  const shown = React.useMemo(() => (r ? r.sensors.filter((x) => p.shownSensors.includes(x.id)) : []), [r, p.shownSensors]);
  const sel = sensor < shown.length ? sensor : -1;
  const ps = React.useMemo(() => (sel < 0 ? p.passes : p.passes.filter((w) => w.site === sel)), [p.passes, sel]);
  const sum = React.useMemo(() => (r ? trackSummary(r, ps) : null), [r, ps]);
  const sats = React.useMemo(() => new Map((r?.sats ?? []).map((s) => [s.i, s])), [r]);
  const cfgOf = React.useMemo(() => new Map(p.sensors.map((x) => [x.id, x.config])), [p.sensors]);
  const upcoming = React.useMemo(() => ps.filter((w) => w.b >= p.simMs), [ps, p.simMs]);
  const nowList = upcoming.filter((w) => w.a <= p.simMs);
  const next = upcoming.find((w) => w.a > p.simMs) ?? null;
  // A telescope that is never dark enough in the span: when it next is (an hour or more).
  const darkAgain = React.useMemo(() => {
    const m = new Map<SensorId, number | null>();
    if (!r) return m;
    for (const x of r.sensors) {
      const c = cfgOf.get(x.id);
      if (x.kind !== "optical" || x.darkSteps > 0 || !c) continue;
      m.set(x.id, nextDarkTime(makeGroundSite(c.site.latDeg, c.site.lonDeg, c.site.elevationM / 1000), r.t1, c.maxSunElevationDeg));
    }
    return m;
  }, [r, cfgOf]);
  const neverByRegime = React.useMemo(() => {
    const m = new Map<Regime, number>();
    for (const i of sum?.never ?? []) {
      const g = p.objects[i]?.regime;
      if (g) m.set(g, (m.get(g) ?? 0) + 1);
    }
    return REGIMES.filter((g) => m.has(g)).map((g) => `${g} ${m.get(g)}`);
  }, [sum, p.objects]);
  const abbr = (k: number) => cfgOf.get(r?.sensors[k]?.id ?? "utsteinen")?.site.abbreviation ?? "";
  const days = r ? (r.t1 - r.t0) / 86400e3 : 1;

  return (
    <Section title="Passes" aside={p.inViewNow ? <span className="small ui-yes">{p.inViewNow} detectable now</span> : undefined}>
      <ScanControls {...p} />
      {r && !shown.length && <p className="small ui-warn">Switch on one of our sensors above.</p>}
      {r && shown.length > 0 && sum && (
        <>
          {shown.length > 1 && (
            <Segmented<number> size="sm" value={sel} onChange={setSensor} options={[{ value: -1, label: "Both" }, ...shown.map((x, j) => ({ value: j, label: x.name }))]} />
          )}
          <div className={`satran-now${nowList.length ? " is-now" : ""}`}>
            {nowList.length ? (
              <>
                <b>Detectable now:</b> {nowList.slice(0, 3).map((w) => `${p.objects[w.i]?.name ?? w.i} (${abbr(w.sensor)})`).join(", ")}
                {nowList.length > 3 ? ` and ${nowList.length - 3} more` : ""}
              </>
            ) : next ? (
              <>
                <b>Next pass in {fmtDuration(next.a - p.simMs)}:</b> {p.objects[next.i]?.name ?? next.i} ({KIND_LABEL[next.kind]}) by {r.sensors[next.sensor]?.name}, {hhmm(next.a)}–{hhmm(next.b)} UTC
              </>
            ) : (
              <>No more passes in the computed span.</>
            )}
          </div>
          <KeyValue
            rows={shown
              .filter((_, j) => sel < 0 || j === sel)
              .map((x) => {
                const k = r.sensors.indexOf(x);
                const c = cfgOf.get(x.id);
                if (x.kind === "optical" && !x.darkSteps) {
                  const t = darkAgain.get(x.id);
                  return [
                    x.name,
                    `never dark enough in the span (Sun above ${fmtDeg(c?.maxSunElevationDeg ?? -12)})${t ? `; dark again from ${fmtUtc(t, false).slice(0, 10)}` : ""}`,
                  ] as [string, string];
                }
                const n = sum.perSensor[k];
                return [x.name, `${fmtInt(n.passes)} passes · ${fmtInt(n.satellites)} of ${fmtInt(r.sats.length)} satellites · ${(n.passes / days).toFixed(n.passes / days < 10 ? 1 : 0)} a day`] as [string, string];
              })}
          />
          <div className="ui-stats">
            <Stat label="satellites seen" value={`${fmtInt(sum.observed)} of ${fmtInt(r.sats.length)}`} />
            <Stat label="passes a day (median)" value={Number.isFinite(sum.medianPassesPerDay) ? sum.medianPassesPerDay.toFixed(1) : "—"} />
            <Stat label="longest without a pass (median)" value={Number.isFinite(sum.medianLongestGapMs) ? fmtDuration(sum.medianLongestGapMs) : "—"} />
          </div>
          {sum.never.length > 0 && (
            <details className="satran-never">
              <summary className="small">
                {fmtInt(sum.never.length)} never within reach in the span{neverByRegime.length ? ` (${neverByRegime.join(", ")})` : ""}
              </summary>
              <p className="small ui-muted">
                {sum.never
                  .slice(0, 60)
                  .map((i) => p.objects[i]?.name ?? `#${i}`)
                  .join(", ")}
                {sum.never.length > 60 ? ` and ${sum.never.length - 60} more` : ""}
              </p>
            </details>
          )}
          <div className="satran-list">
            {upcoming.length ? (
              <VirtualList
                items={upcoming}
                rowHeight={44}
                renderRow={(w) => (
                  <PassRow w={w} objects={p.objects} sats={sats} sensorAbbr={abbr(w.sensor)} radar={r.sensors[w.sensor]?.kind === "radar"} simMs={p.simMs} onWindow={p.onWindow} />
                )}
              />
            ) : (
              <p className="small ui-muted">No passes from the current time to the end of the span.</p>
            )}
          </div>
          <p className="small ui-muted">
            {fmtInt(upcoming.length)} passes from now on: start, date and duration, then the highest elevation, the brightest magnitude (telescope) or the
            best margin above the radar&apos;s detection threshold, and the direction it enters and leaves the sensor&apos;s coverage. Click one to go to its
            start and select the satellite. Sizes and brightness follow Space-Track&apos;s radar cross-section classes.
          </p>
          {shown.some((x) => x.staring) && (
            <Note>The telescope stares at the zenith in the Sensor tab&apos;s settings: its narrow field is crossed in seconds, so passes between scan steps are missed.</Note>
          )}
          <div className="ui-row">
            <Button
              onClick={() => {
                const stamp = new Date(r.t0).toISOString().slice(0, 16).replace(/[-:T]/g, "");
                download(`satran-passes-${stamp}.csv`, passesCsv(r, ps, p.objects), "text/csv");
              }}
              disabled={!ps.length}
            >
              Export CSV
            </Button>
            <Button
              onClick={() => {
                const events = passesIcs(r, upcoming, p.objects);
                if (events.length > 3000 && !window.confirm(`${fmtInt(events.length)} events: calendars can be slow with that many. Export them?`)) return;
                download(`satran-passes-${stampOf(r.t0)}.ics`, icsFile(`SATRAN passes · ${shown.map((x) => x.name).join(", ")}`, events), "text/calendar");
              }}
              disabled={!upcoming.length}
              title="The passes from now on, as calendar events (iCalendar)"
            >
              Calendar
            </Button>
            <span className="small ui-muted">Made in this browser; nothing is uploaded.</span>
          </div>
        </>
      )}
    </Section>
  );
}

/** How recent our own track of a satellite is when it comes over a site. */
function AheadSection(p: SatranPanelProps) {
  const r = p.result;
  const fresh = p.freshH * 3600e3;
  const rows = React.useMemo(() => (r ? r.sites.map((site, j) => ({ site, a: aheadSummary(p.windows, p.before, r.t0, fresh, j) })) : []), [r, p.windows, p.before, fresh]);
  if (!r) return null;
  return (
    <Section title="Ahead of the warnings">
      <p className="small ui-muted">
        For each warning window over a site (Warnings view): did one of our sensors see that satellite shortly before? Our own fresh track confirms the
        warning and shows a manoeuvre.
      </p>
      {!r.sites.length ? (
        <p className="small ui-muted">No sites in this result: add a site in the Warnings view.</p>
      ) : (
        <>
          <Field label="Our pass at most" hint="before the window">
            <Segmented<SatranFreshH>
              size="sm"
              value={p.freshH}
              onChange={p.onFreshH}
              options={[
                { value: 6, label: "6 h" },
                { value: 12, label: "12 h" },
                { value: 24, label: "24 h" },
              ]}
            />
          </Field>
          <KeyValue
            rows={rows.map(({ site, a }) => [
              site.name,
              !a.counted
                ? `no window ${p.freshH} h or more into the span: compute ${p.freshH >= 24 ? "7 days" : "72 h or 7 days"}`
                : `${Math.round((a.fresh / a.counted) * 100)}% of ${fmtInt(a.counted)} windows${a.fresh ? ` · median ${fmtDuration(a.medianLeadMs)} before` : ""}`,
            ])}
          />
          <p className="small ui-muted">
            Our pass: the last one of the same satellite, by the sensors shown, that ended {MIN_LEAD_MS / 60e3} minutes to {p.freshH} h before the window (its
            start, margin included). Only the windows at least {p.freshH} h into the span count. The warnings list shows each window&apos;s pass in its tooltip, and
            its CSV has them.
          </p>
        </>
      )}
    </Section>
  );
}

// ------------------------------------------------- the user's settings per satellite

type ModelField = { key: keyof SatranModel; label: string; unit: string; min: number; max: number };
const FIELDS_BY_KIND: Record<SatranKind, ModelField[]> = {
  optical: [
    { key: "opticalOffNadirDeg", label: "Largest off-nadir angle", unit: "°", min: 10, max: 60 },
    { key: "opticalMinSunDeg", label: "Sun at the site at least", unit: "°", min: -6, max: 30 },
  ],
  sar: [
    { key: "sarIncidenceMinDeg", label: "Smallest incidence", unit: "°", min: 5, max: 40 },
    { key: "sarIncidenceMaxDeg", label: "Largest incidence", unit: "°", min: 20, max: 70 },
  ],
  sigint: [{ key: "sigintMinElDeg", label: "Lowest elevation", unit: "°", min: 0, max: 30 }],
  ew: [{ key: "ewMinElDeg", label: "Lowest elevation", unit: "°", min: 0, max: 30 }],
};
const MARGIN_FIELD: ModelField = { key: "marginS", label: "Margin before and after", unit: "s", min: 0, max: 300 };

function SatOverrideForm({
  initial,
  gcat,
  object,
  model,
  onSave,
  onCancel,
}: {
  initial: SatOverride;
  gcat: SatranSat | undefined;
  object: SpaceObject | undefined;
  model: SatranModel;
  onSave: (o: SatOverride) => void;
  onCancel: () => void;
}) {
  const [use, setUse] = React.useState(initial.use);
  const [kind, setKind] = React.useState<SatranKind | "">(initial.kind ?? "");
  const [values, setValues] = React.useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(initial.model ?? {}).map(([k, v]) => [k, String(v)]))
  );
  const [note, setNote] = React.useState(initial.note ?? "");
  const [err, setErr] = React.useState<string | null>(null);
  const effKind: SatranKind = kind || gcat?.kind || "optical";
  const fields = [...FIELDS_BY_KIND[effKind], MARGIN_FIELD];

  const save = () => {
    const m: Partial<SatranModel> = {};
    for (const f of fields) {
      const raw = (values[f.key] ?? "").trim().replace(",", ".");
      if (!raw) continue;
      const v = Number(raw);
      if (!Number.isFinite(v) || v < f.min || v > f.max) return setErr(`${f.label}: ${f.min} to ${f.max} ${f.unit}`);
      m[f.key] = v;
    }
    if (m.sarIncidenceMinDeg !== undefined && (m.sarIncidenceMaxDeg ?? model.sarIncidenceMaxDeg) < m.sarIncidenceMinDeg + 5)
      return setErr("The largest incidence must be at least 5° above the smallest");
    if (m.sarIncidenceMaxDeg !== undefined && m.sarIncidenceMaxDeg < (m.sarIncidenceMinDeg ?? model.sarIncidenceMinDeg) + 5)
      return setErr("The largest incidence must be at least 5° above the smallest");
    const o: SatOverride = { norad: initial.norad, use };
    if (kind) o.kind = kind;
    if (Object.keys(m).length) o.model = m;
    if (note.trim()) o.note = note.trim().slice(0, 200);
    onSave(o);
  };

  return (
    <form
      className="ui-form satran-form"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <b className="small">
        {object?.name ?? `NORAD ${initial.norad}`} · {initial.norad}
        {gcat ? ` · GCAT: ${KIND_LABEL[gcat.kind]}, ${CLASS_LABEL[gcat.cls].toLowerCase()}${gcat.program ? `, ${gcat.program}` : ""}` : " · not in GCAT's list"}
      </b>
      <Segmented<SatOverride["use"]>
        size="sm"
        value={use}
        onChange={setUse}
        options={[
          { value: "gcat", label: "As the filter says" },
          { value: "always", label: "Always include" },
          { value: "never", label: "Leave out" },
        ]}
      />
      {!gcat && use === "gcat" && <p className="small ui-muted">Not in GCAT&apos;s list: it is scanned only with Always include.</p>}
      {use !== "never" && (
        <>
          <label className="satran-form__row">
            <span className="small ui-muted">Type</span>
            <select className="ui-input ui-select" value={kind} onChange={(e) => setKind(e.target.value as SatranKind | "")}>
              <option value="">{gcat ? `GCAT's (${KIND_LABEL[gcat.kind]})` : "Optical (default)"}</option>
              {SATRAN_KINDS.map((k) => (
                <option key={k} value={k}>
                  {KIND_LABEL[k]}
                </option>
              ))}
            </select>
          </label>
          <div className="satran-form__grid">
            {fields.map((f) => (
              <label key={f.key}>
                <span className="small ui-muted">
                  {f.label} ({f.unit})
                </span>
                <input
                  className="ui-input"
                  inputMode="decimal"
                  value={values[f.key] ?? ""}
                  placeholder={String(model[f.key])}
                  onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                />
              </label>
            ))}
          </div>
          <p className="small ui-muted">Empty: the generic value (shown greyed).</p>
        </>
      )}
      <input className="ui-input" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
      <div className="ui-row">
        <span style={{ flex: 1 }} />
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary">
          Save
        </Button>
      </div>
      {err && <p className="small ui-warn">{err}</p>}
    </form>
  );
}

function SatSettingsSection(p: SatranPanelProps) {
  const [editing, setEditing] = React.useState<number | null>(null);
  const [query, setQuery] = React.useState("");
  const [msg, setMsg] = React.useState<{ ok: boolean; text: string } | null>(null);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const byNorad = React.useMemo(() => new Map(p.objects.map((o) => [o.norad, o])), [p.objects]);
  const gcat = React.useMemo(() => new Map(p.gcatSats.map((s) => [s.norad, s])), [p.gcatSats]);
  const q = query.trim().toLowerCase();
  const matches = React.useMemo(() => {
    if (!q) return [];
    const n = /^\d+$/.test(q) ? Number(q) : NaN;
    const out: SpaceObject[] = [];
    if (n === n && byNorad.has(n)) out.push(byNorad.get(n)!);
    for (const o of p.objects) {
      if (out.length >= 8) break;
      if (o.type === "PAYLOAD" && o.name.toLowerCase().includes(q) && o.norad !== n) out.push(o);
    }
    return out;
  }, [q, p.objects, byNorad]);
  const sel = p.selectedIndex !== null ? p.objects[p.selectedIndex] : undefined;
  const save = (o: SatOverride) => {
    const rest = p.overrides.filter((x) => x.norad !== o.norad);
    p.onOverrides(overrideIsEmpty(o) ? rest : [...rest, o].slice(-MAX_OVERRIDES));
    setEditing(null);
  };
  const open = (norad: number) => {
    setEditing(norad);
    setQuery("");
  };
  const current = editing !== null ? (p.overrides.find((x) => x.norad === editing) ?? { norad: editing, use: "gcat" as const }) : null;

  return (
    <Section title="Satellite settings" defaultOpen={p.overrides.length > 0} aside={<span className="ui-muted small">{p.overrides.length ? `${p.overrides.length} set` : ""}</span>}>
      <p className="small ui-muted">
        Your own assessment of particular satellites: leave one out, always include one (also one not in GCAT&apos;s list), change its type or its model values.
        Kept in this browser only, never sent to the server: export them to share or keep them.
      </p>
      {p.overrides.length > 0 && (
        <div className="satran-sites">
          {p.overrides.map((o) =>
            editing === o.norad ? null : (
              <div key={o.norad} className={`satran-site satran-site--wrap${o.use === "never" ? " is-off" : ""}`}>
                <span />
                <div className="satran-site__name">
                  <b>
                    {byNorad.get(o.norad)?.name ?? "not in the catalogue"} · {o.norad}
                  </b>
                  <small>{overrideSummary(o)}</small>
                </div>
                <button type="button" className="ui-btn ui-btn--small ui-btn--ghost" onClick={() => open(o.norad)}>
                  Edit
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn--small ui-btn--ghost"
                  title="Remove"
                  onClick={() => p.onOverrides(p.overrides.filter((x) => x.norad !== o.norad))}
                >
                  ✕
                </button>
              </div>
            )
          )}
        </div>
      )}
      {current ? (
        <SatOverrideForm key={current.norad} initial={current} gcat={gcat.get(current.norad)} object={byNorad.get(current.norad)} model={p.model} onSave={save} onCancel={() => setEditing(null)} />
      ) : (
        <>
          <input className="ui-input" placeholder="Add: a satellite's name or NORAD number…" value={query} onChange={(e) => setQuery(e.target.value)} />
          {matches.length > 0 && (
            <div className="chip-row">
              {matches.map((o) => (
                <button
                  key={o.norad}
                  type="button"
                  className="ui-chip"
                  onClick={() => open(o.norad)}
                  title={`NORAD ${o.norad} · ${gcat.has(o.norad) ? "in GCAT's list" : "not in GCAT's list"}`}
                >
                  {o.name}
                </button>
              ))}
            </div>
          )}
          {q && !matches.length && <p className="small ui-muted">No payload of that name or number in the catalogue.</p>}
          <div className="ui-row">
            {sel && (
              <Button onClick={() => open(sel.norad)} title="The object selected on the globe or in a list">
                {sel.name.length > 22 ? `${sel.name.slice(0, 21)}…` : sel.name}
              </Button>
            )}
            <Button onClick={() => fileRef.current?.click()}>Import…</Button>
            <Button onClick={() => download("satran-satellites.json", overridesFile(p.overrides), "application/json")} disabled={!p.overrides.length}>
              Export
            </Button>
          </div>
          {sel && <p className="small ui-muted">The first button opens the settings of the selected object, {sel.name}.</p>}
        </>
      )}
      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          try {
            const added = parseOverrides(JSON.parse(await f.text()));
            const by = new Map(p.overrides.map((o) => [o.norad, o]));
            for (const o of added) by.set(o.norad, o);
            p.onOverrides(Array.from(by.values()).slice(-MAX_OVERRIDES));
            setMsg({ ok: true, text: `${added.length} satellite setting${added.length === 1 ? "" : "s"} imported.` });
          } catch (err) {
            setMsg({ ok: false, text: err instanceof Error ? err.message : "The file could not be read" });
          }
        }}
      />
      {msg && <p className={`small ${msg.ok ? "ui-muted" : "ui-warn"}`}>{msg.text}</p>}
    </Section>
  );
}

// -------------------------------------------------------------------- panel

export function SatranPanel(p: SatranPanelProps) {
  const track = p.mode === "track";
  return (
    <>
      <div className="frag-head">
        <h3>SATRAN · satellite reconnaissance advance notice</h3>
        <Segmented<SatranMode>
          value={p.mode}
          onChange={p.onMode}
          options={[
            { value: "warn", label: "Warnings" },
            { value: "track", label: "Our sensors" },
          ]}
        />
        <p className="small ui-muted">
          {track
            ? "When our own sensors can detect those reconnaissance satellites: their passes through the Sensor tab's models of the Utsteinen telescope and the Elsenborn radar, and how recent our own track is before each warning. Simulated from open sources, indicative."
            : "When imaging, radar and SIGINT satellites can observe your sites, and the gaps between: an indicative planning aid from open sources (GCAT purposes, Space-Track orbits, generic sensor models), not an official SATRAN product."}
        </p>
      </div>
      <GcatStatus data={p.data} onReload={p.onReloadData} />
      {!track && <SitesSection {...p} />}
      <SatellitesSection {...p} />
      <SatSettingsSection {...p} />
      {track ? (
        <>
          <SensorsSection {...p} />
          <TrackSection {...p} />
          <AheadSection {...p} />
        </>
      ) : (
        <>
          <AssumptionsSection model={p.model} onModel={p.onModel} />
          <ResultsSection {...p} />
        </>
      )}
      <Section title="Display" defaultOpen={false}>
        <Field label="Other objects">
          <Segmented<SatranOthers>
            value={p.others}
            onChange={p.onOthers}
            options={[
              { value: "dim", label: "Dimmed" },
              { value: "hide", label: "Hidden" },
              { value: "show", label: "Normal" },
            ]}
          />
        </Field>
        <Toggle label="Lines of sight" hint="From the site or sensor to each satellite in view (at most 30)" checked={p.lines} onChange={p.onLines} />
        <Toggle
          label="Coverage rings"
          hint={
            track
              ? "Around each sensor: where a satellite at the selected satellites' median altitude is in its coverage"
              : "Around each point site, per type: where the point beneath a satellite at their median altitude must be"
          }
          checked={p.rings}
          onChange={p.onRings}
        />
        <Field label="Pass strips" hint={track ? "the ground track while our sensor sees it" : "the ground a satellite can observe during its window"}>
          <Segmented<StripMode>
            size="sm"
            value={p.strips}
            onChange={p.onStrips}
            options={[
              { value: "off", label: "Off" },
              { value: "now", label: "Now" },
              { value: "next", label: "Next 3 h" },
            ]}
          />
        </Field>
        <p className="small ui-muted">
          The selected satellites are coloured by type; those that can observe a site now (in the Our sensors view: that one of our sensors can detect now) are
          larger and in full colour, with their orbit in the Scenario orbit mode.
        </p>
      </Section>
    </>
  );
}
