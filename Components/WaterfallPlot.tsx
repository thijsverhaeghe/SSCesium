import React from "react";
import type { SpaceObject } from "@/lib/catalog";
import { GeoOthers, INTEREST_HEX, Waterfall, effectiveOthers, lonAt, wrapLon } from "@/lib/scenarios/geoOverlay";
import { PLOT_FONT, PlotDock, fitCanvas } from "./PlotDock";

// GEO waterfall: sub-satellite longitude (x) against time (y, running down),
// one trace per GEO object. Station-kept objects draw near-vertical lines,
// drifting ones slant. The traces are drawn once into an off-screen canvas;
// the clock line, the current positions, the objects of interest and the
// selected object are drawn on top every frame. The other traces can be dimmed
// or hidden (GeoSettings.others, shared with the globe). Wheel: zoom in
// longitude; drag: pan; click a trace: add or remove it as an object of
// interest. The date strip on the left, the clock line, or Shift + click/drag
// move the clock.

const PAD = { l: 52, r: 10, t: 8, b: 24 };
const LON_STEPS = [0.5, 1, 2, 5, 10, 15, 30, 45, 60, 90];
const DAY = 86400e3;

export const fmtLon = (l: number, digits = 0) => {
  const w = wrapLon(l);
  if (Math.abs(w) < 1e-9) return "0°";
  if (Math.abs(Math.abs(w) - 180) < 1e-9) return "180°";
  return `${Math.abs(w).toFixed(digits)}°${w > 0 ? "E" : "W"}`;
};

interface Geometry {
  W: number;
  H: number;
  pw: number;
  ph: number;
  lon0: number;
  lon1: number;
  t0: number;
  t1: number;
}

const xOf = (g: Geometry, lon: number) => {
  const rel = ((((lon - g.lon0) % 360) + 360) % 360); // 0…360 east of the left edge
  return PAD.l + (rel / (g.lon1 - g.lon0)) * g.pw;
};
const yOf = (g: Geometry, t: number) => PAD.t + ((t - g.t0) / Math.max(1, g.t1 - g.t0)) * g.ph;

