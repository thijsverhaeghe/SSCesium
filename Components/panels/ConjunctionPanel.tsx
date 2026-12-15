import React from "react";
import type { SpaceObject } from "@/lib/catalog";
import type { PairAnalysis } from "@/lib/conjunction";
import type { OrbitMode } from "@/lib/engine";
import type { ConjunctionEvent } from "@/lib/eusst";
import { fmtDuration, fmtUtc } from "@/lib/format";
import {
  ConjunctionSettings,
  ConjunctionSetup,
  MAX_SECONDARIES,
  PRIMARY_HEX,
  RIC_VIEWS,
  RicView,
  secondaryHex,
} from "@/lib/scenarios/conjunctionOverlay";
import { fmtKm } from "../RicPlot";
import { Button, Field, Note, Section, Segmented, Toggle } from "../ui/controls";
import { OrbitControl } from "./OrbitControl";
import { ObjectPicker } from "./ObjectPicker";
import { EusstDataStatus, EusstState } from "./ReentryPanel";

const USER_KEY = "ssc-eusst-username";
const TLE_OLD_MS = 3 * 86400e3;

export interface MatchedConjunction {
  ev: ConjunctionEvent;
  p: number | null;
  s: number | null;
}

export type ConjListMode = "upcoming" | "past30" | "all";

export function keepConjunction(e: ConjunctionEvent, mode: ConjListMode, nowMs: number): boolean {
  if (mode === "upcoming") return e.tcaMs >= nowMs - 6 * 3600e3;
  if (mode === "past30") return e.tcaMs < nowMs && e.tcaMs >= nowMs - 30 * 86400e3;
  return true;
}

export interface CaState {
  loading: boolean;
  error: string | null;
  events: ConjunctionEvent[] | null;
  generated: string | null;
}

export const fmtPc = (pc: number | null) => (pc === null ? "—" : pc === 0 ? "0" : pc < 1e-10 ? "< 1e-10" : pc.toExponential(1));
const hms = (ms: number) => new Date(ms).toISOString().slice(11, 19);

function relTca(tca: number, now: number) {
  return tca >= now ? `in ${fmtDuration(tca - now)}` : `${fmtDuration(now - tca)} ago`;
}

function ConjCard({ m, nowMs, active, onAnalyse }: { m: MatchedConjunction; nowMs: number; active: boolean; onAnalyse: () => void }) {
  const e = m.ev;
  const missing = [m.p === null ? e.primary.name : null, m.s === null ? e.secondary.name : null].filter(Boolean);
  const hist = e.history.filter((h) => h.missKm !== null).slice(-6);
  return (
    <article className={`conj-card${active ? " is-selected" : ""}${e.tcaMs < nowMs ? " is-past" : ""}`}>
      <header className="conj-card__head">
        <span className={`tag ${e.source === "ca" ? "tag--accent" : "tag--plain"}`} title={e.source === "ca" ? "Collision avoidance (your organisation)" : "EU SST Large vs. Large screening"}>
          {e.source === "ca" ? "CA" : "L vs L"}
        </span>
        <span className={`conj-card__when${e.tcaMs >= nowMs ? " is-upcoming" : ""}`}>TCA {relTca(e.tcaMs, nowMs)}</span>
      </header>
      <h3>
        {e.primary.name} <span className="ui-muted">↔</span> {e.secondary.name}
      </h3>
      <p className="conj-card__ids">
        {e.primary.norad ?? "—"} · {e.secondary.norad ?? "—"}
        {e.provider ? ` · ${e.provider}` : ""} · {e.totalProducts} product{e.totalProducts === 1 ? "" : "s"}
      </p>
      <dl className="conj-card__kv">
        <dt>TCA</dt>
        <dd>{fmtUtc(e.tcaMs)}</dd>
        <dt>Miss distance</dt>
        <dd>
          <b>{e.missKm === null ? "—" : fmtKm(e.missKm)}</b>
          {e.rtnKm[0] !== null && <span className="ui-muted"> · radial {fmtKm(e.rtnKm[0])}</span>}
        </dd>
        {(e.pc !== null || e.scaledPc !== null) && (
          <>
            <dt>Probability</dt>
            <dd>
              {e.pc !== null ? fmtPc(e.pc) : ""}
              {e.scaledPc !== null && <span className="ui-muted"> (scaled {fmtPc(e.scaledPc)})</span>}
            </dd>
          </>
        )}
        {e.relSpeedKms !== null && (
          <>
            <dt>Relative speed</dt>
            <dd>{e.relSpeedKms.toFixed(2)} km/s</dd>
          </>
        )}
      </dl>
      {hist.length > 1 && (
        <p className="ui-muted small">
          Miss distance over the products: {hist.map((h) => fmtKm(h.missKm!)).join(" → ")}
        </p>
      )}
      {missing.length > 0 ? (
        <p className="ui-warn small">Not in the Space-Track catalogue: {missing.join(", ")}.</p>
      ) : (
        <Button variant={active ? "default" : "primary"} onClick={onAnalyse} title="Show the relative motion around TCA, on the globe and in the RIC plot">
          {active ? "Show the closest approach again" : "Analyse"}
        </Button>
      )}
    </article>
  );
}

