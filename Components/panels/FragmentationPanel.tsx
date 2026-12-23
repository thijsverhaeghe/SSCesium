import React from "react";
import type { EngineSnapshot, OrbitMode } from "@/lib/engine";
import {
  FragEvent,
  FragHistory,
  FragSnapshotId,
  FragStoreIndex,
  Tle,
  availableSnapshots,
  fragEventName,
  fragTypeLabel,
  snapshotLabel,
  tleEpochMs,
} from "@/lib/fragmentation";
import { apiMessage, readApiJson } from "@/lib/apiJson";
import { MU_EARTH, R_EARTH } from "@/lib/astro";
import { fmtDuration, fmtInt, fmtUtc } from "@/lib/format";
import {
  BREAKUP_HEX,
  Breakup,
  FRAGMENT_HEX,
  FragOthers,
  FragSettings,
  INTACT_HEX,
  OTHER_HEX,
  PARENT_HEX,
  fmtShiftMin,
  periodRampCss,
} from "@/lib/scenarios/fragmentationOverlay";
import type { SensorConfig, SensorId } from "@/lib/sensor";
import type { FragPlotKind } from "../FragCloudPlot";
import { Button, Field, KeyValue, Note, Section, Segmented, Slider, Stat, Toggle } from "../ui/controls";
import { EusstDataStatus, EusstState } from "./ReentryPanel";
import { OrbitControl } from "./OrbitControl";
import { ReachProps, ReachScreen, SensorSwitch } from "./SensorPanel";

const ST_USER_KEY = "ssc-spacetrack-username";
const EU_USER_KEY = "ssc-eusst-username";

export type ReplaySpan = "orbit" | "day" | "week";

export interface FragSetInfo {
  snapshot: FragSnapshotId;
  source: "history" | "catalogue";
  parents: number;
  fragments: number;
  other: number;
  noOrbit: number;
  fromToday: number;
  /** Element-set epochs in use (ms). */
  span: [number, number];
  /** At the event: fragments shifted along their orbits to start at the breakup point. */
  anchor: { anchored: number; maxShiftMin: number; medianShiftMin: number; medianResidualKm: number } | null;
  /** Pieces taken for fragments whose orbit never comes near the breakup point: counted as other pieces. */
  reclassified: number;
  anchorMaxKm: number;
}

export interface FragmentationPanelProps {
  state: EusstState;
  onReload: () => void;
  events: FragEvent[];
  store: FragStoreIndex | null;
  onStoreReload: () => void;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  history: { loading: boolean; error: string | null; file: FragHistory | null };
  onHistoryDownloaded: () => void;
  /** The event's objects as loaded in the view (null while building, or before an event is chosen). */
  set: FragSetInfo | null;
  building: boolean;
  setError: string | null;
  snapshot: FragSnapshotId;
  onSnapshot: (s: FragSnapshotId) => void;
  catalogAgeText: string;
  settings: FragSettings;
  onSettings: (s: Partial<FragSettings>) => void;
  breakup: Breakup | null;
  onGoToEvent: () => void;
  onReplay: (span: ReplaySpan) => void;
  onFlyBreakup: () => void;
  follow: boolean;
  onFollow: (v: boolean) => void;
  showPlot: boolean;
  onShowPlot: (v: boolean) => void;
  plotKind: FragPlotKind;
  onPlotKind: (v: FragPlotKind) => void;
  orbitMode: OrbitMode;
  onOrbitMode: (m: OrbitMode) => void;
  reach: ReachProps;
  snap: EngineSnapshot | null;
  sensorCfg: SensorConfig;
  /** The sensor of the reach screen (the Sensor tab's selection, shared). */
  sensorId: SensorId;
  onSensor: (id: SensorId) => void;
  nextDarkMs: number | null | undefined;
}

const REGIMES = ["LEO", "MEO", "GEO", "OTHER"] as const;