export function WaterfallPlot({
  waterfall,
  revision,
  progress,
  objects,
  interest,
  selected,
  colorOf,
  colorKey,
  others,
  onOthers,
  lonRange,
  onLonRange,
  getTime,
  onTime,
  onPick,
  onClose,
  onShow3d,
}: {
  waterfall: Waterfall | null;
  revision: number;
  progress: number | null;
  objects: SpaceObject[];
  interest: number[];
  selected: number | null;
  colorOf: (i: number, slot: number) => string;
  colorKey: string;
  others: GeoOthers;
  onOthers: (o: GeoOthers) => void;
  lonRange: [number, number];
  onLonRange: (r: [number, number]) => void;
  getTime: () => number;
  onTime: (ms: number) => void;
  onPick: (i: number) => void;
  onClose: () => void;
  onShow3d: () => void;
}) {
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const bgRef = React.useRef<{ canvas: HTMLCanvasElement; key: string } | null>(null);
  const geoRef = React.useRef<Geometry | null>(null);
  const [hover, setHover] = React.useState<{ i: number; x: number; y: number; lon: number; t: number } | null>(null);
  const props = React.useRef({ waterfall, interest, selected, colorOf, colorKey, others, lonRange, objects, hover });
  props.current = { waterfall, interest, selected, colorOf, colorKey, others, lonRange, objects, hover };
  const mode = effectiveOthers(others, interest.length);
  // The toolbar's "Only of interest" switches back to the mode in use before it.
  const lastShown = React.useRef<GeoOthers>("dim");
  if (others !== "hide") lastShown.current = others;

  React.useEffect(() => {
    let raf = 0;
    let last = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (now - last < 40) return;
      last = now;
      const canvas = canvasRef.current;
      const p = props.current;
      if (!canvas || !p.waterfall) return;
      const fit = fitCanvas(canvas);
      if (!fit) return;
      const { ctx, W, H } = fit;
      const wf = p.waterfall;
      const g: Geometry = {
        W,
        H,
        pw: W - PAD.l - PAD.r,
        ph: H - PAD.t - PAD.b,
        lon0: p.lonRange[0],
        lon1: p.lonRange[1],
        t0: wf.t0,
        t1: wf.t0 + (wf.nT - 1) * wf.step,
      };
      geoRef.current = g;
      // Background: grid and every trace, redrawn only when something it shows changes.
      const dpr = window.devicePixelRatio || 1;
      const others = effectiveOthers(p.others, p.interest.length);
      const key = `${revision}|${p.lonRange.join(",")}|${W}x${H}@${dpr}|${p.colorKey}|${others}`;
      if (!bgRef.current || bgRef.current.key !== key) {
        const bg = bgRef.current?.canvas ?? document.createElement("canvas");
        bg.width = Math.round(W * dpr);
        bg.height = Math.round(H * dpr);
        const bctx = bg.getContext("2d")!;
        bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawBackground(bctx, g, wf, p.colorOf, others);
        bgRef.current = { canvas: bg, key };
      }
      ctx.drawImage(bgRef.current.canvas, 0, 0, W, H);
      drawLive(ctx, g, wf, getTime(), p.interest, p.selected, p.objects, p.colorOf, p.hover?.i ?? null, others === "hide");
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [revision, getTime]);

  // ---- Interaction -----------------------------------------------------------
  const nearest = (px: number, py: number): { i: number; lon: number; t: number } | null => {
    const g = geoRef.current;
    const wf = waterfall;
    if (!g || !wf || py < PAD.t || py > PAD.t + g.ph || px < PAD.l || px > PAD.l + g.pw) return null;
    const t = g.t0 + ((py - PAD.t) / g.ph) * (g.t1 - g.t0);
    let best: { i: number; lon: number; t: number; d: number } | null = null;
    const consider = (j: number) => {
      if (j < 0) return;
      const lon = lonAt(wf, j, t);
      if (lon !== lon) return;
      const d = Math.abs(xOf(g, lon) - px);
      if (d < 6 && (!best || d < best.d)) best = { i: wf.ids[j], lon, t, d };
    };
    if (mode === "hide") {
      // Only the traces on show: the objects of interest and the selected object.
      for (const i of interest) consider(wf.slot[i]);
      if (selected !== null) consider(wf.slot[selected]);
    } else for (let j = 0; j < wf.ids.length; j++) consider(j);
    return best;
  };
  // "pan" drags the longitude range; "time" scrubs the clock (date strip, clock line or Shift).
  const drag = React.useRef<{ kind: "pan" | "time"; x: number; range: [number, number]; moved: boolean } | null>(null);
  const [cursor, setCursor] = React.useState<"crosshair" | "row-resize" | "pointer">("crosshair");
  const timeAt = (y: number) => {
    const g = geoRef.current!;
    return g.t0 + (Math.min(Math.max(y - PAD.t, 0), g.ph) / g.ph) * (g.t1 - g.t0);
  };
  /** The date strip on the left, the clock line itself, or anywhere with Shift held, set the time. */
  const isTimeTarget = (x: number, y: number, shift: boolean) => {
    const g = geoRef.current;
    if (!g || y < PAD.t - 4 || y > PAD.t + g.ph + 4) return false;
    if (shift || x < PAD.l) return true;
    return Math.abs(yOf(g, getTime()) - y) <= 4;
  };
  const local = (e: React.PointerEvent | React.WheelEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const setRange = (a: number, b: number) => {
    let span = Math.min(360, Math.max(1, b - a));
    let lo = a;
    if (span >= 360) {
      lo = -180;
      span = 360;
    }
    // Keep the middle within −180…180.
    const mid = lo + span / 2;
    if (mid > 180) lo -= 360;
    if (mid < -180) lo += 360;
    onLonRange([Math.round(lo * 100) / 100, Math.round((lo + span) * 100) / 100]);
  };
  /** Zooms the longitudes to the smallest arc that holds the objects of interest over the whole window. */
  const fitInterest = () => {
    const wf = waterfall;
    if (!wf) return;
    const lons: number[] = [];
    for (const i of interest) {
      const j = wf.slot[i];
      if (j < 0) continue;
      for (let k = 0; k < wf.nT; k++) {
        const v = wf.lon[j * wf.nT + k];
        if (v === v) lons.push(v);
      }
    }
    if (!lons.length) return;
    lons.sort((a, b) => a - b);
    // The arc starts just after the largest gap between neighbouring longitudes (the dateline wrap included).
    let gap = lons[0] + 360 - lons[lons.length - 1];
    let start = lons[0];
    for (let k = 1; k < lons.length; k++) {
      if (lons[k] - lons[k - 1] > gap) {
        gap = lons[k] - lons[k - 1];
        start = lons[k];
      }
    }
    const span = 360 - gap;
    const pad = Math.max(0.5, span * 0.1);
    setRange(start - pad, start + span + pad);
  };
  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const g = geoRef.current;
    if (!g) return;
    const { x } = local(e);
    const f = Math.min(1, Math.max(0, (x - PAD.l) / g.pw));
    const at = g.lon0 + f * (g.lon1 - g.lon0);
    const span = Math.min(360, Math.max(1, (g.lon1 - g.lon0) * Math.exp(e.deltaY * 0.0015)));
    setRange(at - f * span, at - f * span + span);
  };
  React.useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const stop = (e: WheelEvent) => e.preventDefault();
    c.addEventListener("wheel", stop, { passive: false });
    return () => c.removeEventListener("wheel", stop);
  }, [waterfall]);

  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const { x, y } = local(e);
    const kind = isTimeTarget(x, y, e.shiftKey) ? "time" : "pan";
    drag.current = { kind, x: e.clientX, range: [lonRange[0], lonRange[1]], moved: false };
    if (kind === "time") {
      setHover(null);
      onTime(timeAt(y));
    }
  };
  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    const g = geoRef.current;
    if (d && g && d.kind === "time") {
      d.moved = true;
      onTime(timeAt(local(e).y));
      return;
    }
    if (d && g) {
      const dx = e.clientX - d.x;
      if (!d.moved && Math.abs(dx) < 4) return;
      d.moved = true;
      if (d.range[1] - d.range[0] >= 360) return; // nothing to pan
      const dl = (-dx / g.pw) * (d.range[1] - d.range[0]);
      setRange(d.range[0] + dl, d.range[1] + dl);
      return;
    }
    const { x, y } = local(e);
    if (isTimeTarget(x, y, e.shiftKey)) {
      setHover(null);
      setCursor("row-resize");
      return;
    }
    const n = nearest(x, y);
    setHover(n ? { ...n, x, y } : null);
    setCursor(n ? "pointer" : "crosshair");
  };
  const onUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved || d.kind === "time") return;
    const { x, y } = local(e);
    const n = nearest(x, y);
    if (n) onPick(n.i);
    else if (geoRef.current && y >= PAD.t && y <= PAD.t + geoRef.current.ph) onTime(timeAt(y));
  };

  const wf = waterfall;
  const hoverSlot = hover && wf ? wf.slot[hover.i] : -1;
  const interestShown = wf ? interest.filter((i) => wf.slot[i] >= 0).length : 0;
  const counts = React.useMemo(() => {
    const c = { kept: 0, east: 0, west: 0, unknown: 0 };
    if (wf) for (const k of wf.cls) c[k]++;
    return c;
  }, [wf]);

  return (
    <PlotDock
      id="waterfall"
      defaultSize={[640, 540]}
      onClose={onClose}
      title="GEO waterfall"
      subtitle={
        wf && mode === "hide"
          ? `Only the objects of interest: ${interestShown} of ${wf.ids.length.toLocaleString("en-US")} objects`
          : wf
          ? `${wf.ids.length.toLocaleString("en-US")} objects · ${counts.kept} station-kept · ${counts.east} drifting east · ${counts.west} west`
          : progress !== null
            ? `Computing… ${Math.round(progress * 100)}%`
            : "Not computed yet"
      }
      tools={
        <>
          <span className="ui-muted small">
            {fmtLon(lonRange[0], lonRange[1] - lonRange[0] < 20 ? 1 : 0)} – {fmtLon(lonRange[1], lonRange[1] - lonRange[0] < 20 ? 1 : 0)}
          </span>
          {interest.length > 0 && (
            <>
              <button
                type="button"
                className={`ui-btn ui-btn--small${others === "hide" ? " ui-btn--primary" : ""}`}
                onClick={() => onOthers(others === "hide" ? lastShown.current : "hide")}
                aria-pressed={others === "hide"}
                title="Show only the objects of interest, in the plot and on the globe"
              >
                Only of interest
              </button>
              <button type="button" className="ui-btn ui-btn--small" onClick={fitInterest} title="Zoom the longitudes to the objects of interest">
                Fit
              </button>
            </>
          )}
          <button type="button" className="ui-btn ui-btn--small" onClick={() => onLonRange([-180, 180])} disabled={lonRange[1] - lonRange[0] >= 360}>
            All
          </button>
          <button type="button" className="ui-btn ui-btn--small" onClick={onShow3d} title="Point the camera at this part of the belt">
            3D view
          </button>
        </>
      }
    >
      <div className="waterfall">
        {!wf && (
          <p className="ui-muted small waterfall__empty">
            {progress !== null ? `Propagating the catalogue over the window… ${Math.round(progress * 100)}%` : "Compute the waterfall in the GEO tab."}
          </p>
        )}
        {wf && (
          <canvas
            ref={canvasRef}
            className="waterfall__canvas"
            style={{ cursor }}
            onWheel={onWheel}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerLeave={() => setHover(null)}
            onDoubleClick={() => onLonRange([-180, 180])}
          />
        )}
        {wf && progress !== null && <div className="waterfall__busy">Updating… {Math.round(progress * 100)}%</div>}
        {hover && wf && (
          <div className="waterfall__tip" style={{ left: Math.min(hover.x + 14, (geoRef.current?.W ?? 400) - 190), top: hover.y + 12 }}>
            <b>{objects[hover.i]?.name}</b>
            <span>
              {objects[hover.i]?.norad} · {fmtLon(hover.lon, 2)} · {new Date(hover.t).toISOString().slice(5, 16).replace("T", " ")}
            </span>
            {hoverSlot >= 0 && Number.isFinite(wf.drift[hoverSlot]) && (
              <span>
                drift {wf.drift[hoverSlot] >= 0 ? "+" : ""}
                {wf.drift[hoverSlot].toFixed(2)}°/day · click to {interest.includes(hover.i) ? "remove" : "add"}
              </span>
            )}
          </div>
        )}
      </div>
    </PlotDock>
  );
}

