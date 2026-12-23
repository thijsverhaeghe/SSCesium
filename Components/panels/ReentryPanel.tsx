import React from "react";
import type { SpaceObject } from "@/lib/catalog";
import {
  EusstDataset,
  RISK_COLORS,
  ReentryEvent,
  RiskTone,
  eventStatus,
  isNonArea,
  riskLabel,
  riskTone,
} from "@/lib/eusst";
import { apiMessage, readApiJson } from "@/lib/apiJson";
import { fmtDuration, fmtInt, fmtUtc } from "@/lib/format";
import { deltaAt, rampCss } from "@/lib/reentry/corridor";
import {
  AOI_HEX,
  CorridorInfo,
  MatchedEvent,
  ReentrySettings,
  fmtShare,
} from "@/lib/scenarios/reentryOverlay";
import type { OrbitMode } from "@/lib/engine";
import { Button, Field, KeyValue, Note, Section, Segmented, Toggle } from "../ui/controls";
import { OrbitControl } from "./OrbitControl";

const USER_KEY = "ssc-eusst-username";

export type ReentryListMode = "current" | "past30" | "all";

export interface EusstState {
  loading: boolean;
  error: string | null;
  dataset: EusstDataset | null;
  storage: string | null;
  clientConfigured: boolean;
  /** False when the server has nowhere to keep an update (on Vercel without a Blob store). */
  storageConfigured: boolean;
  /** The site asks for an update token (APP_UPDATE_TOKEN) with each download. */
  updateTokenRequired: boolean;
  minUpdateMinutes: number;
  nextUpdateMs: number | null;
  scheduledRefresh: boolean;
}

const AGE_WARN_MS = 6 * 3600e3;
const AGE_BAD_MS = 24 * 3600e3;
const TLE_OLD_MS = 3 * 86400e3;

/** Freshness of the EU SST data: ok, warn (> 6 h) or bad (> 24 h, or none). */
export function eusstAgeTone(ds: EusstDataset | null, nowMs: number): "ok" | "warn" | "bad" {
  if (!ds) return "bad";
  const age = nowMs - Date.parse(ds.generated);
  return age > AGE_BAD_MS ? "bad" : age > AGE_WARN_MS ? "warn" : "ok";
}

export interface ReentryFilters {
  mode: ReentryListMode;
  risks: RiskTone[]; // empty = all
  hide30drl: boolean;
}

export const DEFAULT_REENTRY_FILTERS: ReentryFilters = { mode: "current", risks: [], hide30drl: false };

/** Whether an event is shown in the scenario (and simulated): list mode, risk, product type. */
export function keepEvent(e: ReentryEvent, f: ReentryFilters, nowMs: number): boolean {
  if (f.mode === "current" && e.windowEndMs < nowMs - 12 * 3600e3) return false;
  if (f.mode === "past30" && (e.windowEndMs > nowMs || e.windowEndMs < nowMs - 30 * 86400e3)) return false;
  if (f.risks.length && !f.risks.includes(riskTone(e.risk))) return false;
  if (f.hide30drl && e.productType === "30drl") return false;
  return true;
}

const fmtNum = (v: number | null, unit: string, digits = 0) =>
  v === null || !Number.isFinite(v) ? "—" : `${v.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits })}${unit}`;
const fmtIso = (ms: number | null) => (ms === null ? "—" : new Date(ms).toISOString().slice(0, 19).replace("T", " "));

function relative(e: ReentryEvent, nowMs: number): { label: string; tone: "upcoming" | "in-window" | "past" } {
  const st = eventStatus(e, nowMs);
  if (st === "upcoming") return { label: `Upcoming · in ${fmtDuration(e.windowStartMs - nowMs)}`, tone: st };
  if (st === "in-window") return { label: "In window now", tone: st };
  return { label: `Past · ${fmtDuration(nowMs - e.windowEndMs)} ago`, tone: st };
}

function Chips({ codes, max = 6, color, shares }: { codes: string[]; max?: number; color?: string; shares?: Map<string, string> }) {
  const [all, setAll] = React.useState(false);
  if (!codes.length) return <span className="ui-muted">—</span>;
  const shown = all ? codes : codes.slice(0, max);
  return (
    <span className="code-chips">
      {shown.map((c) => (
        <span key={c} className={`code-chip${isNonArea(c) ? " is-muted" : ""}`} style={color && !isNonArea(c) ? { borderColor: color, color } : undefined}>
          {isNonArea(c) ? "Non-EU" : c}
          {shares?.get(c) && <b>{shares.get(c)}</b>}
        </span>
      ))}
      {codes.length > max && (
        <button type="button" className="code-chip code-chip--more" onClick={(e) => (e.stopPropagation(), setAll(!all))}>
          {all ? "less" : `+${codes.length - max} more`}
        </button>
      )}
    </span>
  );
}

