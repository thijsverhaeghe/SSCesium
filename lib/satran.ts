// SATRAN (satellite reconnaissance advance notice): when imaging, radar and
// signals-intelligence satellites can observe a site, and the gaps between.
//
// - Which satellites: GCAT's payload catalogue (J. McDowell, planet4589.org/space/gcat,
//   CC-BY-4.0) gives each payload's purpose (category) and operator (class); the
//   server keeps the payloads whose operations have not ended (lib/gcatServer.ts).
// - Their orbits: the Space-Track elements of the loaded catalogue (SGP4).
// - When they can observe a site: generic sensor models (below, editable in the
//   panel), evaluated in Web Workers (lib/satran.worker.ts, lib/satranScan.ts).
// - The other way round, when our own sensors can observe them: the same scan runs the
//   Sensor tab's detection models (lib/sensor.ts: the Utsteinen telescope, the
//   Elsenborn radar, with that tab's settings) over the same satellites, giving their
//   passes, and for each warning window the last pass of ours before it.
//
// An indicative planning aid built from open sources, not an official SATRAN product.
// Sites stay in the browser (local storage, files the user exports): they are never
// sent to the server. Pure code (no DOM, no Cesium): the worker imports it too.

import type { SpaceObject } from "./catalog";
import type { SensorId, SensorKind } from "./sensor";

const DEG = Math.PI / 180;

// ---------------------------------------------------------------- satellites

export type SatranKind = "optical" | "sar" | "sigint" | "ew";
export const SATRAN_KINDS: SatranKind[] = ["optical", "sar", "sigint", "ew"];
export const KIND_LABEL: Record<SatranKind, string> = { optical: "Optical", sar: "Radar (SAR)", sigint: "SIGINT", ew: "Early warning" };
export const KIND_SHORT: Record<SatranKind, string> = { optical: "EO", sar: "SAR", sigint: "SIG", ew: "EW" };
/** Checked as a categorical palette on the dark surface (lightness band, colour-vision separation of all pairs). */
export const KIND_HEX: Record<SatranKind, string> = { optical: "#c48f12", sar: "#d0609f", sigint: "#2a93e8", ew: "#3fae5a" };

export type OperatorClass = "military" | "commercial" | "civil" | "academic";
export const OPERATOR_CLASSES: OperatorClass[] = ["military", "commercial", "civil", "academic"];
export const CLASS_LABEL: Record<OperatorClass, string> = { military: "Military", commercial: "Commercial", civil: "Civil", academic: "Academic" };

/** GCAT categories of interest, most specific first. */
const CATEGORY_KIND: Record<string, SatranKind> = { "IMG-R": "sar", IMG: "optical", SIG: "sigint", EW: "ew" };

/** The kind of a GCAT category ("IMG", "IMG-R/TECH", "SIG?", …), or null. */
export function kindOfCategory(category: string): SatranKind | null {
  for (const part of category.split("/")) {
    const k = CATEGORY_KIND[part.replace(/[?*]+$/, "")];
    if (k) return k;
  }
  return null;
}

/** GCAT class letters: D defence, B business, C civil, A amateur/academic (two letters: dual use). */
export function operatorClass(cls: string): OperatorClass {
  if (cls.includes("D")) return "military";
  if (cls.includes("B")) return "commercial";
  if (cls.includes("C")) return "civil";
  return "academic";
}

/** The payload list kept on the server: GCAT payloads that image, listen or warn, still operating. */
export interface SatranPayloadList {
  version: 1;
  /** When this site downloaded it (ISO). */
  generated: string;
  /** GCAT's own "Updated" date from the file header, if found. */
  gcatUpdated: string | null;
  source: string;
  /** [NORAD number, GCAT class, GCAT category, programme] */
  rows: [number, string, string, string][];
}

/** A satellite that can be selected in the tab: a GCAT payload with current elements. */
export interface SatranSat {
  i: number; // catalogue index
  norad: number;
  kind: SatranKind;
  cls: OperatorClass;
  /** GCAT marks the category as uncertain ("?"). */
  uncertain: boolean;
  program: string;
  country: string; // Space-Track owner code
  /** The user's own settings for this satellite (kept in the browser): its model values. */
  own?: Partial<SatranModel>;
  /** Included whatever the filter (the user's choice), possibly not in GCAT's list. */
  always?: boolean;
}

/** The payloads of the list that are in the loaded catalogue (by NORAD number). */
export function buildCandidates(list: SatranPayloadList | null, objects: SpaceObject[]): SatranSat[] {
  if (!list) return [];
  const byNorad = new Map<number, SpaceObject>();
  for (const o of objects) byNorad.set(o.norad, o);
  const out: SatranSat[] = [];
  for (const [norad, cls, cat, program] of list.rows) {
    const o = byNorad.get(norad);
    const kind = kindOfCategory(cat);
    if (!o || !kind) continue;
    out.push({ i: o.index, norad, kind, cls: operatorClass(cls), uncertain: cat.includes("?"), program, country: o.country });
  }
  return out;
}

export interface SatranFilter {
  kinds: SatranKind[];
  classes: OperatorClass[];
  /** Owner codes to include; empty: all owners. */
  countries: string[];
  /** Include payloads whose GCAT category is marked uncertain. */
  uncertain: boolean;
}

export const DEFAULT_SATRAN_FILTER: SatranFilter = { kinds: ["optical", "sar"], classes: ["military"], countries: [], uncertain: true };

