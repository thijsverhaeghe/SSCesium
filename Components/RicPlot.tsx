import React from "react";
import type { SpaceObject } from "@/lib/catalog";
import { Approach, PairAnalysis, RelSample, interpolate, sampleIndexAt } from "@/lib/conjunction";
import { fmtDuration } from "@/lib/format";
import { AXIS_HEX, PRIMARY_HEX, RIC_VIEWS, RicView, secondaryHex } from "@/lib/scenarios/conjunctionOverlay";
import { PLOT_FONT, PlotDock, fitCanvas, niceStep } from "./PlotDock";

// Relative motion of the secondaries in the primary's RIC frame, drawn to
// scale (same km per pixel on both axes) and tied to the simulation clock:
// the solid part of each path is behind the clock, the dashed part ahead.
// Click a path to jump to that moment; the strip below shows the range over
// the window (log scale) and can be dragged to scrub through time.

type Zoom = "window" | "tca" | "follow" | "manual";
type Axis = "r" | "i" | "c";

const AXES: Record<RicView, { x: Axis; y: Axis; xl: string; yl: string; short: string }> = {
  ir: { x: "i", y: "r", xl: "in-track", yl: "radial", short: "I × R" },
  ic: { x: "i", y: "c", xl: "in-track", yl: "cross-track", short: "I × C" },
  cr: { x: "c", y: "r", xl: "cross-track", yl: "radial", short: "C × R" },
};
const AXIS_COLOR: Record<Axis, string> = { r: AXIS_HEX.R, i: AXIS_HEX.I, c: AXIS_HEX.C };

interface View {
  cx: number;
  cy: number;
  kmPerPx: number;
}

const PAD = { l: 50, r: 10, t: 8, b: 30 };
const STRIP_H = 70;

export const fmtKm = (km: number) => {
  const a = Math.abs(km);
  if (a < 1) return `${(km * 1000).toFixed(0)} m`;
  if (a < 10) return `${km.toFixed(2)} km`;
  if (a < 1000) return `${km.toFixed(1)} km`;
  return `${Math.round(km).toLocaleString("en-US")} km`;
};
const hms = (ms: number) => new Date(ms).toISOString().slice(11, 19);
const signedDur = (ms: number) => `${ms < 0 ? "−" : "+"}${fmtDuration(Math.abs(ms))}`;

/** The closest approach of all secondaries, with the analysis it belongs to. */
export function overallClosest(analyses: PairAnalysis[]): { k: number; ap: Approach } | null {
  let best: { k: number; ap: Approach } | null = null;
  analyses.forEach((a, k) => {
    if (a.closest && (!best || a.closest.rangeKm < best.ap.rangeKm)) best = { k, ap: a.closest };
  });
  return best;
}