/** How the predicted window narrowed over EU SST's successive products. */
function HistoryChart({ e }: { e: ReentryEvent }) {
  const items = e.history.length ? e.history : [];
  if (items.length < 2) return null;
  const t0 = Math.min(...items.map((h) => h.windowStartMs));
  const t1 = Math.max(...items.map((h) => h.windowEndMs));
  const W = 300;
  const rowH = 7;
  const rows = items.slice(-14);
  const H = rows.length * rowH + 4;
  const x = (ms: number) => ((ms - t0) / Math.max(1, t1 - t0)) * W;
  const first = items.find((h) => h.uncertaintyMin !== null) ?? rows[0];
  const last = rows[rows.length - 1];
  return (
    <div className="history">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} preserveAspectRatio="none" aria-hidden="true">
        {rows.map((h, k) => (
          <rect
            key={h.productId || k}
            x={x(h.windowStartMs)}
            y={2 + k * rowH}
            width={Math.max(2, x(h.windowEndMs) - x(h.windowStartMs))}
            height={rowH - 2}
            rx={2}
            fill={RISK_COLORS[riskTone(h.risk)]}
            opacity={0.35 + (0.65 * (k + 1)) / rows.length}
          />
        ))}
        {last.epochMs !== null && <line x1={x(last.epochMs)} x2={x(last.epochMs)} y1={0} y2={H} stroke="#fff" strokeWidth={1} opacity={0.6} />}
      </svg>
      <span className="ui-muted small">
        {items.length} products: ±{fmtNum(first.uncertaintyMin, " min")} → ±{fmtNum(last.uncertaintyMin, " min")}
      </span>
    </div>
  );
}