export function applyFilter(cands: SatranSat[], f: SatranFilter, ignore?: "countries"): SatranSat[] {
  const countries = ignore === "countries" || !f.countries.length ? null : new Set(f.countries);
  return cands.filter(
    (s) => f.kinds.includes(s.kind) && f.classes.includes(s.cls) && (f.uncertain || !s.uncertain) && (!countries || countries.has(s.country))
  );
}

// ------------------------------------------------------------------- sensors

/** Generic sensor models: when a satellite of a kind can observe a site. */
export interface SatranModel {
  /** Optical: largest off-nadir pointing angle (deg). */
  opticalOffNadirDeg: number;
  /** Optical: the Sun at least this high at the site (deg). */
  opticalMinSunDeg: number;
  /** Radar: incidence angles at the site (deg); 90° − elevation. */
  sarIncidenceMinDeg: number;
  sarIncidenceMaxDeg: number;
  /** SIGINT and early warning: lowest elevation seen from the site (deg). */
  sigintMinElDeg: number;
  ewMinElDeg: number;
  /** Added before and after every window for orbit errors (s). */
  marginS: number;
}

export const DEFAULT_SATRAN_MODEL: SatranModel = {
  opticalOffNadirDeg: 45,
  opticalMinSunDeg: 10,
  sarIncidenceMinDeg: 15,
  sarIncidenceMaxDeg: 50,
  sigintMinElDeg: 5,
  ewMinElDeg: 0,
  marginS: 60,
};

/**
 * Earth central angle (rad) between a site (geocentric radius rs) and the edge of
 * the region where a satellite at radius rsat appears at elevation `el` (rad) or higher.
 */
export function centralAngle(rs: number, rsat: number, el: number): number {
  return Math.acos(Math.min(1, (rs / rsat) * Math.cos(el))) - el;
}

/**
 * Lowest and highest elevation (rad) at which a satellite of this kind observes a
 * site, written to `out` (no allocation: the scan calls this millions of times).
 */
export function elevationWindow(kind: SatranKind, m: SatranModel, rs: number, rsat: number, out: Float64Array | number[] = [0, 0]) {
  out[1] = Math.PI / 2;
  if (kind === "optical") {
    // Off-nadir angle η and elevation e: (rsat/rs)·sin η = cos e.
    const x = (rsat / rs) * Math.sin(m.opticalOffNadirDeg * DEG);
    out[0] = x >= 1 ? 0 : Math.acos(x);
  } else if (kind === "sar") {
    out[0] = (90 - m.sarIncidenceMaxDeg) * DEG;
    out[1] = (90 - m.sarIncidenceMinDeg) * DEG;
  } else {
    out[0] = (kind === "sigint" ? m.sigintMinElDeg : m.ewMinElDeg) * DEG;
  }
  return out;
}

/**
 * How far (rad of Earth central angle) the site's disc is inside the region a
 * satellite can observe: > 0 when it can observe some of it. psi: angle between
 * satellite and site centre; discRad: the site's radius as a central angle.
 * A highest elevation below 90° (radar) leaves a hole around the nadir point.
 */
export function accessMargin(psi: number, rs: number, rsat: number, lo: number, hi: number, discRad: number): number {
  const outer = centralAngle(rs, rsat, lo) + discRad - psi;
  if (hi >= Math.PI / 2 - 1e-9) return outer;
  const inner = centralAngle(rs, rsat, hi) - discRad;
  return inner > 0 ? Math.min(outer, psi - inner) : outer;
}

// --------------------------------------------------------------------- sites

export interface SatranSite {
  id: string;
  name: string;
  latDeg: number;
  lonDeg: number;
  /** The site counts as observed when any point within this radius can be (km). */
  radiusKm: number;
  enabled: boolean;
  /** A whole country instead of a point: its unit id in lib/geo/countries.ts ("BE"); lat/lon its centre. */
  area?: string;
  /** With `area`: only its largest part (the mainland: no islands or overseas parts). */
  mainOnly?: boolean;
}