export function RicPlot({
  analyses,
  objects,
  primary,
  window: win,
  getTime,
  onTime,
  onClose,
  onView3d,
  cameraLocked,
  revision,
}: {
  analyses: PairAnalysis[];
  objects: SpaceObject[];
  primary: number;
  window: [number, number];
  getTime: () => number;
  onTime: (ms: number) => void;
  onClose: () => void;
  onView3d: ((view: RicView, rangeKm: number) => void) | null;
  cameraLocked: boolean;
  revision: number;
}) {
  const [proj, setProj] = React.useState<RicView>("ir");
  const [zoom, setZoom] = React.useState<Zoom>("tca");
  const [focusK, setFocusK] = React.useState(0);
  const manual = React.useRef<View | null>(null);
  const lastView = React.useRef<View>({ cx: 0, cy: 0, kmPerPx: 1 });
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const stripRef = React.useRef<HTMLCanvasElement>(null);
  const [readout, setReadout] = React.useState<{ t: number; rows: { d: number; r: number; i: number; c: number }[] }>({ t: 0, rows: [] });

  const state = React.useRef({ analyses, proj, zoom, focusK, win });
  state.current = { analyses, proj, zoom, focusK: Math.min(focusK, Math.max(0, analyses.length - 1)), win };

  // New setup: back to the closest approach.
  React.useEffect(() => {
    const c = overallClosest(analyses);
    if (c) setFocusK(c.k);
    setZoom(c ? "tca" : "window");
    manual.current = null;
  }, [revision, analyses]);

  // Draw at ~30 fps, following the clock.
  React.useEffect(() => {
    let raf = 0;
    let last = 0;
    let lastReadout = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (now - last < 33) return;
      last = now;
      const t = getTime();
      const s = state.current;
      const main = canvasRef.current;
      const strip = stripRef.current;
      if (main) lastView.current = drawMain(main, s.analyses, s.proj, s.zoom, s.focusK, manual.current, t, objects, primary);
      if (strip) drawStrip(strip, s.analyses, s.win, t);
      if (now - lastReadout > 200) {
        lastReadout = now;
        setReadout({
          t,
          rows: s.analyses.map((a) => {
            const p = interpolate(a.samples, t);
            return p ? { d: p.d, r: p.r, i: p.i, c: p.c } : { d: NaN, r: NaN, i: NaN, c: NaN };
          }),
        });
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [getTime, objects, primary]);

  // ---- Interaction on the main plot -------------------------------------------
  const drag = React.useRef<{ x: number; y: number; v: View; moved: boolean } | null>(null);
  const toKm = (px: number, py: number, canvas: HTMLCanvasElement, v: View) => {
    const W = canvas.clientWidth - PAD.l - PAD.r;
    const H = canvas.clientHeight - PAD.t - PAD.b;
    return { x: v.cx + (px - PAD.l - W / 2) * v.kmPerPx, y: v.cy - (py - PAD.t - H / 2) * v.kmPerPx };
  };
  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const canvas = e.currentTarget;
    const r = canvas.getBoundingClientRect();
    const v = lastView.current;
    const at = toKm(e.clientX - r.left, e.clientY - r.top, canvas, v);
    const f = Math.exp(e.deltaY * 0.0015);
    const k = v.kmPerPx * f;
    manual.current = { cx: at.x + (v.cx - at.x) * f, cy: at.y + (v.cy - at.y) * f, kmPerPx: k };
    setZoom("manual");
  };
  // Wheel events must not scroll the page (React's are passive).
  React.useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const stop = (e: WheelEvent) => e.preventDefault();
    c.addEventListener("wheel", stop, { passive: false });
    return () => c.removeEventListener("wheel", stop);
  }, []);
  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, v: { ...lastView.current }, moved: false };
  };
  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    manual.current = { cx: d.v.cx - dx * d.v.kmPerPx, cy: d.v.cy + dy * d.v.kmPerPx, kmPerPx: d.v.kmPerPx };
    setZoom("manual");
  };
  const onUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved) return;
    // A click: jump to the nearest point of a path.
    const canvas = e.currentTarget;
    const r = canvas.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const v = lastView.current;
    const W = canvas.clientWidth - PAD.l - PAD.r;
    const H = canvas.clientHeight - PAD.t - PAD.b;
    const ax = AXES[proj];
    let best: { t: number; d: number } | null = null;
    for (const a of analyses) {
      for (const s of a.samples) {
        const x = PAD.l + W / 2 + (s[ax.x] - v.cx) / v.kmPerPx;
        const y = PAD.t + H / 2 - (s[ax.y] - v.cy) / v.kmPerPx;
        const dd = Math.hypot(x - px, y - py);
        if (dd < 9 && (!best || dd < best.d)) best = { t: s.t, d: dd };
      }
    }
    if (best) onTime(best.t);
  };

  // ---- Strip: scrub through the window -----------------------------------------
  const scrub = React.useRef(false);
  const stripTime = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (e.clientX - r.left - PAD.l) / Math.max(1, r.width - PAD.l - PAD.r)));
    return win[0] + f * (win[1] - win[0]);
  };

  // ---- Approaches of the focused secondary --------------------------------------
  const focus = analyses[Math.min(focusK, analyses.length - 1)];
  const jumpApproach = (dir: 1 | -1) => {
    if (!focus) return;
    const t = getTime();
    const list = focus.approaches;
    const next = dir > 0 ? list.find((a) => a.tMs > t + 500) : list.slice().reverse().find((a) => a.tMs < t - 500);
    if (next) onTime(next.tMs);
  };
  const closest = overallClosest(analyses);

  const view3d = () => {
    if (!onView3d) return;
    const v = lastView.current;
    const c = canvasRef.current;
    const halfKm = c ? (Math.max(c.clientWidth, c.clientHeight) / 2) * v.kmPerPx : 10;
    // Field of view about 60°: the half-width at range D is D·tan(30°).
    onView3d(proj, Math.max(0.05, halfKm / Math.tan(Math.PI / 6)));
  };

  const pName = objects[primary]?.name ?? "";
  const tNow = readout.t;

  return (
    <PlotDock
      id="ric"
      defaultSize={[560, 470]}
      onClose={onClose}
      title={`Relative motion · ${pName}`}
      subtitle={`in the primary's RIC frame (radial, in-track, cross-track) · ${RIC_VIEWS[proj].label}`}
      tools={
        <>
          <div className="ui-segmented ui-segmented--sm plot-seg" role="group" aria-label="Plane">
            {(Object.keys(AXES) as RicView[]).map((k) => (
              <button key={k} type="button" className={proj === k ? "is-active" : ""} onClick={() => setProj(k)} title={RIC_VIEWS[k].label}>
                {AXES[k].short}
              </button>
            ))}
          </div>
          <div className="ui-segmented ui-segmented--sm plot-seg" role="group" aria-label="Zoom">
            <button type="button" className={zoom === "tca" ? "is-active" : ""} onClick={() => setZoom("tca")} title="Around the closest approach" disabled={!closest}>
              TCA
            </button>
            <button type="button" className={zoom === "follow" ? "is-active" : ""} onClick={() => setZoom("follow")} title="Keep the secondaries' current positions in view">
              Now
            </button>
            <button type="button" className={zoom === "window" ? "is-active" : ""} onClick={() => setZoom("window")} title="The whole time window">
              All
            </button>
          </div>
          {onView3d && (
            <button
              type="button"
              className={`ui-btn ui-btn--small${cameraLocked ? " ui-btn--primary" : ""}`}
              onClick={view3d}
              title="Put the 3D camera in the primary's RIC frame, looking at this plane at about this scale"
            >
              3D view
            </button>
          )}
        </>
      }
    >
      <div className="ric">
        {analyses.length === 0 ? (
          <p className="ui-muted small ric__empty">Choose a primary and at least one secondary in the Conjunctions tab.</p>
        ) : (
          <>
            <div className="ric__legend">
              <span className="ric__legend-item">
                <span className="ui-dot" style={{ background: PRIMARY_HEX }} /> {pName} <span className="ui-muted">(origin)</span>
              </span>
              {analyses.map((a, k) => {
                const row = readout.rows[k];
                return (
                  <button
                    key={a.secondary}
                    type="button"
                    className={`ric__legend-item${k === focusK ? " is-focus" : ""}`}
                    onClick={() => setFocusK(k)}
                    title="Previous/next approach buttons use this object"
                  >
                    <span className="ui-dot" style={{ background: secondaryHex(k) }} />
                    {objects[a.secondary]?.name ?? a.secondary}
                    {row && Number.isFinite(row.d) && <b>{fmtKm(row.d)}</b>}
                  </button>
                );
              })}
            </div>
            <canvas
              ref={canvasRef}
              className="ric__main"
              onWheel={onWheel}
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onDoubleClick={() => setZoom("window")}
            />
            <canvas
              ref={stripRef}
              className="ric__strip"
              style={{ height: STRIP_H }}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                scrub.current = true;
                onTime(stripTime(e));
              }}
              onPointerMove={(e) => scrub.current && onTime(stripTime(e))}
              onPointerUp={() => (scrub.current = false)}
              onPointerCancel={() => (scrub.current = false)}
              title="Range over the time window: click or drag to move the clock"
            />
            <div className="ric__controls">
              <button type="button" className="ui-btn ui-btn--small" onClick={() => onTime(win[0])} title="Start of the window">
                ⏮
              </button>
              <button type="button" className="ui-btn ui-btn--small" onClick={() => jumpApproach(-1)} title="Previous close approach of the highlighted secondary">
                ◀ approach
              </button>
              <button
                type="button"
                className="ui-btn ui-btn--small ui-btn--primary"
                onClick={() => {
                  if (focus?.closest) onTime(focus.closest.tMs);
                  setZoom("tca");
                }}
                disabled={!focus?.closest}
                title="Closest approach of the highlighted secondary"
              >
                Closest
              </button>
              <button type="button" className="ui-btn ui-btn--small" onClick={() => jumpApproach(1)} title="Next close approach of the highlighted secondary">
                approach ▶
              </button>
              <button type="button" className="ui-btn ui-btn--small" onClick={() => onTime(win[1])} title="End of the window">
                ⏭
              </button>
              <span className="ric__clock">
                {hms(tNow)} UTC
                {focus?.closest && <span className="ui-muted"> · TCA {signedDur(tNow - focus.closest.tMs)}</span>}
              </span>
            </div>
          </>
        )}
      </div>
    </PlotDock>
  );
}

