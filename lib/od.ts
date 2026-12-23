// "Indicative" orbit determination: a covariance-only Kalman filter per object.
//
// Simplifications (on purpose, to keep 30k objects tractable in the browser):
//  * The state error is expressed in the object's own RTN (Hill) frame and
//    propagated with the Clohessy-Wiltshire (circular-orbit) state transition
//    matrix using the TLE mean motion. Eccentric orbits are treated as circular.
//  * Only the covariance is tracked (the estimate itself is the TLE).
//  * Each detection is an angles measurement: it constrains the two directions
//    perpendicular to the line of sight with sigma = range * sigma_angle. A radar
//    adds its range: the line-of-sight direction with sigma_range.
//  * Unmodelled dynamics (drag, SRP, TLE model error) enter as white-noise
//    acceleration with spectral density q on each axis.
//
// The result is a qualitative picture of how well one sensor constrains an
// orbit: tight after repeated passes, elongated along the line of sight after a
// single short arc, and growing along-track between passes.

export interface OdConfig {
  angularSigmaArcsec: number;
  /** Range noise (km) of a radar; 0 for angles only (a telescope). */
  rangeSigmaKm: number;
  priorPosKm: number;
  priorVelKmS: number;
  processNoise: number; // km^2 s^-3
}

export const DEFAULT_OD: OdConfig = {
  angularSigmaArcsec: 1.5,
  rangeSigmaKm: 0,
  priorPosKm: 10,
  priorVelKmS: 0.01,
  processNoise: 5e-15, // ~1 km along-track growth per day
};

const STM = new Float64Array(36);
const TMP = new Float64Array(36);

/** Clohessy-Wiltshire STM, state [x(R), y(T), z(N), vx, vy, vz], row-major. */
export function cwStm(n: number, dt: number, out: Float64Array = STM): Float64Array {
  const nt = n * dt;
  const s = Math.sin(nt);
  const c = Math.cos(nt);
  out.fill(0);
  out[0] = 4 - 3 * c;
  out[3] = s / n;
  out[4] = (2 * (1 - c)) / n;
  out[6] = 6 * (s - nt);
  out[7] = 1;
  out[9] = (-2 * (1 - c)) / n;
  out[10] = (4 * s - 3 * nt) / n;
  out[14] = c;
  out[17] = s / n;
  out[18] = 3 * n * s;
  out[21] = c;
  out[22] = 2 * s;
  out[24] = -6 * n * (1 - c);
  out[27] = -2 * s;
  out[28] = 4 * c - 3;
  out[32] = -n * s;
  out[35] = c;
  return out;
}

export function initCovariance(P: Float64Array, off: number, cfg: OdConfig) {
  for (let i = 0; i < 36; i++) P[off + i] = 0;
  const pp = cfg.priorPosKm * cfg.priorPosKm;
  const vv = cfg.priorVelKmS * cfg.priorVelKmS;
  for (let i = 0; i < 3; i++) {
    P[off + i * 7] = pp;
    P[off + (i + 3) * 7] = vv;
  }
}

function addProcessNoise(P: Float64Array, off: number, dt: number, q: number) {
  const a = (q * dt * dt * dt) / 3;
  const b = (q * dt * dt) / 2;
  const c = q * dt;
  for (let i = 0; i < 3; i++) {
    P[off + i * 6 + i] += a;
    P[off + i * 6 + i + 3] += b;
    P[off + (i + 3) * 6 + i] += b;
    P[off + (i + 3) * 6 + i + 3] += c;
  }
}