function EventCard({
  m,
  selected,
  nowMs,
  object,
  info,
  generatedMs,
  onSelect,
  onFocus,
  onFly,
}: {
  m: MatchedEvent;
  selected: boolean;
  nowMs: number;
  object: SpaceObject | null;
  info: CorridorInfo | null;
  generatedMs: number;
  onSelect: () => void;
  onFocus: () => void;
  onFly: () => void;
}) {
  const e = m.ev;
  const tone = riskTone(e.risk);
  const rel = relative(e, nowMs);
  const is30 = e.productType === "30drl";
  const shares = React.useMemo(() => {
    const map = new Map<string, string>();
    if (info && info.eventId === e.eventId) for (const a of info.aois) if (a.share !== null) map.set(a.code, fmtShare(a.share));
    return map;
  }, [info, e.eventId]);
  const al = selected && info?.eventId === e.eventId ? info.alignment : null;
  // EU SST lists one overflight per crossing segment; merge consecutive ones over the same area.
  const order = React.useMemo(() => {
    const out: { area: string; entryMs: number }[] = [];
    for (const o of e.aoiOverflights.slice().sort((a, b) => a.entryMs - b.entryMs)) {
      if (out.length && out[out.length - 1].area === o.area) continue;
      out.push({ area: o.area, entryMs: o.entryMs });
    }
    return out;
  }, [e.aoiOverflights]);
  const ORDER_MAX = 12;
  const reportDue = e.nextReportMs !== null && e.nextReportMs < nowMs && generatedMs < e.nextReportMs;
  const tleLead = object ? e.windowStartMs - object.epochMs : null;

  return (
    <article
      className={`event-card risk-${tone}${selected ? " is-selected" : ""}`}
      onClick={onSelect}
      onKeyDown={(k) => (k.key === "Enter" || k.key === " ") && (k.preventDefault(), onSelect())}
      tabIndex={0}
      aria-current={selected ? "true" : undefined}
    >
      <header className="event-card__head">
        <span className="risk-badge" style={{ background: RISK_COLORS[tone] }}>
          {riskLabel(e.risk)}
        </span>
        {is30 && <span className="tag tag--plain" title="EU SST 30-day re-entry list">30DRL</span>}
        {e.autonomous && <span className="tag tag--accent" title="Autonomous EU SST prediction">AUTONOMOUS</span>}
        <span className={`event-card__status is-${rel.tone}`}>{rel.label}</span>
      </header>
      <h3>{e.objectName || e.cospar || e.eventId}</h3>
      <p className="event-card__ids">
        {e.cospar || "—"} | {e.norad ?? "—"}
        {m.index === null && <span className="ui-muted" title="No element set in the catalogue: only EU SST's track points are used"> · not in catalogue</span>}
      </p>
      <div className="event-card__window">
        <span>Window (UTC)</span>
        <b>
          {fmtIso(e.windowStartMs)} → {fmtIso(e.windowEndMs).slice(11)}
          {e.windowEndMs - e.windowStartMs > 86400e3 && ` (${fmtIso(e.windowEndMs).slice(0, 10)})`}
        </b>
      </div>
      {!is30 && (
        <div className="event-card__grid">
          <span>Inc</span>
          <b>{fmtNum(e.inclinationDeg, "°", 2)}</b>
          <span>AP</span>
          <b>{fmtNum(e.apogeeKm, " km")}</b>
          <span>PE</span>
          <b>{fmtNum(e.perigeeKm, " km")}</b>
          <span>Dir</span>
          <b>{e.direction ? e.direction.slice(0, 3).toUpperCase() : "—"}</b>
        </div>
      )}
      <div className="event-card__codes">
        <span>AOI</span>
        <Chips codes={e.aois} color={AOI_HEX} shares={shares} max={selected ? 30 : 6} />
      </div>
      {reportDue && (
        <p className="small ui-warn">
          EU SST announced its next report for {fmtIso(e.nextReportMs)} UTC: update the EU SST data for the latest prediction.
        </p>
      )}

      {selected && (
        <div className="event-card__more" onClick={(ev) => ev.stopPropagation()}>
          {order.length > 0 && (
            <div className="event-card__codes" title="EU SST's predicted overflights of the areas of interest, in time order (UTC)">
              <span>Order</span>
              <span className="code-chips">
                {order.slice(0, ORDER_MAX).map((o, k) => (
                  <React.Fragment key={k}>
                    {k > 0 && <span className="code-arrow">→</span>}
                    <span className="code-chip" style={{ borderColor: AOI_HEX, color: AOI_HEX }}>
                      {o.area} <b>{new Date(o.entryMs).toISOString().slice(11, 16)}</b>
                    </span>
                  </React.Fragment>
                ))}
                {order.length > ORDER_MAX && <span className="code-chip">+{order.length - ORDER_MAX}</span>}
              </span>
            </div>
          )}
          <div className="event-card__codes">
            <span>FIR</span>
            <Chips codes={e.firs} max={5} />
          </div>
          <div className="event-card__codes">
            <span>GLR</span>
            <Chips codes={e.regions} max={5} />
          </div>
          <KeyValue
            rows={[
              ["Nominal epoch", e.epochMs !== null ? `${fmtIso(e.epochMs)} ± ${fmtNum(e.uncertaintyMin, " min", 1)}` : "—"],
              ["Nominal point", e.pointLat !== null && e.pointLon !== null ? `${e.pointLat.toFixed(2)}°, ${e.pointLon.toFixed(2)}°` : "—"],
              ["Object type", e.objectType || object?.type?.toLowerCase() || "—"],
              ["Size", e.objectSize || "—"],
              ["Mass", fmtNum(e.massKg, " kg")],
              ["Re-entry altitude", fmtNum(e.reentryAltitudeKm, " km")],
              ["Corridor width", fmtNum(e.corridorKm, " km")],
              ["Controlled", e.controlled ?? "—"],
              ["Decay", e.decay ?? "—"],
              ["Tumbling", e.tumbling ?? "—"],
              ["Last observation", fmtIso(e.lastObservedMs)],
              ["Published", fmtIso(e.publishMs)],
              ["Next report", fmtIso(e.nextReportMs)],
              ["Originator", e.originator || "—"],
              ["Products", `${e.totalProducts} (${e.eventId})`],
              ["Space-Track elements", object ? `${fmtIso(object.epochMs)}` : "not in the catalogue"],
            ]}
          />
          {tleLead !== null && tleLead > TLE_OLD_MS && (
            <p className="small ui-warn">
              The Space-Track element set is {fmtDuration(tleLead)} older than the window: the track shape may be off. Update the catalogue (Data
              tab).
            </p>
          )}
          {e.riskComment && <p className="small ui-muted">{e.riskComment}</p>}
          <HistoryChart e={e} />
          {info && info.eventId === e.eventId && (
            <div className="event-card__model">
              {info.computing ? (
                <span className="ui-muted small">
                  <span className="spinner" /> Computing the corridor…
                </span>
              ) : (
                <>
                  {al && al.ok && (
                    <p className="small ui-muted">
                      Space-Track orbit aligned to EU SST&apos;s track: time shift {deltaAt(al, e.epochMs ?? e.windowStartMs) >= 0 ? "+" : "−"}
                      {fmtDuration(deltaAt(al, e.epochMs ?? e.windowStartMs))}, {al.used}/{al.total} track points matched ({fmtNum(al.rmsKm, " km")} rms).
                    </p>
                  )}
                  {info.note && <p className="small ui-warn">{info.note}</p>}
                  {info.aois.some((a) => !a.found) && (
                    <p className="small ui-muted">
                      Not on the map: {info.aois.filter((a) => !a.found).map((a) => a.code).join(", ")}
                    </p>
                  )}
                </>
              )}
            </div>
          )}
          <div className="btn-row">
            <Button variant="primary" onClick={onFocus} title="Show the window in the time bar, loop it and start just before it">
              Play the window
            </Button>
            <Button onClick={onFly}>Fly to</Button>
            {e.downloadId && e.pdf && (
              <a className="ui-btn ui-btn--ghost" href={`/api/eusst-report?id=${encodeURIComponent(e.downloadId)}`} target="_blank" rel="noreferrer">
                EU SST report (PDF)
              </a>
            )}
          </div>
        </div>
      )}
    </article>
  );
}