// ---------------------------------------------------------------------------
// Drawing

function boundsOf(samples: Iterable<RelSample>, ax: { x: Axis; y: Axis }) {
  let x0 = 0;
  let x1 = 0;
  let y0 = 0;
  let y1 = 0; // the origin (primary) is always in view
  for (const s of samples) {
    const x = s[ax.x];
    const y = s[ax.y];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return { x0, x1, y0, y1 };
}

function* within(samples: RelSample[], a: number, b: number) {
  for (let k = Math.max(0, sampleIndexAt(samples, a)); k < samples.length && samples[k].t <= b; k++) yield samples[k];
}

function drawMain(
  canvas: HTMLCanvasElement,
  analyses: PairAnalysis[],
  proj: RicView,
  zoom: Zoom,
  focusK: number,
  manual: View | null,
  t: number,
  objects: SpaceObject[],
  primary: number
): View {
  const fit = fitCanvas(canvas);
  if (!fit) return manual ?? { cx: 0, cy: 0, kmPerPx: 1 };
  const { ctx, W, H } = fit;
  const pw = W - PAD.l - PAD.r;
  const ph = H - PAD.t - PAD.b;
  const ax = AXES[proj];

  // ---- View
  let view: View;
  if (zoom === "manual" && manual) view = manual;
  else {
    let b = { x0: -1, x1: 1, y0: -1, y1: 1 };
    if (zoom === "window") {
      b = { x0: 0, x1: 0, y0: 0, y1: 0 };
      for (const a of analyses) {
        const bb = boundsOf(a.samples, ax);
        b = { x0: Math.min(b.x0, bb.x0), x1: Math.max(b.x1, bb.x1), y0: Math.min(b.y0, bb.y0), y1: Math.max(b.y1, bb.y1) };
      }
    } else if (zoom === "tca") {
      const a = analyses[focusK];
      const z = a?.zooms.find((q) => q.tMs === a.closest?.tMs) ?? a?.zooms[0];
      if (a && z) b = boundsOf(within(a.samples, z.tMs - z.halfWidthMs / 3, z.tMs + z.halfWidthMs / 3), ax);
    } else {
      b = { x0: 0, x1: 0, y0: 0, y1: 0 };
      for (const a of analyses) {
        const p = interpolate(a.samples, t);
        if (!p) continue;
        b = { x0: Math.min(b.x0, p[ax.x]), x1: Math.max(b.x1, p[ax.x]), y0: Math.min(b.y0, p[ax.y]), y1: Math.max(b.y1, p[ax.y]) };
      }
    }
    const sx = Math.max(0.05, b.x1 - b.x0);
    const sy = Math.max(0.05, b.y1 - b.y0);
    const k = Math.max(sx / pw, sy / ph) * (zoom === "follow" ? 1.5 : 1.15);
    view = { cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2, kmPerPx: k };
  }
  const X = (km: number) => PAD.l + pw / 2 + (km - view.cx) / view.kmPerPx;
  const Y = (km: number) => PAD.t + ph / 2 - (km - view.cy) / view.kmPerPx;

  // ---- Grid
  ctx.font = PLOT_FONT;
  const step = niceStep(Math.max(pw, ph) * view.kmPerPx, 6);
  const xMin = view.cx - (pw / 2) * view.kmPerPx;
  const xMax = view.cx + (pw / 2) * view.kmPerPx;
  const yMin = view.cy - (ph / 2) * view.kmPerPx;
  const yMax = view.cy + (ph / 2) * view.kmPerPx;
  const label = (v: number) => {
    const a = Math.abs(v);
    if (a === 0) return "0";
    if (step < 1) return (v * 1000).toFixed(0);
    return a >= 10000 ? `${(v / 1000).toFixed(0)}k` : v.toLocaleString("en-US", { maximumFractionDigits: 1 });
  };
  ctx.lineWidth = 1;
  ctx.textBaseline = "top";
  ctx.textAlign = "center";
  for (let v = Math.ceil(xMin / step) * step; v <= xMax; v += step) {
    const x = Math.round(X(v)) + 0.5;
    ctx.strokeStyle = Math.abs(v) < step / 1e6 ? "rgba(255,255,255,0.28)" : "rgba(255,255,255,0.07)";
    ctx.beginPath();
    ctx.moveTo(x, PAD.t);
    ctx.lineTo(x, PAD.t + ph);
    ctx.stroke();
    ctx.fillStyle = "#8b98ab";
    ctx.fillText(label(v), x, PAD.t + ph + 4);
  }
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (let v = Math.ceil(yMin / step) * step; v <= yMax; v += step) {
    const y = Math.round(Y(v)) + 0.5;
    ctx.strokeStyle = Math.abs(v) < step / 1e6 ? "rgba(255,255,255,0.28)" : "rgba(255,255,255,0.07)";
    ctx.beginPath();
    ctx.moveTo(PAD.l, y);
    ctx.lineTo(PAD.l + pw, y);
    ctx.stroke();
    ctx.fillStyle = "#8b98ab";
    ctx.fillText(label(v), PAD.l - 6, y);
  }
  // Axis titles, in the colours of the 3D axes
  ctx.textAlign = "right";
  ctx.textBaseline = "bottom";
  ctx.fillStyle = AXIS_COLOR[ax.x];
  ctx.fillText(`${ax.xl} (${step < 1 ? "m" : "km"}) →`, PAD.l + pw, H - 1);
  ctx.save();
  ctx.translate(11, PAD.t + ph / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textAlign = "center";
  ctx.fillStyle = AXIS_COLOR[ax.y];
  ctx.fillText(`${ax.yl} →`, 0, 0);
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.rect(PAD.l, PAD.t, pw, ph);
  ctx.clip();

  // ---- Paths: solid behind the clock, dashed ahead
  analyses.forEach((a, k) => {
    const hex = secondaryHex(k);
    const s = a.samples;
    if (s.length < 2) return;
    const split = sampleIndexAt(s, t);
    const now = interpolate(s, t);
    const trace = (from: number, to: number, first: RelSample | null, last: RelSample | null) => {
      ctx.beginPath();
      let started = false;
      const add = (q: RelSample) => {
        const x = X(q[ax.x]);
        const y = Y(q[ax.y]);
        if (started) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
        started = true;
      };
      if (first) add(first);
      for (let j = from; j <= to; j++) add(s[j]);
      if (last) add(last);
      ctx.stroke();
    };
    ctx.strokeStyle = hex;
    // Ahead of the clock: dashed
    if (split < s.length - 1) {
      ctx.setLineDash([4, 4]);
      ctx.globalAlpha = 0.45;
      ctx.lineWidth = 1.2;
      trace(Math.max(0, split + 1), s.length - 1, now, null);
    }
    // Behind: solid
    if (split >= 0) {
      ctx.setLineDash([]);
      ctx.globalAlpha = 0.95;
      ctx.lineWidth = k === focusK ? 2 : 1.5;
      trace(0, split, null, now);
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    // Closest approach
    const c = a.closest;
    if (c) {
      const p = { r: c.ric[0], i: c.ric[1], c: c.ric[2] };
      const x = X(p[ax.x]);
      const y = Y(p[ax.y]);
      ctx.strokeStyle = hex;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, 2 * Math.PI);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x - 4, y - 4);
      ctx.lineTo(x + 4, y + 4);
      ctx.moveTo(x - 4, y + 4);
      ctx.lineTo(x + 4, y - 4);
      ctx.stroke();
      ctx.fillStyle = hex;
      ctx.textBaseline = "top";
      sideText(ctx, `TCA ${hms(c.tMs)} · ${fmtKm(c.rangeKm)}`, x, y + 5, 9, PAD.l + pw);
    }
    // Now
    if (now) {
      const x = X(now[ax.x]);
      const y = Y(now[ax.y]);
      ctx.fillStyle = hex;
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, 2 * Math.PI);
      ctx.fill();
      ctx.strokeStyle = "rgba(0,0,0,0.6)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  });

  // ---- Primary at the origin
  const ox = X(0);
  const oy = Y(0);
  ctx.strokeStyle = PRIMARY_HEX;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(ox, oy, 5, 0, 2 * Math.PI);
  ctx.moveTo(ox - 9, oy);
  ctx.lineTo(ox + 9, oy);
  ctx.moveTo(ox, oy - 9);
  ctx.lineTo(ox, oy + 9);
  ctx.stroke();
  ctx.fillStyle = PRIMARY_HEX;
  ctx.textBaseline = "bottom";
  sideText(ctx, objects[primary]?.name ?? "primary", ox, oy - 6, 8, PAD.l + pw);
  ctx.restore();
  return view;
}

/** Text to the right of x, or to its left when it would run past `right`. */
function sideText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, gap: number, right: number) {
  const flip = x + gap + ctx.measureText(text).width > right;
  ctx.textAlign = flip ? "right" : "left";
  ctx.fillText(text, flip ? x - gap : x + gap, y);
}

function drawStrip(canvas: HTMLCanvasElement, analyses: PairAnalysis[], win: [number, number], t: number) {
  const fit = fitCanvas(canvas);
  if (!fit) return;
  const { ctx, W, H } = fit;
  const top = 6;
  const bottom = H - 16;
  const pw = W - PAD.l - PAD.r;
  const span = Math.max(1, win[1] - win[0]);
  const X = (ms: number) => PAD.l + ((ms - win[0]) / span) * pw;
  let lo = Infinity;
  let hi = 0;
  for (const a of analyses) {
    for (const s of a.samples) {
      if (s.d > 0 && s.d < lo) lo = s.d;
      if (s.d > hi) hi = s.d;
    }
  }
  if (!(hi > 0)) return;
  const l0 = Math.floor(Math.log10(Math.max(0.001, lo)));
  const l1 = Math.max(l0 + 1, Math.ceil(Math.log10(hi)));
  const Y = (d: number) => bottom - ((Math.log10(Math.max(1e-3, d)) - l0) / (l1 - l0)) * (bottom - top);

  ctx.font = "10px Inter, system-ui, sans-serif";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  const every = l1 - l0 > 4 ? 2 : 1;
  for (let e = l0; e <= l1; e += every) {
    const y = Math.round(Y(10 ** e)) + 0.5;
    ctx.strokeStyle = "rgba(255,255,255,0.06)";
    ctx.beginPath();
    ctx.moveTo(PAD.l, y);
    ctx.lineTo(PAD.l + pw, y);
    ctx.stroke();
    ctx.fillStyle = "#5d6878";
    ctx.fillText(e < 0 ? `${10 ** (e + 3)} m` : `${(10 ** e).toLocaleString("en-US")} km`, PAD.l - 6, y);
  }
  // Time ticks
  const stepMs = niceTimeStep(span / 5);
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (let m = Math.ceil(win[0] / stepMs) * stepMs; m <= win[1]; m += stepMs) {
    const x = Math.round(X(m)) + 0.5;
    ctx.strokeStyle = "rgba(255,255,255,0.05)";
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, bottom);
    ctx.stroke();
    ctx.fillStyle = "#5d6878";
    const iso = new Date(m).toISOString();
    ctx.fillText(stepMs >= 86400e3 ? iso.slice(5, 10) : iso.slice(11, 16), x, bottom + 3);
  }
  analyses.forEach((a, k) => {
    const hex = secondaryHex(k);
    ctx.strokeStyle = hex;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    let started = false;
    for (const s of a.samples) {
      const x = X(s.t);
      const y = Y(s.d);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else ctx.lineTo(x, y);
    }
    ctx.stroke();
    if (a.closest) {
      const x = X(a.closest.tMs);
      const y = Y(a.closest.rangeKm);
      ctx.fillStyle = hex;
      ctx.beginPath();
      ctx.moveTo(x, y + 2);
      ctx.lineTo(x - 4, y + 8);
      ctx.lineTo(x + 4, y + 8);
      ctx.closePath();
      ctx.fill();
    }
  });
  // The clock
  if (t >= win[0] && t <= win[1]) {
    const x = Math.round(X(t)) + 0.5;
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, top - 4);
    ctx.lineTo(x, bottom + 2);
    ctx.stroke();
  }
}

function niceTimeStep(ms: number): number {
  const steps = [1e3, 5e3, 10e3, 30e3, 60e3, 300e3, 600e3, 1800e3, 3600e3, 3 * 3600e3, 6 * 3600e3, 12 * 3600e3, 86400e3, 2 * 86400e3, 7 * 86400e3];
  return steps.find((s) => s >= ms) ?? 7 * 86400e3;
}