/** In place: P <- Phi P Phi^T + Q(dt). */
export function propagateCovariance(P: Float64Array, off: number, n: number, dt: number, q: number) {
  if (dt === 0) return;
  const F = cwStm(n, dt);
  // TMP = F P
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 6; j++) {
      let acc = 0;
      for (let k = 0; k < 6; k++) acc += F[i * 6 + k] * P[off + k * 6 + j];
      TMP[i * 6 + j] = acc;
    }
  }
  // P = TMP F^T (symmetric: compute upper triangle and mirror)
  for (let i = 0; i < 6; i++) {
    for (let j = i; j < 6; j++) {
      let acc = 0;
      for (let k = 0; k < 6; k++) acc += TMP[i * 6 + k] * F[j * 6 + k];
      P[off + i * 6 + j] = acc;
      P[off + j * 6 + i] = acc;
    }
  }
  addProcessNoise(P, off, Math.abs(dt), q);
}

const E1 = new Float64Array(3);
const E2 = new Float64Array(3);
const PHT = new Float64Array(12); // 6 x 2

/**
 * Angles-only update. `ux, uy, uz` is the line-of-sight unit vector expressed in
 * the object's RTN frame; `sigmaKm` the position-equivalent noise (range * angle).
 */
export function angleUpdate(P: Float64Array, off: number, ux: number, uy: number, uz: number, sigmaKm: number) {
  // Orthonormal basis (e1, e2) perpendicular to u.
  const ax = Math.abs(ux);
  const ay = Math.abs(uy);
  const az = Math.abs(uz);
  // cross with the axis least aligned with u
  if (ax <= ay && ax <= az) {
    E1[0] = 0;
    E1[1] = uz;
    E1[2] = -uy;
  } else if (ay <= az) {
    E1[0] = -uz;
    E1[1] = 0;
    E1[2] = ux;
  } else {
    E1[0] = uy;
    E1[1] = -ux;
    E1[2] = 0;
  }
  const n1 = Math.hypot(E1[0], E1[1], E1[2]);
  E1[0] /= n1;
  E1[1] /= n1;
  E1[2] /= n1;
  E2[0] = uy * E1[2] - uz * E1[1];
  E2[1] = uz * E1[0] - ux * E1[2];
  E2[2] = ux * E1[1] - uy * E1[0];

  // PHT = P H^T, with H = [e1^T 0; e2^T 0]
  for (let i = 0; i < 6; i++) {
    const r = off + i * 6;
    PHT[i * 2] = P[r] * E1[0] + P[r + 1] * E1[1] + P[r + 2] * E1[2];
    PHT[i * 2 + 1] = P[r] * E2[0] + P[r + 1] * E2[1] + P[r + 2] * E2[2];
  }
  const R = sigmaKm * sigmaKm;
  const s00 = E1[0] * PHT[0] + E1[1] * PHT[2] + E1[2] * PHT[4] + R;
  const s01 = E1[0] * PHT[1] + E1[1] * PHT[3] + E1[2] * PHT[5];
  const s11 = E2[0] * PHT[1] + E2[1] * PHT[3] + E2[2] * PHT[5] + R;
  const det = s00 * s11 - s01 * s01;
  if (!(det > 0)) return;
  const i00 = s11 / det;
  const i01 = -s01 / det;
  const i11 = s00 / det;
  // P <- P - PHT S^-1 PHT^T
  for (let i = 0; i < 6; i++) {
    const a0 = PHT[i * 2];
    const a1 = PHT[i * 2 + 1];
    const k0 = a0 * i00 + a1 * i01;
    const k1 = a0 * i01 + a1 * i11;
    for (let j = i; j < 6; j++) {
      const v = P[off + i * 6 + j] - (k0 * PHT[j * 2] + k1 * PHT[j * 2 + 1]);
      P[off + i * 6 + j] = v;
      P[off + j * 6 + i] = v;
    }
  }
  // Guard against round-off making a variance non-positive.
  for (let i = 0; i < 6; i++) if (P[off + i * 7] < 1e-14) P[off + i * 7] = 1e-14;
}

const PH = new Float64Array(6);

/**
 * Range update: one scalar measurement along the line of sight `ux, uy, uz` (unit
 * vector in the object's RTN frame) with noise sigmaKm. With angleUpdate before it, a
 * radar detection constrains the position in all three directions.
 */