// ---------------------------------------------------------------------------

function lonStep(span: number, px: number) {
  const target = span / Math.max(2, px / 70);
  return LON_STEPS.find((s) => s >= target) ?? 90;
}

function drawBackground(ctx: CanvasRenderingContext2D, g: Geometry, wf: Waterfall, colorOf: (i: number, slot: number) => string, others: GeoOthers) {
  ctx.clearRect(0, 0, g.W, g.H);
  ctx.font = PLOT_FONT;
  // Longitude grid
  const span = g.lon1 - g.lon0;
  const ls = lonStep(span, g.pw);
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (let l = Math.ceil(g.lon0 / ls) * ls; l <= g.lon1 + 1e-9; l += ls) {
    const x = Math.round(PAD.l + ((l - g.lon0) / span) * g.pw) + 0.5;
    ctx.strokeStyle = Math.abs(wrapLon(l)) < 1e-9 ? "rgba(255,255,255,0.22)" : "rgba(255,255,255,0.07)";
    ctx.beginPath();
    ctx.moveTo(x, PAD.t);
    ctx.lineTo(x, PAD.t + g.ph);
    ctx.stroke();
    ctx.fillStyle = "#8b98ab";
    ctx.fillText(fmtLon(l, ls < 1 ? 1 : 0), x, PAD.t + g.ph + 5);
  }
  // Time grid: days (or hours for short windows)
  const tspan = g.t1 - g.t0;
  const tstep = tspan > 20 * DAY ? 5 * DAY : tspan > 6 * DAY ? DAY : tspan > 2 * DAY ? DAY / 2 : DAY / 8;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (let t = Math.ceil(g.t0 / tstep) * tstep; t <= g.t1; t += tstep) {
    const y = Math.round(yOf(g, t)) + 0.5;
    const midnight = t % DAY === 0;
    ctx.strokeStyle = midnight ? "rgba(255,255,255,0.09)" : "rgba(255,255,255,0.04)";
    ctx.beginPath();
    ctx.moveTo(PAD.l, y);
    ctx.lineTo(PAD.l + g.pw, y);
    ctx.stroke();
    ctx.fillStyle = "#8b98ab";
    const iso = new Date(t).toISOString();
    ctx.fillText(midnight ? iso.slice(5, 10) : iso.slice(11, 16), PAD.l - 6, y);
  }

  // Traces, batched by colour (none when only the objects of interest are shown: drawLive draws those)
  if (others === "hide") return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(PAD.l, PAD.t, g.pw, g.ph);
  ctx.clip();
  const byColor = new Map<string, number[]>();
  for (let j = 0; j < wf.ids.length; j++) {
    const c = colorOf(wf.ids[j], j);
    const l = byColor.get(c);
    if (l) l.push(j);
    else byColor.set(c, [j]);
  }
  ctx.lineWidth = 1;
  ctx.globalAlpha = others === "dim" ? 0.22 : 0.75;
  for (const [color, list] of byColor) {
    ctx.strokeStyle = color;
    ctx.beginPath();
    for (const j of list) traceSlot(ctx, g, wf, j);
    ctx.stroke();
  }
  ctx.restore();
  ctx.globalAlpha = 1;
}