/** Apogee and perigee altitude (km) of an element set's mean elements. */
function apsides(tle: Tle): { ms: number; apo: number; peri: number } {
  const n = (parseFloat(tle[1].substring(52, 63)) * 2 * Math.PI) / 86400; // rad/s
  const e = parseFloat(`0.${tle[1].substring(26, 33).trim()}`);
  const a = Math.cbrt(MU_EARTH / (n * n));
  return { ms: tleEpochMs(tle[0]), apo: a * (1 + e) - R_EARTH, peri: a * (1 - e) - R_EARTH };
}

/** The parent's apogee and perigee over the stored event window, with the event marked. */
function ParentTrack({ track, epochMs }: { track: Tle[]; epochMs: number }) {
  const pts = track.map(apsides).filter((p) => Number.isFinite(p.apo) && Number.isFinite(p.peri));
  if (pts.length < 3) return null;
  const W = 300;
  const H = 70;
  const t0 = Math.min(pts[0].ms, epochMs);
  const t1 = Math.max(pts[pts.length - 1].ms, epochMs);
  const y0 = Math.min(...pts.map((p) => p.peri));
  const y1 = Math.max(...pts.map((p) => p.apo));
  const pad = Math.max(2, (y1 - y0) * 0.15);
  const x = (ms: number) => ((ms - t0) / Math.max(1, t1 - t0)) * W;
  const y = (v: number) => H - 4 - ((v - (y0 - pad)) / (y1 - y0 + 2 * pad)) * (H - 8);
  const line = (k: "apo" | "peri") => pts.map((p, i) => `${i ? "L" : "M"}${x(p.ms).toFixed(1)},${y(p[k]).toFixed(1)}`).join(" ");
  return (
    <figure className="frag-track">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} preserveAspectRatio="none" role="img" aria-label="Parent's apogee and perigee around the event">
        <line x1={x(epochMs)} x2={x(epochMs)} y1={0} y2={H} stroke="#ffd166" strokeDasharray="3 3" opacity={0.8} />
        <path d={line("apo")} fill="none" stroke={PARENT_HEX} strokeWidth={1.6} />
        <path d={line("peri")} fill="none" stroke={PARENT_HEX} strokeWidth={1.6} strokeDasharray="5 3" />
      </svg>
      <figcaption className="ui-muted small">
        Parent&apos;s apogee (solid) and perigee (dashed) from its element sets, {fmtUtc(pts[0].ms, false).slice(0, 10)} to{" "}
        {fmtUtc(pts[pts.length - 1].ms, false).slice(0, 10)}: {Math.round(y0).toLocaleString("en-US")}–{Math.round(y1).toLocaleString("en-US")} km. The
        dashed line is the event.
      </figcaption>
    </figure>
  );
}

/** A small sign-in form for one download (the password is used once and not stored). */
function SignInForm({
  service,
  userKey,
  busyText,
  submitText,
  onSubmit,
  note,
  tokenRequired,
}: {
  /** The site asks for an update token (APP_UPDATE_TOKEN): the field is shown only then. */
  tokenRequired: boolean;
  service: string;
  userKey: string;
  busyText: string;
  submitText: string;
  onSubmit: (body: { username: string; password: string; token: string }) => Promise<{ ok: boolean; text: string }>;
  note?: React.ReactNode;
}) {
  const [username, setUsername] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [token, setToken] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState<{ ok: boolean; text: string } | null>(null);
  React.useEffect(() => setUsername(localStorage.getItem(userKey) ?? ""), [userKey]);
  return (
    <>
      <form
        className="ui-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!username || !password) return;
          localStorage.setItem(userKey, username);
          setBusy(true);
          setStatus({ ok: true, text: busyText });
          try {
            const r = await onSubmit({ username, password, token });
            setStatus(r);
            if (r.ok) setPassword("");
          } catch (err) {
            setStatus({ ok: false, text: err instanceof Error ? err.message : "Download failed" });
          } finally {
            setBusy(false);
          }
        }}
      >
        <input className="ui-input" autoComplete="username" placeholder={`${service} username`} value={username} onChange={(e) => setUsername(e.target.value)} />
        <input
          className="ui-input"
          type="password"
          autoComplete="current-password"
          placeholder="Password (used once, not stored)"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {tokenRequired && (
          <input className="ui-input" type="password" placeholder="Update token (required by this site)" value={token} onChange={(e) => setToken(e.target.value)} />
        )}
        <Button type="submit" variant="primary" disabled={busy || !username || !password}>
          {busy ? "Downloading…" : submitText}
        </Button>
      </form>
      {status && <p className={status.ok ? "ui-ok small" : "ui-warn small"}>{status.text}</p>}
      {note}
    </>
  );
}

