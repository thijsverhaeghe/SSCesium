// Santa tab (seasonal, just for fun): Santa's flight on Christmas Eve, a model of our
// own. NORAD Tracks Santa publishes no route data, so nothing here comes from NORAD.
//
// The route: about 1250 towns and cities (Natural Earth populated places, public
// domain; public/santa/stops.json, built by scripts/build_santa_stops.py), plus
// Kiritimati (the first midnight, UTC+14) and the Princess Elisabeth station at
// Utsteinen. Each place is visited in the hour after its local midnight: the browser
// gives each time zone's UTC offset for that night (so summer time in the south is
// right). Zone by zone, from UTC+14 to UTC−11, Santa snakes through the places in
// bands of latitude, starting at the end nearer to where he is. He leaves the North
// Pole at the first midnight (UTC+14) and flies home after the last zone.
// Between stops he follows the great circle with a smooth speed profile (at rest at
// both ends, twice the mean speed halfway) and climbs to a cruising height that
// grows with the hop.
//
// Every figure on the panel follows from this route, plus a few playful assumptions
// stated where they are used (one present of 1 kg per child, the cookie rate, …).

import { MU_EARTH, OMEGA_EARTH, R_EARTH, Vec3, enuBasis, geodeticToEcef, vec3 } from "./astro";
import { UTSTEINEN } from "./sensor";

export { santaSeason, seasonYear } from "./santaSeason";

const DEG = Math.PI / 180;
const MIN = 60e3;
const C_KMS = 299792.458;
const G0 = 9.80665e-3; // km/s²
const R_MEAN = 6371.0088;

/** Children in the world (UN estimate, under 18): one present each. */
export const PRESENTS_TOTAL = 2.4e9;
/** A present, wrapped (kg). */
export const PRESENT_KG = 1;
/** The sleigh and Santa, without presents (kg). */
export const SLEIGH_EMPTY_KG = 1200;
export const GREAT_PYRAMID_T = 5.9e6;
export const ISS_SPEED_KMS = 7.66;
export const ESCAPE_SPEED_KMS = 11.19;
export const REINDEER = 9;
/** One cookie nibbled in every this many homes; a home has about two children. */
export const HOMES_PER_COOKIE = 1000;
export const CHILDREN_PER_HOME = 2;
export const KCAL_PER_COOKIE = 150;

/** Height above the roof tops while delivering (km). */
const ROOF_KM = 0.03;
const MAX_DWELL_MS = 30e3;
const BAND_DEG = 5;
/** From the North Pole to the first place. */
const FIRST_HOP_MS = 45 * MIN;
const HOME_MS = 60 * MIN;
const LAST_ZONE_MS = 60 * MIN;

// ---------------------------------------------------------------------------- time zones

const tzFormats = new Map<string, Intl.DateTimeFormat | null>();

/** UTC offset of an IANA zone at a moment (minutes), or null if the browser does not know it. */
export function zoneOffsetMin(tz: string, ms: number): number | null {
  let f = tzFormats.get(tz);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        hourCycle: "h23",
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
        second: "numeric",
      });
    } catch {
      f = null;
    }
    tzFormats.set(tz, f);
  }
  if (!f) return null;
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const local = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute), Number(p.second));
  return Math.round((local - Math.floor(ms / 1000) * 1000) / MIN);
}

/** UTC offset at the local midnight starting 25 December (minutes). */
function midnightOffset(tz: string | null, lonDeg: number, year: number): number {
  const solar = Math.round(lonDeg / 15) * 60;
  if (!tz) return solar;
  const base = Date.UTC(year, 11, 25);
  const o1 = zoneOffsetMin(tz, base - 12 * 60 * MIN);
  if (o1 === null) return solar;
  const o = zoneOffsetMin(tz, base - o1 * MIN) ?? o1;
  // A zone far from the place's solar time is a data error: solar time instead.
  const d = ((((o - (lonDeg / 15) * 60 + 720) % 1440) + 1440) % 1440) - 720;
  return Math.abs(d) <= 210 ? o : solar;
}

// ---------------------------------------------------------------------------- route

export interface SantaStopsFile {
  v: number;
  source: string;
  countries: string[];
  tz: string[];
  /** [name, country index, lat, lon, tz index (−1: solar time), population] */
  places: [string, number, number, number, number, number][];
}

export type StopKind = "pole" | "town" | "station";

