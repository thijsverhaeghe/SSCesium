import React from "react";
import type { SpaceObject } from "@/lib/catalog";
import { countryName } from "@/lib/catalog";
import { apiMessage, readApiJson } from "@/lib/apiJson";
import { fmtDuration, fmtInt, fmtUtc } from "@/lib/format";
import {
  CLASS_LABEL,
  KIND_HEX,
  KIND_LABEL,
  KIND_SHORT,
  MAX_SITES,
  MarginWindow,
  OPERATOR_CLASSES,
  OperatorClass,
  SATRAN_KINDS,
  SatranFilter,
  SatranKind,
  SatranModel,
  SatranPayloadList,
  SatranResult,
  SatranSat,
  SatranSite,
  compass,
  newSiteId,
  parseSites,
  siteSummary,
  sitesFile,
  windowsCsv,
} from "@/lib/satran";
import type { SatranOthers } from "@/lib/scenarios/satranOverlay";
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
  onWindow: (w: MarginWindow) => void;
  picking: boolean;
  onPick: (cb: ((latDeg: number, lonDeg: number) => void) | null) => void;
  others: SatranOthers;
  onOthers: (o: SatranOthers) => void;
  onViewSites: () => void;
  inViewNow: number;
}

const GAP_OPTIONS = [15, 30, 60, 120] as const;
const hhmm = (ms: number) => fmtUtc(ms).slice(11, 19);
const day = (ms: number) => fmtUtc(ms).slice(5, 10);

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
}: {
  initial: SatranSite | null;
  onSave: (s: SatranSite) => void;
  onCancel: () => void;
  picking: boolean;
  onPick: SatranPanelProps["onPick"];
}) {
  const [name, setName] = React.useState(initial?.name ?? "");
  const [lat, setLat] = React.useState(initial ? String(initial.latDeg) : "");
  const [lon, setLon] = React.useState(initial ? String(initial.lonDeg) : "");
  const [radius, setRadius] = React.useState(String(initial?.radiusKm ?? 2));
  const [err, setErr] = React.useState<string | null>(null);
  React.useEffect(() => () => onPick(null), [onPick]);

  const save = () => {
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
      <input className="ui-input" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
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
      <div className="ui-row">
        <Button
          onClick={() =>
            picking
              ? onPick(null)
              : onPick((la, lo) => {
                  setLat(la.toFixed(4));
                  setLon(lo.toFixed(4));
                  setErr(null);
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
        The places to warn for: a point, and a radius within which anything counts. Kept in this browser only, never sent to the server: export them to share
        or keep them.
      </p>
      {p.sites.length > 0 && (
        <div className="satran-sites">
          {p.sites.map((s) =>
            editing === s.id ? (
              <SiteForm key={s.id} initial={s} onSave={save} onCancel={() => setEditing(null)} picking={p.picking} onPick={p.onPick} />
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
                    {s.latDeg.toFixed(3)}°, {s.lonDeg.toFixed(3)}° · {s.radiusKm ? `${s.radiusKm} km radius` : "point"}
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
        <SiteForm initial={null} onSave={save} onCancel={() => setEditing(null)} picking={p.picking} onPick={p.onPick} />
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
      <p className="small ui-muted">Generic sensor models, the same for every satellite of a type: not the capabilities of particular satellites.</p>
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

function WindowRow({ w, objects, sats, siteName, simMs, onWindow }: { w: MarginWindow; objects: SpaceObject[]; sats: Map<number, SatranSat>; siteName: string | null; simMs: number; onWindow: (w: MarginWindow) => void }) {
  const o = objects[w.i];
  const s = sats.get(w.i);
  const now = w.a <= simMs && simMs <= w.b;
  const long = w.b - w.a > 3 * 3600e3;
  return (
    <button type="button" className={`satran-row${now ? " is-now" : ""}`} onClick={() => onWindow(w)} title={`${o?.name ?? ""}: ${fmtUtc(w.a)} – ${fmtUtc(w.b)} (with the margin)`}>
      <span className="satran-row__time">
        <b>
          {hhmm(w.a)}–{hhmm(w.b).slice(0, 5)}
        </b>
        <small>{day(w.a)}</small>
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

function ResultsSection(p: SatranPanelProps) {
  const r = p.result;
  const [site, setSite] = React.useState(-1);
  const [gapMin, setGapMin] = React.useState<(typeof GAP_OPTIONS)[number]>(30);
  const siteCount = r?.sites.length ?? 0;
  const siteSel = site < siteCount ? site : -1;
  const ws = React.useMemo(() => (siteSel < 0 ? p.windows : p.windows.filter((w) => w.site === siteSel)), [p.windows, siteSel]);
  const sats = React.useMemo(() => new Map((r?.sats ?? []).map((s) => [s.i, s])), [r]);
  const upcoming = React.useMemo(() => ws.filter((w) => w.b >= p.simMs), [ws, p.simMs]);
  const nowList = upcoming.filter((w) => w.a <= p.simMs);
  const next = upcoming.find((w) => w.a > p.simMs) ?? null;
  const summaries = React.useMemo(
    () => (r ? r.sites.map((_, j) => siteSummary(p.windows.filter((w) => w.site === j), r.t0, r.t1, gapMin * 60e3)) : []),
    [r, p.windows, gapMin]
  );
  const outside = !!r && (p.simMs < r.t0 || p.simMs > r.t1);
  const enabledSites = p.sites.filter((s) => s.enabled).length;
  const busy = p.progress !== null;

  return (
    <Section title="Warnings" aside={p.inViewNow ? <span className="small ui-yes">{p.inViewNow} in view now</span> : undefined}>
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
          <Button variant={p.stale || outside || !r ? "primary" : "default"} onClick={p.onCompute} disabled={!enabledSites || !p.selectedSats.length}>
            {r ? "Compute again" : "Compute"}
          </Button>
        )}
      </div>
      {!enabledSites && <p className="small ui-warn">Add a site (or switch one on) to compute its windows.</p>}
      {enabledSites > 0 && !p.selectedSats.length && <p className="small ui-warn">No satellites selected: choose a type, an operator and an owner above.</p>}
      {p.error && <p className="small ui-warn">{p.error}</p>}
      {r && !busy && (p.stale || outside) && (
        <p className="small ui-warn">{outside ? "The clock is outside the computed span: compute again from the current time." : "The settings changed since this was computed."}</p>
      )}
      {r && (
        <p className="small ui-muted">
          {fmtUtc(r.t0, false)} to {fmtUtc(r.t1, false).slice(5)}, {fmtInt(r.sats.length)} satellites, every {r.stepS} s, margin ±{r.model.marginS} s · computed in{" "}
          {(r.durationMs / 1000).toFixed(1)} s in this browser.
        </p>
      )}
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
                  <WindowRow w={w} objects={p.objects} sats={sats} siteName={siteSel < 0 && siteCount > 1 ? (r.sites[w.site]?.name ?? null) : null} simMs={p.simMs} onWindow={p.onWindow} />
                )}
              />
            ) : (
              <p className="small ui-muted">No windows from the current time to the end of the span.</p>
            )}
          </div>
          <p className="small ui-muted">
            {fmtInt(upcoming.length)} windows from now on (with the margin). Click one to go to its start and select the satellite. EO optical, SAR radar, SIG
            SIGINT, EW early warning; the direction is where the satellite appears and disappears, seen from the site.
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
                download(`satran-${stamp}.csv`, windowsCsv(r, p.windows, p.objects), "text/csv");
              }}
              disabled={!p.windows.length}
            >
              Export CSV
            </Button>
            <span className="small ui-muted">Made in this browser; nothing is uploaded.</span>
          </div>
        </>
      )}
    </Section>
  );
}

// -------------------------------------------------------------------- panel

export function SatranPanel(p: SatranPanelProps) {
  return (
    <>
      <div className="frag-head">
        <h3>SATRAN · satellite reconnaissance advance notice</h3>
        <p className="small ui-muted">
          When imaging, radar and SIGINT satellites can observe your sites, and the gaps between: an indicative planning aid from open sources (GCAT purposes,
          Space-Track orbits, generic sensor models), not an official SATRAN product.
        </p>
      </div>
      <GcatStatus data={p.data} onReload={p.onReloadData} />
      <SitesSection {...p} />
      <SatellitesSection {...p} />
      <AssumptionsSection model={p.model} onModel={p.onModel} />
      <ResultsSection {...p} />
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
        <p className="small ui-muted">The selected satellites are coloured by type; those that can observe a site now are larger and in full colour, with their orbit in the Scenario orbit mode.</p>
      </Section>
    </>
  );
}
