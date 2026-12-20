import React from "react";
import type { SpaceObject } from "@/lib/catalog";
import { ROLE_FRAGMENT, ROLE_OTHER, ROLE_PARENT } from "@/lib/fragmentation";
import { fmtUtc } from "@/lib/format";
import { BREAKUP_HEX, FragmentationOverlay } from "@/lib/scenarios/fragmentationOverlay";
import { FragPlotKind, FragPlotSwitch } from "./FragCloudPlot";
import { PLOT_FONT, PlotDock, fitCanvas, niceStep } from "./PlotDock";

// Gabbard diagram of a fragmentation: every object on show twice, its apogee
// (▲) and its perigee (▼) altitude, against its orbital period (or, in the
// second view, its inclination). Right after a break-up the fragments' orbits
// all pass through the break-up point, so the two branches cross at its
// altitude (the classic "X"); drag then pulls the cloud down over the months.
//
// "At the clock": osculating elements from the propagated states, live while
// the clock runs (they wobble by some km along the orbit). "Element sets":
// mean elements of each object's element set, as Gabbard diagrams are usually
// drawn; they change only with the snapshot. Hover a marker for details, click
// to select the object. The scale is set when the data changes; Fit rescales
// to what is on show.

export interface GabbardView {
  x: "period" | "inclination";
  elements: "osculating" | "mean";
}

const PAD = { l: 58, r: 12, t: 10, b: 30 };

interface Scale {
  key: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

function percentile(sorted: number[], q: number) {
  if (!sorted.length) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];
}