export function rangeUpdate(P: Float64Array, off: number, ux: number, uy: number, uz: number, sigmaKm: number) {
  for (let i = 0; i < 6; i++) {
    const r = off + i * 6;
    PH[i] = P[r] * ux + P[r + 1] * uy + P[r + 2] * uz;
  }
  const s = ux * PH[0] + uy * PH[1] + uz * PH[2] + sigmaKm * sigmaKm;
  if (!(s > 0)) return;
  for (let i = 0; i < 6; i++) {
    const k = PH[i] / s;
    for (let j = i; j < 6; j++) {
      const v = P[off + i * 6 + j] - k * PH[j];
      P[off + i * 6 + j] = v;
      P[off + j * 6 + i] = v;
    }
  }
  for (let i = 0; i < 6; i++) if (P[off + i * 7] < 1e-14) P[off + i * 7] = 1e-14;
}

/** 3x3 RTN position covariance (row-major, km^2) after propagating by dt (P untouched). */
export function positionCovarianceAfter(P: Float64Array, off: number, n: number, dt: number, q: number, out: Float64Array) {
  const F = cwStm(n, dt);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 6; j++) {
      let acc = 0;
      for (let k = 0; k < 6; k++) acc += F[i * 6 + k] * P[off + k * 6 + j];
      TMP[i * 6 + j] = acc;
    }
  }
  const a = (q * Math.abs(dt) ** 3) / 3;
  for (let i = 0; i < 3; i++) {
    for (let j = i; j < 3; j++) {
      let acc = 0;
      for (let k = 0; k < 6; k++) acc += TMP[i * 6 + k] * F[j * 6 + k];
      if (i === j) acc += a;
      out[i * 3 + j] = acc;
      out[j * 3 + i] = acc;
    }
  }
  return out;
}

const POS3 = new Float64Array(9);
/** RSS 1-sigma position uncertainty (km) after propagating by dt. */
export function positionSigmaAfter(P: Float64Array, off: number, n: number, dt: number, q: number): number {
  const C = positionCovarianceAfter(P, off, n, dt, q, POS3);
  return Math.sqrt(Math.max(0, C[0] + C[4] + C[8]));
}

/**
 * Eigen-decomposition of a symmetric 3x3 matrix (cyclic Jacobi).
 * `values` receives the eigenvalues, `vectors` the eigenvectors as columns (row-major 3x3).
 */
export function eigenSym3(A: ArrayLike<number>, values: Float64Array, vectors: Float64Array) {
  const a = Float64Array.from(A as ArrayLike<number>);
  vectors.fill(0);
  vectors[0] = vectors[4] = vectors[8] = 1;
  for (let sweep = 0; sweep < 12; sweep++) {
    const off = Math.abs(a[1]) + Math.abs(a[2]) + Math.abs(a[5]);
    if (off < 1e-18 * (Math.abs(a[0]) + Math.abs(a[4]) + Math.abs(a[8]) + 1e-300)) break;
    for (const [p, q] of [
      [0, 1],
      [0, 2],
      [1, 2],
    ]) {
      const apq = a[p * 3 + q];
      if (Math.abs(apq) < 1e-300) continue;
      const app = a[p * 3 + p];
      const aqq = a[q * 3 + q];
      const theta = (aqq - app) / (2 * apq);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
      for (let k = 0; k < 3; k++) {
        const akp = a[k * 3 + p];
        const akq = a[k * 3 + q];
        a[k * 3 + p] = c * akp - s * akq;
        a[k * 3 + q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p * 3 + k];
        const aqk = a[q * 3 + k];
        a[p * 3 + k] = c * apk - s * aqk;
        a[q * 3 + k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = vectors[k * 3 + p];
        const vkq = vectors[k * 3 + q];
        vectors[k * 3 + p] = c * vkp - s * vkq;
        vectors[k * 3 + q] = s * vkp + c * vkq;
      }
    }
  }
  values[0] = a[0];
  values[1] = a[4];
  values[2] = a[8];
}