export const SITES_KEY = "ssc-satran-sites-v1";
export const MAX_SITES = 20;
const FILE_KIND = "sscesium-satran-sites";

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Valid sites from untrusted JSON (a file or local storage); throws when there are none. */
export function parseSites(value: unknown): SatranSite[] {
  const list = Array.isArray(value) ? value : value && typeof value === "object" && Array.isArray((value as { sites?: unknown }).sites) ? (value as { sites: unknown[] }).sites : null;
  if (!list) throw new Error("No list of sites in this file");
  const out: SatranSite[] = [];
  for (const s of list) {
    if (!s || typeof s !== "object") continue;
    const o = s as Record<string, unknown>;
    const lat = o.latDeg ?? o.lat;
    const lon = o.lonDeg ?? o.lon;
    if (!finite(lat) || !finite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const radius = finite(o.radiusKm) ? Math.min(500, Math.max(0, o.radiusKm)) : 0;
    const name = typeof o.name === "string" && o.name.trim() ? o.name.trim().slice(0, 60) : `Site ${out.length + 1}`;
    const site: SatranSite = { id: typeof o.id === "string" && o.id ? o.id.slice(0, 40) : newSiteId(), name, latDeg: lat, lonDeg: lon, radiusKm: radius, enabled: o.enabled !== false };
    if (typeof o.area === "string" && /^[A-Za-z0-9-]{1,12}$/.test(o.area)) {
      site.area = o.area;
      site.radiusKm = 0;
      if (o.mainOnly === true) site.mainOnly = true;
    }
    out.push(site);
    if (out.length >= MAX_SITES) break;
  }
  if (!out.length) throw new Error("No valid sites (each needs a latitude and a longitude)");
  return out;
}

export function sitesFile(sites: SatranSite[]): string {
  return JSON.stringify({ kind: FILE_KIND, version: 1, exported: new Date().toISOString(), sites }, null, 2);
}

export const newSiteId = () => `s${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

// ------------------------------------------------------------------- windows

/** A time a satellite can observe a site (from the scan, without the margin). */
export interface SatranWindow {
  i: number; // catalogue index
  site: number; // index in the scan's site list
  startMs: number;
  endMs: number;
  /** At the site centre, over the window. */
  maxElDeg: number;
  tMaxMs: number;
  azStartDeg: number;
  azEndDeg: number;
  minRangeKm: number;
}

/** A window with the margin added: a..b, clamped to the scan span. */
export interface MarginWindow extends SatranWindow {
  a: number;
  b: number;
  kind: SatranKind;
}

/** One of our sensors, as scanned (with the Sensor tab's settings of the time). */
export interface SatranSensor {
  id: SensorId;
  /** "Elsenborn" */
  name: string;
  kind: SensorKind;
  latDeg: number;
  lonDeg: number;
  /** Scan steps with the site dark enough to observe (every step for a radar). */
  darkSteps: number;
  steps: number;
  /** A telescope staring at the zenith: its narrow field is crossed in seconds, faster than the scan step. */
  staring: boolean;
}

/** A pass of a selected satellite through the detection model of one of our sensors. */
export interface SatranPass {
  i: number; // catalogue index
  sensor: number; // index in result.sensors
  startMs: number;
  endMs: number;
  maxElDeg: number;
  tMaxMs: number;
  azStartDeg: number;
  azEndDeg: number;
  minRangeKm: number;
  /** Optical: the brightest apparent magnitude (NaN without photometry); radar: the best margin above the detection threshold (dB). */
  best: number;
}

/** Detections less than this apart are one pass (a radar's zenith keyhole, a flicker at the brightness limit). */
export const PASS_MERGE_MS = 120e3;

export interface SatranResult {
  t0: number;
  t1: number;
  stepS: number;
  sites: SatranSite[];
  sats: SatranSat[];
  model: SatranModel;
  windows: SatranWindow[];
  sensors: SatranSensor[];
  passes: SatranPass[];
  computedMs: number;
  durationMs: number;
}

export function withMargin(r: SatranResult): MarginWindow[] {
  const sat = new Map(r.sats.map((s) => [s.i, s]));
  return r.windows
    .map((w) => {
      const s = sat.get(w.i);
      const m = (s?.own?.marginS ?? r.model.marginS) * 1000;
      return { ...w, a: Math.floor(Math.max(r.t0, w.startMs - m)), b: Math.ceil(Math.min(r.t1, w.endMs + m)), kind: s?.kind ?? "optical" };
    })
    .sort((x, y) => x.a - y.a || x.b - y.b);
}

/** Sorted, merged intervals. */
export function union(list: [number, number][]): [number, number][] {
  const s = list.slice().sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const [a, b] of s) {
    const l = out[out.length - 1];
    if (l && a <= l[1]) l[1] = Math.max(l[1], b);
    else out.push([a, b]);
  }
  return out;
}

export interface SiteSummary {
  windows: number;
  byKind: Record<SatranKind, number>;
  satellites: number;
  /** Fraction of the span with at least one window (with margins). */
  coveredFraction: number;
  /** Gaps of at least the minimum length, within the span. */
  free: [number, number][];
  longestGapMs: number;
}

export function siteSummary(ws: MarginWindow[], t0: number, t1: number, minFreeMs: number): SiteSummary {
  const byKind: Record<SatranKind, number> = { optical: 0, sar: 0, sigint: 0, ew: 0 };
  for (const w of ws) byKind[w.kind]++;
  const busy = union(ws.map((w) => [w.a, w.b]));
  let covered = 0;
  const free: [number, number][] = [];
  let longest = 0;
  let prev = t0;
  for (const [a, b] of busy) {
    covered += b - a;
    if (a - prev > longest) longest = a - prev;
    if (a - prev >= minFreeMs) free.push([prev, a]);
    prev = b;
  }
  if (t1 - prev > longest) longest = t1 - prev;
  if (t1 - prev >= minFreeMs) free.push([prev, t1]);
  return { windows: ws.length, byKind, satellites: new Set(ws.map((w) => w.i)).size, coveredFraction: covered / Math.max(1, t1 - t0), free, longestGapMs: longest };
}

const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
export const compass = (azDeg: number) => (Number.isFinite(azDeg) ? COMPASS[Math.round((((azDeg % 360) + 360) % 360) / 45) % 8] : "—");

const csvCell = (v: string | number) => {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");

/** The windows as CSV (made in the browser; nothing is uploaded). */
export function windowsCsv(r: SatranResult, ws: MarginWindow[], objects: SpaceObject[], before?: (PassWindow | null)[]): string {
  const sat = new Map(r.sats.map((s) => [s.i, s]));
  const m = r.model;
  const lines = [
    `# SATRAN windows (indicative, from open sources: GCAT payload purposes, Space-Track elements, SGP4). Not an official SATRAN product.`,
    `# Span ${iso(r.t0)} to ${iso(r.t1)}, step ${r.stepS} s, margin ±${m.marginS} s (satellites with their own settings: theirs). For a country, the elevation, directions and range are seen from its centre, and the Sun is taken beneath the satellite. Optical: off-nadir ≤ ${m.opticalOffNadirDeg}°, Sun ≥ ${m.opticalMinSunDeg}° at the site. Radar: incidence ${m.sarIncidenceMinDeg}–${m.sarIncidenceMaxDeg}°. SIGINT: elevation ≥ ${m.sigintMinElDeg}°. Early warning: elevation ≥ ${m.ewMinElDeg}°.`,
    [
      "site",
      "site_lat",
      "site_lon",
      "site_country",
      "satellite",
      "norad",
      "cospar",
      "type",
      "operator",
      "owner",
      "programme",
      "start_utc",
      "end_utc",
      "duration_s",
      "access_start_utc",
      "access_end_utc",
      "max_elevation_deg",
      "max_elevation_utc",
      "from_az_deg",
      "to_az_deg",
      "min_range_km",
      "own_pass_sensor",
      "own_pass_end_utc",
      "own_pass_lead_min",
    ].join(","),
  ];
  ws.forEach((w, k) => {
    const s = sat.get(w.i);
    const o = objects[w.i];
    const site = r.sites[w.site];
    if (!s || !site) return;
    const own = before?.[k] ?? null;
    lines.push(
      [
        site.name,
        site.latDeg.toFixed(4),
        site.lonDeg.toFixed(4),
        site.area ? `${site.area}${site.mainOnly ? " (main territory)" : ""}` : "",
        o?.name ?? "",
        s.norad,
        o?.cospar ?? "",
        KIND_LABEL[s.kind],
        CLASS_LABEL[s.cls],
        s.country,
        s.program,
        iso(w.a),
        iso(w.b),
        Math.round((w.b - w.a) / 1000),
        iso(w.startMs),
        iso(w.endMs),
        w.maxElDeg.toFixed(1),
        iso(w.tMaxMs),
        Math.round(w.azStartDeg),
        Math.round(w.azEndDeg),
        Math.round(w.minRangeKm),
        own ? (r.sensors[own.sensor]?.name ?? "") : "",
        own ? iso(own.b) : "",
        own ? Math.round((w.a - own.b) / 60e3) : "",
      ]
        .map(csvCell)
        .join(",")
    );
  });
  return lines.join("\n") + "\n";
}