async function postJson(url: string, body: object, token: string): Promise<{ ok: boolean; text: string; warn?: boolean }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { "x-update-token": token } : {}) },
    body: JSON.stringify(body),
  });
  const j = await readApiJson(res);
  if (!res.ok) return { ok: false, text: apiMessage(j, `HTTP ${res.status}`) };
  // Stored, but the server could not read it back (see /api/frag-history).
  return { ok: true, text: apiMessage(j, "Done."), warn: j.readBack === false };
}

/** Where the orbits of the event come from, and the Space-Track download. */
function OrbitData({ p, ev }: { p: FragmentationPanelProps; ev: FragEvent }) {
  const h = p.history.file;
  const [open, setOpen] = React.useState(!h);
  // The server's answer to the last download: kept here, as the form closes while the history reloads.
  const [result, setResult] = React.useState<{ ok: boolean; text: string; warn?: boolean } | null>(null);
  React.useEffect(() => setOpen(!h && !p.history.loading), [h, p.history.loading, ev.eventId]);
  React.useEffect(() => setResult(null), [ev.eventId]);
  const tone = h ? "ok" : "warn";
  return (
    <div className={`data-status data-status--${tone}`}>
      <div className="data-status__row">
        <span className="ui-dot" />
        <div className="data-status__text">
          <b>{h ? "Orbits at the time of the event" : "Orbits: today's catalogue (fallback)"}</b>
          <span>
            {p.history.loading
              ? "loading…"
              : h
                ? `Space-Track history · downloaded ${fmtDuration(Date.now() - Date.parse(h.downloaded))} ago`
                : `Space-Track catalogue, ${p.catalogAgeText} · not at the time of the event`}
          </span>
        </div>
        <button type="button" className={`ui-btn ui-btn--small${open || h ? "" : " ui-btn--primary"}`} onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "Close" : h ? "Details" : "Download"}
        </button>
      </div>
      {!h && !p.history.loading && (
        <p className="small ui-warn">
          The element sets from the time of this fragmentation are not stored yet, so the view shows the pieces still in orbit today. Download them once
          from Space-Track: the replay, the Gabbard diagram at the event and the sensor reach then use the orbits as they were.
        </p>
      )}
      {/* Errors stay in the form; a success closes and reloads it, so its answer is shown here. */}
      {result?.ok && <p className={result.warn ? "ui-warn small" : "ui-ok small"}>{result.text}</p>}
      {p.history.error && <p className="small ui-warn">{p.history.error}</p>}
      {open && (
        <div className="data-status__form">
          {h && (
            <KeyValue
              rows={[
                ["Downloaded", fmtUtc(Date.parse(h.downloaded), false)],
                ["Launch", h.launches.join(", ")],
                ["Catalogued pieces", `${fmtInt(h.catalogued)} (not decayed before the event)`],
                ...h.windows.map(
                  (w) =>
                    [w.id === "event" ? "Event window" : snapshotLabel(w.id), `${fmtUtc(w.fromMs, false).slice(0, 10)} – ${fmtUtc(w.toMs, false).slice(0, 10)} · ${fmtInt(w.sets)} element sets`] as [
                      string,
                      string,
                    ]
                ),
                ["Source", h.source],
              ]}
            />
          )}
          <SignInForm
            tokenRequired={p.state.updateTokenRequired}
            service="Space-Track"
            userKey={ST_USER_KEY}
            busyText="Downloading this event's element sets from Space-Track… (up to a minute)"
            submitText={h ? "Download again from Space-Track" : "Download from Space-Track"}
            onSubmit={async ({ username, password, token }) => {
              const r = await postJson("/api/frag-history", { eventId: ev.eventId, username, password }, token);
              setResult(r);
              if (r.ok) p.onHistoryDownloaded();
              return r;
            }}
            note={
              <p className="ui-muted small">
                One download per event, a few Space-Track queries: the pieces of launch {Array.from(new Set(ev.parents.map((x) => x.cospar.slice(0, 8)))).join(", ")}{" "}
                and their element sets from 3 days before to 10 days after the event, plus a few days around one month, three months and a year
                later. It is stored on this site for everyone; it can be downloaded again only when Space-Track can have new data for it,
                at most once a day.
              </p>
            }
          />
        </div>
      )}
    </div>
  );
}

