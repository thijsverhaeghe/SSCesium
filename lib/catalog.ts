// Catalogue model: parses 3LE text (+ optional Space-Track metadata) into a list
// of space objects with derived orbit properties. Shared by the browser app and
// the API routes (the GP-JSON conversion runs server-side).

import { R_EARTH, semiMajorAxisKm } from "./astro";

export const OBJECT_TYPES = ["PAYLOAD", "ROCKET BODY", "DEBRIS", "UNKNOWN"] as const;
export type ObjectType = (typeof OBJECT_TYPES)[number];

export const REGIMES = ["LEO", "MEO", "GEO", "HEO"] as const;
export type Regime = (typeof REGIMES)[number];

export type RcsSize = "SMALL" | "MEDIUM" | "LARGE" | "";

export interface SpaceObject {
  index: number; // position in the catalogue arrays (stable for a session)
  norad: number;
  name: string;
  cospar: string; // international designator, e.g. 1998-067A
  type: ObjectType;
  country: string; // Space-Track COUNTRY_CODE, "" if unknown
  rcs: RcsSize;
  launch: string; // YYYY-MM-DD or ""
  line1: string;
  line2: string;
  epochMs: number;
  meanMotion: number; // rev/day
  inclination: number; // deg
  eccentricity: number;
  perigeeKm: number;
  apogeeKm: number;
  periodMin: number;
  regime: Regime;
}

export interface Catalog {
  objects: SpaceObject[];
  source: string;
  hasMetadata: boolean;
  generated?: string; // ISO time the server downloaded it
  medianEpochMs: number;
}

/** Metadata file written next to the 3LE file by /api/update-tle. */
export interface CatalogMetadata {
  version: 1;
  generated: string;
  source: string;
  // NORAD id -> [OBJECT_TYPE, COUNTRY_CODE, RCS_SIZE, LAUNCH_DATE, OBJECT_ID]
  objects: Record<string, [string, string, string, string, string]>;
}

// ---------------------------------------------------------------------------
// TLE parsing

// Alpha-5: catalogue numbers above 99,999 are written with a leading letter
// (A = 10 … Z = 33, skipping I and O), e.g. "A0001" = 100001.
const ALPHA5 = "ABCDEFGHJKLMNPQRSTUVWXYZ";

/** NORAD catalogue number from the 5-character TLE field (plain or Alpha-5). */
export function parseNoradField(field: string): number {
  const f = field.trim();
  if (/^\d+$/.test(f)) return parseInt(f, 10);
  const k = ALPHA5.indexOf(f.charAt(0).toUpperCase());
  if (k < 0 || !/^\d{4}$/.test(f.slice(1))) return NaN;
  return (k + 10) * 10000 + parseInt(f.slice(1), 10);
}

/**
 * SGP4 libraries only accept digits in the catalogue-number field. Letters
 * count as 0 in the TLE checksum, so replacing the Alpha-5 letter with "0"
 * keeps the line valid; the real number is kept in SpaceObject.norad.
 */
function sgp4SafeLine(line: string): string {
  const c = line.charAt(2);
  return c >= "A" && c <= "Z" ? `${line.slice(0, 2)}0${line.slice(3)}` : line;
}

function tleEpochMs(line1: string): number {
  const yy = parseInt(line1.substring(18, 20), 10);
  const day = parseFloat(line1.substring(20, 32));
  const year = yy < 57 ? 2000 + yy : 1900 + yy;
  return Date.UTC(year, 0, 1) + (day - 1) * 86400000;
}

function cosparFromLine1(line1: string): string {
  const raw = line1.substring(9, 17).trim(); // YYNNNPPP
  if (raw.length < 5) return "";
  const yy = parseInt(raw.substring(0, 2), 10);
  if (!Number.isFinite(yy)) return "";
  const year = yy < 57 ? 2000 + yy : 1900 + yy;
  return `${year}-${raw.substring(2)}`;
}

/** Name-based fallback when Space-Track metadata is not available. */
export function guessObjectType(name: string): ObjectType {
  const n = ` ${name.toUpperCase()} `;
  if (/\sDEB[\s)]|\sDEBRIS\s|\sCOOLANT\s|\sFRAGMENT/.test(n)) return "DEBRIS";
  if (/\sR\/B[\s(]|\sAKM\s|\sPKM\s|\sR\/B$/.test(n)) return "ROCKET BODY";
  if (/\sTBA\s|OBJECT [A-Z]+\s|UNKNOWN/.test(n)) return "UNKNOWN";
  return "PAYLOAD";
}

