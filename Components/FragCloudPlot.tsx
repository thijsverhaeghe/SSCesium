import React from "react";
import type { SpaceObject } from "@/lib/catalog";
import { ROLE_FRAGMENT, ROLE_OTHER, ROLE_PARENT } from "@/lib/fragmentation";
import { fmtDuration, fmtUtc } from "@/lib/format";
import { FragmentationOverlay, HEAT_MS } from "@/lib/scenarios/fragmentationOverlay";
import { PLOT_FONT, PlotDock, fitCanvas, niceStep } from "./PlotDock";
import { fmtKm } from "./RicPlot";

// The debris cloud around the parent: every fragment's offset from the parent
// at the clock, in the parent's orbit frame (in-track against radial or
// cross-track; curvilinear, see FragmentationOverlay.ricI). Right after the
// breakup the cloud is a few kilometres across, a single dot on the globe;
// here the scale follows it (zooming out as it spreads along the orbit), so
// the parent and its offspring stay apart at any time. Colours are the
// globe's, the change at the breakup included. Hover for details, click to
// select.

export type FragPlotKind = "cloud" | "gabbard";

/** "Cloud | Gabbard" switch at the start of both plots' tools. */
export function FragPlotSwitch({ value, onChange }: { value: FragPlotKind; onChange: (v: FragPlotKind) => void }) {
  return (
    <div className="ui-segmented ui-segmented--sm" role="radiogroup" aria-label="Plot">
      {(["cloud", "gabbard"] as const).map((k) => (
        <button
          key={k}
          type="button"
          role="radio"
          aria-checked={value === k}
          className={value === k ? "is-active" : ""}
          title={k === "cloud" ? "The fragments around the parent, to the cloud's scale" : "Apogee and perigee against period or inclination"}
          onClick={() => onChange(k)}
        >
          {k === "cloud" ? "Cloud" : "Gabbard"}
        </button>
      ))}
    </div>
  );
}

type YAxis = "radial" | "cross";

const PAD = { l: 72, r: 16, t: 12, b: 32 };
const MIN_HALF_KM = 0.5;

/** Smallest 1, 2 or 5 × 10^k at or above v. */
function niceUp(v: number) {
  const mag = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / mag;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag;
}

const p95 = (v: number[]) => {
  if (!v.length) return 0;
  v.sort((a, b) => a - b);
  return v[Math.min(v.length - 1, Math.floor(v.length * 0.95))];
};

const signedKm = (km: number) => `${km > 0 ? "+" : km < 0 ? "−" : ""}${fmtKm(Math.abs(km))}`;

