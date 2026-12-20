// EU SST re-entry data: the shape the site stores and shows, and the
// conversion from the EU SST Service Provision API (v2.4) DTOs. Shared by the
// API routes (conversion) and the browser (types and helpers).
//
// API notes (checked against the live service):
//  - Times have no zone suffix ("2026-12-12T18:22:48.323"); they are UTC.
//    "0001-01-01T00:00:00" means "not set".
//  - Numbers may arrive as strings; the uncertainty is a string ("±159.0 min").
//  - The re-entry window is the nominal epoch ± the uncertainty.
//  - AOI codes come without dashes (PT20, ESCN), use UK for the United
//    Kingdom and NONEU when no EU area of interest is affected.
//  - Global-region overflights cover the whole window: together they give
//    time-tagged points on EU SST's predicted ground track.

import type { FragEvent } from "./fragmentation";

export type ReentryProductType = "report" | "30drl";

export interface Overflight {
  area: string; // AOI, FIR or global-region code
  entryMs: number;
  entryLat: number;
  entryLon: number;
  exitMs: number;
  exitLat: number;
  exitLon: number;
}

export interface WindowHistoryItem {
  productId: string;
  type: ReentryProductType;
  publishMs: number | null;
  windowStartMs: number;
  windowEndMs: number;
  epochMs: number | null;
  uncertaintyMin: number | null;
  risk: string | null;
}

export interface ReentryEvent {
  eventId: string;
  updateMs: number | null;
  totalProducts: number;
  // Latest product
  productId: string;
  productType: ReentryProductType;
  publishMs: number | null;
  originator: string;
  objectName: string;
  cospar: string;
  norad: number | null;
  objectType: string;
  objectSize: string;
  massKg: number | null;
  controlled: string | null;
  maxLatitudeDeg: number | null;
  reentryAltitudeKm: number | null;
  windowStartMs: number;
  windowEndMs: number;
  windowSegments: [number, number][];
  epochMs: number | null;
  uncertaintyMin: number | null;
  pointLat: number | null;
  pointLon: number | null;
  corridorKm: number | null;
  direction: string | null;
  decay: string | null;
  inclinationDeg: number | null;
  apogeeKm: number | null;
  perigeeKm: number | null;
  tumbling: string | null;
  risk: string | null;
  riskComment: string | null;
  autonomous: boolean | null;
  lastObservedMs: number | null;
  lastUsedObservationMs: number | null;
  nextReportMs: number | null;
  fileName: string | null;
  /** Numeric product id of EU SST's PDF download (/api/re/product/{id}); null without a PDF. */
  downloadId: string | null;
  /** The PDF is stored on this site (downloaded with the data). */
  pdf?: boolean;
  aois: string[];
  firs: string[];
  regions: string[];
  aoiOverflights: Overflight[];
  firOverflights: Overflight[];
  regionOverflights: Overflight[];
  history: WindowHistoryItem[];
}

// ---------------------------------------------------------------------------
// Conjunctions: EU SST's Large vs. Large screening (/api/ca/lvsl/...). The
// account is not approved for collision avoidance (/api/ca/event): the site
// never requests it (lib/eusstEndpoints.ts).
// Distances arrive in metres and speeds in m/s (CDM convention); stored in km, km/s.

export type ConjunctionSource = "lvsl";

export interface ConjunctionObject {
  name: string;
  norad: number | null;
  cospar: string;
  hbrM: number | null; // hard-body radius
  apogeeKm: number | null;
  perigeeKm: number | null;
  size: string | null;
  regime: string | null;
  status: string | null;
  orbitSource: string | null; // e.g. SPCAT, an EU SST catalogue
}

export interface ConjunctionHistoryItem {
  productId: string;
  publishMs: number | null;
  tcaMs: number;
  missKm: number | null;
  radialKm: number | null;
  pc: number | null;
}

