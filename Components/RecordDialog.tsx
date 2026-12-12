import React from "react";
import type { SceneEngine } from "@/lib/engine";
import { fmtDuration } from "@/lib/format";
import {
  LiveRecorder,
  OUTPUT_SIZES,
  OutputSize,
  OverlaySpec,
  composeFrame,
  creditsText,
  downloadBlob,
  fileStamp,
  outputDims,
  renderTimelapse,
} from "@/lib/recorder";
import { CaptureGuide } from "./CaptureGuide";
import { Button, Field, Note, Segmented, Slider, Toggle } from "./ui/controls";

// Movie maker: a time-lapse rendered frame by frame between two times (smooth
// at any speed), or a live recording of the screen as it plays. While it is
// open the panels are hidden (see App), the recorded area is marked on the view,
// the camera stays usable to frame the shot, and a live preview shows the
// output frame with its caption.

const PREVIEW_MAX_W = 480;
const PREVIEW_MAX_H = 300;

/** The output frame, composed from the current view a few times per second. */
function Preview({ engine, spec, dims, paused }: { engine: SceneEngine; spec: OverlaySpec; dims: [number, number]; paused: boolean }) {
  const ref = React.useRef<HTMLCanvasElement | null>(null);
  const specRef = React.useRef(spec);
  specRef.current = spec;
  let pw = PREVIEW_MAX_W;
  let ph = Math.round((pw * dims[1]) / dims[0]);
  if (ph > PREVIEW_MAX_H) {
    ph = PREVIEW_MAX_H;
    pw = Math.round((ph * dims[0]) / dims[1]);
  }
  const dpr = typeof window === "undefined" ? 1 : Math.min(2, window.devicePixelRatio || 1);
  const [dw, dh] = dims;
  React.useEffect(() => {
    const cv = ref.current;
    if (!cv || paused) return;
    const ctx = cv.getContext("2d", { alpha: false });
    if (!ctx) return;
    const credits = creditsText(engine);
    let stopped = false;
    let pending = false;
    const tick = () => {
      if (stopped || pending || document.hidden) return;
      pending = true;
      void engine
        .captureFrame((gl) => {
          if (!stopped) composeFrame(ctx, gl, specRef.current, engine.simMs(), credits, [dw, dh]);
        })
        .finally(() => {
          pending = false;
        });
    };
    tick();
    const id = window.setInterval(tick, 250);
    return () => {
      stopped = true;
      window.clearInterval(id);
    };
  }, [engine, paused, dw, dh]);
  return (
    <figure className="record-preview">
      <canvas ref={ref} width={Math.round(pw * dpr)} height={Math.round(ph * dpr)} style={{ width: pw, height: ph }} />
      <figcaption className="small ui-muted">
        Preview of the output ({dw} × {dh}), from the current view. The marked area on the globe is what is recorded; move the camera to frame it.
      </figcaption>
    </figure>
  );
}

type Mode = "timelapse" | "live";

const toInput = (ms: number) => new Date(ms).toISOString().slice(0, 19);
const fromInput = (v: string) => Date.parse(`${v.length === 16 ? `${v}:00` : v}Z`);

export interface RecordDialogProps {
  engine: SceneEngine;
  scenario: string;
  defaultRange: [number, number];
  baseSpec: OverlaySpec;
  onClose: () => void;
  onBusy: (text: string | null) => void;
  onLiveStarted: (rec: LiveRecorder) => void;
}

