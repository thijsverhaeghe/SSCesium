// Screenshots and movies of the 3D view.
//  - Screenshot: the next rendered frame as PNG.
//  - Time-lapse: rendered frame by frame at exact simulation times (smooth,
//    independent of how fast the computer is), encoded to MP4 (H.264) with
//    WebCodecs via Mediabunny; WebM (VP9) where H.264 encoding is unavailable.
//  - Live recording: what happens on screen, in real time (MediaRecorder).
// An optional overlay adds a title, the UTC time, a legend and credits.

import type { SceneEngine } from "./engine";

export interface LegendEntry {
  color: string;
  label: string;
}

export interface OverlaySpec {
  enabled: boolean;
  title: string;
  subtitle: string;
  legend: LegendEntry[];
  gradient?: { css: string[]; from: string; to: string; label: string } | null;
}

export type OutputSize = "window" | "720p" | "1080p" | "1440p";

export const OUTPUT_SIZES: { value: OutputSize; label: string }[] = [
  { value: "window", label: "As shown" },
  { value: "720p", label: "720p" },
  { value: "1080p", label: "1080p" },
  { value: "1440p", label: "1440p" },
];

const SIZE_PX: Record<Exclude<OutputSize, "window">, [number, number]> = {
  "720p": [1280, 720],
  "1080p": [1920, 1080],
  "1440p": [2560, 1440],
};

let logo: HTMLImageElement | null = null;
function logoImage(): HTMLImageElement | null {
  if (typeof Image === "undefined") return null;
  if (!logo) {
    logo = new Image();
    logo.src = "/ssc-logo.png";
  }
  return logo.complete && logo.naturalWidth ? logo : null;
}

export function creditsText(engine: SceneEngine): string {
  const el = engine.viewer.cesiumWidget.creditContainer as HTMLElement | undefined;
  const text = (el?.textContent ?? "").replace(/\s+/g, " ").replace(/Data attribution/gi, "").trim();
  return text ? `CesiumJS · ${text}` : "CesiumJS";
}

export const fmtUtcStamp = (ms: number) => `${new Date(ms).toISOString().slice(0, 19).replace("T", " ")} UTC`;

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

const SANS = 'Inter, system-ui, -apple-system, "Segoe UI", sans-serif';
const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
const BOX_FILL = "rgba(8, 13, 22, 0.72)";

/**
 * Draws the WebGL canvas (cover-cropped to the output size) and the overlay.
 * `out` is the size to lay the frame out for; when it differs from the context's
 * canvas (a small live preview), the drawing is scaled to fit.
 */
export function composeFrame(
  ctx: CanvasRenderingContext2D,
  src: HTMLCanvasElement,
  spec: OverlaySpec,
  simMs: number,
  credits: string,
  out?: [number, number]
) {
  const W = out ? out[0] : ctx.canvas.width;
  const H = out ? out[1] : ctx.canvas.height;
  ctx.save();
  if (out) ctx.setTransform(ctx.canvas.width / W, 0, 0, ctx.canvas.height / H, 0, 0);
  const scale = Math.max(W / src.width, H / src.height);
  const sw = W / scale;
  const sh = H / scale;
  ctx.drawImage(src, (src.width - sw) / 2, (src.height - sh) / 2, sw, sh, 0, 0, W, H);
  if (spec.enabled) drawOverlay(ctx, W, H, spec, simMs, credits);
  ctx.restore();
}