/** Adds slot j's trace to the current path, broken where it leaves the visible longitudes or wraps. */
function traceSlot(ctx: CanvasRenderingContext2D, g: Geometry, wf: Waterfall, j: number) {
  const span = g.lon1 - g.lon0;
  let pen = false;
  let prevRel = NaN;
  for (let k = 0; k < wf.nT; k++) {
    const v = wf.lon[j * wf.nT + k];
    if (v !== v) {
      pen = false;
      continue;
    }
    const rel = (((v - g.lon0) % 360) + 360) % 360;
    const x = PAD.l + (rel / span) * g.pw;
    const y = PAD.t + (k / (wf.nT - 1)) * g.ph;
    if (rel > span + 1 || (pen && Math.abs(rel - prevRel) > 180)) {
      pen = false;
      if (rel > span + 1) {
        prevRel = rel;
        continue;
      }
    }
    if (pen) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
    pen = true;
    prevRel = rel;
  }
}

function drawLive(
  ctx: CanvasRenderingContext2D,
  g: Geometry,
  wf: Waterfall,
  t: number,
  interest: number[],
  selected: number | null,
  objects: SpaceObject[],
  colorOf: (i: number, slot: number) => string,
  hover: number | null,
  onlyInterest: boolean
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(PAD.l, PAD.t, g.pw, g.ph);
  ctx.clip();
  // Objects of interest, the selected and the hovered object: thick traces.
  const emphasise = (i: number, color: string, width: number) => {
    const j = wf.slot[i];
    if (j < 0) return;
    ctx.beginPath();
    traceSlot(ctx, g, wf, j);
    ctx.strokeStyle = "rgba(0,0,0,0.7)";
    ctx.lineWidth = width + 2;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  };
  for (const i of interest) emphasise(i, colorOf(i, wf.slot[i]), 2.2);
  if (hover !== null && !interest.includes(hover)) emphasise(hover, "#ffffff", 1.6);
  if (selected !== null) emphasise(selected, INTEREST_HEX, 2);

  const inWindow = t >= g.t0 && t <= g.t1;
  if (inWindow) {
    const y = Math.round(yOf(g, t)) + 0.5;
    // Where everyone is now (the objects of interest get their own marks below)
    for (let j = 0; !onlyInterest && j < wf.ids.length; j++) {
      const lon = lonAt(wf, j, t);
      if (lon !== lon) continue;
      const x = xOf(g, lon);
      if (x > PAD.l + g.pw + 1) continue;
      ctx.fillStyle = colorOf(wf.ids[j], j);
      ctx.fillRect(x - 1, y - 1, 2, 2);
    }
    ctx.strokeStyle = "rgba(255,255,255,0.85)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(PAD.l, y);
    ctx.lineTo(PAD.l + g.pw, y);
    ctx.stroke();
    // Labels of the objects of interest at the clock
    ctx.font = "600 11px Inter, system-ui, sans-serif";
    ctx.textBaseline = "bottom";
    ctx.textAlign = "left";
    for (const i of interest.concat(selected !== null && !interest.includes(selected) ? [selected] : [])) {
      const j = wf.slot[i];
      if (j < 0) continue;
      const lon = lonAt(wf, j, t);
      if (lon !== lon) continue;
      const x = xOf(g, lon);
      if (x > PAD.l + g.pw) continue;
      ctx.fillStyle = "#000";
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, 2 * Math.PI);
      ctx.fill();
      ctx.fillStyle = i === selected ? INTEREST_HEX : colorOf(i, j);
      ctx.beginPath();
      ctx.arc(x, y, 3.2, 0, 2 * Math.PI);
      ctx.fill();
      const name = objects[i]?.name ?? "";
      const tw = ctx.measureText(name).width;
      const lx = x + 6 + tw > PAD.l + g.pw ? x - 6 - tw : x + 6;
      ctx.fillStyle = "rgba(10,16,28,0.8)";
      ctx.fillRect(lx - 3, y - 18, tw + 6, 15);
      ctx.fillStyle = INTEREST_HEX;
      ctx.fillText(name, lx, y - 4);
    }
  }
  ctx.restore();
  // Clock label in the time margin
  if (inWindow) {
    const y = yOf(g, t);
    // Tall enough to hide a date tick that would collide with the label.
    ctx.fillStyle = "#04131b";
    ctx.fillRect(0, y - 13, PAD.l - 3, 26);
    ctx.fillStyle = "#e6edf6";
    ctx.font = "600 10px Inter, system-ui, sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(new Date(t).toISOString().slice(11, 16), PAD.l - 6, y);
  }
}