export function RecordDialog(p: RecordDialogProps) {
  const [mode, setMode] = React.useState<Mode>("timelapse");
  const [from, setFrom] = React.useState(toInput(p.defaultRange[0]));
  const [to, setTo] = React.useState(toInput(p.defaultRange[1]));
  const [durationS, setDurationS] = React.useState(12);
  const [fps, setFps] = React.useState(30);
  const [size, setSize] = React.useState<OutputSize>("1080p");
  const [overlay, setOverlay] = React.useState(p.baseSpec.enabled);
  const [title, setTitle] = React.useState(p.baseSpec.title);
  const [subtitle, setSubtitle] = React.useState(p.baseSpec.subtitle);
  const [progress, setProgress] = React.useState<{ f: number; frame: number; frames: number } | null>(null);
  const [result, setResult] = React.useState<{ ok: boolean; text: string } | null>(null);
  const abort = React.useRef<AbortController | null>(null);

  const startMs = fromInput(from);
  const endMs = fromInput(to);
  const valid = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs !== startMs;
  const spanMs = valid ? Math.abs(endMs - startMs) : 0;
  const speedup = valid ? spanMs / (durationS * 1000) : 0;
  const reverse = valid && endMs < startMs;
  const spec: OverlaySpec = { ...p.baseSpec, enabled: overlay, title, subtitle };
  const rendering = progress !== null;
  // Output size; "As shown" follows the window.
  const [resizeTick, setResizeTick] = React.useState(0);
  React.useEffect(() => {
    const onResize = () => setResizeTick((t) => t + 1);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const canvas = p.engine.viewer.scene.canvas;
  const dims = React.useMemo<[number, number]>(
    () => outputDims(canvas, size),
    [canvas, size, resizeTick] // eslint-disable-line react-hooks/exhaustive-deps
  );

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !rendering) p.onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rendering, p]);

  const render = async () => {
    if (!valid) return;
    const ac = new AbortController();
    abort.current = ac;
    setResult(null);
    setProgress({ f: 0, frame: 0, frames: Math.round(durationS * fps) });
    p.onBusy("Rendering movie…");
    try {
      const out = await renderTimelapse(
        p.engine,
        { startMs, endMs, durationS, fps, size, spec },
        (f, frame, frames) => setProgress({ f, frame, frames }),
        ac.signal
      );
      const name = `ssc-${p.scenario}-${fileStamp(startMs)}.${out.extension}`;
      downloadBlob(out.blob, name);
      setResult({ ok: true, text: `Saved ${name} (${(out.blob.size / 1e6).toFixed(1)} MB, ${out.frames} frames).` });
    } catch (e) {
      const cancelled = e instanceof DOMException && e.name === "AbortError";
      setResult({ ok: false, text: cancelled ? "Cancelled." : e instanceof Error ? e.message : String(e) });
    } finally {
      abort.current = null;
      setProgress(null);
      p.onBusy(null);
    }
  };

  const startLive = async () => {
    try {
      const rec = new LiveRecorder();
      await rec.start(p.engine, spec, size);
      p.onLiveStarted(rec);
      p.onClose();
    } catch (e) {
      setResult({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };

  const liveSupported = LiveRecorder.supported();

  return (
    <div className="modal modal--framing" role="dialog" aria-label="Make a movie">
      <CaptureGuide dims={dims} dim label={size === "window" ? `Recorded area: the whole view · ${dims[0]} × ${dims[1]}` : `Recorded area · ${dims[0]} × ${dims[1]}`} />
      <div className="modal__card glass">
        <header className="modal__head">
          <h2>Make a movie</h2>
          <button type="button" className="ui-close" onClick={p.onClose} disabled={rendering} aria-label="Close">
            ×
          </button>
        </header>

        <Segmented<Mode>
          value={mode}
          onChange={setMode}
          options={[
            { value: "timelapse", label: "Time-lapse", title: "Rendered frame by frame between two times: smooth at any speed" },
            { value: "live", label: "Live recording", title: "Records the screen while you play and move the camera" },
          ]}
        />

        {mode === "timelapse" ? (
          <>
            <div className="modal__grid">
              <Field label="From (UTC)">
                <input className="ui-input" type="datetime-local" step={1} value={from} onChange={(e) => setFrom(e.target.value)} disabled={rendering} />
              </Field>
              <Field label="To (UTC)">
                <input className="ui-input" type="datetime-local" step={1} value={to} onChange={(e) => setTo(e.target.value)} disabled={rendering} />
              </Field>
            </div>
            <p className="ui-muted small">
              Defaults to the In/Out marks of the time bar (or its visible range). Set To before From to play the scenario backwards.
            </p>
            <Slider label="Movie length" value={durationS} min={3} max={120} log format={(v) => `${v} s`} onChange={setDurationS} disabled={rendering} />
            <div className="modal__grid">
              <Field label="Frame rate">
                <Segmented<number> size="sm" value={fps} onChange={setFps} options={[24, 30, 60].map((v) => ({ value: v, label: `${v} fps` }))} />
              </Field>
              <Field label="Size">
                <Segmented<OutputSize> size="sm" value={size} onChange={setSize} options={OUTPUT_SIZES.map((s) => ({ value: s.value, label: s.label }))} />
              </Field>
            </div>
            {valid ? (
              <p className="ui-muted small">
                {fmtDuration(spanMs)} of simulated time{reverse ? ", backwards" : ""}: 1 s of movie = {fmtDuration(speedup * 1000)} ({Math.round(speedup).toLocaleString("en-US")}×),{" "}
                {Math.round(durationS * fps)} frames.
              </p>
            ) : (
              <p className="ui-warn small">Choose two different times.</p>
            )}
          </>
        ) : (
          <>
            <p className="ui-muted small">
              Records exactly what is on screen while the scenario plays: move the camera, change the speed or scrub. Stop with the REC
              button in the time bar.
            </p>
            <Field label="Size">
              <Segmented<OutputSize> size="sm" value={size} onChange={setSize} options={OUTPUT_SIZES.map((s) => ({ value: s.value, label: s.label }))} />
            </Field>
            {!liveSupported && <Note tone="warn">This browser cannot record the screen. Use a time-lapse instead.</Note>}
          </>
        )}

        <Preview engine={p.engine} spec={spec} dims={dims} paused={rendering} />

        <div className="modal__section">
          <Toggle label="Caption overlay" hint="title, UTC time, legend and credits" checked={overlay} onChange={setOverlay} disabled={rendering} />
          {overlay && (
            <div className="modal__grid">
              <input className="ui-input" placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} disabled={rendering} />
              <input className="ui-input" placeholder="Subtitle" value={subtitle} onChange={(e) => setSubtitle(e.target.value)} disabled={rendering} />
            </div>
          )}
        </div>

        {progress && (
          <div className="modal__progress">
            <div className="ui-progress">
              <span style={{ width: `${(progress.f * 100).toFixed(1)}%` }} />
            </div>
            <span className="small ui-muted">
              Frame {progress.frame} / {progress.frames}
            </span>
          </div>
        )}
        {result && <p className={result.ok ? "ui-ok small" : "ui-warn small"}>{result.text}</p>}

        <footer className="modal__foot">
          {rendering ? (
            <Button variant="danger" onClick={() => abort.current?.abort()}>
              Cancel
            </Button>
          ) : mode === "timelapse" ? (
            <Button variant="primary" onClick={render} disabled={!valid}>
              Render and download
            </Button>
          ) : (
            <Button variant="primary" onClick={startLive} disabled={!liveSupported}>
              Start recording
            </Button>
          )}
        </footer>
      </div>
    </div>
  );
}