export function FragCloudPlot({
  overlay,
  objects,
  selected,
  setKey,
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
  getTime: () => number;
  onPick: (i: number) => void;
  onClose: () => void;
  onSwitch: (v: FragPlotKind) => void;
}) {
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const [yAxis, setYAxis] = React.useState<YAxis>("radial");
  const [equal, setEqual] = React.useState(false);
  /** Half-ranges of the axes (km), kept until the cloud outgrows them or shrinks well inside. */
  const rangeRef = React.useRef<{ key: string; hx: number; hy: number } | null>(null);
  const screenRef = React.useRef<{ xs: Float32Array; ys: Float32Array } | null>(null);
  const [hover, setHover] = React.useState<{ i: number; x: number; y: number } | null>(null);
  const [stats, setStats] = React.useState<{ fragments: number; medianKm: number; dtMs: number }>({ fragments: 0, medianKm: NaN, dtMs: 0 });
  const props = React.useRef({ overlay, objects, selected, hover, setKey, yAxis, equal });
  props.current = { overlay, objects, selected, hover, setKey, yAxis, equal };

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
      const fit = fitCanvas(canvas);
      if (!fit) return;
      const { ctx, W, H } = fit;
      const p = props.current;
      const ov = p.overlay;
      const objs = p.objects;
      const n = objs.length;
      const Yv = p.yAxis === "radial" ? ov.ricR : ov.ricC;
      const pw = W - PAD.l - PAD.r;
      const ph = H - PAD.t - PAD.b;
      if (pw < 40 || ph < 40) return;

      // The fragments on show: the cloud's extent (95th percentile, robust to strays).
      const ax: number[] = [];
      const ay: number[] = [];
      const dist: number[] = [];
      for (let i = 0; i < n; i++) {
        if (ov.roles[i] !== ROLE_FRAGMENT || !ov.isShown(i)) continue;
        const x = ov.ricI[i];
        const y = Yv[i];
        if (!(x === x && y === y)) continue;
        ax.push(Math.abs(x));
        ay.push(Math.abs(y));
        dist.push(Math.hypot(ov.ricI[i], ov.ricR[i], ov.ricC[i]));
      }
      const fragments = ax.length;
      const tx = niceUp(Math.max(MIN_HALF_KM, p95(ax) * 1.15));
      const ty = niceUp(Math.max(MIN_HALF_KM, p95(ay) * 1.15));
      const key = `${p.setKey}|${p.yAxis}|${p.equal}`;
      let r = rangeRef.current;
      if (!r || r.key !== key) r = rangeRef.current = { key, hx: tx, hy: ty };
      // Out at once when the cloud outgrows the frame; back in only when it is well inside (no jitter).
      if (fragments) {
        if (tx > r.hx || tx < r.hx / 4) r.hx = tx;
        if (ty > r.hy || ty < r.hy / 4) r.hy = ty;
      }
      let hx = r.hx;
      let hy = r.hy;
      if (p.equal) {
        const kmPerPx = Math.max((2 * hx) / pw, (2 * hy) / ph);
        hx = (kmPerPx * pw) / 2;
        hy = (kmPerPx * ph) / 2;
      }
      const X = (v: number) => PAD.l + pw / 2 + (v / hx) * (pw / 2);
      const Y = (v: number) => PAD.t + ph / 2 - (v / hy) * (ph / 2);
      drawAxes(ctx, hx, hy, pw, ph, p.yAxis);

      // Screen positions (clamped to the frame; those beyond it drawn hollow), for drawing and picking.
      if (!screenRef.current || screenRef.current.xs.length !== n) screenRef.current = { xs: new Float32Array(n), ys: new Float32Array(n) };
      const { xs, ys } = screenRef.current;
      const inside = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        const x = ov.ricI[i];
        const y = Yv[i];
        if (!ov.isShown(i) || !(x === x && y === y)) {
          xs[i] = NaN;
          continue;
        }
        const sx = X(x);
        const sy = Y(y);
        inside[i] = sx >= PAD.l && sx <= PAD.l + pw && sy >= PAD.t && sy <= PAD.t + ph ? 1 : 0;
        xs[i] = Math.max(PAD.l + 2, Math.min(PAD.l + pw - 2, sx));
        ys[i] = Math.max(PAD.t + 2, Math.min(PAD.t + ph - 2, sy));
      }

      ctx.save();
      ctx.beginPath();
      ctx.rect(PAD.l, PAD.t, pw, ph);
      ctx.clip();
      const t = getTime();
      const dt = t - ov.epochMs;
      const hot = dt >= 0 && dt < HEAT_MS;
      // The other pieces (dim, only those in the frame), the parent's label, the fragments (over the
      // label), and the parent's dot on top (the fragments sit on it right after the breakup).
      const dot = (i: number, pass: number) => {
        const c = ov.cssColor(i);
        const rad = pass === ROLE_OTHER ? 2.4 : hot ? 4.2 : 3.2;
        ctx.globalAlpha = pass === ROLE_OTHER ? 0.55 : 0.95;
        ctx.beginPath();
        ctx.arc(xs[i], ys[i], rad, 0, Math.PI * 2);
        if (inside[i]) {
          ctx.fillStyle = c;
          ctx.fill();
        } else {
          ctx.strokeStyle = c;
          ctx.lineWidth = 1.3;
          ctx.stroke();
        }
      };
      for (let i = 0; i < n; i++) if (ov.roles[i] === ROLE_OTHER && xs[i] === xs[i] && inside[i]) dot(i, ROLE_OTHER);
      ctx.globalAlpha = 1;
      const shownParents = ov.parents.filter((i) => xs[i] === xs[i]);
      for (const i of shownParents) {
        const name = objs[i]?.name ?? "";
        ctx.font = "600 11px Inter, system-ui, sans-serif";
        const tw = ctx.measureText(name).width;
        const lx = xs[i] + 10 + tw > PAD.l + pw ? xs[i] - 10 - tw : xs[i] + 10;
        ctx.fillStyle = "rgba(10,16,28,0.6)";
        ctx.fillRect(lx - 3, ys[i] - 21, tw + 6, 15);
        ctx.fillStyle = ov.cssColor(i);
        ctx.textAlign = "left";
        ctx.textBaseline = "bottom";
        ctx.fillText(name, lx, ys[i] - 7);
      }
      for (let i = 0; i < n; i++) if (ov.roles[i] === ROLE_FRAGMENT && xs[i] === xs[i]) dot(i, ROLE_FRAGMENT);
      ctx.globalAlpha = 1;
      const ring = (i: number, color: string, rad: number) => {
        if (!(xs[i] === xs[i])) return;
        ctx.beginPath();
        ctx.arc(xs[i], ys[i], rad, 0, Math.PI * 2);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      };
      for (const i of shownParents) {
        ctx.beginPath();
        ctx.arc(xs[i], ys[i], 6.5, 0, Math.PI * 2);
        ctx.fillStyle = "#000";
        ctx.fill();
        ctx.beginPath();
        ctx.arc(xs[i], ys[i], 5, 0, Math.PI * 2);
        ctx.fillStyle = ov.cssColor(i);
        ctx.fill();
      }
      if (p.hover && p.hover.i !== p.selected) ring(p.hover.i, "#ffffff", 7);
      if (p.selected !== null && p.selected < n) ring(p.selected, "#7df9ff", 8);
      ctx.restore();

      // Time since the breakup, top left.
      ctx.font = "600 13px Inter, system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillStyle = dt < 0 ? "#9fe3ff" : "#f4f6fa";
      ctx.fillText(`T ${dt < 0 ? "−" : "+"} ${fmtDuration(Math.abs(dt))}`, PAD.l + 8, PAD.t + 6);
      if (!fragments) {
        ctx.font = PLOT_FONT;
        ctx.fillStyle = "#8b98ab";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(dt < 0 ? "The fragments appear at the breakup" : "No fragment on show", PAD.l + pw / 2, PAD.t + ph / 2 + 26);
      }

      dist.sort((a, b) => a - b);
      const medianKm = dist.length ? dist[Math.floor(dist.length / 2)] : NaN;
      const st = `${fragments}|${medianKm.toPrecision(2)}|${Math.round(dt / 1000)}`;
      if (st !== lastStats) {
        lastStats = st;
        setStats({ fragments, medianKm, dtMs: dt });
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [getTime]);

  const nearest = (mx: number, my: number): number | null => {
    const sc = screenRef.current;
    if (!sc) return null;
    let best: number | null = null;
    let bestD = 81; // 9 px
    for (let i = 0; i < sc.xs.length; i++) {
      const x = sc.xs[i];
      if (!(x === x)) continue;
      const d = (x - mx) ** 2 + (sc.ys[i] - my) ** 2;
      // The parent wins ties (it sits under the fragments right after the breakup).
      if (d < bestD || (d === bestD && overlay.roles[i] === ROLE_PARENT)) {
        bestD = d;
        best = i;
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
  const roleText = (i: number) => (overlay.roles[i] === ROLE_PARENT ? "parent" : overlay.roles[i] === ROLE_FRAGMENT ? "fragment" : "other piece of the launch");
  const parentName = overlay.parents[0] !== undefined ? objects[overlay.parents[0]]?.name : null;

  return (
    <PlotDock
      id="frag-cloud"
      title="Debris cloud"
      subtitle={
        !parentName
          ? "Needs the parent's element set in this snapshot"
          : stats.dtMs < 0
            ? `Around ${parentName}: the fragments appear at the event epoch, ${fmtUtc(overlay.epochMs, false)}`
            : `${stats.fragments.toLocaleString("en-US")} fragments around ${parentName}${
                stats.medianKm === stats.medianKm ? ` · median distance ${fmtKm(stats.medianKm)}` : ""
              }`
      }
      onClose={onClose}
      defaultSize={[520, 340]}
      tools={
        <>
          <FragPlotSwitch value="cloud" onChange={onSwitch} />
          <div className="ui-segmented ui-segmented--sm" role="radiogroup" aria-label="Vertical axis">
            {(["radial", "cross"] as const).map((a) => (
              <button
                key={a}
                type="button"
                role="radio"
                aria-checked={yAxis === a}
                className={yAxis === a ? "is-active" : ""}
                onClick={() => setYAxis(a)}
                title={a === "radial" ? "In-track against radial (the orbit seen side on)" : "In-track against cross-track (seen from above)"}
              >
                {a === "radial" ? "Radial" : "Cross-track"}
              </button>
            ))}
          </div>
          <div className="ui-segmented ui-segmented--sm" role="radiogroup" aria-label="Axis scales">
            {([false, true] as const).map((eq) => (
              <button
                key={String(eq)}
                type="button"
                role="radio"
                aria-checked={equal === eq}
                className={equal === eq ? "is-active" : ""}
                onClick={() => setEqual(eq)}
                title={eq ? "Same kilometres per pixel on both axes: the cloud's real shape" : "Each axis fitted to the cloud (it stretches along the orbit)"}
              >
                {eq ? "1:1" : "Fit"}
              </button>
            ))}
          </div>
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
        />
        {h && overlay.ricI[h.i] === overlay.ricI[h.i] && (
          <div className="waterfall__tip" style={{ left: Math.min(h.x + 14, (canvasRef.current?.clientWidth ?? 400) - 220), top: h.y + 12 }}>
            <b>{objects[h.i]?.name}</b>
            <span>
              {objects[h.i]?.norad} · {objects[h.i]?.cospar} · {roleText(h.i)}
            </span>
            {overlay.roles[h.i] !== ROLE_PARENT && (
              <span>
                in-track {signedKm(overlay.ricI[h.i])} · radial {signedKm(overlay.ricR[h.i])} · cross-track {signedKm(overlay.ricC[h.i])}
              </span>
            )}
          </div>
        )}
      </div>
    </PlotDock>
  );
}

function drawAxes(ctx: CanvasRenderingContext2D, hx: number, hy: number, pw: number, ph: number, yAxis: YAxis) {
  ctx.font = PLOT_FONT;
  const X = (v: number) => PAD.l + pw / 2 + (v / hx) * (pw / 2);
  const Y = (v: number) => PAD.t + ph / 2 - (v / hy) * (ph / 2);
  const xs = niceStep(2 * hx, Math.max(2, pw / 90));
  const ys = niceStep(2 * hy, Math.max(2, ph / 45));
  // Ticks with the step's decimals ("+2 km", "−0.5 km", "+2,000 km").
  const label = (v: number, step: number) => {
    const k = Math.round(v / step);
    if (k === 0) return "0";
    const digits = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
    return `${k > 0 ? "+" : "−"}${Math.abs(k * step).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })} km`;
  };
  ctx.font = PLOT_FONT;
  ctx.lineWidth = 1;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (let v = Math.ceil(-hx / xs) * xs; v <= hx + 1e-9; v += xs) {
    const x = Math.round(X(v)) + 0.5;
    ctx.strokeStyle = Math.abs(v) < xs / 2 ? "rgba(255,255,255,0.22)" : "rgba(255,255,255,0.07)";
    ctx.beginPath();
    ctx.moveTo(x, PAD.t);
    ctx.lineTo(x, PAD.t + ph);
    ctx.stroke();
    // Not at the very ends (the labels would be cut off).
    if (Math.abs(x - (PAD.l + pw / 2)) > pw / 2 - 24) continue;
    ctx.fillStyle = "#8b98ab";
    ctx.fillText(label(v, xs), x, PAD.t + ph + 4);
  }
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (let v = Math.ceil(-hy / ys) * ys; v <= hy + 1e-9; v += ys) {
    const y = Math.round(Y(v)) + 0.5;
    ctx.strokeStyle = Math.abs(v) < ys / 2 ? "rgba(255,255,255,0.22)" : "rgba(255,255,255,0.07)";
    ctx.beginPath();
    ctx.moveTo(PAD.l, y);
    ctx.lineTo(PAD.l + pw, y);
    ctx.stroke();
    if (Math.abs(y - (PAD.t + ph / 2)) > ph / 2 - 6) continue;
    ctx.fillStyle = "#8b98ab";
    ctx.fillText(label(v, ys), PAD.l - 6, y);
  }
  ctx.fillStyle = "#8b98ab";
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.fillText("In-track from the parent (+ ahead)", PAD.l + pw / 2, PAD.t + ph + PAD.b);
  ctx.save();
  ctx.translate(12, PAD.t + ph / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textBaseline = "middle";
  ctx.fillText(yAxis === "radial" ? "Radial (+ above)" : "Cross-track", 0, 0);
  ctx.restore();
}