export function classifyRegime(perigeeKm: number, apogeeKm: number, periodMin: number, ecc: number): Regime {
  if (ecc >= 0.25) return "HEO";
  if (apogeeKm < 2000) return "LEO";
  if (periodMin >= 1300 && periodMin <= 1800) return "GEO";
  return "MEO";
}

function normaliseType(t: string | undefined, name: string): ObjectType {
  const u = (t || "").toUpperCase();
  if ((OBJECT_TYPES as readonly string[]).includes(u)) return u as ObjectType;
  if (u === "TBA") return "UNKNOWN";
  return guessObjectType(name);
}

function normaliseRcs(r: string | undefined): RcsSize {
  const u = (r || "").toUpperCase();
  return u === "SMALL" || u === "MEDIUM" || u === "LARGE" ? u : "";
}

function buildObject(
  index: number,
  name: string,
  line1: string,
  line2: string,
  meta?: [string, string, string, string, string]
): SpaceObject | null {
  const norad = parseNoradField(line1.substring(2, 7));
  const epochMs = tleEpochMs(line1);
  const inclination = parseFloat(line2.substring(8, 16));
  const eccentricity = parseFloat(`0.${line2.substring(26, 33).trim()}`);
  const meanMotion = parseFloat(line2.substring(52, 63));
  if (!Number.isFinite(norad) || !Number.isFinite(epochMs) || !(meanMotion > 0) || !Number.isFinite(eccentricity)) {
    return null;
  }
  const a = semiMajorAxisKm(meanMotion);
  const perigeeKm = a * (1 - eccentricity) - R_EARTH;
  const apogeeKm = a * (1 + eccentricity) - R_EARTH;
  const periodMin = 1440 / meanMotion;
  const cleanName = name.replace(/^0\s+/, "").trim() || `NORAD ${norad}`;
  return {
    index,
    norad,
    name: cleanName,
    cospar: meta?.[4] || cosparFromLine1(line1),
    type: normaliseType(meta?.[0], cleanName),
    country: meta?.[1] || "",
    rcs: normaliseRcs(meta?.[2]),
    launch: meta?.[3] || "",
    line1: sgp4SafeLine(line1),
    line2: sgp4SafeLine(line2),
    epochMs,
    meanMotion,
    inclination,
    eccentricity,
    perigeeKm,
    apogeeKm,
    periodMin,
    regime: classifyRegime(perigeeKm, apogeeKm, periodMin, eccentricity),
  };
}

/** Parse 2LE or 3LE text. Duplicate NORAD ids keep the latest epoch. */
export function parseCatalog(text: string, source: string, metadata?: CatalogMetadata | null): Catalog {
  const lines = text.split(/\r?\n/).map((l) => l.trimEnd());
  const byNorad = new Map<number, SpaceObject>();
  for (let i = 0; i < lines.length - 1; i++) {
    const l1 = lines[i].trim();
    const l2 = lines[i + 1].trim();
    if (!(l1.startsWith("1 ") && l2.startsWith("2 ") && l1.length >= 63 && l2.length >= 63)) continue;
    const prev = i > 0 ? lines[i - 1].trim() : "";
    const name = prev && !prev.startsWith("1 ") && !prev.startsWith("2 ") ? prev : "";
    const norad = String(parseNoradField(l1.substring(2, 7)));
    const obj = buildObject(0, name, l1, l2, metadata?.objects[norad]);
    i++;
    if (!obj) continue;
    const existing = byNorad.get(obj.norad);
    if (!existing || existing.epochMs < obj.epochMs) byNorad.set(obj.norad, obj);
  }
  const objects = Array.from(byNorad.values()).sort((a, b) => a.norad - b.norad);
  objects.forEach((o, i) => (o.index = i));
  return {
    objects,
    source,
    hasMetadata: !!metadata,
    generated: metadata?.generated,
    medianEpochMs: median(objects.map((o) => o.epochMs)),
  };
}

/** Re-index a subset of a catalogue (e.g. after dropping objects SGP4 rejects). */
export function subsetCatalog(catalog: Catalog, keep: (o: SpaceObject) => boolean): Catalog {
  const objects = catalog.objects.filter(keep).map((o, i) => ({ ...o, index: i }));
  return { ...catalog, objects, medianEpochMs: median(objects.map((o) => o.epochMs)) };
}

function median(values: number[]): number {
  if (!values.length) return Date.now();
  const s = [...values].sort((a, b) => a - b);
  return s[s.length >> 1];
}

// ---------------------------------------------------------------------------
// Space-Track GP class (JSON) -> 3LE text + metadata (server side)