export interface ConjunctionEvent {
  source: ConjunctionSource;
  eventId: string;
  updateMs: number | null;
  totalProducts: number;
  productId: string;
  publishMs: number | null;
  provider: string | null;
  originator: string | null;
  tcaMs: number;
  missKm: number | null;
  /** Relative position of the secondary at TCA (R, T, N), km; null where not given. */
  rtnKm: [number | null, number | null, number | null];
  rtnSigmaKm: [number | null, number | null, number | null];
  relSpeedKms: number | null;
  pc: number | null;
  scaledPc: number | null;
  pcMethod: string | null;
  risk: string | null;
  primary: ConjunctionObject;
  secondary: ConjunctionObject;
  history: ConjunctionHistoryItem[];
}

export interface EusstDataset {
  version: 1;
  generated: string; // ISO time of the download
  source: string;
  /** How the download was triggered (never the account name). */
  trigger?: "user-account" | "server-account" | "scheduled";
  events: ReentryEvent[];
  /** Large vs. Large conjunctions (absent in downloads made before they were added). */
  lvsl?: ConjunctionEvent[];
  /** Why the Large vs. Large list could not be downloaded, if it could not. */
  lvslError?: string;
  /** Fragmentation events (absent in downloads made before they were added). */
  fg?: FragEvent[];
  /** Why the fragmentation events could not be downloaded, if they could not. */
  fgError?: string;
}

// ---------------------------------------------------------------------------
// Conversion (server side)

type Raw = Record<string, unknown>;