export interface ReentryPanelProps {
  state: EusstState;
  onReload: () => void;
  events: MatchedEvent[];
  totalEvents: number;
  filters: ReentryFilters;
  onFilters: (f: ReentryFilters) => void;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  settings: ReentrySettings;
  onSettings: (s: Partial<ReentrySettings>) => void;
  info: CorridorInfo | null;
  objects: SpaceObject[];
  onFocus: (e: ReentryEvent) => void;
  onFly: () => void;
  orbitMode: OrbitMode;
  onOrbitMode: (v: OrbitMode) => void;
}

const TRIGGER_LABEL: Record<NonNullable<EusstDataset["trigger"]>, string> = {
  "user-account": "with a user's EU SST account",
  "server-account": "with the site's EU SST account",
  scheduled: "by the scheduled refresh",
};

/** Data freshness and the update form, at the top of the Re-entries and Conjunctions panels. */
export function EusstDataStatus({
  state,
  onReload,
  staleText = "Re-entry predictions change with every new EU SST report",
  openWhenOld = true,
}: {
  state: EusstState;
  onReload: () => void;
  staleText?: string;
  /** Open the update form when the data is more than a day old (or missing). */
  openWhenOld?: boolean;
}) {
  const ds = state.dataset;
  const nowMs = Date.now();
  const tone = eusstAgeTone(ds, nowMs);
  const [open, setOpen] = React.useState(tone === "bad" && (openWhenOld || !ds));
  const [username, setUsername] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [token, setToken] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState<{ ok: boolean; text: string } | null>(null);
  React.useEffect(() => setUsername(localStorage.getItem(USER_KEY) ?? ""), []);
  const generatedMs = ds ? Date.parse(ds.generated) : NaN;
  const waitUntil = state.nextUpdateMs && state.nextUpdateMs > nowMs ? state.nextUpdateMs : null;

  const update = async (body: object) => {
    setBusy(true);
    setStatus({ ok: true, text: "Downloading the re-entry predictions, Large vs. Large conjunctions and fragmentation events from EU SST… (up to a minute)" });
    try {
      const res = await fetch("/api/eusst-update", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { "x-update-token": token } : {}) },
        body: JSON.stringify(body),
      });
      const result = await readApiJson(res);
      if (!res.ok) throw new Error(apiMessage(result, "Update failed"));
      setPassword("");
      setStatus({ ok: result.storage !== "none", text: apiMessage(result, "Updated.") });
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? err.message : "Update failed" });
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
          <b>EU SST data</b>
          <span>
            {ds ? `updated ${fmtDuration(nowMs - generatedMs)} ago · ${fmtUtc(generatedMs, false)}` : state.loading ? "loading…" : "not downloaded yet"}
          </span>
        </div>
        <button type="button" className={`ui-btn ui-btn--small${open ? "" : " ui-btn--primary"}`} onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "Close" : "Update"}
        </button>
      </div>
      {tone !== "ok" && ds && (
        <p className="small ui-warn">
          {staleText}; this data is {fmtDuration(nowMs - generatedMs)} old. Update for the latest.
        </p>
      )}
      {open && (
        <div className="data-status__form">
          {!state.clientConfigured && <Note tone="warn">EUSST_CLIENT_ID is not set on the server: EU SST updates are unavailable.</Note>}
          {state.storage === "vercel-blob-public" && (
            <Note tone="warn">
              The EU SST data is kept in a public Blob store, under unguessable names that are never shown. Connect a private store for it (README: Deploying on
              Vercel).
            </Note>
          )}
          {!state.storageConfigured && (
            <Note tone="warn">
              This server has no Vercel Blob store connected, so an update could not be kept: connect one to the project (Vercel: Storage) and redeploy.
            </Note>
          )}
          {waitUntil && (
            <p className="small ui-muted">
              Updates are limited to one every {state.minUpdateMinutes} min, whoever asks: the next one is possible at {fmtUtc(waitUntil, false).slice(11)}.
            </p>
          )}
          <form
            className="ui-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!username || !password) return;
              localStorage.setItem(USER_KEY, username);
              void update({ username, password });
            }}
          >
            <span className="small ui-muted">With your own EU SST account:</span>
            <input className="ui-input" autoComplete="username" placeholder="EU SST username" value={username} onChange={(e) => setUsername(e.target.value)} />
            <input
              className="ui-input"
              type="password"
              autoComplete="current-password"
              placeholder="Password (used once, not stored)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            {state.updateTokenRequired && (
              <input className="ui-input" type="password" placeholder="Update token (required by this site)" value={token} onChange={(e) => setToken(e.target.value)} />
            )}
            <Button type="submit" variant="primary" disabled={busy || !username || !password || !state.clientConfigured || !!waitUntil}>
              {busy ? "Updating…" : "Download with my EU SST account"}
            </Button>
          </form>
          {status && <p className={status.ok ? "ui-ok small" : "ui-warn small"}>{status.text}</p>}
          {ds && (
            <KeyValue
              rows={[
                ["Last download", `${fmtUtc(generatedMs, false)}${ds.trigger ? `, ${TRIGGER_LABEL[ds.trigger]}` : ""}`],
                ["Re-entry events", fmtInt(ds.events.length)],
                ["Large vs. Large conjunctions", ds.lvsl ? fmtInt(ds.lvsl.length) : ds.lvslError ? "unavailable" : "not in this download"],
                ["Fragmentation events", ds.fg ? fmtInt(ds.fg.length) : ds.fgError ? "unavailable" : "not in this download"],
                ["Stored", state.storage ?? "—"],
                ["Automatic refresh", state.scheduledRefresh ? "daily (scheduled)" : "off"],
              ]}
            />
          )}
          <p className="ui-muted small">
            The download (and the report PDFs) is stored on this site and shown to everyone who signs in here. Your password is only used to sign in
            to EU SST for this download. EU SST data is for registered users: share the site password only with people your EU SST terms allow.
          </p>
        </div>
      )}
    </div>
  );
}

