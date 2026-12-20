import React from "react";
import { fmtDuration, fmtUtc } from "@/lib/format";

// Where the data on screen comes from, and how old it is: a small pill at the
// bottom left of every screen; click it for the details.

export interface DataSource {
  key: string;
  /** What it is for, e.g. "Orbits". */
  label: string;
  /** Where it comes from, e.g. "Space-Track GP catalogue". */
  value: string;
  /** Short form in the pill (defaults to value). */
  short?: string;
  /** When it was downloaded or produced (ms); null for static or simulated data. */
  timeMs?: number | null;
  detail?: string;
  /** warn: old, or not the preferred source (e.g. a fallback). */
  tone?: "ok" | "warn" | "bad";
}

export function DataSources({ sources, nowMs }: { sources: DataSource[]; nowMs: number }) {
  const [open, setOpen] = React.useState(false);
  if (!sources.length) return null;
  const age = (s: DataSource) => (typeof s.timeMs === "number" && Number.isFinite(s.timeMs) ? fmtDuration(nowMs - s.timeMs) : null);
  return (
    <div className={`data-sources glass${open ? " is-open" : ""}`}>
      {open && (
        <div className="data-sources__detail" role="region" aria-label="Data sources">
          {sources.map((s) => (
            <div key={s.key} className={`data-sources__row is-${s.tone ?? "ok"}`}>
              <span className="ui-dot" />
              <div>
                <b>{s.label}</b> · {s.value}
                {age(s) && (
                  <span className="ui-muted">
                    {" "}
                    · {age(s)} old ({fmtUtc(s.timeMs!, false)})
                  </span>
                )}
                {s.detail && <p className="ui-muted small">{s.detail}</p>}
              </div>
            </div>
          ))}
        </div>
      )}
      <button
        type="button"
        className="data-sources__pill"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        title="Where the data on this screen comes from, and how old it is"
      >
        <span className="data-sources__title">Data</span>
        {sources.map((s) => (
          <span key={s.key} className={`data-sources__item is-${s.tone ?? "ok"}`}>
            <span className="ui-dot" />
            {s.short ?? s.value}
            {age(s) && <span className="data-sources__age">{age(s)}</span>}
          </span>
        ))}
      </button>
    </div>
  );
}
