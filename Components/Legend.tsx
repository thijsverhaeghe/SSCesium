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

export function Legend({
  mode,
  topCountries,
  sensorActive,
  odEnabled,
}: {
  mode: ColorMode;
  topCountries: string[];
  sensorActive: boolean;
  odEnabled: boolean;
}) {
  let content: React.ReactNode = null;
  if (sensorActive) {
    content = (
      <>
        <Item color={rgbaToCss(UNOBSERVED)} label="Not yet observed" />
        <Item color={rgbaToCss(DETECTED_NOW)} label="Detectable now" />
        {odEnabled ? <SigmaRamp /> : <Item color={rgbaToCss(OBSERVED)} label="Observed" />}
      </>
    );
  } else if (mode === "type") {
    content = (
      <>
        <Item color={TYPE_COLORS.PAYLOAD} label="Payload" />
        <Item color={TYPE_COLORS["ROCKET BODY"]} label="Rocket body" />
        <Item color={TYPE_COLORS.DEBRIS} label="Debris" />
        <Item color={TYPE_COLORS.UNKNOWN} label="Unknown" />
      </>
    );
  } else if (mode === "regime") {
    content = (
      <>
        {Object.entries(REGIME_COLORS).map(([k, c]) => (
          <Item key={k} color={c} label={k} />
        ))}
      </>
    );
  } else if (mode === "country") {
    content = (
      <>
        {topCountries.map((c, k) => (
          <Item key={c || k} color={COUNTRY_PALETTE[k]} label={c || "Unknown"} />
        ))}
        <Item color={OTHER_COUNTRY} label="Other" />
      </>
    );
  }
  if (!content) return null;
  return <div className={`legend glass${sensorActive && odEnabled ? " legend--wide" : ""}`}>{content}</div>;
}
