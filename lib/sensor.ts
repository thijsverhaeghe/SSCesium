// Ground-based sensor simulation: decides, at discrete epochs, which catalogue
// objects the sensor could detect, and accumulates the "observed" state and an
// indicative orbit-determination covariance per object.
//
// Optical: detection = inside the field of regard (zenith-centred cone, between
// the elevation limits) AND inside the sensor's range limits AND site dark enough
// AND object sunlit AND not hidden by the Earth AND brighter than the
// (streak-dependent) limiting magnitude.
// Radar: the same geometry, day and night, AND the object's radar cross-section
// above what the radar detects at that range (lib/radar.ts).

import { ARCSEC, DEG, GroundSite, R_EARTH, SiteState, makeGroundSite, siteState } from "./astro";
import type { SpaceObject } from "./catalog";
import { DEFAULT_OD, OdConfig, angleUpdate, initCovariance, positionSigmaAfter, propagateCovariance, rangeUpdate } from "./od";
import { BEL_LEO_RADAR, RadarConfig, minDetectableRcs, rcsForSize } from "./radar";
import {
  DELTA_RHO_500,
  TelescopeConfig,
  TelescopeModel,
  albedoForType,
  areaForRcs,
  buildTelescopeModel,
  diffuseSphereMagnitude,
} from "./photometry";

export interface SiteConfig {
  stationNumber: string;
  operator: string;
  abbreviation: string;
  name: string;
  /** Where it is, for titles: "Utsteinen, Antarctica". */
  place: string;
  phenomenology: string;
  latDeg: number;
  lonDeg: number;
  elevationM: number;
  minRangeKm: number;
  maxRangeKm: number;
}

/** Sensor 818, Utsteinen (Princess Elisabeth Antarctica), as provided. */
export const UTSTEINEN: SiteConfig = {
  stationNumber: "818",
  operator: "BEL",
  abbreviation: "UTS",
  name: "Utsteinen",
  place: "Antarctica",
  phenomenology: "optical",
  latDeg: -71.95,
  lonDeg: 23.35,
  elevationM: 1382,
  minRangeKm: 100,
  maxRangeKm: 40000,
};

/**
 * Proposed Belgian LEO radar at Camp Elsenborn (Army training area, Hautes Fagnes, 564 m).
 * Range window, elevation limits and measurement noise as the land-based NLD SMART-L MM
 * sensor (841) in the AS27 sensor list; station number 819 is a placeholder.
 */
export const ELSENBORN: SiteConfig = {
  stationNumber: "819",
  operator: "BEL",
  abbreviation: "ELS",
  name: "Elsenborn",
  place: "Belgium",
  phenomenology: "radar",
  latDeg: 50.4737,
  lonDeg: 6.2196,
  elevationM: 564,
  minRangeKm: 100,
  maxRangeKm: 2000,
};

export type PointingMode = "for" | "staring";
export type SensorKind = "optical" | "radar";

export interface SensorConfig {
  kind: SensorKind;
  site: SiteConfig;
  mode: PointingMode; // "for": zenith-centred field of regard; "staring": telescope FOV fixed at zenith (optical)
  minElevationDeg: number;
  /** Highest elevation observed (a tracking mount's keyhole at the zenith); 90 for none. */
  maxElevationDeg: number;
  maxSunElevationDeg: number; // site darkness; 90 disables the constraint
  requireSunlit: boolean;
  usePhotometry: boolean;
  cadenceS: number; // simulated time between detection opportunities
  telescope: TelescopeConfig;
  radar: RadarConfig;
  od: OdConfig;
}

export const DEFAULT_SENSOR: SensorConfig = {
  kind: "optical",
  site: UTSTEINEN,
  mode: "for",
  minElevationDeg: 15,
  maxElevationDeg: 90,
  maxSunElevationDeg: -12,
  requireSunlit: true,
  usePhotometry: true,
  cadenceS: 10,
  telescope: DELTA_RHO_500,
  radar: BEL_LEO_RADAR,
  od: DEFAULT_OD,
};

/**
 * The radar at Elsenborn. Elevation 15-85° and the noise (range 25 m, angles 0.003°) are the
 * AS27 modelling assumptions for the NLD land-based radar; no darkness or sunlight condition.
 */
export const RADAR_SENSOR: SensorConfig = {
  kind: "radar",
  site: ELSENBORN,
  mode: "for",
  minElevationDeg: 15,
  maxElevationDeg: 85,
  maxSunElevationDeg: 90,
  requireSunlit: false,
  usePhotometry: false,
  cadenceS: 10,
  telescope: DELTA_RHO_500,
  radar: BEL_LEO_RADAR,
  od: { ...DEFAULT_OD, angularSigmaArcsec: 0.003 * 3600, rangeSigmaKm: 0.025 },
};

