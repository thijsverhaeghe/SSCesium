// Detectability by a monostatic radar (indicative, like the optical model).
//
// The radar is described by its sensitivity: the smallest radar cross-section
// (RCS) it detects, at the detection threshold, at a reference range. By the
// radar equation the received power falls with range^4, so at range R it detects
//
//   RCS_min(R) = RCS_ref * (R / R_ref)^4
//
// No illumination or darkness condition: a radar observes day and night.
//
// The catalogue gives only Space-Track's RCS size class per object; each class is
// assigned the geometric middle of its span (SMALL < 0.1 m², MEDIUM 0.1-1 m²,
// LARGE > 1 m²).

import type { RcsSize } from "./catalog";

export interface RadarConfig {
  /** Design, as a line for the sensor card. */
  name: string;
  band: string;
  /** Smallest RCS detected at the reference range (m²). */
  refRcsM2: number;
  refRangeKm: number;
  /** Off: geometry only (field of regard and range window). */
  useSensitivity: boolean;
}

/**
 * Proposed Belgian LEO radar: an S-band active phased array on a two-axis positioner
 * (surveillance by electronic scan, tracking of cued objects: "stare and chase"), in the
 * EUR 10 million class. Sensitivity 0.01 m² (about a 10 cm object) at 1,000 km: below the
 * ~EUR 10 M Greek tracking radar's claim (2.5 cm at 1,000 km, tracking only) and of the
 * order of the commercial S-band surveillance radars (< 10 cm in LEO). See the README.
 */
export const BEL_LEO_RADAR: RadarConfig = {
  name: "S-band phased-array LEO radar (proposed)",
  band: "S-band, ~3 GHz",
  refRcsM2: 0.01,
  refRangeKm: 1000,
  useSensitivity: true,
};

/** RCS assumed per Space-Track RCS size class (m²). */
export function rcsForSize(rcs: RcsSize): number {
  switch (rcs) {
    case "LARGE":
      return 3;
    case "MEDIUM":
      return 0.3;
    case "SMALL":
      return 0.03;
    default:
      return 0.1; // not given: between SMALL and MEDIUM
  }
}

/** Smallest RCS (m²) the radar detects at a range (km). */
export const minDetectableRcs = (cfg: RadarConfig, rangeKm: number) => cfg.refRcsM2 * (rangeKm / cfg.refRangeKm) ** 4;

/** Longest range (km) at which an object of this RCS is detected (before the range window). */
export const detectionRangeKm = (cfg: RadarConfig, rcsM2: number) => cfg.refRangeKm * (rcsM2 / cfg.refRcsM2) ** 0.25;

/** Detection margin (dB) of an object of this RCS at this range: above 0 it is detected. */
export const snrMarginDb = (cfg: RadarConfig, rcsM2: number, rangeKm: number) => 10 * Math.log10(rcsM2 / minDetectableRcs(cfg, rangeKm));

/** Diameter (cm) of a conducting sphere with this RCS in the optical region (pi d² / 4): a rough size. */
export const sphereDiameterCm = (rcsM2: number) => Math.sqrt((4 * rcsM2) / Math.PI) * 100;