/** The organisation's own collision-avoidance events: loaded with the user's account, kept in this browser only. */
function CaLoader({ ca, onLoad }: { ca: CaState; onLoad: (username: string, password: string) => void }) {
  const [open, setOpen] = React.useState(false);
  const [username, setUsername] = React.useState("");
  const [password, setPassword] = React.useState("");
  React.useEffect(() => setUsername(localStorage.getItem(USER_KEY) ?? ""), []);
  return (
    <div className="ca-loader">
      <button type="button" className="ui-linkbtn" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? "▾" : "▸"} My organisation&apos;s collision-avoidance events
      </button>
      {open && (
        <form
          className="ui-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!username || !password) return;
            localStorage.setItem(USER_KEY, username);
            onLoad(username, password);
            setPassword("");
          }}
        >
          <span className="small ui-muted">
            EU SST gives these only to organisations with satellites registered for collision avoidance. They are loaded for you alone, kept in
            this browser tab and never stored on the site.
          </span>
          <input className="ui-input" autoComplete="username" placeholder="EU SST username" value={username} onChange={(e) => setUsername(e.target.value)} />
          <input
            className="ui-input"
            type="password"
            autoComplete="current-password"
            placeholder="Password (used once, not stored)"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Button type="submit" variant="primary" disabled={ca.loading || !username || !password}>
            {ca.loading ? "Loading…" : "Load with my EU SST account"}
          </Button>
        </form>
      )}
      {ca.error && <p className="ui-warn small">{ca.error}</p>}
      {ca.events && <p className="ui-ok small">{ca.events.length} collision-avoidance events loaded (this tab only).</p>}
    </div>
  );
}

export interface ConjunctionPanelProps {
  state: EusstState;
  onReload: () => void;
  events: MatchedConjunction[];
  totalEvents: number;
  listMode: ConjListMode;
  onListMode: (m: ConjListMode) => void;
  ca: CaState;
  onLoadCa: (username: string, password: string) => void;
  activeEvent: string | null;
  onAnalyse: (m: MatchedConjunction) => void;
  objects: SpaceObject[];
  selected: number | null;
  setup: ConjunctionSetup;
  onSetup: (s: ConjunctionSetup) => void;
  analyses: PairAnalysis[];
  sourceEvent: ConjunctionEvent | null;
  onGoTo: (ms: number) => void;
  onPlayEncounter: () => void;
  markRange: [number, number];
  settings: ConjunctionSettings;
  onSettings: (s: Partial<ConjunctionSettings>) => void;
  showPlot: boolean;
  onShowPlot: (v: boolean) => void;
  cameraLocked: boolean;
  onCamera: (view: RicView | null) => void;
  onFlyPrimary: () => void;
  flat: boolean;
  orbitMode: OrbitMode;
  onOrbitMode: (m: OrbitMode) => void;
  simMs: number;
}