export interface SantaStop {
  name: string;
  country: string;
  latDeg: number;
  lonDeg: number;
  pop: number;
  kind: StopKind;
  /** UTC offset of its local time that night (minutes). */
  offsetMin: number;
  arriveMs: number;
  departMs: number;
  /** Presents left here, and before it (all earlier stops). */
  presents: number;
  presentsBefore: number;
  /** Distance flown on arrival (km, along the ground). */
  distKm: number;
  /** How far Santa's watch is behind ours on arrival (s, special relativity). */
  lagS: number;
  /** Unit vector (Earth-fixed). */
  u: [number, number, number];
}

/** The hop from stop k to stop k + 1. */
export interface SantaLeg {
  km: number;
  rad: number;
  ms: number;
  cruiseKm: number;
}

export interface SantaRoute {
  year: number;
  stops: SantaStop[];
  legs: SantaLeg[];
  departMs: number;
  landMs: number;
  totalKm: number;
  totalLagS: number;
  maxSpeedKms: number;
  maxG: number;
  towns: number;
  source: string;
}

const unit = (latDeg: number, lonDeg: number): [number, number, number] => {
  const la = latDeg * DEG;
  const lo = lonDeg * DEG;
  return [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
};
const angle = (a: [number, number, number], b: [number, number, number]) =>
  Math.atan2(Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]), a[0] * b[0] + a[1] * b[1] + a[2] * b[2]);
const wrap180 = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;

interface Place {
  name: string;
  country: string;
  latDeg: number;
  lonDeg: number;
  pop: number;
  kind: StopKind;
  offsetMin: number;
  midnightMs: number;
}

/** Snakes through a zone's places in bands of latitude, from the end nearer to `from`. */
function orderZone(list: Place[], from: { latDeg: number; lonDeg: number }): Place[] {
  if (list.length < 2) return list.slice();
  let sx = 0;
  let sy = 0;
  for (const p of list) {
    sx += Math.cos(p.lonDeg * DEG);
    sy += Math.sin(p.lonDeg * DEG);
  }
  const lon0 = Math.atan2(sy, sx) / DEG;
  const rel = (lonDeg: number) => wrap180(lonDeg - lon0);
  let north = list[0];
  let south = list[0];
  for (const p of list) {
    if (p.latDeg > north.latDeg) north = p;
    if (p.latDeg < south.latDeg) south = p;
  }
  const fu = unit(from.latDeg, from.lonDeg);
  const southward = angle(fu, unit(north.latDeg, north.lonDeg)) <= angle(fu, unit(south.latDeg, south.lonDeg));
  const bands = new Map<number, Place[]>();
  for (const p of list) {
    const k = Math.floor(p.latDeg / BAND_DEG);
    if (!bands.has(k)) bands.set(k, []);
    bands.get(k)!.push(p);
  }
  const keys = [...bands.keys()].sort((a, b) => (southward ? b - a : a - b));
  // The first band starts on the side nearer to `from`.
  let eastward = rel(from.lonDeg) < 0;
  const out: Place[] = [];
  for (const k of keys) {
    const band = bands.get(k)!.sort((a, b) => (eastward ? rel(a.lonDeg) - rel(b.lonDeg) : rel(b.lonDeg) - rel(a.lonDeg)));
    out.push(...band);
    eastward = !eastward;
  }
  return out;
}