export type SensorId = "utsteinen" | "elsenborn";
/** The sensors of the Sensor tab; Utsteinen first, the default. */
export const SENSORS: { id: SensorId; label: string; config: SensorConfig }[] = [
  { id: "utsteinen", label: "Utsteinen · optical", config: DEFAULT_SENSOR },
  { id: "elsenborn", label: "Elsenborn · radar", config: RADAR_SENSOR },
];

/** R_earth + 20 km, as in ASTRA-Net's eclipse/occlusion tests. */
const R_SHADOW = R_EARTH + 20;

export type SiteCondition = "dark" | "daylight";

export interface EpochResult {
  epochMs: number;
  siteCondition: SiteCondition;
  sunElevationDeg: number;
  detected: number; // count at this epoch
  newlyObserved: number;
}

export class SensorSimulation {
  readonly n: number;
  config: SensorConfig;
  telescope: TelescopeModel;
  ground: GroundSite;

  // Per-object static properties
  private readonly brightness: Float32Array; // 4 * albedo * area
  private readonly rcs: Float32Array; // m², from the RCS size class (radar)
  private readonly meanMotion: Float64Array; // rad/s

  // Per-object observation state
  readonly observed: Uint8Array;
  readonly detectedNow: Uint8Array;
  readonly firstSeenMs: Float64Array;
  readonly lastSeenMs: Float64Array;
  readonly detections: Uint32Array;
  readonly lastMagnitude: Float32Array;

  // Indicative OD (allocated on demand)
  odEnabled = false;
  cov: Float64Array | null = null; // 36 per object, RTN, km & km/s
  covTimeMs: Float64Array | null = null;

  observedCount = 0;
  detectedList: number[] = [];
  last: EpochResult | null = null;
  private site: SiteState = siteState(makeGroundSite(0, 0, 0), 0);

  constructor(objects: SpaceObject[], config: SensorConfig = DEFAULT_SENSOR) {
    this.n = objects.length;
    this.config = config;
    this.telescope = buildTelescopeModel(config.telescope);
    this.ground = makeGroundSite(config.site.latDeg, config.site.lonDeg, config.site.elevationM / 1000);
    this.brightness = new Float32Array(this.n);
    this.rcs = new Float32Array(this.n);
    this.meanMotion = new Float64Array(this.n);
    for (const o of objects) {
      this.brightness[o.index] = 4 * albedoForType(o.type) * areaForRcs(o.rcs);
      this.rcs[o.index] = rcsForSize(o.rcs);
      this.meanMotion[o.index] = (o.meanMotion * 2 * Math.PI) / 86400;
    }
    this.observed = new Uint8Array(this.n);
    this.detectedNow = new Uint8Array(this.n);
    this.firstSeenMs = new Float64Array(this.n);
    this.lastSeenMs = new Float64Array(this.n);
    this.detections = new Uint32Array(this.n);
    this.lastMagnitude = new Float32Array(this.n);
  }

  configure(config: SensorConfig) {
    this.config = config;
    this.telescope = buildTelescopeModel(config.telescope);
    this.ground = makeGroundSite(config.site.latDeg, config.site.lonDeg, config.site.elevationM / 1000);
  }

  setOdEnabled(enabled: boolean) {
    this.odEnabled = enabled;
    if (enabled && !this.cov) {
      this.cov = new Float64Array(this.n * 36);
      this.covTimeMs = new Float64Array(this.n).fill(NaN);
    }
  }

  reset() {
    this.observed.fill(0);
    this.detectedNow.fill(0);
    this.firstSeenMs.fill(0);
    this.lastSeenMs.fill(0);
    this.detections.fill(0);
    this.lastMagnitude.fill(0);
    this.cov?.fill(0);
    this.covTimeMs?.fill(NaN);
    this.observedCount = 0;
    this.detectedList = [];
    this.last = null;
  }

  /** Half-angle (rad) of the zenith-centred cone the sensor can look into. */
  coneHalfAngle(): number {
    return this.config.mode === "for" || this.config.kind === "radar"
      ? (90 - this.config.minElevationDeg) * DEG
      : this.telescope.fovEquivalentRadiusDeg * DEG;
  }