export interface GpRecord {
  NORAD_CAT_ID?: string | number;
  OBJECT_NAME?: string;
  OBJECT_ID?: string;
  OBJECT_TYPE?: string | null;
  COUNTRY_CODE?: string | null;
  RCS_SIZE?: string | null;
  LAUNCH_DATE?: string | null;
  TLE_LINE0?: string;
  TLE_LINE1?: string;
  TLE_LINE2?: string;
}

export function gpRecordsToCatalogFiles(records: GpRecord[], generated: string, source: string) {
  const out: string[] = [];
  const meta: CatalogMetadata = { version: 1, generated, source, objects: {} };
  for (const r of records) {
    if (!r.TLE_LINE1 || !r.TLE_LINE2) continue;
    const norad = String(r.NORAD_CAT_ID != null ? parseInt(String(r.NORAD_CAT_ID), 10) : parseNoradField(r.TLE_LINE1.substring(2, 7)));
    const line0 = r.TLE_LINE0 || `0 ${r.OBJECT_NAME ?? norad}`;
    out.push(line0, r.TLE_LINE1, r.TLE_LINE2);
    meta.objects[norad] = [
      r.OBJECT_TYPE ?? "",
      r.COUNTRY_CODE ?? "",
      r.RCS_SIZE ?? "",
      r.LAUNCH_DATE ?? "",
      r.OBJECT_ID ?? "",
    ];
  }
  return { tleText: out.join("\n") + "\n", metadata: meta, count: out.length / 3 };
}

// ---------------------------------------------------------------------------
// Space-Track owner/country codes (SATCAT "COUNTRY") -> readable names.

const COUNTRY_NAMES: Record<string, string> = {
  US: "United States",
  PRC: "China",
  CIS: "Russia / CIS",
  UK: "United Kingdom",
  FR: "France",
  JPN: "Japan",
  IND: "India",
  ESA: "European Space Agency",
  GER: "Germany",
  IT: "Italy",
  CA: "Canada",
  SKOR: "South Korea",
  NKOR: "North Korea",
  SPN: "Spain",
  AUS: "Australia",
  TURK: "Türkiye",
  TWN: "Taiwan",
  ARGN: "Argentina",
  BRAZ: "Brazil",
  FIN: "Finland",
  NOR: "Norway",
  UAE: "United Arab Emirates",
  INDO: "Indonesia",
  GREC: "Greece",
  SAUD: "Saudi Arabia",
  SING: "Singapore",
  SWED: "Sweden",
  POR: "Portugal",
  THAI: "Thailand",
  BEL: "Belgium",
  NETH: "Netherlands",
  LUXE: "Luxembourg",
  SWTZ: "Switzerland",
  AUT: "Austria",
  POL: "Poland",
  CZE: "Czechia",
  DEN: "Denmark",
  ISRA: "Israel",
  IRAN: "Iran",
  EGYP: "Egypt",
  MEX: "Mexico",
  CHLE: "Chile",
  PER: "Peru",
  COL: "Colombia",
  SAFR: "South Africa",
  NIG: "Nigeria",
  KAZ: "Kazakhstan",
  UKR: "Ukraine",
  MALA: "Malaysia",
  PAKI: "Pakistan",
  VTNM: "Vietnam",
  PHIL: "Philippines",
  NZ: "New Zealand",
  LTU: "Lithuania",
  EST: "Estonia",
  HUN: "Hungary",
  BGR: "Bulgaria",
  ROM: "Romania",
  SVN: "Slovenia",
  IRL: "Ireland",
  QAT: "Qatar",
  BGD: "Bangladesh",
  AB: "Arab Satellite Comms. Org.",
  ISS: "International Space Station",
  ITSO: "Intelsat",
  GLOB: "Globalstar",
  SES: "SES",
  ORB: "ORBCOMM",
  IRID: "Iridium",
  EUTE: "Eutelsat",
  EUME: "EUMETSAT",
  O3B: "O3b Networks",
  IM: "Inmarsat",
  SEAL: "Sea Launch",
  NATO: "NATO",
  RASC: "RascomStar-QAF",
  STCT: "Singapore/Taiwan",
  FRIT: "France/Italy",
  CHBZ: "China/Brazil",
  TBD: "To be determined",
  UNK: "Unknown",
};

export function countryName(code: string): string {
  if (!code) return "Unknown";
  return COUNTRY_NAMES[code] ?? code;
}

export interface CountryCount {
  code: string;
  name: string;
  count: number;
}

export function countCountries(objects: SpaceObject[]): CountryCount[] {
  const counts = new Map<string, number>();
  for (const o of objects) counts.set(o.country, (counts.get(o.country) ?? 0) + 1);
  return Array.from(counts, ([code, count]) => ({ code, name: countryName(code), count })).sort(
    (a, b) => b.count - a.count
  );
}