// ------------------------------------------------ our sensors on their satellites

/** A pass as the panel, the globe and the time bar use it; `site` indexes the sensors shown. */
export interface PassWindow extends SatranPass {
  a: number;
  b: number;
  kind: SatranKind;
  site: number;
}

/** The passes of the sensors shown (in result order), sorted by start. */
export function passWindows(r: SatranResult, shown: SensorId[]): PassWindow[] {
  const slot = new Map<number, number>();
  r.sensors.forEach((s, k) => {
    if (shown.includes(s.id)) slot.set(k, slot.size);
  });
  const kind = new Map(r.sats.map((s) => [s.i, s.kind]));
  const out: PassWindow[] = [];
  for (const p of r.passes) {
    const j = slot.get(p.sensor);
    if (j === undefined) continue;
    out.push({ ...p, a: p.startMs, b: p.endMs, kind: kind.get(p.i) ?? "optical", site: j });
  }
  return out.sort((x, y) => x.a - y.a || x.b - y.b);
}

export interface TrackSummary {
  passes: number;
  /** Per sensor of the result: passes and satellites passing (0 for those not shown). */
  perSensor: { passes: number; satellites: number }[];
  /** Selected satellites with at least one pass of the sensors shown. */
  observed: number;
  /** Catalogue indices of the selected satellites with none. */
  never: number[];
  /** Over the observed satellites: the median of their longest time without a pass (span edges included). */
  medianLongestGapMs: number;
  medianPassesPerDay: number;
}