function drawOverlay(ctx: CanvasRenderingContext2D, W: number, H: number, spec: OverlaySpec, simMs: number, credits: string) {
  // Unit: 1 at 1920 x 1080. Scaled by the narrower of width and height, so portrait
  // and square frames get captions that fit instead of captions sized for the height.
  const u = Math.min(H / 1080, W / 1280);
  const pad = 28 * u;
  const inset = 18 * u;
  const maxBox = W - 2 * pad;
  const font = (weight: number, px: number, mono = false) => `${weight} ${(px * u).toFixed(2)}px ${mono ? MONO : SANS}`;
  /**
   * Sets a font that fits `text` in `maxW` (shrinking to 70 % at most, if `shrink`)
   * and returns the text, shortened with an ellipsis if it still does not fit.
   */
  const fit = (text: string, weight: number, px: number, maxW: number, mono = false, shrink = true): string => {
    ctx.font = font(weight, px, mono);
    const w = ctx.measureText(text).width;
    if (w <= maxW) return text;
    if (shrink) ctx.font = font(weight, px * Math.max(0.7, maxW / w), mono);
    if (ctx.measureText(text).width <= maxW) return text;
    let t = text;
    while (t.length > 1 && ctx.measureText(`${t}…`).width > maxW) t = t.slice(0, -1);
    return `${t.trimEnd()}…`;
  };
  ctx.textBaseline = "alphabetic";

  // Title (top left)
  if (spec.title || spec.subtitle) {
    const inner = maxBox - 2 * inset;
    const title = fit(spec.title, 650, 34, inner);
    const titleFont = ctx.font;
    const tw = ctx.measureText(title).width;
    const subtitle = spec.subtitle ? fit(spec.subtitle, 450, 21, inner) : "";
    const subFont = ctx.font;
    const stw = subtitle ? ctx.measureText(subtitle).width : 0;
    const boxW = Math.max(tw, stw) + 2 * inset;
    const boxH = (subtitle ? 88 : 58) * u;
    ctx.fillStyle = BOX_FILL;
    roundRect(ctx, pad, pad, boxW, boxH, 14 * u);
    ctx.fill();
    ctx.fillStyle = "#e6edf6";
    ctx.font = titleFont;
    ctx.fillText(title, pad + inset, pad + 42 * u);
    if (subtitle) {
      ctx.fillStyle = "#9fb0c6";
      ctx.font = subFont;
      ctx.fillText(subtitle, pad + inset, pad + 72 * u);
    }
  }

  // Time, legend and gradient (bottom left). Legend items wrap onto more rows.
  const inner = maxBox - 2 * inset;
  const stamp = fit(fmtUtcStamp(simMs), 600, 34, inner, true);
  const stampFont = ctx.font;
  const stampW = ctx.measureText(stamp).width;
  ctx.font = font(500, 19);
  const itemFont = ctx.font;
  const dotW = 20 * u;
  const gapW = 14 * u;
  const rows: { color: string; label: string; x: number }[][] = [];
  let rowW = 0;
  let maxRowW = 0;
  for (const it of spec.legend.slice(0, 10)) {
    ctx.font = itemFont;
    const label = fit(it.label, 500, 19, inner - dotW, false, false);
    const w = dotW + ctx.measureText(label).width;
    if (!rows.length || rowW + gapW + w > inner) {
      rows.push([]);
      rowW = -gapW;
    }
    rows[rows.length - 1].push({ color: it.color, label, x: rowW + gapW });
    rowW += gapW + w;
    maxRowW = Math.max(maxRowW, rowW);
  }
  const gradW = spec.gradient ? Math.min(300 * u, inner) : 0;
  const boxW = Math.max(stampW, maxRowW, gradW) + 2 * inset;
  // Vertical layout, relative to the top of the box.
  const stampBase = 46 * u;
  let end = 60 * u;
  const rowBase: number[] = [];
  for (let r = 0; r < rows.length; r++) {
    rowBase.push(end + 22 * u);
    end += 30 * u;
  }
  if (rows.length) end += 2 * u;
  let gradTop = 0;
  if (spec.gradient) {
    gradTop = end + 10 * u;
    end = gradTop + 12 * u + 26 * u;
  }
  const boxH = rows.length || spec.gradient ? end + 12 * u : 62 * u;
  const bx = pad;
  const by = H - pad - boxH;
  ctx.fillStyle = BOX_FILL;
  roundRect(ctx, bx, by, boxW, boxH, 14 * u);
  ctx.fill();
  ctx.fillStyle = "#e6edf6";
  ctx.font = stampFont;
  ctx.fillText(stamp, bx + inset, by + stampBase);
  ctx.font = itemFont;
  rows.forEach((row, r) => {
    const y = by + rowBase[r];
    for (const it of row) {
      const x = bx + inset + it.x;
      ctx.fillStyle = it.color;
      ctx.beginPath();
      ctx.arc(x + 7 * u, y - 6 * u, 7 * u, 0, 2 * Math.PI);
      ctx.fill();
      ctx.fillStyle = "#c9d4e3";
      ctx.fillText(it.label, x + dotW, y);
    }
  });
  if (spec.gradient) {
    const gx = bx + inset;
    const gy = by + gradTop;
    const g = ctx.createLinearGradient(gx, 0, gx + gradW, 0);
    spec.gradient.css.forEach((c, k, a) => g.addColorStop(k / Math.max(1, a.length - 1), c));
    ctx.fillStyle = g;
    roundRect(ctx, gx, gy, gradW, 12 * u, 6 * u);
    ctx.fill();
    ctx.fillStyle = "#c9d4e3";
    ctx.font = font(500, 16);
    const labelY = gy + 12 * u + 20 * u;
    const fromW = ctx.measureText(spec.gradient.from).width;
    const toW = ctx.measureText(spec.gradient.to).width;
    ctx.fillText(spec.gradient.from, gx, labelY);
    ctx.fillText(spec.gradient.to, gx + gradW - toW, labelY);
    const lw = ctx.measureText(spec.gradient.label).width;
    // The middle label only where it does not run into the end labels.
    if (lw + fromW + toW + 24 * u <= gradW) ctx.fillText(spec.gradient.label, gx + (gradW - lw) / 2, labelY);
  }

  // Organisation and credits (bottom right; stacked above the time box when the
  // two would overlap, as in narrow frames).
  const img = logoImage();
  const logoS = 44 * u;
  const logoW = img ? logoS + 12 * u : 0;
  const rInner = maxBox - 32 * u;
  const org = fit("Belgian Space Security Centre", 600, 21, rInner - logoW);
  const orgFont = ctx.font;
  const orgW = ctx.measureText(org).width;
  const cred = fit(credits, 400, 14, rInner);
  const credFont = ctx.font;
  const credW = ctx.measureText(cred).width;
  const rw = Math.max(orgW + logoW, credW) + 32 * u;
  const rh = 76 * u;
  const rx = W - pad - rw;
  const ry = bx + boxW + 16 * u > rx ? by - 12 * u - rh : H - pad - rh;
  ctx.fillStyle = BOX_FILL;
  roundRect(ctx, rx, ry, rw, rh, 14 * u);
  ctx.fill();
  let tx = rx + 16 * u;
  if (img) {
    ctx.drawImage(img, tx, ry + 8 * u, logoS, logoS);
    tx += logoW;
  }
  ctx.fillStyle = "#e6edf6";
  ctx.font = orgFont;
  ctx.fillText(org, tx, ry + 37 * u);
  ctx.fillStyle = "#8b98ab";
  ctx.font = credFont;
  ctx.fillText(cred, rx + 16 * u, ry + 66 * u);
}