/** Santa's route for the night of 24 to 25 December of `year`. */
export function buildRoute(file: SantaStopsFile, year: number): SantaRoute {
  const places: Place[] = [];
  const add = (name: string, country: string, latDeg: number, lonDeg: number, tz: string | null, pop: number, kind: StopKind) => {
    const offsetMin = midnightOffset(tz, lonDeg, year);
    places.push({ name, country, latDeg, lonDeg, pop, kind, offsetMin, midnightMs: Date.UTC(year, 11, 25) - offsetMin * MIN });
  };
  for (const [name, ci, lat, lon, ti, pop] of file.places) add(name, file.countries[ci] ?? "", lat, lon, ti >= 0 ? (file.tz[ti] ?? null) : null, pop, "town");
  if (!file.places.some((p) => p[0] === "Kiritimati")) add("Kiritimati", "Kiribati", 1.87, -157.4, "Pacific/Kiritimati", 7400, "town");
  add("Princess Elisabeth station", "Antarctica (Belgium)", UTSTEINEN.latDeg, UTSTEINEN.lonDeg, null, 40, "station");
  for (const p of places) if (p.country === "Antarctica") p.kind = "station";

  // Zones by their midnight, earliest (UTC+14) first.
  const zones = new Map<number, Place[]>();
  for (const p of places) {
    if (!zones.has(p.midnightMs)) zones.set(p.midnightMs, []);
    zones.get(p.midnightMs)!.push(p);
  }
  const mids = [...zones.keys()].sort((a, b) => a - b);
  const popTotal = places.reduce((s, p) => s + p.pop, 0) || 1;

  const stops: SantaStop[] = [];
  const legs: SantaLeg[] = [];
  const push = (p: Omit<Place, "midnightMs">, arriveMs: number, departMs: number) => {
    stops.push({
      name: p.name,
      country: p.country,
      latDeg: p.latDeg,
      lonDeg: p.lonDeg,
      pop: p.pop,
      kind: p.kind,
      offsetMin: p.offsetMin,
      arriveMs,
      departMs,
      presents: p.kind === "pole" ? 0 : (PRESENTS_TOTAL * p.pop) / popTotal,
      presentsBefore: 0,
      distKm: 0,
      lagS: 0,
      u: unit(p.latDeg, p.lonDeg),
    });
  };
  const pole = { name: "North Pole", country: "", latDeg: 90, lonDeg: 0, pop: 0, kind: "pole" as const, offsetMin: 0 };
  const departMs = mids[0];
  push(pole, departMs - 1, departMs);

  // Each zone fills [its midnight, the next zone's midnight): hops in proportion to
  // their length (plus 30 km, so short hops still take a moment), a short stop at each place.
  const schedule = (list: Place[], t0: number, t1: number) => {
    const prev = stops[stops.length - 1];
    if (!list.length) {
      prev.departMs = Math.max(prev.departMs, t1);
      return;
    }
    prev.departMs = t0;
    const n = list.length;
    const dwell = Math.min(MAX_DWELL_MS, (0.3 * (t1 - t0)) / n);
    let from = prev.u;
    const kms = list.map((p) => {
      const u = unit(p.latDeg, p.lonDeg);
      const km = angle(from, u) * R_MEAN;
      from = u;
      return km;
    });
    const weights = kms.map((km) => km + 30);
    const wSum = weights.reduce((s, w) => s + w, 0);
    const fly = t1 - t0 - n * dwell;
    let t = t0;
    list.forEach((p, k) => {
      t += (fly * weights[k]) / wSum;
      push(p, t, t + dwell);
      t += dwell;
    });
    stops[stops.length - 1].departMs = t1;
  };

  mids.forEach((m, g) => {
    const last = stops[stops.length - 1];
    let list = orderZone(zones.get(m)!, last);
    const end = g + 1 < mids.length ? mids[g + 1] : m + LAST_ZONE_MS;
    if (g === 0) {
      // The first place straight from the Pole, which he leaves at its midnight.
      const t = Math.min(m + FIRST_HOP_MS, end - MAX_DWELL_MS);
      push(list[0], t, t + MAX_DWELL_MS);
      list = list.slice(1);
      schedule(list, t + MAX_DWELL_MS, end);
    } else {
      schedule(list, m, end);
    }
  });
  const lastStop = stops[stops.length - 1];
  const landMs = lastStop.departMs + HOME_MS;
  push(pole, landMs, landMs + 1);

  // Hops, distances, presents and the relativistic lag.
  let distKm = 0;
  let lagS = 0;
  let presents = 0;
  let maxSpeedKms = 0;
  let maxG = 0;
  for (let k = 0; k < stops.length; k++) {
    const s = stops[k];
    s.distKm = distKm;
    s.lagS = lagS;
    s.presentsBefore = presents;
    presents += s.presents;
    if (k + 1 >= stops.length) break;
    const b = stops[k + 1];
    const rad = angle(s.u, b.u);
    const km = rad * R_MEAN;
    const ms = Math.max(1, b.arriveMs - s.departMs);
    const sec = ms / 1000;
    legs.push({ km, rad, ms, cruiseKm: Math.min(12, 0.3 + km / 50) });
    distKm += km;
    // ∫ v² dt over a hop with v = (L/T)(1 − cos 2πu) is 1.5 L²/T.
    lagS += (1.5 * km * km) / sec / (2 * C_KMS * C_KMS);
    maxSpeedKms = Math.max(maxSpeedKms, (2 * km) / sec);
    maxG = Math.max(maxG, (2 * Math.PI * km) / (sec * sec) / G0);
  }
  return {
    year,
    stops,
    legs,
    departMs,
    landMs,
    totalKm: distKm,
    totalLagS: lagS,
    maxSpeedKms,
    maxG,
    towns: stops.length - 2,
    source: file.source,
  };
}

