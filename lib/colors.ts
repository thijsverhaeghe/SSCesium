// Colour palettes for the catalogue dots. Colours are packed as 0xRRGGBBAA so
// the renderer can cheaply detect "no change" before touching a point.

import type { ObjectType, Regime, SpaceObject } from "./catalog";

export type ColorMode = "uniform" | "type" | "regime" | "country";

export type Rgba = [number, number, number, number];

export const hexToRgba = (hex: string, alpha = 1): Rgba => {
  const v = parseInt(hex.replace("#", ""), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255, alpha];
};

export const pack = (c: Rgba): number =>
  ((Math.round(c[0] * 255) << 24) |
    (Math.round(c[1] * 255) << 16) |
    (Math.round(c[2] * 255) << 8) |
    Math.round(c[3] * 255)) >>>
  0;

export const unpack = (p: number, out: { red: number; green: number; blue: number; alpha: number }) => {
  out.red = ((p >>> 24) & 255) / 255;
  out.green = ((p >>> 16) & 255) / 255;
  out.blue = ((p >>> 8) & 255) / 255;
  out.alpha = (p & 255) / 255;
  return out;
};

export const UNIFORM = "#e8eef7";

export const TYPE_COLORS: Record<ObjectType, string> = {
  PAYLOAD: "#4cc9f0",
  "ROCKET BODY": "#f8961e",
  DEBRIS: "#9aa5b1",
  UNKNOWN: "#c77dff",
};

export const REGIME_COLORS: Record<Regime, string> = {
  LEO: "#4cc9f0",
  MEO: "#ffd166",
  GEO: "#ef476f",
  HEO: "#c77dff",
};

export const COUNTRY_PALETTE = [
  "#4cc9f0",
  "#ef476f",
  "#ffd166",
  "#f8961e",
  "#c77dff",
  "#7bdff2",
  "#ff8fab",
  "#b8c0ff",
  "#e9c46a",
  "#90be6d",
];
export const OTHER_COUNTRY = "#7d8590";

export function baseColor(o: SpaceObject, mode: ColorMode, topCountries: string[]): string {
  switch (mode) {
    case "type":
      return TYPE_COLORS[o.type];
    case "regime":
      return REGIME_COLORS[o.regime];
    case "country": {
      const k = topCountries.indexOf(o.country);
      return k >= 0 ? COUNTRY_PALETTE[k] : OTHER_COUNTRY;
    }
    default:
      return UNIFORM;
  }
}

// ---------------------------------------------------------------------------
// Sensor colouring

export const UNOBSERVED = hexToRgba("#e8eef7", 0.55);
export const OBSERVED = hexToRgba("#3ddc84");
export const DETECTED_NOW = hexToRgba("#ffe066");

/** Uncertainty range mapped onto the green ramp (RSS 1-sigma, km). */
export const SIGMA_LIGHT_KM = 10;
export const SIGMA_DARK_KM = 0.01;

/**
 * Observed colour as a function of orbit knowledge: pale green when poorly
 * constrained, deep green when well constrained. Quantised to 24 steps.
 */
export function sigmaColor(sigmaKm: number): Rgba {
  const lo = Math.log10(SIGMA_DARK_KM);
  const hi = Math.log10(SIGMA_LIGHT_KM);
  let t = sigmaKm > 0 ? (Math.log10(sigmaKm) - lo) / (hi - lo) : 1; // 0 = dark (good) .. 1 = light
  t = Math.min(1, Math.max(0, t));
  t = Math.round(t * 23) / 23;
  // HSL: hue 140, saturation 75%, lightness 24% (good) .. 80% (poor)
  return hslToRgba(140, 0.75, 0.24 + 0.56 * t);
}

export function hslToRgba(h: number, s: number, l: number, a = 1): Rgba {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = h / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (hp < 1) [r, g, b] = [c, x, 0];
  else if (hp < 2) [r, g, b] = [x, c, 0];
  else if (hp < 3) [r, g, b] = [0, c, x];
  else if (hp < 4) [r, g, b] = [0, x, c];
  else if (hp < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const m = l - c / 2;
  return [r + m, g + m, b + m, a];
}

export const rgbaToCss = (c: Rgba) =>
  `rgba(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)}, ${c[3]})`;
