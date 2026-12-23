// Sensor reach: which objects the sensor could detect in a window from now, found by
// running a separate copy of the sensor model over the window (the live simulation and
// its results are not touched). Drawn by the engine's batched orbit layer.
//
// Criteria:
//   "for"      field of regard: the object passes through the part of the sky the sensor
//              can look at (elevation, range), at any time of day, however faint.
//   "model"    the full detection model of the Sensor tab: for a telescope site darkness,
//              object sunlit, brightness against its limit; for a radar its sensitivity
//              (radar cross-section against range), day and night.
//   "observed" what the running simulation has detected so far (no scan).

import { DEG, sunElevationAt } from "./astro";
import type { SpaceObject } from "./catalog";
import type { SceneEngine } from "./engine";
import { SensorConfig, SensorSimulation } from "./sensor";

export type ReachCriterion = "for" | "model" | "observed";

export interface ReachScan {
  criterion: Exclude<ReachCriterion, "observed">;
  startMs: number;
  hours: number;
  /** Per object: 1 once detected in the window. Filled in place while the scan runs. */
  flags: Uint8Array;
  /** Epochs in the window, and those with the site dark enough (all, for the field of regard). */
  epochs: number;
  darkEpochs: number;
  stepS: number;
}

/** Sensor settings for a criterion: the field of regard drops every light condition. */
export function reachConfig(config: SensorConfig, criterion: Exclude<ReachCriterion, "observed">): SensorConfig {
  return criterion === "for"
    ? { ...config, maxSunElevationDeg: 90, requireSunlit: false, usePhotometry: false, radar: { ...config.radar, useSensitivity: false } }
    : config;
}

/**
 * Time between scan epochs (s). A minute is shorter than any pass through a field of
 * regard tens of degrees wide; a telescope staring at a field of a degree or so is
 * crossed within seconds, so that mode is scanned at the sensor's own cadence.
 */
export function reachStepS(config: SensorConfig): number {
  return config.kind === "optical" && config.mode === "staring" ? Math.max(1, config.cadenceS) : 60;
}

/**
 * Starts the scan of [startMs, startMs + hours]. Only the epochs with the site dark enough
 * are propagated (the others cannot detect anything). Cancels any other engine scan.
 */
export function startReachScan(
  engine: SceneEngine,
  objects: SpaceObject[],
  config: SensorConfig,
  criterion: Exclude<ReachCriterion, "observed">,
  startMs: number,
  hours: number,
  onProgress?: (fraction: number) => void
): { scan: ReachScan; promise: Promise<void>; cancel: () => void } {
  const cfg = reachConfig(config, criterion);
  const sim = new SensorSimulation(objects, cfg);
  const stepS = reachStepS(config);
  const total = Math.max(1, Math.round((hours * 3600) / stepS));
  const times: number[] = [];
  for (let k = 0; k < total; k++) {
    const t = startMs + k * stepS * 1000;
    if (cfg.kind === "radar" || cfg.maxSunElevationDeg >= 90 || sunElevationAt(sim.ground, t) / DEG <= cfg.maxSunElevationDeg) times.push(t);
  }
  const scan: ReachScan = { criterion, startMs, hours, flags: sim.observed, epochs: total, darkEpochs: times.length, stepS };
  // On the worker pool: the GPU is busy drawing the orbits of the whole catalogue.
  const job = engine.runScan(times, (t, pv) => void sim.evaluate(t, pv), onProgress, true);
  return { scan, promise: job.promise, cancel: job.cancel };
}

/** What "within reach" means for a criterion, as a sentence. */
export function describeReach(config: SensorConfig, criterion: ReachCriterion): string {
  const fmt = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 0 });
  const radar = config.kind === "radar";
  const sky =
    !radar && config.mode === "staring"
      ? "the telescope's field at the zenith"
      : config.maxElevationDeg < 90
        ? `elevation ${config.minElevationDeg}–${config.maxElevationDeg}°`
        : `elevation ≥ ${config.minElevationDeg}°`;
  const geometry = `${sky}, range ${fmt(config.site.minRangeKm)}–${fmt(config.site.maxRangeKm)} km`;
  if (criterion === "for") {
    return radar
      ? `Passes through the radar's coverage (${geometry}), whatever its size.`
      : `Passes through the field of regard (${geometry}) at any time of day, however faint.`;
  }
  if (criterion === "model") {
    return radar
      ? config.radar.useSensitivity
        ? `Detected by the full model of this tab: ${geometry}, day and night, radar cross-section above ${config.radar.refRcsM2} m² × (range / ${fmt(config.radar.refRangeKm)} km)⁴.`
        : `Detected by the model of this tab: ${geometry}, day and night (sensitivity off).`
      : `Detected by the full model of this tab: ${geometry}, site darkness, object sunlit, brightness.`;
  }
  return "Detected by the running simulation so far.";
}

/** Sensor-reach screen choices (remembered in the browser; whether the screen is open is not). */
export interface ReachView {
  criterion: ReachCriterion;
  hours: number; // scan window: 24 or 168
  onlyReachable: boolean;
  opacity: number;
}

/** Thousands of orbits overlap: a low line opacity keeps their density readable (raise it for a few). */
export const DEFAULT_REACH_VIEW: ReachView = { criterion: "model", hours: 24, onlyReachable: true, opacity: 0.08 };