// ---------------------------------------------------------------------------- state

export type SantaPhase = "before" | "flying" | "after";

export interface SantaState {
  phase: SantaPhase;
  latDeg: number;
  lonDeg: number;
  altKm: number;
  /** Speed over the ground (km/s). */
  speedKms: number;
  /** Along the track (g; positive: speeding up). */
  accelG: number;
  /** Degrees from north (NaN while at a stop). */
  headingDeg: number;
  /** The stop he is at (−1 while flying). */
  at: number;
  /** The last stop reached and the next one. */
  last: number;
  next: number;
  distKm: number;
  presents: number;
  lagS: number;
  /** UTC offset of the local time below him (minutes). */
  offsetMin: number;
  /** Earth-fixed position (km) and velocity over the ground (km/s). */
  ecef: Vec3;
  vel: Vec3;
}

/** Index of the last stop whose arrival is at or before `ms` (−1: before the first). */
function stopIndex(route: SantaRoute, ms: number): number {
  const s = route.stops;
  let lo = 0;
  let hi = s.length - 1;
  if (ms < s[0].arriveMs) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (s[mid].arriveMs <= ms) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Position on the hop from stop k: progress u in [0, 1] along it (time). */
function hopPoint(route: SantaRoute, k: number, u: number, out: { latDeg: number; lonDeg: number; altKm: number }) {
  const a = route.stops[k].u;
  const b = route.stops[k + 1].u;
  const leg = route.legs[k];
  const s = u - Math.sin(2 * Math.PI * u) / (2 * Math.PI);
  let x: number;
  let y: number;
  let z: number;
  if (leg.rad < 1e-9) {
    [x, y, z] = a;
  } else {
    const sr = Math.sin(leg.rad);
    const wa = Math.sin((1 - s) * leg.rad) / sr;
    const wb = Math.sin(s * leg.rad) / sr;
    x = wa * a[0] + wb * b[0];
    y = wa * a[1] + wb * b[1];
    z = wa * a[2] + wb * b[2];
  }
  out.latDeg = Math.asin(Math.max(-1, Math.min(1, z / Math.hypot(x, y, z)))) / DEG;
  out.lonDeg = out.latDeg > 89.9999 || out.latDeg < -89.9999 ? 0 : Math.atan2(y, x) / DEG;
  const up = Math.sin(Math.PI * u);
  out.altKm = ROOF_KM + (leg.cruiseKm - ROOF_KM) * up * up;
  return s;
}

const tmpA = vec3();
const tmpB = vec3();

/** Where Santa is at `ms`, and how fast he goes. */
export function santaAt(route: SantaRoute, ms: number): SantaState {
  const stops = route.stops;
  const st: SantaState = {
    phase: "flying",
    latDeg: 90,
    lonDeg: 0,
    altKm: 0,
    speedKms: 0,
    accelG: 0,
    headingDeg: NaN,
    at: -1,
    last: 0,
    next: 1,
    distKm: 0,
    presents: 0,
    lagS: 0,
    offsetMin: 0,
    ecef: vec3(),
    vel: vec3(),
  };
  const restAt = (k: number, frac: number) => {
    const s = stops[k];
    st.at = k;
    st.last = k;
    st.next = Math.min(stops.length - 1, k + 1);
    st.latDeg = s.latDeg;
    st.lonDeg = s.lonDeg;
    st.altKm = s.kind === "pole" ? 0 : ROOF_KM;
    st.distKm = s.distKm;
    st.lagS = s.lagS;
    st.presents = s.presentsBefore + s.presents * Math.max(0, Math.min(1, frac));
    st.offsetMin = s.offsetMin;
  };
  if (ms < route.departMs) {
    restAt(0, 0);
    st.phase = "before";
  } else if (ms >= route.landMs) {
    restAt(stops.length - 1, 1);
    st.phase = "after";
  } else {
    const k = stopIndex(route, ms);
    const s = stops[k];
    if (ms < s.departMs) {
      restAt(k, (ms - s.arriveMs) / Math.max(1, s.departMs - s.arriveMs));
    } else {
      const leg = route.legs[k];
      const sec = leg.ms / 1000;
      const u = Math.max(0, Math.min(1, (ms - s.departMs) / leg.ms));
      const sFrac = hopPoint(route, k, u, st);
      st.last = k;
      st.next = k + 1;
      st.speedKms = (leg.km / sec) * (1 - Math.cos(2 * Math.PI * u));
      st.accelG = ((2 * Math.PI * leg.km) / (sec * sec)) * Math.sin(2 * Math.PI * u) / G0;
      st.distKm = s.distKm + leg.km * sFrac;
      const x = 2 * Math.PI * u;
      st.lagS = s.lagS + (((leg.km * leg.km) / sec) * (1.5 * u - Math.sin(x) / Math.PI + Math.sin(2 * x) / (8 * Math.PI))) / (2 * C_KMS * C_KMS);
      st.presents = s.presentsBefore + s.presents;
      st.offsetMin = stops[k + 1].offsetMin;
      // Direction (and the vertical part of the velocity) from two nearby points.
      const h = Math.min(0.25, sec / 200);
      const p = { latDeg: 0, lonDeg: 0, altKm: 0 };
      hopPoint(route, k, Math.max(0, u - h / sec), p);
      geodeticToEcef(p.latDeg, p.lonDeg, p.altKm, tmpA);
      hopPoint(route, k, Math.min(1, u + h / sec), p);
      geodeticToEcef(p.latDeg, p.lonDeg, p.altKm, tmpB);
      const dt = (Math.min(1, u + h / sec) - Math.max(0, u - h / sec)) * sec;
      let vx = (tmpB[0] - tmpA[0]) / dt;
      let vy = (tmpB[1] - tmpA[1]) / dt;
      let vz = (tmpB[2] - tmpA[2]) / dt;
      const { east, north, up } = enuBasis(st.latDeg, st.lonDeg);
      const ve = vx * east[0] + vy * east[1] + vz * east[2];
      const vn = vx * north[0] + vy * north[1] + vz * north[2];
      const vu = vx * up[0] + vy * up[1] + vz * up[2];
      const hz = Math.hypot(ve, vn);
      if (hz > 1e-9) {
        st.headingDeg = ((Math.atan2(ve, vn) / DEG) + 360) % 360;
        // The horizontal speed from the profile (exact), the vertical from the difference.
        const f = st.speedKms / hz;
        vx = (ve * east[0] + vn * north[0]) * f + vu * up[0];
        vy = (ve * east[1] + vn * north[1]) * f + vu * up[1];
        vz = (ve * east[2] + vn * north[2]) * f + vu * up[2];
      }
      st.vel[0] = vx;
      st.vel[1] = vy;
      st.vel[2] = vz;
    }
  }
  geodeticToEcef(st.latDeg, st.lonDeg, st.altKm, st.ecef);
  return st;
}

/** A point of the hop from stop k (u in [0, 1]), for drawing. */
export function hopLatLonAlt(route: SantaRoute, k: number, u: number) {
  const p = { latDeg: 0, lonDeg: 0, altKm: 0 };
  hopPoint(route, k, u, p);
  return p;
}

// ---------------------------------------------------------------------------- figures

/** Speed of sound in the standard atmosphere (km/s). */
export function speedOfSoundKms(altKm: number): number {
  const T = altKm < 11 ? 288.15 - 6.5 * altKm : 216.65;
  return Math.sqrt(1.4 * 287.05 * T) / 1000;
}

export interface SantaOrbit {
  /** rest: on a roof (moving with the Earth); suborbital: the orbit dips into the Earth. */
  kind: "rest" | "suborbital" | "orbit" | "escape";
  e: number;
  perigeeKm: number;
  apogeeKm: number;
  /** Speed left far from the Earth (escape only, km/s). */
  vInfKms: number;
  /** Speed in the inertial frame (km/s). */
  inertialKms: number;
}

/** The orbit Santa's position and velocity would give him, without magic. */
export function santaOrbit(st: SantaState): SantaOrbit {
  const r = st.ecef;
  // Inertial velocity: over the ground plus the Earth's rotation.
  const vx = st.vel[0] - OMEGA_EARTH * r[1];
  const vy = st.vel[1] + OMEGA_EARTH * r[0];
  const vz = st.vel[2];
  const rn = Math.hypot(r[0], r[1], r[2]);
  const v2 = vx * vx + vy * vy + vz * vz;
  const energy = v2 / 2 - MU_EARTH / rn;
  const hx = r[1] * vz - r[2] * vy;
  const hy = r[2] * vx - r[0] * vz;
  const hz = r[0] * vy - r[1] * vx;
  const h2 = hx * hx + hy * hy + hz * hz;
  const e = Math.sqrt(Math.max(0, 1 + (2 * energy * h2) / (MU_EARTH * MU_EARTH)));
  const inertialKms = Math.sqrt(v2);
  if (energy >= 0) return { kind: "escape", e, perigeeKm: NaN, apogeeKm: Infinity, vInfKms: Math.sqrt(2 * energy), inertialKms };
  const a = -MU_EARTH / (2 * energy);
  const perigeeKm = a * (1 - e) - R_EARTH;
  const apogeeKm = a * (1 + e) - R_EARTH;
  const kind = st.speedKms === 0 ? "rest" : perigeeKm < 0 ? "suborbital" : "orbit";
  return { kind, e, perigeeKm, apogeeKm, vInfKms: 0, inertialKms };
}

export interface SantaTally {
  presents: number;
  homes: number;
  cookies: number;
  kcal: number;
  carrots: number;
  /** Presents still on the sleigh, plus sleigh and Santa (kg). */
  massKg: number;
}

/** Playful tallies from the presents delivered and the stops reached. */
export function santaTally(route: SantaRoute, st: SantaState): SantaTally {
  const presents = st.presents;
  const homes = presents / CHILDREN_PER_HOME;
  const cookies = homes / HOMES_PER_COOKIE;
  const reached = st.phase === "before" ? 0 : st.at >= 0 ? st.at : st.last;
  const towns = Math.max(0, Math.min(route.towns, reached));
  return {
    presents,
    homes,
    cookies,
    kcal: cookies * KCAL_PER_COOKIE,
    carrots: towns * REINDEER,
    massKg: SLEIGH_EMPTY_KG + Math.max(0, PRESENTS_TOTAL - presents) * PRESENT_KG,
  };
}

/** "UTC+1", "UTC+5:30", "UTC−3:30". */
export function fmtOffset(min: number): string {
  const sign = min < 0 ? "−" : "+";
  const a = Math.abs(min);
  const h = Math.floor(a / 60);
  const m = a % 60;
  return `UTC${sign}${h}${m ? `:${String(m).padStart(2, "0")}` : ""}`;
}

/** Local clock time "HH:MM" at a UTC offset. */
export function localClock(ms: number, offsetMin: number): string {
  const d = new Date(ms + offsetMin * MIN);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------- ISS

export interface SantaApproach {
  km: number;
  ms: number;
  latDeg: number;
  lonDeg: number;
}

/**
 * Santa's closest approach to a satellite during the flight. `sample(t0, stepMs, n)`
 * gives its Earth-fixed positions (km); coarse steps first, then refined around the
 * closest ones.
 */
export function closestApproach(route: SantaRoute, sample: (t0: number, stepMs: number, n: number) => Float64Array): SantaApproach | null {
  const t0 = route.departMs;
  const span = route.landMs - t0;
  const step = 20e3;
  const n = Math.floor(span / step) + 1;
  const sat = sample(t0, step, n);
  const dist = (t: number, p: Float64Array, o: number) => {
    const s = santaAt(route, t).ecef;
    return Math.hypot(p[o] - s[0], p[o + 1] - s[1], p[o + 2] - s[2]);
  };
  const coarse: { k: number; d: number }[] = [];
  for (let k = 0; k < n; k++) {
    const d = dist(t0 + k * step, sat, k * 3);
    if (Number.isFinite(d)) coarse.push({ k, d });
  }
  if (!coarse.length) return null;
  coarse.sort((a, b) => a.d - b.d);
  let best: SantaApproach | null = null;
  for (const { k } of coarse.slice(0, 8)) {
    const a = t0 + (k - 1) * step;
    const m = Math.round((2 * step) / 1000) + 1;
    const fine = sample(a, 1000, m);
    for (let j = 0; j < m; j++) {
      const t = a + j * 1000;
      const d = dist(t, fine, j * 3);
      if (Number.isFinite(d) && (!best || d < best.km)) {
        const s = santaAt(route, t);
        best = { km: d, ms: t, latDeg: s.latDeg, lonDeg: s.lonDeg };
      }
    }
  }
  return best;
}

/** Santa's position as a ground site (for elevations of satellites above his horizon). */
export function santaFrame(st: SantaState) {
  const { up } = enuBasis(st.latDeg, st.lonDeg);
  return { ecef: st.ecef, up };
}