const median = (v: number[]) => {
  if (!v.length) return NaN;
  const s = v.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function trackSummary(r: SatranResult, ps: PassWindow[]): TrackSummary {
  const perSensor = r.sensors.map(() => ({ passes: 0, satellites: 0 }));
  const satsBySensor = r.sensors.map(() => new Set<number>());
  const bySat = new Map<number, PassWindow[]>();
  for (const p of ps) {
    perSensor[p.sensor].passes++;
    satsBySensor[p.sensor].add(p.i);
    let l = bySat.get(p.i);
    if (!l) bySat.set(p.i, (l = []));
    l.push(p);
  }
  satsBySensor.forEach((set, k) => (perSensor[k].satellites = set.size));
  const days = Math.max(1e-9, (r.t1 - r.t0) / 86400e3);
  const gaps: number[] = [];
  const rates: number[] = [];
  for (const l of bySat.values()) {
    let prev = r.t0;
    let longest = 0;
    for (const [a, b] of union(l.map((p) => [p.a, p.b]))) {
      longest = Math.max(longest, a - prev);
      prev = Math.max(prev, b);
    }
    gaps.push(Math.max(longest, r.t1 - prev));
    rates.push(l.length / days);
  }
  return {
    passes: ps.length,
    perSensor,
    observed: bySat.size,
    never: r.sats.filter((s) => !bySat.has(s.i)).map((s) => s.i),
    medianLongestGapMs: median(gaps),
    medianPassesPerDay: median(rates),
  };
}

/** Time to process an observation and pass the warning on: a pass ending closer to the window does not count. */
export const MIN_LEAD_MS = 10 * 60e3;

/**
 * For each warning window: the last pass of ours of the same satellite that ended at least
 * MIN_LEAD_MS before the window (its start, margin included), or null.
 */
export function ownPassBefore(ws: MarginWindow[], ps: PassWindow[]): (PassWindow | null)[] {
  const bySat = new Map<number, PassWindow[]>();
  for (const p of ps) {
    let l = bySat.get(p.i);
    if (!l) bySat.set(p.i, (l = []));
    l.push(p);
  }
  for (const l of bySat.values()) l.sort((x, y) => x.b - y.b);
  return ws.map((w) => {
    const l = bySat.get(w.i);
    if (!l) return null;
    const limit = w.a - MIN_LEAD_MS;
    let lo = 0;
    let hi = l.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (l[mid].b <= limit) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 ? l[lo - 1] : null;
  });
}

export interface AheadSummary {
  /** The site's windows starting at least `freshMs` into the span (for earlier ones the span does not reach back far enough). */
  counted: number;
  /** Of those, the windows with a pass of ours that ended MIN_LEAD_MS to `freshMs` before. */
  fresh: number;
  /** Median time from the end of that pass to the window. */
  medianLeadMs: number;
}

export function aheadSummary(ws: MarginWindow[], before: (PassWindow | null)[], t0: number, freshMs: number, site: number): AheadSummary {
  let counted = 0;
  const leads: number[] = [];
  ws.forEach((w, k) => {
    if (w.site !== site || w.a < t0 + freshMs) return;
    counted++;
    const p = before[k];
    if (p && w.a - p.b <= freshMs) leads.push(w.a - p.b);
  });
  return { counted, fresh: leads.length, medianLeadMs: median(leads) };
}

/** The passes as CSV (made in the browser; nothing is uploaded). */
export function passesCsv(r: SatranResult, ps: PassWindow[], objects: SpaceObject[]): string {
  const sat = new Map(r.sats.map((s) => [s.i, s]));
  const names = r.sensors.map((s) => s.name).join(", ");
  const lines = [
    `# Passes of the selected satellites through our sensors' detection models (${names}, with the Sensor tab's settings). Simulated from open sources (GCAT purposes, Space-Track elements, SGP4): not real observations, not an official SATRAN product.`,
    `# Span ${iso(r.t0)} to ${iso(r.t1)}, step ${r.stepS} s; detections less than ${PASS_MERGE_MS / 1000} s apart are one pass.`,
    [
      "sensor",
      "sensor_type",
      "satellite",
      "norad",
      "cospar",
      "type",
      "operator",
      "owner",
      "programme",
      "start_utc",
      "end_utc",
      "duration_s",
      "max_elevation_deg",
      "max_elevation_utc",
      "from_az_deg",
      "to_az_deg",
      "min_range_km",
      "brightest_magnitude",
      "radar_margin_db",
    ].join(","),
  ];
  for (const p of ps) {
    const s = sat.get(p.i);
    const o = objects[p.i];
    const sensor = r.sensors[p.sensor];
    if (!s || !sensor) continue;
    const radar = sensor.kind === "radar";
    lines.push(
      [
        sensor.name,
        sensor.kind,
        o?.name ?? "",
        s.norad,
        o?.cospar ?? "",
        KIND_LABEL[s.kind],
        CLASS_LABEL[s.cls],
        s.country,
        s.program,
        iso(p.a),
        iso(p.b),
        Math.round((p.b - p.a) / 1000),
        p.maxElDeg.toFixed(1),
        iso(p.tMaxMs),
        Math.round(p.azStartDeg),
        Math.round(p.azEndDeg),
        Math.round(p.minRangeKm),
        !radar && Number.isFinite(p.best) ? p.best.toFixed(1) : "",
        radar && Number.isFinite(p.best) ? p.best.toFixed(1) : "",
      ]
        .map(csvCell)
        .join(",")
    );
  }
  return lines.join("\n") + "\n";
}

/** Scan step for a span: windows shorter than about a step can be missed. */
export const scanStepS = (spanMs: number) => (spanMs <= 72 * 3600e3 ? 10 : 15);

// ------------------------------------------------- settings kept in the browser

export const SATRAN_SETTINGS_KEY = "ssc-satran-settings-v1";

const clampNum = (v: unknown, lo: number, hi: number, dflt: number) => (finite(v) ? Math.min(hi, Math.max(lo, v)) : dflt);

/** A filter from untrusted JSON (local storage), defaults where invalid. */
export function sanitizeFilter(v: unknown): SatranFilter {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const arr = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : null);
  const kinds = arr(o.kinds)?.filter((k): k is SatranKind => (SATRAN_KINDS as string[]).includes(k));
  const classes = arr(o.classes)?.filter((c): c is OperatorClass => (OPERATOR_CLASSES as string[]).includes(c));
  return {
    kinds: kinds ?? DEFAULT_SATRAN_FILTER.kinds,
    classes: classes ?? DEFAULT_SATRAN_FILTER.classes,
    countries: (arr(o.countries) ?? []).map((c) => c.slice(0, 8)).slice(0, 40),
    uncertain: typeof o.uncertain === "boolean" ? o.uncertain : DEFAULT_SATRAN_FILTER.uncertain,
  };
}

