import React from "react";
import type { SpaceObject } from "@/lib/catalog";
import { CountryOverlay, INSIDE_HEX, ProfileData } from "@/lib/scenarios/countryOverlay";

// 2D side view across the country: horizontal distance (as seen from the
// camera: left to right) against altitude. Objects over the country are
// orange, objects close to it grey; the short line shows where each is heading.

const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const compass = (rad: number) => COMPASS[Math.round((((rad * 180) / Math.PI + 360) % 360) / 45) % 8];

function niceStep(span: number, target: number) {
  const raw = span / target;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / mag;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * mag;
}

export function ProfilePanel({
  overlay,
  objects,
  selected,
  onSelect,
  onClose,
}: {
  overlay: CountryOverlay;
  objects: SpaceObject[];
  selected: number | null;
  onSelect: (i: number) => void;
  onClose: () => void;
}) {
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const hitRef = React.useRef<{ i: number; x: number; y: number }[]>([]);
  const [info, setInfo] = React.useState<{ heading: number; inside: number }>({ heading: 0, inside: 0 });
  const selRef = React.useRef(selected);
  selRef.current = selected;

  React.useEffect(() => {
    let raf = 0;
    let last = 0;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (now - last < 66) return; // ~15 fps is plenty
      last = now;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = window.devicePixelRatio || 1;
      const W = canvas.clientWidth;
      const H = canvas.clientHeight;
      if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const data = overlay.profile(overlay.viewHeading());
      hitRef.current = render(ctx, dpr, W, H, data, objects, selRef.current, overlay.unit.name);
      const inside = data.points.reduce((n, p) => n + (p.inside ? 1 : 0), 0);
      setInfo((prev) => (Math.abs(prev.heading - data.headingRad) > 0.02 || prev.inside !== inside ? { heading: data.headingRad, inside } : prev));
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [overlay, objects]);

  const onClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    let best: { i: number; d: number } | null = null;
    for (const h of hitRef.current) {
      const d = Math.hypot(h.x - x, h.y - y);
      if (d < 10 && (!best || d < best.d)) best = { i: h.i, d };
    }
    if (best) onSelect(best.i);
  };

  return (
    <div className="profile glass">
      <header className="profile__head">
        <div>
          <b>Side view · {overlay.unit.name}</b>
          <span className="ui-muted small">
            looking {compass(info.heading)} · {info.inside} over the country
          </span>
        </div>
        <button type="button" className="ui-close" onClick={onClose} aria-label="Close the profile">
          ×
        </button>
      </header>
      <canvas ref={canvasRef} className="profile__canvas" onClick={onClick} />
    </div>
  );
}

