// Brightness of space objects and detectability by an optical telescope.
//
// Object brightness follows the diffuse (Lambertian) sphere model of ASTRA-Net
// (`arc_gen._compute_target_magnitude`, "Predicting the brightness of space
// debris", Verhaeghe):
//
//   m = m_sun - 2.5 log10( 4 * albedo * A * F(phi) ) + 5 log10( range_m )
//   F(phi) = 2 / (3 pi^2) * [ (pi - phi) cos(phi) + sin(phi) ]
//
// with the same RCS-size -> area and object-type -> albedo assumptions.
//
// The telescope model is a deliberately simple CCD-equation estimate: the
// limiting magnitude is the brightness that reaches a given SNR, with the
// object's light spread along its streak (sidereal tracking assumed).

import type { ObjectType, RcsSize } from "./catalog";
import { RAD } from "./astro";

export const M_SUN = -26.73;

export function areaForRcs(rcs: RcsSize): number {
  switch (rcs) {
    case "LARGE":
      return 10.0;
    case "MEDIUM":
      return 5.0;
    case "SMALL":
      return 0.5;
    default:
      return 1.0;
  }
}

export function albedoForType(type: ObjectType): number {
  if (type === "PAYLOAD" || type === "ROCKET BODY") return 0.2;
  if (type === "DEBRIS") return 0.13;
  return 0.175;
}

/** Lambertian sphere phase function, phi in radians (0 = full illumination). */
export function phaseFunction(phi: number): number {
  return (2 / (3 * Math.PI * Math.PI)) * ((Math.PI - phi) * Math.cos(phi) + Math.sin(phi));
}

/** Apparent magnitude; `brightnessTerm` = 4 * albedo * area (m^2) precomputed per object. */
export function diffuseSphereMagnitude(brightnessTerm: number, phi: number, rangeKm: number): number {
  const f = phaseFunction(phi);
  if (!(f > 0)) return 99;
  return M_SUN - 2.5 * Math.log10(brightnessTerm * f) + 5 * Math.log10(rangeKm * 1000);
}

// ---------------------------------------------------------------------------
// Telescope

export interface TelescopeConfig {
  name: string;
  apertureM: number; // clear aperture
  obstruction: number; // central obstruction, fraction of the diameter
  focalLengthM: number;
  opticsThroughput: number; // mirrors + corrector
  camera: string;
  pixelUm: number;
  pixelsX: number;
  pixelsY: number;
  qe: number;
  readNoiseE: number;
  exposureS: number;
  seeingArcsec: number; // FWHM
  skyMagArcsec2: number; // V mag / arcsec^2
  atmosphereTransmission: number;
  snrThreshold: number;
}

/** PlaneWave Delta Rho 500 (f/3) with a 4k x 4k, 9 um back-illuminated sCMOS (GSENSE4040 class). */
export const DELTA_RHO_500: TelescopeConfig = {
  name: "PlaneWave Delta Rho 500",
  apertureM: 0.508,
  obstruction: 0.59,
  focalLengthM: 1.537,
  opticsThroughput: 0.96 * 0.96 * 0.97,
  camera: "4k x 4k sCMOS, 9 um (GSENSE4040 class)",
  pixelUm: 9,
  pixelsX: 4096,
  pixelsY: 4096,
  qe: 0.72,
  readNoiseE: 4,
  exposureS: 2,
  seeingArcsec: 2.0,
  skyMagArcsec2: 21.0,
  atmosphereTransmission: 0.85,
  snrThreshold: 5,
};

/** Photons s^-1 m^-2 from a V = 0 source (V band, 88 nm wide). */
const V0_PHOTON_FLUX = 8.85e9;

export interface TelescopeModel {
  config: TelescopeConfig;
  effectiveAreaM2: number;
  pixelScaleArcsec: number;
  fovXDeg: number;
  fovYDeg: number;
  fovDiagDeg: number;
  /** Radius (deg) of the circle with the same solid angle as the detector. */
  fovEquivalentRadiusDeg: number;
  /** Electrons per second from a magnitude-0 object. */
  zeroPointRate: number;
  limitingMagnitudeStatic: number;
  /** Limiting magnitude for an object moving at `rateArcsecPerS` across the sky. */
  limitingMagnitude(rateArcsecPerS: number): number;
}

export function buildTelescopeModel(c: TelescopeConfig): TelescopeModel {
  const effectiveAreaM2 = (Math.PI / 4) * c.apertureM * c.apertureM * (1 - c.obstruction * c.obstruction);
  const pixelScaleArcsec = ((c.pixelUm * 1e-6) / c.focalLengthM) * RAD * 3600;
  const fovXDeg = (pixelScaleArcsec * c.pixelsX) / 3600;
  const fovYDeg = (pixelScaleArcsec * c.pixelsY) / 3600;
  const zeroPointRate = V0_PHOTON_FLUX * effectiveAreaM2 * c.opticsThroughput * c.qe * c.atmosphereTransmission;

  // Photometric aperture of radius 0.75 FWHM holds ~79% of a Gaussian PSF.
  const rAp = 0.75 * c.seeingArcsec;
  const psfFraction = 1 - Math.exp(-0.5 * Math.pow(rAp / (c.seeingArcsec / 2.3548), 2));
  const skyRate = zeroPointRate * Math.pow(10, -0.4 * c.skyMagArcsec2); // e-/s/arcsec^2
  const pixelArea = pixelScaleArcsec * pixelScaleArcsec;
  const t = c.exposureS;
  const k2 = c.snrThreshold * c.snrThreshold;
  const detectorSideArcsec = Math.min(fovXDeg, fovYDeg) * 3600;

  const limitingMagnitude = (rate: number) => {
    // Streak of length L spreads the signal over a capsule-shaped aperture.
    const L = Math.max(0, rate) * t;
    const area = Math.PI * rAp * rAp + 2 * rAp * L;
    const background = skyRate * t * area + (area / pixelArea) * c.readNoiseE * c.readNoiseE;
    // Solve f S / sqrt(f S + B) = k for the total collected signal S.
    const f = psfFraction;
    const S = (k2 * f + Math.sqrt(k2 * k2 * f * f + 4 * f * f * k2 * background)) / (2 * f * f);
    // An object crossing the detector faster than one exposure deposits less light.
    const dwell = L > detectorSideArcsec ? detectorSideArcsec / L : 1;
    return -2.5 * Math.log10(S / (zeroPointRate * t * dwell));
  };

  const fovEquivalentRadiusDeg = Math.sqrt((fovXDeg * fovYDeg) / Math.PI);
  return {
    config: c,
    effectiveAreaM2,
    pixelScaleArcsec,
    fovXDeg,
    fovYDeg,
    fovDiagDeg: Math.hypot(fovXDeg, fovYDeg),
    fovEquivalentRadiusDeg,
    zeroPointRate,
    limitingMagnitudeStatic: limitingMagnitude(0),
    limitingMagnitude,
  };
}