  /** Half-angle (rad) of the cone around the zenith the sensor cannot look into (0: none). */
  innerConeAngle(): number {
    return this.config.maxElevationDeg < 90 ? (90 - this.config.maxElevationDeg) * DEG : 0;
  }

  readonly isRadar = () => this.config.kind === "radar";

  /** RCS assumed for object i (m²). */
  rcsOf(i: number): number {
    return this.rcs[i];
  }

  /**
   * Evaluate one epoch. `pv` holds TEME position (km) and velocity (km/s) for
   * every object: [x, y, z, vx, vy, vz] * n. NaN entries are skipped.
   */
  evaluate(epochMs: number, pv: Float32Array): EpochResult {
    const cfg = this.config;
    const s = siteState(this.ground, epochMs, this.site);
    const sunElevationDeg = s.sunElevation / DEG;
    for (const i of this.detectedList) this.detectedNow[i] = 0;
    this.detectedList = [];

    const radar = cfg.kind === "radar";
    const dark = radar || sunElevationDeg <= cfg.maxSunElevationDeg;
    if (!dark) {
      this.last = { epochMs, siteCondition: "daylight", sunElevationDeg, detected: 0, newlyObserved: 0 };
      return this.last;
    }

    const cosCone = Math.cos(this.coneHalfAngle());
    const inner = this.innerConeAngle();
    const cosInner = inner > 0 ? Math.cos(inner) : 2; // above this cosine: inside the zenith keyhole
    const radarCfg = radar && cfg.radar.useSensitivity ? cfg.radar : null;
    const rangeSigma = radar ? cfg.od.rangeSigmaKm : 0;
    const minR = cfg.site.minRangeKm;
    const maxR = cfg.site.maxRangeKm;
    const sx = s.r[0], sy = s.r[1], sz = s.r[2];
    const svx = s.v[0], svy = s.v[1], svz = s.v[2];
    const ux = s.up[0], uy = s.up[1], uz = s.up[2];
    const kx = s.sun[0], ky = s.sun[1], kz = s.sun[2];
    const rSite = Math.hypot(sx, sy, sz);
    // Line of sight grazing the Earth (+20 km) as seen from the site.
    const horizonDist = Math.sqrt(Math.max(0, rSite * rSite - R_SHADOW * R_SHADOW));
    const cosMaxObs = Math.cos(Math.asin(Math.min(1, R_SHADOW / rSite)));
    const tel = this.telescope;
    const angSigma = cfg.od.angularSigmaArcsec * ARCSEC;
    const od = this.odEnabled && this.cov && this.covTimeMs ? this.cov : null;
    let newly = 0;

    for (let i = 0; i < this.n; i++) {
      const o = i * 6;
      const x = pv[o];
      const y = pv[o + 1];
      const z = pv[o + 2];
      if (x !== x) continue; // NaN: propagation failed
      const dx = x - sx;
      const dy = y - sy;
      const dz = z - sz;
      const rho = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (rho < minR || rho > maxR) continue;
      // Angle from zenith
      const cosZen = (dx * ux + dy * uy + dz * uz) / rho;
      if (cosZen < cosCone || cosZen > cosInner) continue;
      // Earth line-of-sight occlusion (only relevant for very low cones)
      const losDotDown = -(dx * sx + dy * sy + dz * sz) / (rho * rSite);
      if (losDotDown > cosMaxObs && rho > horizonDist) continue;

      const r = Math.sqrt(x * x + y * y + z * z);
      if (radarCfg) {
        // Radar equation: the smallest RCS detected grows with range^4.
        const minRcs = minDetectableRcs(radarCfg, rho);
        if (this.rcs[i] < minRcs) continue;
      }
      if (!radar && cfg.requireSunlit) {
        // Earth disc (R+20 km) covers the Sun as seen from the object
        const cosSunEarth = -(x * kx + y * ky + z * kz) / r;
        const ratio = R_SHADOW / r;
        if (ratio < 1 && cosSunEarth > Math.sqrt(1 - ratio * ratio)) continue;
      }

      let mag = 0;
      if (!radar && cfg.usePhotometry) {
        // Phase angle between object->Sun and object->observer
        const cosPhi = -(dx * kx + dy * ky + dz * kz) / rho;
        const phi = Math.acos(Math.max(-1, Math.min(1, cosPhi)));
        mag = diffuseSphereMagnitude(this.brightness[i], phi, rho);
        // Apparent angular rate with sidereal tracking
        const vx = pv[o + 3] - svx;
        const vy = pv[o + 4] - svy;
        const vz = pv[o + 5] - svz;
        const cx = vy * dz - vz * dy;
        const cy = vz * dx - vx * dz;
        const cz = vx * dy - vy * dx;
        const rate = Math.sqrt(cx * cx + cy * cy + cz * cz) / (rho * rho) / ARCSEC;
        if (mag > tel.limitingMagnitude(rate)) continue;
      }

      // Detected
      this.detectedNow[i] = 1;
      this.detectedList.push(i);
      this.lastMagnitude[i] = mag;
      if (!this.observed[i]) {
        this.observed[i] = 1;
        this.firstSeenMs[i] = epochMs;
        this.observedCount++;
        newly++;
      }
      this.lastSeenMs[i] = epochMs;
      this.detections[i]++;

      if (od) this.odUpdate(i, epochMs, x, y, z, pv[o + 3], pv[o + 4], pv[o + 5], dx / rho, dy / rho, dz / rho, rho * angSigma, rangeSigma);
    }

    this.last = {
      epochMs,
      siteCondition: "dark",
      sunElevationDeg,
      detected: this.detectedList.length,
      newlyObserved: newly,
    };
    return this.last;
  }