function render(
  ctx: CanvasRenderingContext2D,
  dpr: number,
  W: number,
  H: number,
  d: ProfileData,
  objects: SpaceObject[],
  selected: number | null,
  name: string
): { i: number; x: number; y: number }[] {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const padL = 44;
  const padR = 12;
  const padT = 10;
  const padB = 24;
  const [e0, e1] = d.extent;
  const width = Math.max(200, e1 - e0);
  const reach = Math.max(300, Math.min(1200, width * 1.2, d.columnKm * 0.6));
  const x0 = e0 - reach;
  const x1 = e1 + reach;
  const top = d.columnKm * 1.04;
  const sqrtScale = d.columnKm > 5000;
  const fy = (alt: number) => (sqrtScale ? Math.sqrt(Math.max(0, alt) / top) : Math.max(0, alt) / top);
  const X = (a: number) => padL + ((a - x0) / (x1 - x0)) * (W - padL - padR);
  const Y = (alt: number) => H - padB - fy(alt) * (H - padT - padB);

  // Altitude grid
  ctx.font = "10px Inter, system-ui, sans-serif";
  ctx.textBaseline = "middle";
  const ticks = sqrtScale ? [500, 2000, 5000, 10000, 20000, 35786].filter((t) => t <= top) : (() => {
    const s = niceStep(top, 4);
    const out: number[] = [];
    for (let t = s; t <= top; t += s) out.push(t);
    return out;
  })();
  for (const t of ticks) {
    const y = Y(t);
    ctx.strokeStyle = "rgba(255,255,255,0.07)";
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(W - padR, y);
    ctx.stroke();
    ctx.fillStyle = "#8b98ab";
    ctx.textAlign = "right";
    ctx.fillText(t >= 1000 ? `${+(t / 1000).toFixed(1)}k` : `${t}`, padL - 6, y);
  }
  ctx.save();
  ctx.translate(10, (padT + H - padB) / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textAlign = "center";
  ctx.fillStyle = "#5d6878";
  ctx.fillText(sqrtScale ? "altitude (km, √ scale)" : "altitude (km)", 0, 0);
  ctx.restore();

  // Column and ground
  const cx0 = X(e0);
  const cx1 = X(e1);
  ctx.fillStyle = "rgba(255,159,28,0.08)";
  ctx.fillRect(cx0, Y(d.columnKm), cx1 - cx0, Y(0) - Y(d.columnKm));
  ctx.strokeStyle = "rgba(255,159,28,0.45)";
  ctx.setLineDash([4, 4]);
  ctx.strokeRect(cx0, Y(d.columnKm), cx1 - cx0, Y(0) - Y(d.columnKm));
  ctx.setLineDash([]);
  ctx.fillStyle = "rgba(120,140,160,0.25)";
  ctx.fillRect(padL, Y(0), W - padL - padR, 3);
  ctx.fillStyle = INSIDE_HEX;
  ctx.fillRect(cx0, Y(0) - 1, cx1 - cx0, 4);
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillStyle = "#c9d4e3";
  ctx.fillText(name, (cx0 + cx1) / 2, Y(0) + 6);
  // Distance scale
  const s = niceStep(x1 - x0, 4);
  ctx.fillStyle = "#5d6878";
  ctx.textAlign = "left";
  const sx = X(x0) + 4;
  const sw = X(x0 + s) - X(x0);
  ctx.fillRect(sx, H - 7, sw, 2);
  ctx.fillText(`${s.toLocaleString("en-US")} km`, sx + sw + 4, H - 12);

  // Objects: far ones first, inside ones on top
  const pts = d.points.slice().sort((a, b) => Number(a.inside) - Number(b.inside) || b.depth - a.depth);
  const hits: { i: number; x: number; y: number }[] = [];
  let labelled = 0;
  for (const p of pts) {
    if (p.along < x0 || p.along > x1) continue;
    const x = X(p.along);
    const y = Y(p.altKm);
    const depthFade = Math.max(0.25, 1 - Math.abs(p.depth) / 1500);
    // Heading line: 30 s of motion
    const dx = X(p.along + p.vAlong * 30) - x;
    const dy = Y(p.altKm + p.vUp * 30) - y;
    ctx.strokeStyle = p.inside ? `rgba(255,159,28,${0.7 * depthFade})` : `rgba(160,175,195,${0.35 * depthFade})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + dx, y + dy);
    ctx.stroke();
    ctx.fillStyle = p.inside ? INSIDE_HEX : `rgba(160,175,195,${0.55 * depthFade})`;
    ctx.beginPath();
    ctx.arc(x, y, p.inside ? 3.5 : 2.2, 0, 2 * Math.PI);
    ctx.fill();
    if (p.i === selected) {
      ctx.strokeStyle = "#7df9ff";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, 2 * Math.PI);
      ctx.stroke();
    }
    if ((p.inside && labelled < 12) || p.i === selected) {
      labelled++;
      ctx.fillStyle = "#e6edf6";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(objects[p.i]?.name ?? "", x + 6, y - 8);
    }
    hits.push({ i: p.i, x, y });
  }
  return hits;
}