export function ConjunctionPanel(p: ConjunctionPanelProps) {
  const nowMs = Date.now();
  const { setup, objects } = p;
  const ds = p.state.dataset;
  const [camView, setCamView] = React.useState<RicView>("ir");
  const involved = React.useCallback((i: number) => i === setup.primary || setup.secondaries.includes(i), [setup.primary, setup.secondaries]);

  const setPrimary = (i: number | null) => {
    const secondaries = setup.secondaries.filter((s) => s !== i);
    // Keep the old primary as a secondary when swapping.
    if (i !== null && setup.primary !== null && setup.secondaries.includes(i)) secondaries.unshift(setup.primary);
    p.onSetup({ ...setup, primary: i, secondaries: secondaries.slice(0, MAX_SECONDARIES) });
  };
  const addSecondary = (i: number) => {
    if (involved(i) || setup.secondaries.length >= MAX_SECONDARIES) return;
    p.onSetup({ ...setup, secondaries: [...setup.secondaries, i] });
  };
  const removeSecondary = (i: number) => p.onSetup({ ...setup, secondaries: setup.secondaries.filter((s) => s !== i) });
  const setWindow = (a: number, b: number) => p.onSetup({ ...setup, window: [Math.min(a, b), Math.max(a, b)] });

  const centre = (setup.window[0] + setup.window[1]) / 2;
  const half = (setup.window[1] - setup.window[0]) / 2;
  const closestAll = p.analyses.reduce<PairAnalysis | null>((b, a) => (a.closest && (!b || !b.closest || a.closest.rangeKm < b.closest.rangeKm) ? a : b), null);
  const anchor = closestAll?.closest?.tMs ?? p.sourceEvent?.tcaMs ?? centre;
  const ids = [setup.primary, ...setup.secondaries].filter((i): i is number => i !== null);
  const tleAge = ids.length ? Math.max(...ids.map((i) => Math.abs(centre - (objects[i]?.epochMs ?? centre)))) : 0;

  const counts = React.useMemo(() => {
    let upcoming = 0;
    for (const m of p.events) if (m.ev.tcaMs >= nowMs) upcoming++;
    return { upcoming };
  }, [p.events, nowMs]);

  return (
    <>
      <EusstDataStatus state={p.state} onReload={p.onReload} staleText="Conjunction predictions change with every new EU SST product" openWhenOld={false} />

      <Section title="EU SST conjunctions" aside={ds ? <span className="ui-muted small">{p.events.length} shown</span> : undefined}>
        {ds && !ds.lvsl && !ds.lvslError && <Note>This EU SST download predates the conjunction lists: update the EU SST data (above) to get them.</Note>}
        {ds?.lvslError && <Note tone="warn">The Large vs. Large list could not be downloaded: {ds.lvslError}</Note>}
        <Segmented<ConjListMode>
          size="sm"
          value={p.listMode}
          onChange={p.onListMode}
          options={[
            { value: "upcoming", label: "Upcoming" },
            { value: "past30", label: "Past 30 days" },
            { value: "all", label: `All (${p.totalEvents})` },
          ]}
        />
        <p className="ui-muted small">
          {counts.upcoming} upcoming. EU SST&apos;s Large vs. Large screening flags close approaches between large objects; pick one to look at it
          here, or choose your own objects below.
        </p>
        <div className="event-list">
          {p.events.length === 0 && <p className="ui-muted small">No events {p.listMode === "upcoming" ? "ahead" : "in this list"}.</p>}
          {p.events.map((m) => (
            <ConjCard
              key={`${m.ev.source}-${m.ev.eventId}`}
              m={m}
              nowMs={nowMs}
              active={p.activeEvent === m.ev.eventId}
              onAnalyse={() => p.onAnalyse(m)}
            />
          ))}
        </div>
        <CaLoader ca={p.ca} onLoad={p.onLoadCa} />
      </Section>

      <Section title="Objects">
        <Field label="Primary" hint="the RIC frame is centred on it">
          {setup.primary !== null ? (
            <div className="conj-obj">
              <span className="ui-dot" style={{ background: PRIMARY_HEX }} />
              <span className="conj-obj__name">
                {objects[setup.primary]?.name} <span className="ui-muted small">{objects[setup.primary]?.norad}</span>
              </span>
              <button type="button" className="ui-close" onClick={() => setPrimary(null)} aria-label="Clear the primary">
                ×
              </button>
            </div>
          ) : (
            <p className="ui-muted small">None yet.</p>
          )}
          <div className="conj-pick">
            <ObjectPicker objects={objects} onPick={(i) => setPrimary(i)} placeholder="Primary: search name, NORAD or COSPAR" />
            <Button
              onClick={() => p.selected !== null && setPrimary(p.selected)}
              disabled={p.selected === null || p.selected === setup.primary}
              title="Use the object selected on the globe or in the list"
            >
              Use selected
            </Button>
          </div>
        </Field>

        <Field label="Secondaries" hint={`${setup.secondaries.length} of ${MAX_SECONDARIES}`}>
          <div className="conj-list">
            {setup.secondaries.map((s, k) => {
              const a = p.analyses.find((x) => x.secondary === s);
              const c = a?.closest;
              const o = objects[s];
              return (
                <div key={s} className="conj-row">
                  <div className="conj-obj">
                    <span className="ui-dot" style={{ background: secondaryHex(k) }} />
                    <span className="conj-obj__name">
                      {o?.name} <span className="ui-muted small">{o?.norad}</span>
                    </span>
                    <button type="button" className="ui-linkbtn small" onClick={() => setPrimary(s)} title="Make this the primary">
                      primary
                    </button>
                    <button type="button" className="ui-close" onClick={() => removeSecondary(s)} aria-label={`Remove ${o?.name}`}>
                      ×
                    </button>
                  </div>
                  {setup.primary === null ? null : c ? (
                    <div className="conj-row__result">
                      <span>
                        Closest <b>{fmtKm(c.rangeKm)}</b> at {fmtUtc(c.tMs)}
                      </span>
                      <span className="ui-muted small">
                        R {fmtKm(c.ric[0])} · I {fmtKm(c.ric[1])} · C {fmtKm(c.ric[2])} · {c.relSpeedKms.toFixed(c.relSpeedKms < 0.1 ? 4 : 2)} km/s ·{" "}
                        {a!.approaches.length} approach{a!.approaches.length === 1 ? "" : "es"} in the window
                      </span>
                      <button type="button" className="ui-btn ui-btn--small" onClick={() => p.onGoTo(c.tMs)}>
                        Go to closest approach
                      </button>
                    </div>
                  ) : (
                    <span className="ui-muted small">No closest approach inside the window{a && a.invalidShare > 0.5 ? " (cannot be propagated)" : ""}.</span>
                  )}
                </div>
              );
            })}
          </div>
          {setup.secondaries.length < MAX_SECONDARIES && (
            <div className="conj-pick">
              <ObjectPicker objects={objects} onPick={addSecondary} exclude={involved} placeholder="Add: search name, NORAD or COSPAR" />
              <Button
                onClick={() => p.selected !== null && addSecondary(p.selected)}
                disabled={p.selected === null || involved(p.selected)}
                title="Add the object selected on the globe or in the list"
              >
                Add selected
              </Button>
            </div>
          )}
        </Field>

        {p.sourceEvent && closestAll?.closest && p.sourceEvent.secondary.norad === objects[closestAll.secondary]?.norad && (
          <Note>
            EU SST: TCA {hms(p.sourceEvent.tcaMs)}, miss {p.sourceEvent.missKm === null ? "—" : fmtKm(p.sourceEvent.missKm)}. Here (SGP4, Space-Track
            elements): TCA {hms(closestAll.closest.tMs)} ({closestAll.closest.tMs >= p.sourceEvent.tcaMs ? "+" : "−"}
            {fmtDuration(Math.abs(closestAll.closest.tMs - p.sourceEvent.tcaMs))}), miss {fmtKm(closestAll.closest.rangeKm)}. EU SST&apos;s orbits come
            from its own sensors and are the reference.
          </Note>
        )}
        {tleAge > TLE_OLD_MS && (
          <Note tone="warn">
            The element sets are up to {fmtDuration(tleAge)} from this window: SGP4 positions may be off by kilometres, so the closest approach here is
            indicative only.
          </Note>
        )}
      </Section>

      <Section title="Time window">
        <p className="small">
          {fmtUtc(setup.window[0], false)} – {fmtUtc(setup.window[1], false)} <span className="ui-muted">({fmtDuration(setup.window[1] - setup.window[0])})</span>
        </p>
        <div className="chip-row">
          {[
            ["± 30 min", 0.5],
            ["± 3 h", 3],
            ["± 12 h", 12],
            ["± 3 d", 72],
          ].map(([label, h]) => (
            <button
              key={label as string}
              type="button"
              className={`ui-chip${Math.abs(half - (h as number) * 3600e3) < 1000 ? " is-active" : ""}`}
              onClick={() => setWindow(anchor - (h as number) * 3600e3, anchor + (h as number) * 3600e3)}
              title="Around the closest approach (or the EU SST TCA)"
            >
              {label}
            </button>
          ))}
        </div>
        <div className="chip-row">
          <button type="button" className="ui-chip" onClick={() => setWindow(p.simMs - 1800e3, p.simMs + 23.5 * 3600e3)}>
            Next 24 h from the clock
          </button>
          <button type="button" className="ui-chip" onClick={() => setWindow(p.markRange[0], p.markRange[1])} title="The In/Out marks of the time bar (or its visible range)">
            Time bar range
          </button>
        </div>
        <div className="conj-actions">
          <Button onClick={p.onPlayEncounter} disabled={!closestAll?.closest} title="Loop slowly through the closest approach">
            Play the closest approach
          </Button>
        </div>
      </Section>

      <Section title="View">
        <Toggle label="RIC plot" hint="relative motion around the primary, with the clock" checked={p.showPlot} onChange={p.onShowPlot} />
        <Field label="Camera" hint={p.flat ? "globe only" : `${RIC_VIEWS[camView].label}${p.cameraLocked ? " · riding" : ""}`}>
          <Segmented<RicView>
            size="sm"
            value={camView}
            onChange={(v) => {
              setCamView(v);
              if (p.cameraLocked) p.onCamera(v);
            }}
            options={(Object.keys(RIC_VIEWS) as RicView[]).map((v) => ({ value: v, label: RIC_VIEWS[v].short, title: RIC_VIEWS[v].label }))}
          />
          <div className="conj-actions">
            <Button variant={p.cameraLocked ? "default" : "primary"} disabled={p.flat || setup.primary === null} onClick={() => p.onCamera(camView)}>
              {p.cameraLocked ? "Reset the RIC view" : "Ride with the primary"}
            </Button>
            <Button disabled={setup.primary === null} onClick={() => (p.cameraLocked ? p.onCamera(null) : p.onFlyPrimary())}>
              {p.cameraLocked ? "Free camera" : "Fly to the primary"}
            </Button>
          </div>
        </Field>
        <Toggle label="Lines to the secondaries" hint="with the current distance" checked={p.settings.showLines} onChange={(v) => p.onSettings({ showLines: v })} />
        <Toggle
          label="Relative paths"
          hint="each secondary's path around the primary over the window, as in the plot (globe only)"
          checked={p.settings.showRelPaths}
          onChange={(v) => p.onSettings({ showRelPaths: v })}
          disabled={p.flat}
        />
        <Toggle label="RIC axes" hint="radial (red), in-track (green), cross-track (blue) at the primary" checked={p.settings.showAxes} onChange={(v) => p.onSettings({ showAxes: v })} disabled={p.flat} />
        <Field label="Other objects">
          <Segmented<ConjunctionSettings["others"]>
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
        <Field label="Orbits">
          <OrbitControl scenario="conjunction" value={p.orbitMode} onChange={p.onOrbitMode} />
        </Field>
        <p className="ui-muted small">
          Positions: SGP4 with Space-Track element sets. Good for the geometry of an encounter; element-set errors (about a kilometre, growing with
          age) make the miss distance indicative only.
        </p>
      </Section>
    </>
  );
}