export function sanitizeModel(v: unknown): SatranModel {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const d = DEFAULT_SATRAN_MODEL;
  const incMin = clampNum(o.sarIncidenceMinDeg, 5, 40, d.sarIncidenceMinDeg);
  return {
    opticalOffNadirDeg: clampNum(o.opticalOffNadirDeg, 10, 60, d.opticalOffNadirDeg),
    opticalMinSunDeg: clampNum(o.opticalMinSunDeg, -6, 30, d.opticalMinSunDeg),
    sarIncidenceMinDeg: incMin,
    sarIncidenceMaxDeg: Math.max(incMin + 5, clampNum(o.sarIncidenceMaxDeg, 20, 70, d.sarIncidenceMaxDeg)),
    sigintMinElDeg: clampNum(o.sigintMinElDeg, 0, 30, d.sigintMinElDeg),
    ewMinElDeg: clampNum(o.ewMinElDeg, 0, 30, d.ewMinElDeg),
    marginS: clampNum(o.marginS, 0, 300, d.marginS),
  };
}

/** What a result depends on: a different key means the result is out of date. `sensors`: our sensors' settings. */
export function inputKey(sites: SatranSite[], sats: SatranSat[], model: SatranModel, spanH: number, sensors: unknown): string {
  const on = sites.filter((s) => s.enabled).map((s) => `${s.latDeg},${s.lonDeg},${s.radiusKm},${s.area ?? ""},${s.mainOnly ? 1 : 0}`);
  let h = 0;
  for (const s of sats) h = (Math.imul(h, 31) + s.i) | 0;
  const own = sats.filter((s) => s.own || s.always).map((s) => [s.i, s.kind, s.own ?? null]);
  return JSON.stringify([on, sats.length, h, model, spanH, sensors, own, sats.map((s) => s.kind[0]).join("")]);
}

// ------------------------------------------- the user's own settings per satellite

/**
 * The user's assessment of one satellite, kept in this browser only (local storage and
 * files the user exports), never sent to the server: include or exclude it, its type, and
 * its own model values (unset: the generic ones).
 */
export interface SatOverride {
  norad: number;
  /** "gcat": as GCAT and the filter say; "always": included whatever the filter; "never": left out. */
  use: "gcat" | "always" | "never";
  /** Type, if not GCAT's (needed for a satellite not in GCAT's list). */
  kind?: SatranKind;
  model?: Partial<SatranModel>;
  note?: string;
}

export const OVERRIDES_KEY = "ssc-satran-satellites-v1";
export const MAX_OVERRIDES = 300;
const OVERRIDES_FILE_KIND = "sscesium-satran-satellites";

/** Valid satellite settings from untrusted JSON (a file or local storage). */
export function parseOverrides(value: unknown): SatOverride[] {
  const list = Array.isArray(value)
    ? value
    : value && typeof value === "object" && Array.isArray((value as { satellites?: unknown }).satellites)
      ? (value as { satellites: unknown[] }).satellites
      : null;
  if (!list) throw new Error("No list of satellites in this file");
  const out = new Map<number, SatOverride>();
  for (const x of list) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, unknown>;
    if (!finite(o.norad) || o.norad < 1 || o.norad > 999999 || !Number.isInteger(o.norad)) continue;
    const use = o.use === "always" || o.use === "never" ? o.use : "gcat";
    const v: SatOverride = { norad: o.norad, use };
    if (typeof o.kind === "string" && (SATRAN_KINDS as string[]).includes(o.kind)) v.kind = o.kind as SatranKind;
    if (o.model && typeof o.model === "object") {
      const full = sanitizeModel(o.model);
      const raw = o.model as Record<string, unknown>;
      const m: Partial<SatranModel> = {};
      for (const k of Object.keys(DEFAULT_SATRAN_MODEL) as (keyof SatranModel)[]) if (finite(raw[k])) m[k] = full[k];
      if (Object.keys(m).length) v.model = m;
    }
    if (typeof o.note === "string" && o.note.trim()) v.note = o.note.trim().slice(0, 200);
    out.set(v.norad, v);
    if (out.size >= MAX_OVERRIDES) break;
  }
  return Array.from(out.values());
}

export function overridesFile(list: SatOverride[]): string {
  return JSON.stringify({ kind: OVERRIDES_FILE_KIND, version: 1, exported: new Date().toISOString(), satellites: list }, null, 2);
}

/** Does the setting change anything? (An empty one is removed.) */
export const overrideIsEmpty = (o: SatOverride) => o.use === "gcat" && !o.kind && !o.model && !o.note;

/**
 * The candidates with the user's settings: their type and model values, the excluded ones
 * left out, and the satellites to include always added (from the catalogue when they are not
 * in GCAT's list: type as set, optical if none).
 */
