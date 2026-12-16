import React from "react";
import {
  COUNTRY_PALETTE,
  ColorMode,
  DETECTED_NOW,
  OBSERVED,
  OTHER_COUNTRY,
  REGIME_COLORS,
  SIGMA_DARK_KM,
  SIGMA_LIGHT_KM,
  TYPE_COLORS,
  UNOBSERVED,
  rgbaToCss,
  sigmaColor,
} from "@/lib/colors";
import { fmtSigma } from "@/lib/format";
import type { LegendEntry } from "@/lib/recorder";
import type { ScenarioId } from "@/lib/scenarios/types";

export function SigmaRamp() {
  const stops = Array.from({ length: 9 }, (_, k) => {
    const lg = Math.log10(SIGMA_LIGHT_KM) + (k / 8) * (Math.log10(SIGMA_DARK_KM) - Math.log10(SIGMA_LIGHT_KM));
    return rgbaToCss(sigmaColor(Math.pow(10, lg)));
  });
  return (
    <div className="sigma-ramp">
      <div className="sigma-ramp__bar" style={{ background: `linear-gradient(90deg, ${stops.join(", ")})` }} />
      <div className="sigma-ramp__labels">
        <span>≥ {fmtSigma(SIGMA_LIGHT_KM)}</span>
        <span>1σ position uncertainty</span>
        <span>≤ {fmtSigma(SIGMA_DARK_KM)}</span>
      </div>
    </div>
  );
}

const Item = ({ color, label }: { color: string; label: string }) => (
  <span className="legend__item">
    <span className="ui-dot" style={{ background: color }} />
    {label}
  </span>
);

/** Colour key of the catalogue colouring (also used for the movie caption). */
export function legendEntries(mode: ColorMode, topCountries: string[]): LegendEntry[] {
  if (mode === "type") {
    return [
      { color: TYPE_COLORS.PAYLOAD, label: "Payload" },
      { color: TYPE_COLORS["ROCKET BODY"], label: "Rocket body" },
      { color: TYPE_COLORS.DEBRIS, label: "Debris" },
      { color: TYPE_COLORS.UNKNOWN, label: "Unknown" },
    ];
  }
  if (mode === "regime") return Object.entries(REGIME_COLORS).map(([k, c]) => ({ color: c, label: k }));
  if (mode === "country") {
    return [
      ...topCountries.map((c, k) => ({ color: COUNTRY_PALETTE[k], label: c || "Unknown" })),
      { color: OTHER_COUNTRY, label: "Other" },
    ];
  }
  return [];
}

export function Legend({
  scenario,
  mode,
  topCountries,
  sensorActive,
  observedOnly = false,
  odEnabled,
  extra,
  wide,
  className = "",
}: {
  scenario: ScenarioId;
  mode: ColorMode;
  topCountries: string[];
  sensorActive: boolean;
  /** Sensor scenario: objects not yet observed are hidden. */
  observedOnly?: boolean;
  odEnabled: boolean;
  /** Scenario entries shown instead of the catalogue colouring. */
  extra?: LegendEntry[] | null;
  wide?: React.ReactNode;
  className?: string;
}) {
  let content: React.ReactNode = null;
  if (scenario === "sensor" && sensorActive) {
    content = (
      <>
        {!observedOnly && <Item color={rgbaToCss(UNOBSERVED)} label="Not yet observed" />}
        <Item color={rgbaToCss(DETECTED_NOW)} label="Detectable now" />
        {odEnabled ? <SigmaRamp /> : <Item color={rgbaToCss(OBSERVED)} label="Observed" />}
      </>
    );
  } else if (extra && extra.length) {
    content = extra.map((e) => <Item key={e.label} color={e.color} label={e.label} />);
  } else {
    const entries = legendEntries(mode, topCountries);
    if (entries.length) content = entries.map((e, k) => <Item key={`${e.label}-${k}`} color={e.color} label={e.label} />);
  }
  if (!content && !wide) return null;
  const isWide = !!wide || (scenario === "sensor" && sensorActive && odEnabled);
  return (
    <div className={`legend glass${isWide ? " legend--wide" : ""} ${className}`}>
      {content}
      {wide}
    </div>
  );
}
