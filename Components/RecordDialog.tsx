import React from "react";
import type { SceneEngine } from "@/lib/engine";
import { fmtDuration } from "@/lib/format";
import {
  LiveRecorder,
  OUTPUT_SIZES,
  OutputSize,
  OverlaySpec,
  downloadBlob,
  fileStamp,
  renderTimelapse,
} from "@/lib/recorder";
import { Button, Field, Note, Segmented, Slider, Toggle } from "./ui/controls";

// Movie maker: a time-lapse rendered frame by frame between two times (smooth
// at any speed), or a live recording of the screen as it plays.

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
    <div className="modal" role="dialog" aria-modal="true" aria-label="Make a movie" onPointerDown={(e) => e.target === e.currentTarget && !rendering && p.onClose()}>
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
