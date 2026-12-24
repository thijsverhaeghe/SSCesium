import React from "react";
import { SCENARIOS, ScenarioId } from "@/lib/scenarios/types";
import { santaSeason } from "@/lib/santaSeason";

const ICONS: Record<ScenarioId, React.ReactNode> = {
  // Globe
  catalogue: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.6 2.4 3.8 5.2 3.8 8.5s-1.2 6.1-3.8 8.5c-2.6-2.4-3.8-5.2-3.8-8.5S9.4 5.9 12 3.5z" />
    </svg>
  ),
  // Telescope
  sensor: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m10.07 12.49-6.18 1.32a.93.93 0 0 1-1.11-.7l-.54-2.15a1.07 1.07 0 0 1 .69-1.27l13.5-4.44" />
      <path d="M16.49 5.94a2 2 0 0 1 1.45-2.43l1.09-.27a1 1 0 0 1 1.21.73l1.52 6.06a1 1 0 0 1-.73 1.21l-1.09.27a2 2 0 0 1-2.42-1.45z" />
      <path d="m16 21-3.1-6.21M8 21l3.1-6.21" />
      <circle cx="12" cy="13" r="2" />
    </svg>
  ),
  // Map pin over a border
  country: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 21V4.5M4 5c3-2 6 2 9 0s5-1 7 0v9c-2-1-4-2-7 0s-6-2-9 0" />
    </svg>
  ),
  // Falling object with a trail
  reentry: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="16.5" cy="16.5" r="3.5" />
      <path d="M3 3l9.5 9.5M6.5 3l7.5 7.5M3 6.5l7.5 7.5" />
    </svg>
  ),
  // Two paths crossing near a point
  conjunction: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 17c5-1 9-4 12-9M6 4c2 5 6 9 15 11" />
      <circle cx="12.6" cy="11.4" r="2.2" />
    </svg>
  ),
  // An object bursting into pieces
  fragmentation: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="2.6" />
      <path d="M12 3.5v3M12 17.5v3M3.5 12h3M17.5 12h3M6 6l2.1 2.1M15.9 15.9 18 18M18 6l-2.1 2.1M8.1 15.9 6 18" />
    </svg>
  ),
  // An eye: who can see us
  satran: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M2.5 12s3.6-6.2 9.5-6.2 9.5 6.2 9.5 6.2-3.6 6.2-9.5 6.2S2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="2.8" />
    </svg>
  ),
  // Santa's hat
  santa: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4.5 17.5c.8-6.2 4.2-10.8 8.8-11.4 3.2-.4 5.6 1.8 6.4 5.4l.5 2" />
      <circle cx="20.4" cy="16" r="1.9" />
      <rect x="3" y="17.5" width="14.5" height="3.2" rx="1.6" />
    </svg>
  ),
  // Ring around the Earth with a satellite
  geo: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="3.2" />
      <ellipse cx="12" cy="12" rx="9.5" ry="4" />
      <circle cx="20.3" cy="10" r="1.3" />
    </svg>
  ),
};

/** Scenario switcher at the top of the screen. */
export function ScenarioBar({
  value,
  onChange,
  badges,
}: {
  value: ScenarioId;
  onChange: (id: ScenarioId) => void;
  badges?: Partial<Record<ScenarioId, string>>;
}) {
  return (
    <div className="scenario-bar">
      <nav className="scenario-bar__pill glass" role="tablist" aria-label="Scenario">
        {SCENARIOS.filter((s) => s.id !== "santa" || value === "santa" || santaSeason(Date.now())).map((s) => (
          <button
            key={s.id}
            type="button"
            role="tab"
            aria-selected={value === s.id}
            className={value === s.id ? "is-active" : ""}
            onClick={() => onChange(s.id)}
            title={`${s.label}: ${s.description}`}
          >
            {ICONS[s.id]}
            <span className="scenario-bar__label">{s.short}</span>
            {badges?.[s.id] && <span className="scenario-bar__badge">{badges[s.id]}</span>}
          </button>
        ))}
      </nav>
    </div>
  );
}
