import React from "react";
import { fmtMultiplier, fmtUtc } from "@/lib/format";

// Simulation time control: transport (play forwards/backwards, step), speed,
// a zoomable time axis to scrub through, In/Out marks (loop and movie range),
// optional scenario tracks drawn on the same axis (a Gantt chart) and the
// capture buttons.

export const SPEEDS = [1, 10, 60, 300, 1000, 3600, 21600];

export interface TimeTrackItem {
  key: string;
  start: number;
  end: number;
  peak?: number | null; // marker inside the bar (e.g. nominal re-entry epoch)
  color: string;
  faint?: boolean; // drawn thin and translucent (e.g. earlier predictions)
  title: string;
}

export interface TimeTrack {
  id: string;
  label: string;
  sublabel?: string;
  color?: string;
  items: TimeTrackItem[];
  active?: boolean;
  onSelect?: () => void;
}

const LABEL_W = 150;
const TICK_STEPS = [
  1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 2 * 86400, 7 * 86400,
].map((s) => s * 1000);
const RANGE_PRESETS: { label: string; ms: number }[] = [
  { label: "1h", ms: 3600e3 },
  { label: "6h", ms: 6 * 3600e3 },
  { label: "1d", ms: 86400e3 },
  { label: "3d", ms: 3 * 86400e3 },
  { label: "7d", ms: 7 * 86400e3 },
];
const MIN_SPAN = 60e3;
const MAX_SPAN = 60 * 86400e3;

function toInput(ms: number) {
  return new Date(ms).toISOString().slice(0, 19);
}

function fmtSpan(ms: number) {
  const h = ms / 3600e3;
  if (h < 1) return `${Math.round(ms / 60e3)} min`;
  if (h < 48) return `${+h.toFixed(h < 10 ? 1 : 0)} h`;
  return `${+(h / 24).toFixed(1)} d`;
}

function tickLabel(ms: number, step: number) {
  const d = new Date(ms);
  const hhmm = d.toISOString().slice(11, 16);
  if (step < 60e3) return d.toISOString().slice(11, 19);
  if (step >= 86400e3 || (d.getUTCHours() === 0 && d.getUTCMinutes() === 0)) {
    return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  }
  return hhmm;
}

export interface TimeBarProps {
  simMs: number;
  playing: boolean;
  multiplier: number; // signed
  range: [number, number];
  onRange: (r: [number, number]) => void;
  onFit: () => void;
  inOut: [number | null, number | null];
  onInOut: (v: [number | null, number | null]) => void;
  loop: boolean;
  onLoop: (v: boolean) => void;
  tracks: TimeTrack[];
  tracksTitle?: string;
  catalogEpochMs: number;
  onPlay: (direction: 1 | -1) => void;
  onPause: () => void;
  onSpeed: (magnitude: number) => void;
  onTime: (ms: number) => void;
  onScreenshot: () => void;
  onMovie: () => void;
  recording: { since: number } | null;
  onStopRecording: () => void;
  busy?: string | null;
}