export function outputDims(src: HTMLCanvasElement, size: OutputSize): [number, number] {
  if (size === "window") return [src.width & ~1, src.height & ~1];
  return SIZE_PX[size];
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function fileStamp(ms: number) {
  return new Date(ms).toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");
}

/** Raises the render resolution while capturing, so outputs larger than the window stay sharp. */
function boostResolution(engine: SceneEngine, target: [number, number]): () => void {
  const viewer = engine.viewer;
  const prev = viewer.resolutionScale;
  const c = viewer.scene.canvas;
  const need = Math.max(target[0] / c.width, target[1] / c.height) * prev;
  if (need > prev * 1.05) viewer.resolutionScale = Math.min(2.5, need);
  return () => {
    viewer.resolutionScale = prev;
  };
}

// ---------------------------------------------------------------------------
// Screenshot

export async function screenshot(engine: SceneEngine, spec: OverlaySpec, size: OutputSize = "window"): Promise<Blob> {
  const canvas = document.createElement("canvas");
  const src = engine.viewer.scene.canvas;
  const dims = outputDims(src, size);
  const restore = boostResolution(engine, dims);
  try {
    await engine.captureFrame(() => undefined); // let a resize take effect
    canvas.width = dims[0];
    canvas.height = dims[1];
    const ctx = canvas.getContext("2d")!;
    const credits = creditsText(engine);
    const simMs = engine.simMs();
    await engine.captureFrame((gl) => composeFrame(ctx, gl, spec, simMs, credits));
  } finally {
    restore();
  }
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Screenshot failed"))), "image/png"));
}

// ---------------------------------------------------------------------------
// Time-lapse (offline, frame by frame)

export interface TimelapseOptions {
  startMs: number;
  endMs: number;
  durationS: number;
  fps: number;
  size: OutputSize;
  spec: OverlaySpec;
}

export interface TimelapseResult {
  blob: Blob;
  extension: "mp4" | "webm";
  frames: number;
}

export async function renderTimelapse(
  engine: SceneEngine,
  opts: TimelapseOptions,
  onProgress: (fraction: number, frame: number, frames: number) => void,
  signal: AbortSignal
): Promise<TimelapseResult> {
  const mb = await import("mediabunny");
  const src = engine.viewer.scene.canvas;
  const dims = outputDims(src, opts.size);
  const codec = await mb.getFirstEncodableVideoCodec(["avc", "vp9", "av1"], { width: dims[0], height: dims[1] });
  if (!codec) throw new Error("This browser cannot encode video (WebCodecs is unavailable). Use a live recording instead.");
  const extension: "mp4" | "webm" = codec === "vp9" ? "webm" : "mp4";
  const target = new mb.BufferTarget();
  const output = new mb.Output({
    format: extension === "mp4" ? new mb.Mp4OutputFormat({ fastStart: "in-memory" }) : new mb.WebMOutputFormat(),
    target,
  });
  const canvas = document.createElement("canvas");
  canvas.width = dims[0];
  canvas.height = dims[1];
  const ctx = canvas.getContext("2d", { alpha: false })!;
  const source = new mb.CanvasSource(canvas, { codec, quality: mb.QUALITY_HIGH, keyFrameInterval: 2 });
  output.addVideoTrack(source, { frameRate: opts.fps });

  const clock = engine.viewer.clock;
  const wasPlaying = clock.shouldAnimate;
  const startTime = engine.simMs();
  const restoreRes = boostResolution(engine, dims);
  const credits = creditsText(engine);
  const frames = Math.max(2, Math.round(opts.durationS * opts.fps));
  let started = false;
  try {
    await output.start();
    started = true;
    for (let k = 0; k < frames; k++) {
      if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
      const t = Math.round(opts.startMs + ((opts.endMs - opts.startMs) * k) / (frames - 1));
      await engine.renderAt(t, { waitTilesMs: k === 0 ? 5000 : 250 });
      await engine.captureFrame((gl) => composeFrame(ctx, gl, opts.spec, t, credits));
      await source.add(k / opts.fps, 1 / opts.fps);
      onProgress((k + 1) / frames, k + 1, frames);
    }
    await output.finalize();
  } catch (e) {
    if (started) await output.cancel().catch(() => undefined);
    throw e;
  } finally {
    restoreRes();
    engine.setTime(startTime);
    engine.setPlaying(wasPlaying);
  }
  const buffer = target.buffer;
  if (!buffer) throw new Error("The video encoder produced no output");
  return { blob: new Blob([buffer], { type: extension === "mp4" ? "video/mp4" : "video/webm" }), extension, frames };
}

// ---------------------------------------------------------------------------
// Live recording

function liveMimeType(): { mime: string; extension: "mp4" | "webm" } | null {
  if (typeof MediaRecorder === "undefined") return null;
  const candidates: [string, "mp4" | "webm"][] = [
    ["video/mp4;codecs=avc1.640028", "mp4"],
    ["video/mp4", "mp4"],
    ["video/webm;codecs=vp9", "webm"],
    ["video/webm", "webm"],
  ];
  for (const [mime, extension] of candidates) if (MediaRecorder.isTypeSupported(mime)) return { mime, extension };
  return null;
}

export class LiveRecorder {
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private running = false;
  private extension: "mp4" | "webm" = "webm";
  startedAt = 0;
  /** Output size in pixels (set by start). */
  dims: [number, number] = [0, 0];

  static supported(): boolean {
    return !!liveMimeType() && typeof HTMLCanvasElement !== "undefined" && "captureStream" in HTMLCanvasElement.prototype;
  }

  async start(engine: SceneEngine, spec: OverlaySpec, size: OutputSize = "window") {
    const type = liveMimeType();
    if (!type) throw new Error("This browser cannot record video");
    const src = engine.viewer.scene.canvas;
    const dims = outputDims(src, size);
    this.dims = dims;
    const canvas = document.createElement("canvas");
    canvas.width = dims[0];
    canvas.height = dims[1];
    const ctx = canvas.getContext("2d", { alpha: false })!;
    const credits = creditsText(engine);
    // First frame before the stream starts.
    await engine.captureFrame((gl) => composeFrame(ctx, gl, spec, engine.simMs(), credits));
    const stream = canvas.captureStream(30);
    this.chunks = [];
    this.extension = type.extension;
    this.recorder = new MediaRecorder(stream, { mimeType: type.mime, videoBitsPerSecond: 16_000_000 });
    this.recorder.ondataavailable = (e) => {
      if (e.data.size) this.chunks.push(e.data);
    };
    this.recorder.start(1000);
    this.running = true;
    this.startedAt = performance.now();
    void (async () => {
      while (this.running) {
        await engine.captureFrame((gl) => composeFrame(ctx, gl, spec, engine.simMs(), credits));
      }
    })();
  }

  stop(): Promise<{ blob: Blob; extension: "mp4" | "webm" }> {
    this.running = false;
    const rec = this.recorder;
    return new Promise((resolve, reject) => {
      if (!rec) return reject(new Error("Not recording"));
      rec.onstop = () => resolve({ blob: new Blob(this.chunks, { type: rec.mimeType }), extension: this.extension });
      rec.stop();
      rec.stream.getTracks().forEach((t) => t.stop());
      this.recorder = null;
    });
  }

  get recording() {
    return this.running;
  }
}
