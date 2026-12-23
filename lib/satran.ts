// SATRAN (satellite reconnaissance advance notice): when imaging, radar and
// signals-intelligence satellites can observe a site, and the gaps between.
//
// - Which satellites: GCAT's payload catalogue (J. McDowell, planet4589.org/space/gcat,
//   CC-BY-4.0) gives each payload's purpose (category) and operator (class); the
//   server keeps the payloads whose operations have not ended (lib/gcatServer.ts).
// - Their orbits: the Space-Track elements of the loaded catalogue (SGP4).
// - When they can observe a site: generic sensor models (below, editable in the
//   panel), evaluated in Web Workers (lib/satran.worker.ts, lib/satranScan.ts).
//
// An indicative planning aid built from open sources, not an official SATRAN product.
// Sites stay in the browser (local storage, files the user exports): they are never
// sent to the server. Pure code (no DOM, no Cesium): the worker imports it too.

import type { SpaceObject } from "./catalog";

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
    out.push({ id: typeof o.id === "string" && o.id ? o.id.slice(0, 40) : newSiteId(), name, latDeg: lat, lonDeg: lon, radiusKm: radius, enabled: o.enabled !== false });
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

export interface SatranResult {
  t0: number;
  t1: number;
  stepS: number;
  sites: SatranSite[];
  sats: SatranSat[];
  model: SatranModel;
  windows: SatranWindow[];
  computedMs: number;
  durationMs: number;
}

export function withMargin(r: SatranResult): MarginWindow[] {
  const m = r.model.marginS * 1000;
  const kind = new Map(r.sats.map((s) => [s.i, s.kind]));
  return r.windows
    .map((w) => ({ ...w, a: Math.floor(Math.max(r.t0, w.startMs - m)), b: Math.ceil(Math.min(r.t1, w.endMs + m)), kind: kind.get(w.i) ?? "optical" }))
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
export function windowsCsv(r: SatranResult, ws: MarginWindow[], objects: SpaceObject[]): string {
  const sat = new Map(r.sats.map((s) => [s.i, s]));
  const m = r.model;
  const lines = [
    `# SATRAN windows (indicative, from open sources: GCAT payload purposes, Space-Track elements, SGP4). Not an official SATRAN product.`,
    `# Span ${iso(r.t0)} to ${iso(r.t1)}, step ${r.stepS} s, margin ±${m.marginS} s. Optical: off-nadir ≤ ${m.opticalOffNadirDeg}°, Sun ≥ ${m.opticalMinSunDeg}° at the site. Radar: incidence ${m.sarIncidenceMinDeg}–${m.sarIncidenceMaxDeg}°. SIGINT: elevation ≥ ${m.sigintMinElDeg}°. Early warning: elevation ≥ ${m.ewMinElDeg}°.`,
    [
      "site",
      "site_lat",
      "site_lon",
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
    ].join(","),
  ];
  for (const w of ws) {
    const s = sat.get(w.i);
    const o = objects[w.i];
    const site = r.sites[w.site];
    if (!s || !site) continue;
    lines.push(
      [
        site.name,
        site.latDeg.toFixed(4),
        site.lonDeg.toFixed(4),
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

/** What a result depends on: a different key means the result is out of date. */
export function inputKey(sites: SatranSite[], sats: SatranSat[], model: SatranModel, spanH: number): string {
  const on = sites.filter((s) => s.enabled).map((s) => `${s.latDeg},${s.lonDeg},${s.radiusKm}`);
  let h = 0;
  for (const s of sats) h = (Math.imul(h, 31) + s.i) | 0;
  return JSON.stringify([on, sats.length, h, model, spanH]);
}