export function effectiveCandidates(cands: SatranSat[], overrides: SatOverride[], objects: SpaceObject[]): SatranSat[] {
  if (!overrides.length) return cands;
  const by = new Map(overrides.map((o) => [o.norad, o]));
  const out: SatranSat[] = [];
  const seen = new Set<number>();
  for (const c of cands) {
    const o = by.get(c.norad);
    seen.add(c.norad);
    if (!o) {
      out.push(c);
      continue;
    }
    if (o.use === "never") continue;
    out.push({ ...c, kind: o.kind ?? c.kind, own: o.model, always: o.use === "always" });
  }
  const missing = overrides.filter((o) => o.use === "always" && !seen.has(o.norad));
  if (missing.length) {
    const byNorad = new Map<number, SpaceObject>();
    for (const x of objects) byNorad.set(x.norad, x);
    for (const o of missing) {
      const x = byNorad.get(o.norad);
      if (!x) continue;
      out.push({ i: x.index, norad: o.norad, kind: o.kind ?? "optical", cls: "military", uncertain: false, program: "", country: x.country, own: o.model, always: true });
    }
  }
  return out;
}

/** The filter's satellites, plus those to include always. */
export function selectSats(cands: SatranSat[], f: SatranFilter): SatranSat[] {
  const picked = applyFilter(cands, f);
  const has = new Set(picked.map((s) => s.i));
  for (const c of cands) if (c.always && !has.has(c.i)) picked.push(c);
  return picked;
}

/** A setting in words, for lists. */
export function overrideSummary(o: SatOverride): string {
  const parts: string[] = [];
  if (o.use === "never") parts.push("left out");
  if (o.use === "always") parts.push("always included");
  if (o.kind) parts.push(`as ${KIND_LABEL[o.kind]}`);
  const m = o.model ?? {};
  if (m.opticalOffNadirDeg !== undefined) parts.push(`off-nadir ≤ ${m.opticalOffNadirDeg}°`);
  if (m.opticalMinSunDeg !== undefined) parts.push(`Sun ≥ ${m.opticalMinSunDeg}°`);
  if (m.sarIncidenceMinDeg !== undefined || m.sarIncidenceMaxDeg !== undefined)
    parts.push(`incidence ${m.sarIncidenceMinDeg ?? "…"}–${m.sarIncidenceMaxDeg ?? "…"}°`);
  if (m.sigintMinElDeg !== undefined) parts.push(`SIGINT elevation ≥ ${m.sigintMinElDeg}°`);
  if (m.ewMinElDeg !== undefined) parts.push(`EW elevation ≥ ${m.ewMinElDeg}°`);
  if (m.marginS !== undefined) parts.push(`margin ±${m.marginS} s`);
  if (o.note) parts.push(`“${o.note}”`);
  return parts.join(" · ") || "no change";
}

// ------------------------------------------------------- rings on the globe

/**
 * Median altitude (km) of the selected satellites of a kind below 2,000 km (the rings are
 * drawn for it), or null when there are none.
 */
export function referenceAltitudeKm(sats: SatranSat[], objects: SpaceObject[], kind: SatranKind | null): number | null {
  const alts: number[] = [];
  for (const s of sats) {
    if (kind && s.kind !== kind) continue;
    const o = objects[s.i];
    if (!o) continue;
    const h = (o.perigeeKm + o.apogeeKm) / 2;
    if (h > 100 && h < 2000) alts.push(h);
  }
  return alts.length ? median(alts) : null;
}

const R_SPHERE = 6371.0088;

/**
 * Where a satellite of this kind at `altKm` must be to observe a point site: the point
 * beneath it within `outerRad` of the site (Earth central angle), and for radar beyond
 * `innerRad`. Spherical Earth, as the scan.
 */
export function accessRing(kind: SatranKind, m: SatranModel, altKm: number): { outerRad: number; innerRad: number } {
  const rs = R_SPHERE;
  const rsat = R_SPHERE + altKm;
  const w = elevationWindow(kind, m, rs, rsat, [0, 0]);
  return { outerRad: centralAngle(rs, rsat, w[0]), innerRad: w[1] < Math.PI / 2 - 1e-9 ? centralAngle(rs, rsat, w[1]) : 0 };
}

/** The same for one of our sensors: its elevation limits and its largest range (geometry only). */
export function sensorRing(minElDeg: number, maxElDeg: number, maxRangeKm: number, altKm: number): { outerRad: number; innerRad: number } {
  const rs = R_SPHERE;
  const rsat = R_SPHERE + altKm;
  const byEl = centralAngle(rs, rsat, minElDeg * DEG);
  // Range limit: law of cosines in the triangle centre, site, satellite.
  const c = (rs * rs + rsat * rsat - maxRangeKm * maxRangeKm) / (2 * rs * rsat);
  const byRange = c >= 1 ? 0 : c <= -1 ? Math.PI : Math.acos(c);
  return { outerRad: Math.min(byEl, byRange), innerRad: maxElDeg < 90 ? centralAngle(rs, rsat, maxElDeg * DEG) : 0 };
}

// ------------------------------------------------------------ calendar files

const icsTime = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsText = (t: string) => t.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** Folds a content line at 75 octets (RFC 5545), counting UTF-8 bytes. */
export function icsFold(line: string): string {
  const enc = new TextEncoder();
  const out: string[] = [];
  let cur = "";
  let bytes = 0;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (bytes + b > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = "";
      bytes = 0;
    }
    cur += ch;
    bytes += b;
  }
  out.push(cur);
  return out.join("\r\n ");
}

export interface IcsEvent {
  uid: string;
  start: number;
  end: number;
  summary: string;
  description: string;
  categories: string[];
}