function Reports({ p, ev }: { p: FragmentationPanelProps; ev: FragEvent }) {
  const [downloading, setDownloading] = React.useState<string | null>(null);
  if (!ev.products.length) return <p className="ui-muted small">No EU SST report listed for this event.</p>;
  const stored = new Set(p.store?.pdfs ?? []);
  const list = [...ev.products].reverse();
  return (
    <div className="frag-reports">
      {list.map((r, k) => (
        <div key={r.id} className="frag-report">
          <div className="frag-report__text">
            <b>{r.type ? `${r.type[0]}${r.type.slice(1).toLowerCase()}-term report` : "Report"}</b>
            {k === 0 && <span className="frag-badge">latest</span>}
            <span className="ui-muted small">
              {r.publishMs ? fmtUtc(r.publishMs, false).slice(0, 10) : "—"}
              {r.fragments !== null ? ` · ${fmtInt(r.fragments)} fragments` : ""}
            </span>
          </div>
          {stored.has(r.id) ? (
            <a className="ui-btn ui-btn--small" href={`/api/frag-report?id=${r.id}`} target="_blank" rel="noreferrer">
              Open PDF
            </a>
          ) : (
            <button type="button" className="ui-btn ui-btn--small ui-btn--ghost" onClick={() => setDownloading(downloading === r.id ? null : r.id)} aria-expanded={downloading === r.id}>
              {downloading === r.id ? "Close" : "Get PDF"}
            </button>
          )}
          {downloading === r.id && !stored.has(r.id) && (
            <div className="frag-report__form">
              <SignInForm
                tokenRequired={p.state.updateTokenRequired}
                service="EU SST"
                userKey={EU_USER_KEY}
                busyText="Downloading the report from EU SST…"
                submitText="Download with my EU SST account"
                onSubmit={async ({ username, password, token }) => {
                  const res = await postJson("/api/frag-report", { id: r.id, username, password }, token);
                  if (res.ok) {
                    p.onStoreReload();
                    setDownloading(null);
                  }
                  return res;
                }}
                note={<p className="ui-muted small">One request to EU SST&apos;s Fragmentation service; the PDF is then stored on this site for everyone.</p>}
              />
            </div>
          )}
        </div>
      ))}
      <p className="ui-muted small">
        Reports are marked &ldquo;Unclassified / LIMITE (Official Use Only)&rdquo; by EU SST. The latest report of recently updated events is stored with
        each EU SST update.
      </p>
    </div>
  );
}

