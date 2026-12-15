import React from "react";

// A plot panel docked bottom right, above the time bar, over the globe. It is
// resized from its top-left corner (the size is remembered per plot) and
// publishes its size as --plot-w / --plot-h, so that the legend and the object
// card can make room for it.

const MIN_W = 340;
const MIN_H = 260;

export function PlotDock({
  id,
  title,
  subtitle,
  tools,
  onClose,
  defaultSize,
  children,
}: {
  id: string;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  tools?: React.ReactNode;
  onClose: () => void;
  defaultSize: [number, number];
  children: React.ReactNode;
}) {
  const key = `ssc-plot-${id}`;
  const [size, setSize] = React.useState<[number, number]>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(key) ?? "null");
      if (Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number")) return [v[0], v[1]];
    } catch {
      /* not remembered */
    }
    return defaultSize;
  });
  const drag = React.useRef<{ x: number; y: number; w: number; h: number } | null>(null);

  // Fit the window (it may have shrunk since the size was saved).
  const [vp, setVp] = React.useState<[number, number]>(() => [window.innerWidth, window.innerHeight]);
  React.useEffect(() => {
    const on = () => setVp([window.innerWidth, window.innerHeight]);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  const maxW = Math.max(MIN_W, vp[0] - 440);
  const maxH = Math.max(MIN_H, vp[1] - 230);
  const w = Math.min(maxW, Math.max(MIN_W, size[0]));
  const h = Math.min(maxH, Math.max(MIN_H, size[1]));

  React.useEffect(() => {
    const root = document.documentElement.style;
    root.setProperty("--plot-w", `${w}px`);
    root.setProperty("--plot-h", `${h}px`);
    return () => {
      root.removeProperty("--plot-w");
      root.removeProperty("--plot-h");
    };
  }, [w, h]);

  const onDown = (e: React.PointerEvent) => {
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, w, h };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    setSize([d.w - (e.clientX - d.x), d.h - (e.clientY - d.y)]);
  };
  const onUp = () => {
    if (!drag.current) return;
    drag.current = null;
    try {
      localStorage.setItem(key, JSON.stringify([w, h]));
    } catch {
      /* not remembered */
    }
  };

  return (
    <section className="plot-dock glass" style={{ width: w, height: h }} aria-label={typeof title === "string" ? title : undefined}>
      <div
        className="plot-dock__grip"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onDoubleClick={() => {
          setSize(defaultSize);
          localStorage.removeItem(key);
        }}
        title="Drag to resize (double-click: default size)"
        aria-hidden="true"
      />
      <header className="plot-dock__head">
        <div className="plot-dock__title">
          <b>{title}</b>
          {subtitle && <span className="ui-muted small">{subtitle}</span>}
        </div>
        <button type="button" className="ui-close" onClick={onClose} aria-label="Close the plot">
          ×
        </button>
      </header>
      {tools && <div className="plot-dock__tools">{tools}</div>}
      <div className="plot-dock__body">{children}</div>
    </section>
  );
}

export function niceStep(span: number, target: number) {
  const raw = Math.abs(span) / Math.max(1, target);
  if (!(raw > 0)) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / mag;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * mag;
}

/** Sizes a canvas to its CSS box at the device pixel ratio; returns the context and CSS size. */
export function fitCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; W: number; H: number } | null {
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  if (!W || !H) return null;
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  return { ctx, W, H };
}

export const PLOT_FONT = "11px Inter, system-ui, sans-serif";