/** An iCalendar file (made in the browser; nothing is uploaded). Events do not block time (TRANSP). */
export function icsFile(calName: string, events: IcsEvent[], stampMs = Date.now()): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//SSCesium//SATRAN (indicative)//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${icsText(calName)}`,
  ];
  const stamp = icsTime(stampMs);
  for (const e of events) {
    lines.push(
      "BEGIN:VEVENT",
      `UID:${e.uid}`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${icsTime(e.start)}`,
      `DTEND:${icsTime(Math.max(e.end, e.start + 1000))}`,
      `SUMMARY:${icsText(e.summary)}`,
      `DESCRIPTION:${icsText(e.description)}`,
      `CATEGORIES:${e.categories.map(icsText).join(",")}`,
      "TRANSP:TRANSPARENT",
      "END:VEVENT"
    );
  }
  lines.push("END:VCALENDAR");
  return lines.map(icsFold).join("\r\n") + "\r\n";
}

const NOTICE = "Indicative, from open sources (GCAT purposes, Space-Track elements, SGP4, generic sensor models); not an official SATRAN product.";
const hm = (ms: number) => new Date(ms).toISOString().slice(11, 16);

/** The warning windows as calendar events. */
export function windowsIcs(r: SatranResult, ws: MarginWindow[], objects: SpaceObject[], before?: (PassWindow | null)[]): IcsEvent[] {
  const sat = new Map(r.sats.map((s) => [s.i, s]));
  const out: IcsEvent[] = [];
  ws.forEach((w, k) => {
    const s = sat.get(w.i);
    const site = r.sites[w.site];
    if (!s || !site) return;
    const name = objects[w.i]?.name ?? `NORAD ${s.norad}`;
    const own = before?.[k] ?? null;
    out.push({
      uid: `satran-w-${s.norad}-${site.id}-${w.a}@sscesium`,
      start: w.a,
      end: w.b,
      summary: `${name} (${KIND_SHORT[s.kind]}) over ${site.name}`,
      description: [
        `${KIND_LABEL[s.kind]} satellite ${name} (NORAD ${s.norad}), ${CLASS_LABEL[s.cls].toLowerCase()}, owner ${s.country || "?"}${s.program ? `, ${s.program}` : ""}.`,
        `Can observe ${site.name} ${hm(w.startMs)}–${hm(w.endMs)} UTC, highest ${Math.round(w.maxElDeg)}° at ${hm(w.tMaxMs)} UTC, from ${compass(w.azStartDeg)} to ${compass(w.azEndDeg)}; the event adds the margin of ±${s.own?.marginS ?? r.model.marginS} s.`,
        own ? `Our last pass before: ${r.sensors[own.sensor]?.name ?? ""}, ended ${hm(own.b)} UTC.` : "",
        NOTICE,
      ]
        .filter(Boolean)
        .join("\n"),
      categories: ["SATRAN", KIND_SHORT[s.kind]],
    });
  });
  return out;
}

/** The free periods of the sites (gaps of at least `minFreeMs`) as calendar events; `onlySite` ≥ 0 for one site. */
export function freeIcs(r: SatranResult, ws: MarginWindow[], minFreeMs: number, from: number, onlySite = -1): IcsEvent[] {
  const out: IcsEvent[] = [];
  r.sites.forEach((site, j) => {
    if (onlySite >= 0 && j !== onlySite) return;
    const sum = siteSummary(
      ws.filter((w) => w.site === j),
      r.t0,
      r.t1,
      minFreeMs
    );
    for (const [a, b] of sum.free) {
      if (b <= from) continue;
      const start = Math.max(a, from);
      out.push({
        uid: `satran-f-${site.id}-${a}@sscesium`,
        start,
        end: b,
        summary: `Free: ${site.name} (${Math.round(((b - start) / 3600e3) * 10) / 10} h)`,
        description: `No window of the selected satellites over ${site.name} from ${hm(start)} to ${hm(b)} UTC (margins included). ${NOTICE}`,
        categories: ["SATRAN", "Free"],
      });
    }
  });
  return out;
}

/** Our sensors' passes as calendar events. */
export function passesIcs(r: SatranResult, ps: PassWindow[], objects: SpaceObject[]): IcsEvent[] {
  const sat = new Map(r.sats.map((s) => [s.i, s]));
  const out: IcsEvent[] = [];
  for (const p of ps) {
    const s = sat.get(p.i);
    const sensor = r.sensors[p.sensor];
    if (!s || !sensor) continue;
    const name = objects[p.i]?.name ?? `NORAD ${s.norad}`;
    const q = !Number.isFinite(p.best) ? "" : sensor.kind === "radar" ? `, best margin ${p.best.toFixed(0)} dB` : `, brightest magnitude ${p.best.toFixed(1)}`;
    out.push({
      uid: `satran-p-${s.norad}-${sensor.id}-${Math.round(p.a)}@sscesium`,
      start: p.a,
      end: p.b,
      summary: `${name} (${KIND_SHORT[s.kind]}) seen by ${sensor.name}`,
      description: `${KIND_LABEL[s.kind]} satellite ${name} (NORAD ${s.norad}), owner ${s.country || "?"}: through ${sensor.name}'s detection model ${hm(p.a)}–${hm(p.b)} UTC, highest ${Math.round(p.maxElDeg)}°, closest ${Math.round(p.minRangeKm)} km${q}. Simulated with the Sensor tab's model, not a real observation.`,
      categories: ["SATRAN", sensor.name],
    });
  }
  return out;
}