  private odUpdate(
    i: number,
    epochMs: number,
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    lx: number,
    ly: number,
    lz: number,
    sigmaKm: number,
    rangeSigmaKm: number
  ) {
    const P = this.cov!;
    const T = this.covTimeMs!;
    const off = i * 36;
    const cfg = this.config.od;
    if (T[i] !== T[i]) initCovariance(P, off, cfg);
    else propagateCovariance(P, off, this.meanMotion[i], (epochMs - T[i]) / 1000, cfg.processNoise);
    T[i] = epochMs;
    // RTN basis
    const r = Math.sqrt(x * x + y * y + z * z);
    const rx = x / r;
    const ry = y / r;
    const rz = z / r;
    let hx = y * vz - z * vy;
    let hy = z * vx - x * vz;
    let hz = x * vy - y * vx;
    const h = Math.sqrt(hx * hx + hy * hy + hz * hz);
    hx /= h;
    hy /= h;
    hz /= h;
    const tx = hy * rz - hz * ry;
    const ty = hz * rx - hx * rz;
    const tz = hx * ry - hy * rx;
    const ur = lx * rx + ly * ry + lz * rz;
    const ut = lx * tx + ly * ty + lz * tz;
    const un = lx * hx + ly * hy + lz * hz;
    angleUpdate(P, off, ur, ut, un, sigmaKm);
    if (rangeSigmaKm > 0) rangeUpdate(P, off, ur, ut, un, rangeSigmaKm);
  }

  /** RSS 1-sigma position uncertainty (km) of object i at time ms, or NaN if no OD yet. */
  positionSigmaKm(i: number, ms: number): number {
    if (!this.cov || !this.covTimeMs) return NaN;
    const t = this.covTimeMs[i];
    if (t !== t) return NaN;
    return positionSigmaAfter(this.cov, i * 36, this.meanMotion[i], (ms - t) / 1000, this.config.od.processNoise);
  }

  meanMotionRadS(i: number): number {
    return this.meanMotion[i];
  }

  /** Apparent magnitude and geometry of object i as seen from the site (for the info card). */
  geometry(epochMs: number, x: number, y: number, z: number, brightnessOverride?: number) {
    const s = siteState(this.ground, epochMs);
    const dx = x - s.r[0];
    const dy = y - s.r[1];
    const dz = z - s.r[2];
    const rho = Math.hypot(dx, dy, dz);
    const elevationDeg = Math.asin((dx * s.up[0] + dy * s.up[1] + dz * s.up[2]) / rho) / DEG;
    const r = Math.hypot(x, y, z);
    const ratio = R_SHADOW / r;
    const cosSunEarth = -(x * s.sun[0] + y * s.sun[1] + z * s.sun[2]) / r;
    const sunlit = !(ratio < 1 && cosSunEarth > Math.sqrt(1 - ratio * ratio));
    const cosPhi = -(dx * s.sun[0] + dy * s.sun[1] + dz * s.sun[2]) / rho;
    const phi = Math.acos(Math.max(-1, Math.min(1, cosPhi)));
    return {
      rangeKm: rho,
      elevationDeg,
      sunlit,
      phaseDeg: phi / DEG,
      magnitude: brightnessOverride === undefined ? NaN : diffuseSphereMagnitude(brightnessOverride, phi, rho),
      siteSunElevationDeg: s.sunElevation / DEG,
    };
  }

  brightnessTerm(i: number): number {
    return this.brightness[i];
  }
}