export function ReentryPanel(p: ReentryPanelProps) {
  const nowMs = Date.now();
  const { state } = p;
  const ds = state.dataset;
  const generatedMs = ds ? Date.parse(ds.generated) : 0;

  const toggleRisk = (r: RiskTone) => {
    const has = p.filters.risks.includes(r);
    p.onFilters({ ...p.filters, risks: has ? p.filters.risks.filter((x) => x !== r) : [...p.filters.risks, r] });
  };

  const counts = React.useMemo(() => {
    const c = { upcoming: 0, "in-window": 0, past: 0 };
    for (const m of p.events) c[eventStatus(m.ev, nowMs)]++;
    return c;
  }, [p.events, nowMs]);

  return (
    <>
      <EusstDataStatus state={state} onReload={p.onReload} />
      <Section title="Re-entry events" aside={ds ? <span className="ui-muted small">{fmtInt(p.events.length)} shown</span> : undefined}>
        {state.loading && !ds && (
          <p className="ui-muted">
            <span className="spinner" /> Loading EU SST data…
          </p>
        )}
        {state.error && <Note tone="warn">{state.error}</Note>}
        {!state.loading && !ds && !state.error && (
          <Note>No EU SST data on this site yet. Use Update above with an EU SST account to download the re-entry predictions for everyone.</Note>
        )}
        {ds && (
          <>
            <Segmented<ReentryListMode>
              size="sm"
              value={p.filters.mode}
              onChange={(mode) => p.onFilters({ ...p.filters, mode })}
              options={[
                { value: "current", label: "Current & upcoming" },
                { value: "past30", label: "Past 30 days" },
                { value: "all", label: `All (${p.totalEvents})` },
              ]}
            />
            <div className="chip-row">
              {(["major", "medium", "minor", "na"] as RiskTone[]).map((r) => (
                <button key={r} type="button" className={`ui-chip${p.filters.risks.includes(r) ? " is-active" : ""}`} onClick={() => toggleRisk(r)}>
                  <span className="ui-dot" style={{ background: RISK_COLORS[r] }} />
                  {r === "na" ? "Not available" : r[0].toUpperCase() + r.slice(1)}
                </button>
              ))}
              <button
                type="button"
                className={`ui-chip${p.filters.hide30drl ? " is-active" : ""}`}
                onClick={() => p.onFilters({ ...p.filters, hide30drl: !p.filters.hide30drl })}
                title="Hide the objects that are only on EU SST's 30-day re-entry list"
              >
                Hide 30DRL
              </button>
            </div>
            <p className="ui-muted small">
              {counts["in-window"] > 0 && <b className="ui-warn">{counts["in-window"]} in window now · </b>}
              {counts.upcoming} upcoming · {counts.past} past. Only these objects are shown on the globe.
            </p>
            <div className="event-list">
              {p.events.length === 0 && <p className="ui-muted small">No events match.</p>}
              {p.events.map((m) => (
                <EventCard
                  key={m.ev.eventId}
                  m={m}
                  selected={m.ev.eventId === p.selectedId}
                  nowMs={nowMs}
                  object={m.index !== null ? p.objects[m.index] : null}
                  info={p.info}
                  generatedMs={generatedMs}
                  onSelect={() => p.onSelect(m.ev.eventId === p.selectedId ? null : m.ev.eventId)}
                  onFocus={() => p.onFocus(m.ev)}
                  onFly={p.onFly}
                />
              ))}
            </div>
          </>
        )}
      </Section>

      <Section title="Map and orbits">
        <div className="corridor-legend">
          <div className="corridor-legend__bar" style={{ background: rampCss() }} />
          <div className="corridor-legend__labels">
            <span>lower</span>
            <span>re-entry probability per area</span>
            <span>higher</span>
          </div>
        </div>
        <Field label="Time within the window">
          <Segmented<ReentrySettings["timeModel"]>
            size="sm"
            value={p.settings.timeModel}
            onChange={(timeModel) => p.onSettings({ timeModel })}
            options={[
              { value: "peaked", label: "Most likely near the nominal epoch", title: "Normal distribution: the window is ±2σ around EU SST's nominal epoch" },
              { value: "uniform", label: "Uniform", title: "Every moment of the window equally likely" },
            ]}
          />
        </Field>
        <Toggle label="Probability corridor" hint="colour gradient along the ground track, EU SST corridor width" checked={p.settings.showCorridor} onChange={(v) => p.onSettings({ showCorridor: v })} />
        <Toggle label="Only what is still ahead" hint="drop the part of the window the clock has passed" checked={p.settings.remainingOnly} onChange={(v) => p.onSettings({ remainingOnly: v })} />
        <Toggle label="Ground track" hint="arrows show the direction of flight, ticks the time (UTC)" checked={p.settings.showTrack} onChange={(v) => p.onSettings({ showTrack: v })} />
        <Toggle label="Areas of interest" hint="EU SST's AOIs, with their share of the probability" checked={p.settings.showAois} onChange={(v) => p.onSettings({ showAois: v })} />
        <Toggle
          label="Align the orbit to EU SST"
          hint="shift the Space-Track orbit in time onto EU SST's predicted track"
          checked={p.settings.alignToEusst}
          onChange={(v) => p.onSettings({ alignToEusst: v })}
        />
        <Toggle label="Rest of the catalogue" hint="dimmed, for context" checked={p.settings.showOthers} onChange={(v) => p.onSettings({ showOthers: v })} />
        <Field label="Orbits">
          <OrbitControl scenario="reentry" value={p.orbitMode} onChange={p.onOrbitMode} />
        </Field>
        <p className="ui-muted small">
          EU SST&apos;s prediction is the reference: its window, nominal epoch, track points and areas of interest. The map spreads the window&apos;s
          probability along the ground track; objects fade as the window passes.
        </p>
      </Section>

    </>
  );
}