export function parseUtc(v: unknown): number | null {
  if (typeof v !== "string" || !v || v.startsWith("0001-")) return null;
  const iso = /[zZ]$|[+-]\d\d:?\d\d$/.test(v) ? v : `${v}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : parseFloat(String(v));
  return Number.isFinite(n) ? n : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim()) : [];
}

/** "±159.0 min" -> 159 */
export function parseUncertaintyMin(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? Math.abs(v) : null;
  if (typeof v !== "string") return null;
  const m = v.replace(",", ".").match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  let x = parseFloat(m[1]);
  if (/\bh(ours?)?\b/i.test(v)) x *= 60;
  else if (/\bd(ays?)?\b/i.test(v)) x *= 1440;
  return x;
}

function overflights(v: unknown): Overflight[] {
  if (!Array.isArray(v)) return [];
  const out: Overflight[] = [];
  for (const o of v as Raw[]) {
    const entryMs = parseUtc(o.entryEpoch);
    const exitMs = parseUtc(o.exitEpoch);
    const entryLat = num(o.entryLat);
    const entryLon = num(o.entryLon);
    const exitLat = num(o.exitLat);
    const exitLon = num(o.exitLon);
    if (entryMs === null || exitMs === null || entryLat === null || entryLon === null || exitLat === null || exitLon === null) continue;
    out.push({ area: str(o.aoi) ?? "", entryMs, entryLat, entryLon, exitMs, exitLat, exitLon });
  }
  return out.sort((a, b) => a.entryMs - b.entryMs);
}

function productType(p: Raw): ReentryProductType {
  const t = String(p.productType ?? p.ProductType ?? "");
  return /segment|30drl/i.test(t) ? "30drl" : "report";
}

export function historyItemFromProduct(p: Raw): WindowHistoryItem | null {
  const ws = parseUtc(p.windowStart);
  const we = parseUtc(p.windowEnd);
  if (ws === null || we === null) return null;
  return {
    productId: str(p.productID) ?? str(p.productId) ?? "",
    type: productType(p),
    publishMs: parseUtc(p.publishDate),
    windowStartMs: ws,
    windowEndMs: we,
    epochMs: parseUtc(p.reentryEpoch),
    uncertaintyMin: parseUncertaintyMin(p.reentryEpochUncertainty),
    risk: str(p.riskLevel),
  };
}

/** One /api/re/event item -> ReentryEvent (null without a usable window). */
export function eventFromApi(e: Raw): ReentryEvent | null {
  const p = (e.lastProduct ?? {}) as Raw;
  const windowStartMs = parseUtc(p.windowStart);
  const windowEndMs = parseUtc(p.windowEnd);
  if (windowStartMs === null || windowEndMs === null) return null;
  const segs: [number, number][] = [];
  if (Array.isArray(p.windowSegments)) {
    for (const s of p.windowSegments as Raw[]) {
      const a = parseUtc(s.segmentStart);
      const b = parseUtc(s.segmentEnd);
      if (a !== null && b !== null && b > a) segs.push([a, b]);
    }
  }
  const noradStr = str(p.noradId);
  const norad = noradStr && /^\d+$/.test(noradStr) ? parseInt(noradStr, 10) : null;
  const auto = str(p.autonomous);
  return {
    eventId: str(e.eventId) ?? str(p.eventId) ?? String(e.id ?? ""),
    updateMs: parseUtc(e.updateDate),
    totalProducts: num(e.totalProducts) ?? 1,
    productId: str(p.productID) ?? "",
    productType: productType(p),
    publishMs: parseUtc(p.publishDate),
    originator: str(p.originator) ?? "",
    objectName: str(p.objectName) ?? "Unknown object",
    cospar: str(p.internationalDesignator) ?? "",
    norad,
    objectType: str(p.objectType) ?? "Unknown",
    objectSize: str(p.objectSize) ?? "Unknown",
    massKg: num(p.objectMass),
    controlled: str(p.controlledReentry),
    maxLatitudeDeg: num(p.maxLatitude),
    reentryAltitudeKm: num(p.reentryAltitude),
    windowStartMs,
    windowEndMs,
    windowSegments: segs,
    epochMs: parseUtc(p.reentryEpoch),
    uncertaintyMin: parseUncertaintyMin(p.reentryEpochUncertainty),
    pointLat: num(p.reentryPointLat),
    pointLon: num(p.reentryPointLon),
    corridorKm: num(p.corridorWidth) || null,
    direction: str(p.direction),
    decay: str(p.decay),
    inclinationDeg: num(p.inclination),
    apogeeKm: num(p.apogee),
    perigeeKm: num(p.perigee),
    tumbling: str(p.tumblingState),
    risk: str(p.riskLevel),
    riskComment: str(p.riskLevelComment),
    autonomous: auto === null ? null : /^(yes|true|1)$/i.test(auto),
    lastObservedMs: parseUtc(p.lastObservedEpoch),
    lastUsedObservationMs: parseUtc(p.lastUsedObservationEpoch),
    nextReportMs: parseUtc(p.nextReportEpoch),
    fileName: str(p.fileName),
    downloadId: str(p.downloadLink) || str(p.fileName) ? (str(p.id) ?? (typeof p.id === "number" ? String(p.id) : null)) : null,
    aois: strList(p.areasOfInterest),
    firs: strList(p.flightInformationRegions),
    regions: strList(p.globalRegions),
    aoiOverflights: overflights(p.reentryOverflights),
    firOverflights: overflights(p.flightInformationRegionsOverflights),
    regionOverflights: overflights(p.globalRegionsOverflights),
    history: [],
  };
}

const km = (m: number | null) => (m === null ? null : m / 1000);
const noradOf = (v: unknown) => {
  const t = str(v) ?? (typeof v === "number" ? String(v) : null);
  return t && /^\d+$/.test(t) ? parseInt(t, 10) : null;
};

function conjObject(p: Raw, side: "primary" | "secondary"): ConjunctionObject {
  const cap = side === "primary" ? "primary" : "secondary";
  return {
    name: str(p[`${cap}ObjectName`]) ?? "Unknown object",
    norad: noradOf(p[`${cap}ObjectDesignator`]), // LvsL gives the NORAD number here
    cospar:
      str(p[`${cap}ObjectInternationalDesignator`]) ?? str(p[`${cap}InternationalDesignator`]) ?? "",
    hbrM: num(p[`${cap}ObjectHBR`]),
    apogeeKm: num(p[`${cap}ObjectApogee`]),
    perigeeKm: num(p[`${cap}ObjectPerigee`]),
    size: str(p[`${cap}ObjectSize`]),
    regime: str(p[`${cap}ObjectOrbitRegime`]),
    status: str(p[`${cap}ObjectStatus`]),
    orbitSource: str(p[`${cap}Source`]),
  };
}

/** One Large vs. Large product -> history item (null without a TCA). */
export function conjunctionHistoryItem(p: Raw): ConjunctionHistoryItem | null {
  const tcaMs = parseUtc(p.tca);
  if (tcaMs === null) return null;
  return {
    productId: str(p.productID) ?? str(p.productId) ?? String(p.id ?? ""),
    publishMs: parseUtc(p.publishDate),
    tcaMs,
    missKm: km(num(p.missDistance)),
    radialKm: km(num(p.relativePositionR)),
    pc: num(p.collisionProbability) ?? num(p.poC),
  };
}

/** One /api/ca/lvsl/event item -> ConjunctionEvent (null without a TCA). */
export function conjunctionFromApi(e: Raw): ConjunctionEvent | null {
  const p = (e.lastProduct ?? {}) as Raw;
  const tcaMs = parseUtc(p.tca);
  if (tcaMs === null) return null;
  const relV = num(p.relativeVelocity);
  return {
    source: "lvsl",
    eventId: str(e.eventId) ?? str(p.eventId) ?? String(e.id ?? ""),
    updateMs: parseUtc(e.updateDate),
    totalProducts: num(e.totalProducts) ?? 1,
    productId: str(p.productID) ?? str(p.productId) ?? String(p.id ?? ""),
    publishMs: parseUtc(p.publishDate),
    provider: str(p.provider),
    originator: str(p.originator),
    tcaMs,
    missKm: km(num(p.missDistance)),
    rtnKm: [km(num(p.relativePositionR)), km(num(p.relativePositionT)), km(num(p.relativePositionN))],
    rtnSigmaKm: [km(num(p.relativePositionRUncertainty)), km(num(p.relativePositionTUncertainty)), km(num(p.relativePositionNUncertainty))],
    relSpeedKms: relV === null ? null : relV / 1000,
    pc: num(p.collisionProbability) ?? num(p.poC),
    scaledPc: num(p.scaledCollisionProbability) ?? num(p.scaledPoC),
    pcMethod: str(p.poCMethod),
    risk: str(p.eventRiskCurrent),
    primary: conjObject(p, "primary"),
    secondary: conjObject(p, "secondary"),
    history: [],
  };
}

// ---------------------------------------------------------------------------
// Helpers for the UI

export type EventStatus = "upcoming" | "in-window" | "past";

export function eventStatus(e: ReentryEvent, nowMs: number): EventStatus {
  if (nowMs < e.windowStartMs) return "upcoming";
  if (nowMs <= e.windowEndMs) return "in-window";
  return "past";
}

export type RiskTone = "minor" | "medium" | "major" | "na";

export function riskTone(risk: string | null): RiskTone {
  const r = (risk ?? "").toLowerCase();
  if (/major|high|severe|critical/.test(r)) return "major";
  if (/medium|moderate/.test(r)) return "medium";
  if (/minor|low/.test(r)) return "minor";
  return "na";
}

export const RISK_COLORS: Record<RiskTone, string> = {
  minor: "#3ddc84",
  medium: "#ffb703",
  major: "#ff4d6d",
  na: "#9aa6b8",
};

export const riskLabel = (risk: string | null) => (risk ? risk.toUpperCase() : "NOT AVAILABLE");

/** EU SST AOI code -> code the country file understands (UK -> GB is handled there). */
export function aoiCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export const isNonArea = (code: string) => /^NON/i.test(code);

/** All time-tagged ground points EU SST gives for the predicted track, sorted and de-duplicated. */
export function trackPoints(e: ReentryEvent): { ms: number; lat: number; lon: number }[] {
  const pts: { ms: number; lat: number; lon: number }[] = [];
  for (const list of [e.regionOverflights, e.firOverflights, e.aoiOverflights]) {
    for (const o of list) {
      pts.push({ ms: o.entryMs, lat: o.entryLat, lon: o.entryLon });
      pts.push({ ms: o.exitMs, lat: o.exitLat, lon: o.exitLon });
    }
  }
  pts.sort((a, b) => a.ms - b.ms);
  const out: typeof pts = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (!last || p.ms - last.ms > 2000) out.push(p);
  }
  return out;
}
