import React from "react";
import { fmtMultiplier, fmtUtc } from "@/lib/format";

const SPEEDS = [1, 10, 60, 300, 1000, 3600];

function toLocalInput(ms: number) {
  return new Date(ms).toISOString().slice(0, 16);
}

export function TimeBar({
  simMs,
  playing,
  multiplier,
  catalogEpochMs,
  onPlaying,
  onMultiplier,
  onTime,
}: {
  simMs: number;
  playing: boolean;
  multiplier: number;
  catalogEpochMs: number;
  onPlaying: (v: boolean) => void;
  onMultiplier: (v: number) => void;
  onTime: (ms: number) => void;
}) {
  const [editing, setEditing] = React.useState(false);
  return (
    <div className="timebar glass" role="toolbar" aria-label="Simulation time">
      <button
        type="button"
        className="timebar__play"
        onClick={() => onPlaying(!playing)}
        aria-label={playing ? "Pause" : "Play"}
        title={playing ? "Pause (space)" : "Play (space)"}
      >
        {playing ? (
          <svg viewBox="0 0 16 16" width="14" height="14">
            <rect x="3" y="2" width="3.5" height="12" rx="1" fill="currentColor" />
            <rect x="9.5" y="2" width="3.5" height="12" rx="1" fill="currentColor" />
          </svg>
        ) : (
          <svg viewBox="0 0 16 16" width="14" height="14">
            <path d="M4 2.5v11l9-5.5z" fill="currentColor" />
          </svg>
        )}
      </button>

      {editing ? (
        <input
          className="timebar__input"
          type="datetime-local"
          autoFocus
          defaultValue={toLocalInput(simMs)}
          onBlur={() => setEditing(false)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setEditing(false);
            if (e.key === "Enter") {
              const ms = Date.parse(`${(e.target as HTMLInputElement).value}:00Z`);
              if (Number.isFinite(ms)) onTime(ms);
              setEditing(false);
            }
          }}
        />
      ) : (
        <button type="button" className="timebar__clock" onClick={() => setEditing(true)} title="Set date and time (UTC)">
          {fmtUtc(simMs)}
        </button>
      )}

      <div className="timebar__speeds">
        {SPEEDS.map((s) => (
          <button
            key={s}
            type="button"
            className={s === multiplier ? "is-active" : ""}
            onClick={() => {
              onMultiplier(s);
              if (!playing) onPlaying(true);
            }}
          >
            {fmtMultiplier(s)}
          </button>
        ))}
      </div>

      <div className="timebar__jumps">
        <button type="button" onClick={() => onTime(Date.now())} title="Jump to the current time">
          Now
        </button>
        <button type="button" onClick={() => onTime(catalogEpochMs)} title="Jump to the catalogue's median TLE epoch">
          Epoch
        </button>
      </div>
    </div>
  );
}