export function GabbardPlot({
  overlay,
  objects,
  selected,
  setKey,
  view,
  onView,
  getTime,
  onPick,
  onClose,
  onSwitch,
}: {
  overlay: FragmentationOverlay;
  objects: SpaceObject[];
  selected: number | null;
  /** Changes with the event's data set (the scale is set again). */
  setKey: string;
  view: GabbardView;
  onView: (v: Partial<GabbardView>) => void;
  getTime: () => number;
  onPick: (i: number) => void;
  onClose: () => void;
  onSwitch: (v: FragPlotKind) => void;
}) {
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const scaleRef = React.useRef<Scale | null>(null);
  const geomRef = React.useRef<{ W: number; H: number; pw: number; ph: number; s: Scale } | null>(null);
  const [hover, setHover] = React.useState<{ i: number; x: number; y: number } | null>(null);
  const [stats, setStats] = React.useState<{ shown: number; fragments: number; before: boolean }>({ shown: 0, fragments: 0, before: false });
  const props = React.useRef({ overlay, objects, selected, view, hover, setKey });
  props.current = { overlay, objects, selected, view, hover, setKey };

  const values = React.useCallback((i: number, v: GabbardView, ov: FragmentationOverlay, objs: SpaceObject[]) => {
    if (v.elements === "osculating") return { x: v.x === "period" ? ov.period[i] : ov.inc[i], apo: ov.apo[i], peri: ov.peri[i] };
    const o = objs[i];
    return { x: v.x === "period" ? o.periodMin : o.inclination, apo: o.apogeeKm, peri: o.perigeeKm };
  }, []);

  /** Scale from the parent and the fragments (all of them, shown or not), robust to strays. */
  const fitScale = React.useCallback(
    (onlyShown: boolean): Scale | null => {
      const { overlay: ov, objects: objs, view: v, setKey: key } = props.current;
      const xs: number[] = [];
      const ys: number[] = [];
      let parent: { x: number; apo: number; peri: number } | null = null;
      for (let i = 0; i < objs.length; i++) {
        const r = ov.roles[i];
        if (r === ROLE_OTHER) continue;
        if (onlyShown && !ov.isShown(i)) continue;
        // Before the first frame the osculating values are not there yet: the mean ones stand in.
        let val = values(i, v, ov, objs);
        if (!(val.x === val.x)) val = values(i, { ...v, elements: "mean" }, ov, objs);
        if (!(val.x === val.x && val.apo === val.apo)) continue;
        if (r === ROLE_PARENT) parent = val;
        xs.push(val.x);
        ys.push(val.apo, val.peri);
      }
      if (!xs.length) return null;
      xs.sort((a, b) => a - b);
      ys.sort((a, b) => a - b);
      let x0 = percentile(xs, 0.01);
      let x1 = percentile(xs, 0.99);
      let y0 = percentile(ys, 0.01);
      let y1 = percentile(ys, 0.99);
      if (parent) {
        x0 = Math.min(x0, parent.x);
        x1 = Math.max(x1, parent.x);
        y0 = Math.min(y0, parent.peri);
        y1 = Math.max(y1, parent.apo);
      }
      const minX = v.x === "period" ? 0.6 : 0.3;
      if (x1 - x0 < minX) {
        const m = (x0 + x1) / 2;
        x0 = m - minX / 2;
        x1 = m + minX / 2;
      }
      if (y1 - y0 < 60) {
        const m = (y0 + y1) / 2;
        y0 = m - 30;
        y1 = m + 30;
      }
      const px = (x1 - x0) * 0.08;
      const py = (y1 - y0) * 0.08;
      return { key: `${key}|${v.x}|${v.elements}`, x0: x0 - px, x1: x1 + px, y0: Math.max(0, y0 - py), y1: y1 + py };
    },
    [values]
  );

  React.useEffect(() => {
    let raf = 0;
    let last = 0;
    let lastStats = "";
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (now - last < 40) return;
      last = now;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const p = props.current;
      const key = `${p.setKey}|${p.view.x}|${p.view.elements}`;
      if (!scaleRef.current || scaleRef.current.key !== key) scaleRef.current = fitScale(false);
      const s = scaleRef.current;
      const fit = fitCanvas(canvas);
      if (!fit) return;
      const { ctx, W, H } = fit;
      const pw = W - PAD.l - PAD.r;
      const ph = H - PAD.t - PAD.b;
      if (!s) {
        geomRef.current = null;
        return;
      }
      geomRef.current = { W, H, pw, ph, s };
      const X = (v: number) => PAD.l + ((v - s.x0) / (s.x1 - s.x0)) * pw;
      const Y = (v: number) => PAD.t + ph - ((v - s.y0) / (s.y1 - s.y0)) * ph;
      drawAxes(ctx, s, pw, ph, p.view);

      const ov = p.overlay;
      const objs = p.objects;
      // Breakup altitude: where the branches cross right after the event.
      if (ov.breakup && ov.breakup.altKm > s.y0 && ov.breakup.altKm < s.y1) {
        const y = Math.round(Y(ov.breakup.altKm)) + 0.5;
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = BREAKUP_HEX;
        ctx.globalAlpha = 0.55;
        ctx.beginPath();
        ctx.moveTo(PAD.l, y);
        ctx.lineTo(PAD.l + pw, y);
        ctx.stroke();
        ctx.restore();
        // At the left end: the parent (labelled) is usually at the right, near the line.
        ctx.fillStyle = BREAKUP_HEX;
        ctx.font = PLOT_FONT;
        ctx.textAlign = "left";
        ctx.textBaseline = "bottom";
        ctx.fillText("breakup altitude", PAD.l + 4, y - 3);
      }

      ctx.save();
      ctx.beginPath();
      ctx.rect(PAD.l, PAD.t, pw, ph);
      ctx.clip();
      // Markers batched by colour; the other pieces first, then the fragments, the parent on top.
      let shown = 0;
      let fragments = 0;
      const groups = new Map<string, number[]>();
      for (const pass of [ROLE_OTHER, ROLE_FRAGMENT]) {
        for (let i = 0; i < objs.length; i++) {
          if (ov.roles[i] !== pass || !ov.isShown(i)) continue;
          shown++;
          if (pass === ROLE_FRAGMENT) fragments++;
          const c = ov.cssColor(i);
          const l = groups.get(c);
          if (l) l.push(i);
          else groups.set(c, [i]);
        }
      }
      for (const [color, list] of groups) {
        ctx.fillStyle = color;
        ctx.globalAlpha = ov.roles[list[0]] === ROLE_OTHER ? 0.5 : 0.9;
        ctx.beginPath();
        for (const i of list) {
          const v = values(i, p.view, ov, objs);
          if (!(v.x === v.x)) continue;
          tri(ctx, X(v.x), Y(v.apo), 3.4, true);
          tri(ctx, X(v.x), Y(v.peri), 3.4, false);
        }
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      const emphasise = (i: number, color: string, size: number, label: boolean) => {
        const v = values(i, p.view, ov, objs);
        if (!(v.x === v.x)) return;
        const x = X(v.x);
        for (const [y, up] of [
          [Y(v.apo), true],
          [Y(v.peri), false],
        ] as [number, boolean][]) {
          ctx.beginPath();
          tri(ctx, x, y, size + 1.6, up);
          ctx.fillStyle = "#000";
          ctx.fill();
          ctx.beginPath();
          tri(ctx, x, y, size, up);
          ctx.fillStyle = color;
          ctx.fill();
        }
        if (label) {
          const name = objs[i]?.name ?? "";
          ctx.font = "600 11px Inter, system-ui, sans-serif";
          const tw = ctx.measureText(name).width;
          const y = Y(v.apo) - 9;
          const lx = x + 8 + tw > PAD.l + pw ? x - 8 - tw : x + 8;
          ctx.fillStyle = "rgba(10,16,28,0.8)";
          ctx.fillRect(lx - 3, y - 12, tw + 6, 15);
          ctx.fillStyle = color;
          ctx.textAlign = "left";
          ctx.textBaseline = "bottom";
          ctx.fillText(name, lx, y + 1);
        }
      };
      for (const i of ov.parents) {
        if (!ov.isShown(i)) continue;
        shown++;
        emphasise(i, ov.cssColor(i), 5, true);
      }
      if (p.hover && ov.isShown(p.hover.i) && p.hover.i !== p.selected) emphasise(p.hover.i, "#ffffff", 4.4, false);
      if (p.selected !== null && p.selected < objs.length && ov.isShown(p.selected)) emphasise(p.selected, "#7df9ff", 4.6, !ov.parents.includes(p.selected));
      ctx.restore();

      const before = ov.mode === "event" && fragments === 0 && getTime() < ov.epochMs;
      const st = `${shown}|${fragments}|${before}`;
      if (st !== lastStats) {
        lastStats = st;
        setStats({ shown, fragments, before });
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [fitScale, values, getTime]);

  const nearest = (mx: number, my: number): number | null => {
    const g = geomRef.current;
    if (!g) return null;
    const { overlay: ov, objects: objs, view: v } = props.current;
    const X = (x: number) => PAD.l + ((x - g.s.x0) / (g.s.x1 - g.s.x0)) * g.pw;
    const Y = (y: number) => PAD.t + g.ph - ((y - g.s.y0) / (g.s.y1 - g.s.y0)) * g.ph;
    let best: number | null = null;
    let bestD = 81; // 9 px
    for (let i = 0; i < objs.length; i++) {
      if (!ov.isShown(i)) continue;
      const val = values(i, v, ov, objs);
      if (!(val.x === val.x)) continue;
      const x = X(val.x);
      for (const y of [Y(val.apo), Y(val.peri)]) {
        const d = (x - mx) ** 2 + (y - my) ** 2;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
    }
    return best;
  };

  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const i = nearest(x, y);
    setHover(i === null ? null : { i, x, y });
  };
  const onClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const i = nearest(e.clientX - r.left, e.clientY - r.top);
    if (i !== null) onPick(i);
  };

  const h = hover;
  const hv = h ? values(h.i, view, overlay, objects) : null;
  const roleText = (i: number) => (overlay.roles[i] === ROLE_PARENT ? "parent" : overlay.roles[i] === ROLE_FRAGMENT ? "fragment" : "other piece of the launch");
  const t = getTime();

  return (
    <PlotDock
      id="gabbard"
      title="Gabbard diagram"
      subtitle={
        stats.before
          ? `The fragments appear at the event epoch, ${fmtUtc(overlay.epochMs, false)}`
          : `${stats.fragments.toLocaleString("en-US")} fragments · ${view.elements === "osculating" ? `osculating at ${fmtUtc(t, false)}` : "mean elements of the element sets"}`
      }
      onClose={onClose}
      defaultSize={[520, 340]}
      tools={
        <>
          <FragPlotSwitch value="gabbard" onChange={onSwitch} />
          <div className="ui-segmented ui-segmented--sm" role="radiogroup" aria-label="Horizontal axis">
            {(["period", "inclination"] as const).map((x) => (
              <button key={x} type="button" role="radio" aria-checked={view.x === x} className={view.x === x ? "is-active" : ""} onClick={() => onView({ x })}>
                {x === "period" ? "Period" : "Inclination"}
              </button>
            ))}
          </div>
          <div className="ui-segmented ui-segmented--sm" role="radiogroup" aria-label="Elements">
            {(["osculating", "mean"] as const).map((el) => (
              <button
                key={el}
                type="button"
                role="radio"
                aria-checked={view.elements === el}
                className={view.elements === el ? "is-active" : ""}
                title={el === "osculating" ? "From the propagated states at the clock: live" : "Mean elements of each element set: change with the snapshot only"}
                onClick={() => onView({ elements: el })}
              >
                {el === "osculating" ? "At the clock" : "Element sets"}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="ui-btn ui-btn--ghost ui-btn--small"
            onClick={() => {
              scaleRef.current = fitScale(true) ?? scaleRef.current;
            }}
            title="Scale to the objects on show"
          >
            Fit
          </button>
          <span className="gabbard__key ui-muted small">▲ apogee ▼ perigee</span>
        </>
      }
    >
      <div className="waterfall">
        <canvas
          ref={canvasRef}
          className="waterfall__canvas"
          style={{ cursor: hover ? "pointer" : "crosshair" }}
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
          onClick={onClick}
          onDoubleClick={() => {
            scaleRef.current = fitScale(false) ?? scaleRef.current;
          }}
        />
        {h && hv && (
          <div className="waterfall__tip" style={{ left: Math.min(h.x + 14, (geomRef.current?.W ?? 400) - 200), top: h.y + 12 }}>
            <b>{objects[h.i]?.name}</b>
            <span>
              {objects[h.i]?.norad} · {objects[h.i]?.cospar} · {roleText(h.i)}
            </span>
            <span>
              {Math.round(hv.apo).toLocaleString("en-US")} × {Math.round(hv.peri).toLocaleString("en-US")} km ·{" "}
              {(view.elements === "osculating" ? overlay.period[h.i] : objects[h.i].periodMin).toFixed(2)} min ·{" "}
              {(view.elements === "osculating" ? overlay.inc[h.i] : objects[h.i].inclination).toFixed(2)}°
            </span>
          </div>
        )}
      </div>
    </PlotDock>
  );
}

function tri(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, up: boolean) {
  const d = up ? -1 : 1;
  ctx.moveTo(x, y + d * r);
  ctx.lineTo(x + r * 0.95, y - d * r * 0.6);
  ctx.lineTo(x - r * 0.95, y - d * r * 0.6);
  ctx.closePath();
}

function drawAxes(ctx: CanvasRenderingContext2D, s: Scale, pw: number, ph: number, view: GabbardView) {
  ctx.font = PLOT_FONT;
  const X = (v: number) => PAD.l + ((v - s.x0) / (s.x1 - s.x0)) * pw;
  const Y = (v: number) => PAD.t + ph - ((v - s.y0) / (s.y1 - s.y0)) * ph;
  const xs = niceStep(s.x1 - s.x0, Math.max(2, pw / 80));
  const ys = niceStep(s.y1 - s.y0, Math.max(2, ph / 45));
  ctx.lineWidth = 1;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (let v = Math.ceil(s.x0 / xs) * xs; v <= s.x1 + 1e-9; v += xs) {
    const x = Math.round(X(v)) + 0.5;
    ctx.strokeStyle = "rgba(255,255,255,0.07)";
    ctx.beginPath();
    ctx.moveTo(x, PAD.t);
    ctx.lineTo(x, PAD.t + ph);
    ctx.stroke();
    ctx.fillStyle = "#8b98ab";
    ctx.fillText(v.toFixed(xs < 0.1 ? 2 : xs < 1 ? 1 : 0), x, PAD.t + ph + 4);
  }
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (let v = Math.ceil(s.y0 / ys) * ys; v <= s.y1 + 1e-9; v += ys) {
    const y = Math.round(Y(v)) + 0.5;
    ctx.strokeStyle = "rgba(255,255,255,0.07)";
    ctx.beginPath();
    ctx.moveTo(PAD.l, y);
    ctx.lineTo(PAD.l + pw, y);
    ctx.stroke();
    ctx.fillStyle = "#8b98ab";
    ctx.fillText(Math.round(v).toLocaleString("en-US"), PAD.l - 6, y);
  }
  ctx.fillStyle = "#8b98ab";
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.fillText(view.x === "period" ? "Period (min)" : "Inclination (°)", PAD.l + pw / 2, PAD.t + ph + PAD.b);
  ctx.save();
  ctx.translate(12, PAD.t + ph / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textBaseline = "middle";
  ctx.fillText("Altitude (km)", 0, 0);
  ctx.restore();
}