export function FragmentationPanel(p: FragmentationPanelProps) {
  const ds = p.state.dataset;
  const [query, setQuery] = React.useState("");
  const [regimes, setRegimes] = React.useState<string[]>([]);
  const storedIds = React.useMemo(() => new Set((p.store?.history ?? []).map((x) => x.eventId)), [p.store]);
  const shown = React.useMemo(() => {
    const q = query.trim().toUpperCase();
    return p.events
      .filter((e) => !regimes.length || regimes.includes(e.regime ?? "OTHER"))
      .filter(
        (e) =>
          !q ||
          fragEventName(e).toUpperCase().includes(q) ||
          e.parents.some((x) => x.cospar.includes(q) || String(x.norad ?? "") === q) ||
          e.eventId.toUpperCase().includes(q)
      )
      .sort((a, b) => b.epochMs - a.epochMs);
  }, [p.events, query, regimes]);
  const ev = p.selectedId ? (p.events.find((e) => e.eventId === p.selectedId) ?? null) : null;

  // The sensor reach screen replaces the panel's sections (its clock is stopped).
  if (p.reach.on && ev) {
    return (
      <ReachScreen
        reach={p.reach}
        cfg={p.sensorCfg}
        snap={p.snap}
        nextDarkMs={p.nextDarkMs}
        criteria={["for", "model"]}
        backLabel="Back to the event"
        sensorId={p.sensorId}
        onSensor={p.onSensor}
        intro={`The orbits of ${fragEventName(ev)}'s parent and fragments that the ${p.sensorCfg.site.name} ${p.sensorCfg.kind === "radar" ? "radar" : "sensor"} could see or detect`}
      />
    );
  }

  const parentTrack = p.history.file?.objects.find((o) => o.track && p.history.file?.parents.includes(o.norad))?.track ?? null;
  const snaps = availableSnapshots(p.history.file);

  return (
    <>
      <EusstDataStatus state={p.state} onReload={p.onReload} staleText="EU SST adds fragmentation events and reports as they happen" openWhenOld={false} />
      {!ev && (
        <Section title="Fragmentation events" aside={ds?.fg ? <span className="ui-muted small">{fmtInt(shown.length)} shown</span> : undefined}>
          {p.state.loading && !ds && (
            <p className="ui-muted">
              <span className="spinner" /> Loading EU SST data…
            </p>
          )}
          {p.state.error && <Note tone="warn">{p.state.error}</Note>}
          {ds && !ds.fg && (
            <Note>
              {ds.fgError
                ? `The last EU SST update could not download the fragmentation events: ${ds.fgError}`
                : "The stored EU SST data predates the fragmentation events: use Update above to download them (they come with the re-entry and conjunction data)."}
            </Note>
          )}
          {!!ds?.fg && (
            <>
              <input className="ui-input" type="search" placeholder="Search a parent, designator or NORAD number" value={query} onChange={(e) => setQuery(e.target.value)} />
              <div className="chip-row">
                {REGIMES.map((r) => (
                  <button
                    key={r}
                    type="button"
                    className={`ui-chip${regimes.includes(r) ? " is-active" : ""}`}
                    aria-pressed={regimes.includes(r)}
                    onClick={() => setRegimes(regimes.includes(r) ? regimes.filter((x) => x !== r) : [...regimes, r])}
                  >
                    {r === "OTHER" ? "Other orbits" : r}
                  </button>
                ))}
              </div>
              <p className="ui-muted small">Choose an event: the view then loads its parent and fragments at the time of the fragmentation.</p>
              <div className="frag-list" role="list">
                {shown.length === 0 && <p className="ui-muted small">No events match.</p>}
                {shown.map((e) => (
                  <button key={e.eventId} type="button" role="listitem" className="frag-row" onClick={() => p.onSelect(e.eventId)} title={e.eventId}>
                    <span className="frag-row__date">{fmtUtc(e.epochMs, false).slice(0, 10)}</span>
                    <span className="frag-row__name">
                      <b>{fragEventName(e)}</b>
                      <small>
                        {e.parents[0]?.cospar || "—"} · {e.regime ?? "—"} · {fragTypeLabel(e.fragType)}
                      </small>
                    </span>
                    <span className="frag-row__n" title="Fragments detected by EU SST">
                      {e.fragments !== null ? fmtInt(e.fragments) : "—"}
                    </span>
                    <span className={`frag-row__stored${storedIds.has(e.eventId) ? " is-stored" : ""}`} title={storedIds.has(e.eventId) ? "Orbits at the event stored" : "Orbits at the event not downloaded yet"} />
                  </button>
                ))}
              </div>
              <p className="ui-muted small">
                Number: fragments detected by EU SST. <span className="frag-row__stored is-stored" aria-hidden /> orbits at the time of the event stored on
                this site. On the globe, the parents still in orbit stand out.
              </p>
            </>
          )}
        </Section>
      )}

      {ev && (
        <>
          <Section title="Event">
            <div className="ui-row">
              <Button onClick={() => p.onSelect(null)}>← All events</Button>
            </div>
            <div className="frag-head">
              <h3>{fragEventName(ev)}</h3>
              <p className="ui-muted small">
                {ev.parents.map((x) => `${x.cospar || "—"} · NORAD ${x.norad ?? "—"}${x.type ? ` · ${x.type}` : ""}${x.size ? ` (${x.size.toLowerCase()})` : ""}`).join(" | ")}
              </p>
            </div>
            <KeyValue
              rows={[
                ["Event epoch", fmtUtc(ev.epochMs, false)],
                ["Type", fragTypeLabel(ev.fragType)],
                ["Orbit", `${ev.regime ?? "—"}${ev.parents[0]?.apogeeKm != null ? ` · ${fmtInt(ev.parents[0].apogeeKm)} × ${fmtInt(ev.parents[0].perigeeKm ?? NaN)} km` : ""}`],
                ["Fragments (EU SST)", ev.fragments !== null ? fmtInt(ev.fragments) : "—"],
                ["Autonomous detection", ev.autonomous ?? "—"],
                ["EU SST event", ev.eventId],
              ]}
            />
            <Reports p={p} ev={ev} />
          </Section>

          <Section title="Parent and fragments">
            <OrbitData p={p} ev={ev} />
            {snaps.length > 1 && (
              <Field label="Element sets" hint="the clock goes there">
                <Segmented<FragSnapshotId>
                  size="sm"
                  value={snaps.includes(p.snapshot) ? p.snapshot : snaps[0]}
                  onChange={p.onSnapshot}
                  options={snaps.map((s) => ({
                    value: s,
                    label: snapshotLabel(s),
                    title:
                      s === "event"
                        ? "Each object's element set nearest the event: the parent's last before it, each fragment's first after it"
                        : s === "today"
                          ? "Today's catalogue: the pieces still in orbit"
                          : `Element sets around ${snapshotLabel(s)} after the event`,
                  }))}
                />
              </Field>
            )}
            {p.building && (
              <p className="ui-muted small">
                <span className="spinner" /> Loading the event&apos;s objects…
              </p>
            )}
            {p.setError && <Note tone="warn">{p.setError}</Note>}
            {p.set && (
              <>
                <div className="ui-stats">
                  <Stat label="fragments" value={fmtInt(p.set.fragments)} tone={p.set.fragments ? "good" : undefined} />
                  <Stat label={p.set.parents === 1 ? "parent" : "parents"} value={fmtInt(p.set.parents)} />
                  <Stat label="other pieces of the launch" value={fmtInt(p.set.other)} />
                </div>
                <p className="ui-muted small">
                  Fragments: pieces of the parent&apos;s launch {p.set.source === "history" ? "first catalogued after the event" : "catalogued as debris (today's catalogue cannot tell when)"}.
                  {ev.fragments !== null ? ` EU SST counted ${fmtInt(ev.fragments)}.` : ""} Element sets {fmtUtc(p.set.span[0], false).slice(0, 10)}
                  {p.set.span[1] - p.set.span[0] > 86400e3 ? ` to ${fmtUtc(p.set.span[1], false).slice(0, 10)}` : ""}.
                  {p.set.noOrbit ? ` ${fmtInt(p.set.noOrbit)} pieces have no element set in this snapshot (decayed, or not catalogued yet).` : ""}
                  {p.set.fromToday ? ` ${fmtInt(p.set.fromToday)} fragments catalogued after the stored windows use today's element sets.` : ""}
                  {p.set.reclassified
                    ? ` ${fmtInt(p.set.reclassified)} ${p.set.reclassified === 1 ? "piece" : "pieces"} catalogued after the event never ${p.set.reclassified === 1 ? "comes" : "come"} within ${fmtInt(p.set.anchorMaxKm)} km of the breakup point: older debris, counted with the other pieces.`
                    : ""}
                </p>
              </>
            )}
            {p.breakup && p.set?.source === "history" && (
              <KeyValue
                rows={[
                  ["Breakup point", `${p.breakup.latDeg.toFixed(1)}°, ${p.breakup.lonDeg.toFixed(1)}° · ${fmtInt(p.breakup.altKm)} km`],
                ]}
              />
            )}
            {parentTrack && <ParentTrack track={parentTrack} epochMs={ev.epochMs} />}
          </Section>

          <Section title="Replay">
            {!p.history.file ? (
              <p className="ui-muted small">
                The replay needs the element sets from the time of the event: today&apos;s cannot be propagated back to it. Download them above.
              </p>
            ) : (
              <>
                <p className="ui-muted small">
                  The clock runs from just before the event: the intact parent alone, then the breakup. The colours change there: a pulse at the breakup
                  point, the parent turns pink, the fragments appear white-hot and cool to amber, the other pieces dim. Then the cloud spreads along the
                  orbit.
                  {p.set && p.set.snapshot !== "event" ? " The view goes back to the element sets at the event first." : ""}
                </p>
                <div className="frag-phases" aria-label="Colours before and after the breakup">
                  <span className="legend__item">
                    <span className="ui-dot" style={{ background: INTACT_HEX }} /> before
                  </span>
                  <span className="frag-phases__arrow" aria-hidden>
                    →
                  </span>
                  <span className="legend__item">
                    <span className="ui-dot frag-phases__ring" style={{ borderColor: BREAKUP_HEX }} /> breakup
                  </span>
                  <span className="frag-phases__arrow" aria-hidden>
                    →
                  </span>
                  <span className="legend__item">
                    <span className="ui-dot" style={{ background: PARENT_HEX }} /> parent
                  </span>
                  <span className="legend__item">
                    <span className="ui-dot" style={{ background: FRAGMENT_HEX }} /> fragments
                  </span>
                </div>
                <div className="ui-row ui-row--wrap">
                  <Button variant="primary" onClick={() => p.onReplay("orbit")} title="One revolution, in about half a minute">
                    Replay one orbit
                  </Button>
                  <Button onClick={() => p.onReplay("day")} title="The first day, in about half a minute">
                    First day
                  </Button>
                  <Button onClick={() => p.onReplay("week")} title="The first week, in about half a minute">
                    First week
                  </Button>
                </div>
                <div className="ui-row ui-row--wrap">
                  <Button variant="ghost" onClick={p.onGoToEvent}>
                    Go to the event epoch
                  </Button>
                  <Button variant="ghost" onClick={p.onFlyBreakup} disabled={!p.breakup}>
                    View the breakup point
                  </Button>
                </div>
                <Toggle label="Ride with the parent" hint="the camera follows the parent" checked={p.follow} onChange={p.onFollow} />
                <Toggle
                  label="Fragments only after the event"
                  hint="hidden before the event epoch"
                  checked={p.settings.hideBefore}
                  onChange={(hideBefore) => p.onSettings({ hideBefore })}
                />
                <Toggle
                  label="Fragments start at the breakup point"
                  hint="model: each shifted along its own orbit"
                  checked={p.settings.anchor}
                  disabled={!p.set?.anchor}
                  onChange={(anchor) => p.onSettings({ anchor })}
                />
                {p.set?.anchor ? (
                  <p className="ui-muted small">
                    The fragments&apos; first element sets are from days or weeks after the event; propagated back, they drift along the orbit. Each of
                    the {fmtInt(p.set.anchor.anchored)} fragments is shifted along its own orbit (median {fmtShiftMin(p.set.anchor.medianShiftMin)}, at
                    most {fmtShiftMin(p.set.anchor.maxShiftMin)}) so that it passes the breakup point at the event epoch, within{" "}
                    {p.set.anchor.medianResidualKm < 10 ? p.set.anchor.medianResidualKm.toFixed(1) : fmtInt(p.set.anchor.medianResidualKm)} km (median). The
                    shift fades out towards each fragment&apos;s own element set. Off: the element sets as they are.
                  </p>
                ) : p.set?.snapshot === "event" && p.set.fragments ? (
                  <p className="ui-muted small">No fragment could be shifted to the breakup point (the parent has no element set at the event).</p>
                ) : null}
              </>
            )}
          </Section>

          <Section title="Display">
            <Field label="Colour the fragments by">
              <Segmented<FragSettings["colorBy"]>
                size="sm"
                value={p.settings.colorBy}
                onChange={(colorBy) => p.onSettings({ colorBy })}
                options={[
                  { value: "role", label: "Role" },
                  { value: "period", label: "Period vs. parent", title: "Shorter period than the parent (energy lost) to longer (energy gained)" },
                ]}
              />
            </Field>
            {p.settings.colorBy === "period" ? (
              <div className="corridor-legend">
                <div className="corridor-legend__bar" style={{ background: periodRampCss() }} />
                <div className="corridor-legend__labels">
                  <span>shorter period</span>
                  <span>as the parent</span>
                  <span>longer</span>
                </div>
              </div>
            ) : (
              <div className="chip-row">
                <span className="legend__item">
                  <span className="ui-dot" style={{ background: INTACT_HEX }} />
                  <span className="ui-dot" style={{ background: PARENT_HEX }} /> Parent (before, after the breakup)
                </span>
                <span className="legend__item">
                  <span className="ui-dot" style={{ background: FRAGMENT_HEX }} /> Fragments
                </span>
                <span className="legend__item">
                  <span className="ui-dot" style={{ background: OTHER_HEX }} /> Other pieces
                </span>
              </div>
            )}
            <Field label="Other pieces of the launch">
              <Segmented<FragOthers>
                size="sm"
                value={p.settings.others}
                onChange={(others) => p.onSettings({ others })}
                options={[
                  { value: "show", label: "Show" },
                  { value: "dim", label: "Dim" },
                  { value: "hide", label: "Hide" },
                ]}
              />
            </Field>
            <Toggle label="Breakup point" hint="the parent's position at the event epoch" checked={p.settings.showBreakup} onChange={(showBreakup) => p.onSettings({ showBreakup })} />
            <Toggle
              label="All orbits"
              hint="every object's orbit at once, in its colour"
              checked={p.settings.allOrbits}
              disabled={p.snap ? !p.snap.reach.supported : false}
              onChange={(allOrbits) => p.onSettings({ allOrbits })}
            />
            {p.settings.allOrbits && (
              <Slider
                label="Orbit opacity"
                value={p.settings.orbitOpacity}
                min={0.02}
                max={1}
                step={0.01}
                format={(v) => `${Math.round(v * 100)}%`}
                onChange={(orbitOpacity) => p.onSettings({ orbitOpacity })}
              />
            )}
            <Field label="Highlighted orbits">
              <OrbitControl scenario="fragmentation" value={p.orbitMode} onChange={p.onOrbitMode} />
            </Field>
            <Field label="Plot" hint="docked bottom right">
              <Segmented<"off" | FragPlotKind>
                size="sm"
                value={p.showPlot ? p.plotKind : "off"}
                onChange={(v) => {
                  if (v === "off") return p.onShowPlot(false);
                  p.onPlotKind(v);
                  p.onShowPlot(true);
                }}
                options={[
                  { value: "off", label: "Off" },
                  { value: "cloud", label: "Debris cloud", title: "The fragments around the parent (in-track, radial or cross-track), to the cloud's scale" },
                  { value: "gabbard", label: "Gabbard", title: "Apogee and perigee against period or inclination, live with the clock" },
                ]}
              />
            </Field>
          </Section>

          <Section title="Sensor reach">
            <SensorSwitch value={p.sensorId} onChange={p.onSensor} />
            <p className="ui-muted small">
              Which of this event&apos;s objects the {p.sensorCfg.site.name} {p.sensorCfg.kind === "radar" ? "radar" : "sensor"} could see or detect in
              the 24 hours or 7 days from the clock, with their orbits: the same screen as the Sensor tab&apos;s, for these objects only. The sensor
              and its settings are the Sensor tab&apos;s{p.sensorCfg.kind === "radar" ? "; most fragments are in LEO, within the radar\u2019s 2,000 km" : ""}.
            </p>
            <div className="ui-row">
              <Button variant="primary" onClick={p.reach.onOpen} disabled={!p.set || !(p.snap?.reach.supported ?? true)}>
                Open sensor reach
              </Button>
            </div>
          </Section>
        </>
      )}
    </>
  );
}