export function TimeBar(p: TimeBarProps) {
  const { simMs, range, onRange } = p;
  const [editing, setEditing] = React.useState(false);
  const areaRef = React.useRef<HTMLDivElement>(null);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const [width, setWidth] = React.useState(600);
  const drag = React.useRef<null | { kind: "scrub" | "in" | "out" | "pan"; x0: number; range0: [number, number] }>(null);
  const span = range[1] - range[0];
  const direction: 1 | -1 = p.multiplier < 0 ? -1 : 1;
  const speed = Math.abs(p.multiplier);

  // Track the axis width and expose the bar height to the layout (legend, panels).
  React.useEffect(() => {
    const el = areaRef.current;
    const root = rootRef.current;
    if (!el || !root) return;
    const ro = new ResizeObserver(() => {
      setWidth(el.clientWidth || 600);
      document.documentElement.style.setProperty("--timebar-h", `${root.offsetHeight}px`);
    });
    ro.observe(el);
    ro.observe(root);
    return () => ro.disconnect();
  }, []);

  const xOf = React.useCallback((ms: number) => ((ms - range[0]) / span) * width, [range, span, width]);
  const tOf = React.useCallback(
    (clientX: number) => {
      const el = areaRef.current;
      if (!el) return simMs;
      const r = el.getBoundingClientRect();
      return range[0] + ((clientX - r.left) / r.width) * span;
    },
    [range, span, simMs]
  );

  // Keep the playhead in view while playing (unless looping).
  React.useEffect(() => {
    if (drag.current || p.loop) return;
    if (simMs > range[1] || simMs < range[0]) {
      const lead = direction > 0 ? 0.1 : 0.9;
      onRange([simMs - span * lead, simMs + span * (1 - lead)]);
    }
  }, [simMs, range, span, direction, p.loop, onRange]);

  // Wheel: zoom around the cursor; shift or horizontal scroll: pan.
  React.useEffect(() => {
    const el = rootRef.current?.querySelector(".timebar__lanes") as HTMLElement | null;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const area = areaRef.current;
      if (!area) return;
      e.preventDefault();
      const r = area.getBoundingClientRect();
      const horizontal = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY);
      if (horizontal) {
        const d = ((e.shiftKey ? e.deltaY : e.deltaX) / r.width) * span;
        onRange([range[0] + d, range[1] + d]);
        return;
      }
      const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      const anchor = range[0] + f * span;
      const next = Math.min(MAX_SPAN, Math.max(MIN_SPAN, span * Math.exp(e.deltaY * 0.0015)));
      onRange([anchor - f * next, anchor + (1 - f) * next]);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [range, span, onRange]);

  const onPointerDown = (e: React.PointerEvent, kind: "scrub" | "in" | "out") => {
    if (e.button === 2 || e.button === 1) {
      drag.current = { kind: "pan", x0: e.clientX, range0: range };
    } else {
      drag.current = { kind, x0: e.clientX, range0: range };
      if (kind === "scrub") p.onTime(Math.round(tOf(e.clientX)));
    }
    (e.target as Element).setPointerCapture(e.pointerId);
    e.stopPropagation();
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const t = Math.round(tOf(e.clientX));
    if (d.kind === "scrub") p.onTime(t);
    else if (d.kind === "in") p.onInOut([Math.min(t, p.inOut[1] ?? Infinity), p.inOut[1]]);
    else if (d.kind === "out") p.onInOut([p.inOut[0], Math.max(t, p.inOut[0] ?? -Infinity)]);
    else if (d.kind === "pan") {
      const area = areaRef.current;
      if (!area) return;
      const dt = ((e.clientX - d.x0) / area.clientWidth) * (d.range0[1] - d.range0[0]);
      onRange([d.range0[0] - dt, d.range0[1] - dt]);
    }
  };
  const onPointerUp = () => {
    drag.current = null;
  };

  // Ticks
  const ticks = React.useMemo(() => {
    const minPx = 78;
    const step = TICK_STEPS.find((s) => (s / span) * width >= minPx) ?? TICK_STEPS[TICK_STEPS.length - 1];
    const out: { ms: number; label: string; major: boolean }[] = [];
    const first = Math.ceil(range[0] / step) * step;
    for (let t = first; t <= range[1] && out.length < 80; t += step) {
      const d = new Date(t);
      out.push({ ms: t, label: tickLabel(t, step), major: d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0 });
    }
    return out;
  }, [range, span, width]);

  const [inMs, outMs] = p.inOut;
  const pct = (ms: number) => `${(((ms - range[0]) / span) * 100).toFixed(3)}%`;
  const nowMs = Date.now();
  const rec = p.recording;
  const recS = rec ? Math.floor((performance.now() - rec.since) / 1000) : 0;

  const PlayIcon = ({ dir }: { dir: 1 | -1 }) => (
    <svg viewBox="0 0 16 16" width="13" height="13" style={dir < 0 ? { transform: "scaleX(-1)" } : undefined}>
      <path d="M4 2.5v11l9-5.5z" fill="currentColor" />
    </svg>
  );
  const PauseIcon = () => (
    <svg viewBox="0 0 16 16" width="13" height="13">
      <rect x="3" y="2" width="3.5" height="12" rx="1" fill="currentColor" />
      <rect x="9.5" y="2" width="3.5" height="12" rx="1" fill="currentColor" />
    </svg>
  );
  const stepMs = Math.max(1000, speed * 1000);

  return (
    <div className="timebar glass" ref={rootRef} role="group" aria-label="Simulation time">
      <div className="timebar__controls">
        <div className="timebar__transport">
          <button type="button" className="tb-btn" onClick={() => p.onTime(simMs - stepMs)} title={`Step back ${fmtSpan(stepMs)} (←)`} aria-label="Step back">
            <svg viewBox="0 0 16 16" width="13" height="13">
              <path d="M3 3v10M13 3 6 8l7 5z" fill="currentColor" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
            </svg>
          </button>
          <button
            type="button"
            className={`tb-btn tb-btn--round${p.playing && direction < 0 ? " is-on" : ""}`}
            onClick={() => (p.playing && direction < 0 ? p.onPause() : p.onPlay(-1))}
            title={p.playing && direction < 0 ? "Pause (K)" : "Play backwards (J)"}
            aria-label={p.playing && direction < 0 ? "Pause" : "Play backwards"}
          >
            {p.playing && direction < 0 ? <PauseIcon /> : <PlayIcon dir={-1} />}
          </button>
          <button
            type="button"
            className={`tb-btn tb-btn--round tb-btn--primary${p.playing && direction > 0 ? " is-on" : ""}`}
            onClick={() => (p.playing && direction > 0 ? p.onPause() : p.onPlay(1))}
            title={p.playing && direction > 0 ? "Pause (space / K)" : "Play (space / L)"}
            aria-label={p.playing && direction > 0 ? "Pause" : "Play"}
          >
            {p.playing && direction > 0 ? <PauseIcon /> : <PlayIcon dir={1} />}
          </button>
          <button type="button" className="tb-btn" onClick={() => p.onTime(simMs + stepMs)} title={`Step forward ${fmtSpan(stepMs)} (→)`} aria-label="Step forward">
            <svg viewBox="0 0 16 16" width="13" height="13">
              <path d="M13 3v10M3 3l7 5-7 5z" fill="currentColor" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
            </svg>
          </button>
        </div>

        {editing ? (
          <input
            className="timebar__input"
            type="datetime-local"
            step={1}
            autoFocus
            defaultValue={toInput(simMs)}
            onBlur={() => setEditing(false)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setEditing(false);
              if (e.key === "Enter") {
                const v = (e.target as HTMLInputElement).value;
                const ms = Date.parse(`${v.length === 16 ? `${v}:00` : v}Z`);
                if (Number.isFinite(ms)) p.onTime(ms);
                setEditing(false);
              }
            }}
          />
        ) : (
          <button type="button" className="timebar__clock" onClick={() => setEditing(true)} title="Set date and time (UTC)">
            {fmtUtc(simMs)}
            {direction < 0 && <span className="timebar__rev">reverse</span>}
          </button>
        )}

        <div className="timebar__speeds" role="radiogroup" aria-label="Speed">
          {SPEEDS.map((s) => (
            <button key={s} type="button" role="radio" aria-checked={s === speed} className={s === speed ? "is-active" : ""} onClick={() => p.onSpeed(s)}>
              {fmtMultiplier(s)}
            </button>
          ))}
        </div>

        <div className="timebar__group" aria-label="Visible time range">
          {RANGE_PRESETS.map((r) => (
            <button
              key={r.label}
              type="button"
              className={Math.abs(span - r.ms) < r.ms * 0.02 ? "is-active" : ""}
              onClick={() => onRange([simMs - r.ms / 2, simMs + r.ms / 2])}
              title={`Show ${r.label} around the current time`}
            >
              {r.label}
            </button>
          ))}
          <button type="button" onClick={p.onFit} title="Fit the scenario's time range">
            Fit
          </button>
        </div>

        <div className="timebar__group">
          <button type="button" onClick={() => p.onInOut([simMs, outMs !== null && outMs > simMs ? outMs : null])} title="Set In at the current time (I)">
            In
          </button>
          <button type="button" onClick={() => p.onInOut([inMs !== null && inMs < simMs ? inMs : null, simMs])} title="Set Out at the current time (O)">
            Out
          </button>
          <button
            type="button"
            className={p.loop ? "is-active" : ""}
            onClick={() => p.onLoop(!p.loop)}
            title="Repeat between In and Out (or the visible range)"
            aria-pressed={p.loop}
          >
            <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 6.5V6a2 2 0 0 1 2-2h7l-2-2M13 9.5v.5a2 2 0 0 1-2 2H4l2 2" />
            </svg>
          </button>
          {(inMs !== null || outMs !== null) && (
            <button type="button" onClick={() => p.onInOut([null, null])} title="Clear In and Out">
              ×
            </button>
          )}
        </div>

        <div className="timebar__group">
          <button type="button" onClick={() => p.onTime(Date.now())} title="Jump to the current time">
            Now
          </button>
          <button type="button" onClick={() => p.onTime(p.catalogEpochMs)} title="Jump to the catalogue's median TLE epoch">
            Epoch
          </button>
        </div>

        <div className="timebar__capture">
          {p.busy && <span className="timebar__busy">{p.busy}</span>}
          {rec ? (
            <button type="button" className="tb-rec" onClick={p.onStopRecording} title="Stop recording and save">
              <span className="tb-rec__dot" /> REC {Math.floor(recS / 60)}:{String(recS % 60).padStart(2, "0")} · Stop
            </button>
          ) : (
            <>
              <button type="button" className="tb-btn" onClick={p.onScreenshot} title="Screenshot (PNG)" aria-label="Screenshot">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M4 8a2 2 0 0 1 2-2h1.5l1.5-2h6l1.5 2H18a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" />
                  <circle cx="12" cy="12.5" r="3.5" />
                </svg>
              </button>
              <button type="button" className="tb-btn" onClick={p.onMovie} title="Make a movie" aria-label="Make a movie">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="6" width="13" height="12" rx="2" />
                  <path d="m16 10 5-3v10l-5-3z" />
                </svg>
              </button>
            </>
          )}
        </div>
      </div>

      <div className="timebar__lanes" onContextMenu={(e) => e.preventDefault()}>
        {p.tracks.length > 0 && (
          <div className="timebar__tracks" style={{ maxHeight: p.tracks.length > 6 ? 6 * 24 + 4 : undefined }}>
            {p.tracksTitle && <div className="timebar__tracks-title">{p.tracksTitle}</div>}
            {p.tracks.map((tr) => (
              <div key={tr.id} className={`tb-track${tr.active ? " is-active" : ""}`}>
                <button type="button" className="tb-track__label" onClick={tr.onSelect} title={tr.sublabel ? `${tr.label} · ${tr.sublabel}` : tr.label} style={{ width: LABEL_W }}>
                  {tr.color && <span className="ui-dot" style={{ background: tr.color }} />}
                  <span className="tb-track__name">{tr.label}</span>
                </button>
                <div className="tb-track__lane" onPointerDown={(e) => onPointerDown(e, "scrub")} onPointerMove={onPointerMove} onPointerUp={onPointerUp}>
                  {tr.items.map((it) => {
                    if (it.end < range[0] || it.start > range[1]) return null;
                    const left = Math.max(0, xOf(it.start));
                    const right = Math.min(width, xOf(it.end));
                    return (
                      <div
                        key={it.key}
                        className={`tb-item${it.faint ? " is-faint" : ""}`}
                        style={{ left, width: Math.max(3, right - left), background: it.color }}
                        title={it.title}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          tr.onSelect?.();
                        }}
                        onDoubleClick={() => p.onTime(it.peak ?? it.start)}
                      >
                        {it.peak != null && it.peak >= range[0] && it.peak <= range[1] && <span className="tb-item__peak" style={{ left: xOf(it.peak) - left }} />}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="tb-scrub">
          <div className="tb-scrub__label" style={{ width: LABEL_W }}>
            <span>{fmtSpan(span)}</span>
            <button type="button" onClick={() => onRange([simMs - span, simMs + span])} title="Zoom out (or scroll)">
              −
            </button>
            <button type="button" onClick={() => onRange([simMs - span / 4, simMs + span / 4])} title="Zoom in (or scroll)">
              +
            </button>
          </div>
          <div
            className="tb-scrub__axis"
            ref={areaRef}
            onPointerDown={(e) => onPointerDown(e, "scrub")}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            title="Drag to scrub · scroll to zoom · shift-scroll or right-drag to pan"
          >
            {ticks.map((t) => (
              <span key={t.ms} className={`tb-tick${t.major ? " is-major" : ""}`} style={{ left: xOf(t.ms) }}>
                <span className="tb-tick__label">{t.label}</span>
              </span>
            ))}
          </div>
        </div>

        {/* Lines across tracks and axis */}
        <div className="timebar__overlay" style={{ left: LABEL_W }}>
          {(inMs !== null || outMs !== null) && (
            <div
              className="tb-inout"
              style={{
                left: pct(Math.max(range[0], inMs ?? range[0])),
                width: `${(((Math.min(range[1], outMs ?? range[1]) - Math.max(range[0], inMs ?? range[0])) / span) * 100).toFixed(3)}%`,
              }}
            />
          )}
          {inMs !== null && inMs >= range[0] && inMs <= range[1] && (
            <div className="tb-handle tb-handle--in" style={{ left: pct(inMs) }} onPointerDown={(e) => onPointerDown(e, "in")} onPointerMove={onPointerMove} onPointerUp={onPointerUp} title="In (drag)" />
          )}
          {outMs !== null && outMs >= range[0] && outMs <= range[1] && (
            <div className="tb-handle tb-handle--out" style={{ left: pct(outMs) }} onPointerDown={(e) => onPointerDown(e, "out")} onPointerMove={onPointerMove} onPointerUp={onPointerUp} title="Out (drag)" />
          )}
          {nowMs >= range[0] && nowMs <= range[1] && <div className="tb-now" style={{ left: pct(nowMs) }} title="Current time" />}
          {simMs >= range[0] && simMs <= range[1] && <div className="tb-playhead" style={{ left: pct(simMs) }} />}
        </div>
      </div>
    </div>
  );
}
