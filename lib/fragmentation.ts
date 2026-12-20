// Fragmentation events: EU SST's Fragmentation Analysis (the events, their
// parents and report PDFs) and the orbital data of an event's objects at the
// time of the fragmentation (Space-Track history, stored per event). Shared by
// the API routes (conversion, storage format) and the browser (the event's own
// catalogue).
//
// EU SST API notes (checked against the live service):
//  - /api/fg/event returns each event with its latest product inline
//    (lastProduct). Times have no zone suffix: UTC.
//  - parentNInternationalDesignator is sometimes a NORAD number; the event id
//    encodes the parent's designator (FG-24140U-20240807 = 2024-140U).
//  - A missing second parent is "0" (name and designator).
//  - The report PDF is /api/fg/product/{id}, id being the product's numeric id.
//
// The fragments are not in EU SST's data (only their number, and plots in the
// PDF). They are the Space-Track catalogue's pieces of the parent's launch
// (same international designator, YYYY-NNN) that were first catalogued after
// the event: an approximation (see eventRole).

import { Catalog, CatalogMetadata, SpaceObject, parseCatalog } from "./catalog";

// ---------------------------------------------------------------------------
// EU SST events

export interface FragParent {
  name: string;
  norad: number | null;
  /** International designator, YYYY-NNNP ("" if unknown). */
  cospar: string;
  type: string | null;
  size: string | null;
  apogeeKm: number | null;
  perigeeKm: number | null;
}

export type FragProductType = "SHORT" | "MEDIUM" | "LONG";

export interface FragProduct {
  /** Numeric id of the PDF download (/api/fg/product/{id}). */
  id: string;
  productId: string;
  type: FragProductType | null;
  publishMs: number | null;
  fragments: number | null;
  fileName: string | null;
}

export interface FragEvent {
  eventId: string;
  updateMs: number | null;
  /** Epoch of the fragmentation (EU SST). */
  epochMs: number;
  parents: FragParent[];
  /** Fragments detected by EU SST (latest product). */
  fragments: number | null;
  autonomous: string | null;
  regime: string | null;
  fragType: string | null;
  /** Products, oldest first (the latest last). */
  products: FragProduct[];
  totalProducts: number;
}

type Raw = Record<string, unknown>;

function parseUtc(v: unknown): number | null {
  if (typeof v !== "string" || !v || v.startsWith("0001-")) return null;
  const iso = /[zZ]$|[+-]\d\d:?\d\d$/.test(v) ? v : `${v}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : parseFloat(String(v));
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : null);

const COSPAR_RE = /^(\d{4})-(\d{3})([A-Z]{0,3})$/;

/** "2024-140U", "2024-140 U" or "24140U" -> "2024-140U"; "" when it is not a designator. */
export function normaliseCospar(v: string | null | undefined): string {
  const t = (v ?? "").trim().toUpperCase().replace(/\s+/g, "");
  if (COSPAR_RE.test(t)) return t;
  // The short form needs a piece letter: five bare digits are a NORAD number (EU SST puts those here sometimes).
  const short = /^(\d{2})(\d{3})([A-Z]{1,3})$/.exec(t);
  if (short) {
    const yy = parseInt(short[1], 10);
    return `${yy < 57 ? 2000 + yy : 1900 + yy}-${short[2]}${short[3]}`;
  }
  return "";
}

/** The parent's designator from an EU SST event id: "FG-24140U-20240807-…" -> "2024-140U". */
export function cosparFromEventId(eventId: string): string {
  const m = /^FG-(\d{5}[A-Z]{0,3})-/i.exec(eventId);
  return m ? normaliseCospar(m[1]) : "";
}

/** Launch designator (YYYY-NNN) of a piece's designator; "" if there is none. */
export const launchOf = (cospar: string) => /^\d{4}-\d{3}/.exec(cospar)?.[0] ?? "";

function fragParent(p: Raw, k: 1 | 2, eventId: string): FragParent | null {
  const name = str(p[`parent${k}ObjectName`]);
  const noradText = str(p[`parent${k}NoradId`]);
  const norad = noradText && /^\d+$/.test(noradText) && noradText !== "0" ? parseInt(noradText, 10) : null;
  if ((!name || name === "0") && norad === null) return null;
  const cospar = normaliseCospar(str(p[`parent${k}InternationalDesignator`])) || (k === 1 ? cosparFromEventId(eventId) : "");
  return {
    name: name && name !== "0" ? name : norad !== null ? `NORAD ${norad}` : "Unknown parent",
    norad,
    cospar,
    type: str(p[`parent${k}ObjectType`]),
    size: str(p[`parent${k}ObjectSize`]),
    apogeeKm: num(p[`parent${k}Apogee`]),
    perigeeKm: num(p[`parent${k}Perigee`]),
  };
}

/** One FG product DTO -> FragProduct (null without a numeric id). */
export function fragProductFromApi(p: Raw): FragProduct | null {
  const idText = str(p.id) ?? /\/api\/fg\/product\/(\d+)/.exec(String(p.downloadLink ?? ""))?.[1] ?? null;
  if (!idText || !/^\d{1,12}$/.test(idText)) return null;
  const t = str(p.productType)?.toUpperCase();
  return {
    id: idText,
    productId: str(p.productID) ?? str(p.productId) ?? idText,
    type: t === "SHORT" || t === "MEDIUM" || t === "LONG" ? t : null,
    publishMs: parseUtc(p.publishDate),
    fragments: num(p.fragsDetected),
    fileName: str(p.fileName),
  };
}

/**
 * One /api/fg/event item -> FragEvent (null without an epoch). `products`: the
 * event's products from /api/fg/product, when that list could be downloaded.
 */
export function fragEventFromApi(e: Raw, products?: Raw[]): FragEvent | null {
  const p = (e.lastProduct ?? {}) as Raw;
  const eventId = str(e.eventId) ?? str(p.eventId);
  const epochMs = parseUtc(p.eventEpoch);
  if (!eventId || epochMs === null) return null;
  const parents = [fragParent(p, 1, eventId), fragParent(p, 2, eventId)].filter((x): x is FragParent => !!x);
  const list = (products && products.length ? products : [p])
    .map((x) => fragProductFromApi(x))
    .filter((x): x is FragProduct => !!x);
  const byId = new Map(list.map((x) => [x.id, x]));
  const sorted = Array.from(byId.values()).sort((a, b) => (a.publishMs ?? 0) - (b.publishMs ?? 0));
  return {
    eventId,
    updateMs: parseUtc(e.updateDate),
    epochMs,
    parents,
    fragments: num(p.fragsDetected),
    autonomous: str(p.autonomous),
    regime: str(p.orbitRegime)?.toUpperCase() ?? null,
    fragType: str(p.fragmentationType)?.toUpperCase() ?? null,
    products: sorted,
    totalProducts: num(e.totalProducts) ?? sorted.length,
  };
}

const TYPE_LABELS: Record<string, string> = {
  EXPLOSION_BREAKUP: "Explosion / break-up",
  RELEASE_OF_FRAGMENTS: "Release of fragments",
  ASAT: "Anti-satellite test",
  COLLISION: "Collision",
  UNKNOWN: "Unknown cause",
  OTHER: "Other",
};
export const fragTypeLabel = (t: string | null) => (t ? (TYPE_LABELS[t] ?? t.replace(/_/g, " ").toLowerCase()) : "Type not given");

/** The event's name: its parent(s). */
export const fragEventName = (e: FragEvent) => e.parents.map((p) => p.name).join(" + ") || e.eventId;

/** Launch designators of the event's parents (where the fragments are catalogued). */
export const eventLaunches = (e: FragEvent) => Array.from(new Set(e.parents.map((p) => launchOf(p.cospar)).filter(Boolean)));

// ---------------------------------------------------------------------------
// Orbital data at the time of the fragmentation (Space-Track), stored per event

/** Element sets: line 1 and line 2. */
export type Tle = [string, string];

/** Snapshots: at the event, a month, three months and a year later, and today's catalogue. */
export type FragSnapshotId = "event" | "d30" | "d90" | "d365" | "today";
export const LATER_SNAPSHOTS: { id: Exclude<FragSnapshotId, "event" | "today">; days: number; label: string }[] = [
  { id: "d30", days: 30, label: "+1 month" },
  { id: "d90", days: 90, label: "+3 months" },
  { id: "d365", days: 365, label: "+1 year" },
];
/** The event window: element sets from this long before to this long after the event. */
export const EVENT_WINDOW_DAYS: [number, number] = [3, 10];

export interface FragHistoryObject {
  norad: number;
  name: string;
  cospar: string;
  type: string;
  rcs: string;
  country: string;
  launch: string;
  decay: string | null;
  /** First element set in the event window (ms), null if none there. */
  firstMs: number | null;
  /** Last element set at or before the event epoch. */
  before?: Tle;
  /** First element set after the event epoch (event window). */
  after?: Tle;
  /** Element set nearest each later snapshot. */
  snaps?: Partial<Record<"d30" | "d90" | "d365", Tle>>;
  /** Parents: their element sets over the event window (at most a few per day). */
  track?: Tle[];
}

export interface FragHistory {
  version: 1;
  eventId: string;
  eventEpochMs: number;
  launches: string[];
  parents: number[];
  /** ISO time of the download. */
  downloaded: string;
  source: string;
  windows: { id: "event" | "d30" | "d90" | "d365"; fromMs: number; toMs: number; sets: number }[];
  /** Pieces of the launch(es) in Space-Track's catalogue, not decayed before the event. */
  catalogued: number;
  objects: FragHistoryObject[];
}

/** What is stored for the fragmentation tab (GET /api/frag-data). */
export interface FragStoreIndex {
  history: { eventId: string; downloadedMs: number }[];
  /** FG report PDFs stored on this site (numeric product ids). */
  pdfs: string[];
}

export const isFragEventId = (id: string) => /^[A-Za-z0-9_-]{1,80}$/.test(id);

/** Epoch of an element set's line 1 (ms). */
export function tleEpochMs(line1: string): number {
  const yy = parseInt(line1.substring(18, 20), 10);
  const day = parseFloat(line1.substring(20, 32));
  const year = yy < 57 ? 2000 + yy : 1900 + yy;
  return Date.UTC(year, 0, 1) + (day - 1) * 86400000;
}

// ---------------------------------------------------------------------------
// The event's own catalogue, for one snapshot (browser)

export const ROLE_OTHER = 0;
export const ROLE_PARENT = 1;
export const ROLE_FRAGMENT = 2;
export type FragRole = typeof ROLE_OTHER | typeof ROLE_PARENT | typeof ROLE_FRAGMENT;

export interface EventSetDraft {
  catalog: Catalog;
  /** Role by NORAD number. */
  roleOf: Map<number, FragRole>;
  /** When each object was first catalogued after the event (first element set), by NORAD; absent if unknown. */
  firstOf: Map<number, number>;
  snapshot: FragSnapshotId;
  source: "history" | "catalogue";
  /** Objects of the launch without an element set in this snapshot (decayed, or not catalogued yet). */
  noOrbit: number;
  /** Objects whose element set comes from today's catalogue in a history snapshot (catalogued after the stored windows). */
  fromToday: number;
  /** Where the clock goes for this snapshot. */
  clockMs: number;
}

const ALPHA5 = "ABCDEFGHJKLMNPQRSTUVWXYZ";

/**
 * A catalogue object's element-set lines with its real NORAD number. The
 * catalogue hands SGP4 lines whose Alpha-5 letter (numbers above 99,999) is
 * replaced by "0"; rebuilt from those, 100564 would read as 564. Letters count
 * as 0 in the checksum, so the lines stay valid.
 */
function catalogueTle(o: SpaceObject): Tle {
  if (o.norad < 100000) return [o.line1, o.line2];
  const field = `${ALPHA5.charAt(Math.floor(o.norad / 10000) - 10)}${String(o.norad % 10000).padStart(4, "0")}`;
  const put = (l: string) => `${l.slice(0, 2)}${field}${l.slice(7)}`;
  return [put(o.line1), put(o.line2)];
}

const isDebrisType = (t: string) => {
  const u = t.toUpperCase();
  return u === "DEBRIS" || u === "UNKNOWN" || u === "TBA" || u === "";
};

/**
 * Role of a stored object. Parents are EU SST's. A piece with an element set
 * before the event existed already ("other"); so did one numbered below the
 * newest such piece (NORAD numbers are given in order), even if it has no
 * element set in the window. The rest, debris, are taken as the fragments.
 */
function historyRole(o: FragHistoryObject, parents: Set<number>, maxBeforeNorad: number): FragRole {
  if (parents.has(o.norad)) return ROLE_PARENT;
  if (o.before) return ROLE_OTHER;
  if (o.norad < maxBeforeNorad && o.norad < 80000) return ROLE_OTHER;
  return isDebrisType(o.type) ? ROLE_FRAGMENT : ROLE_OTHER;
}

/** Without history: the parent(s), debris of the launch as fragments (approximate), and the rest. */
function catalogueRole(o: SpaceObject, parents: Set<number>): FragRole {
  if (parents.has(o.norad)) return ROLE_PARENT;
  return o.type === "DEBRIS" || o.type === "UNKNOWN" ? ROLE_FRAGMENT : ROLE_OTHER;
}

function chooseSet(o: FragHistoryObject, role: FragRole, snapshot: FragSnapshotId): Tle | undefined {
  if (snapshot === "event") {
    if (role === ROLE_FRAGMENT) return o.after ?? o.snaps?.d30 ?? o.snaps?.d90 ?? o.snaps?.d365;
    return o.before ?? o.after ?? o.snaps?.d30 ?? o.snaps?.d90 ?? o.snaps?.d365;
  }
  if (snapshot === "today") return undefined;
  return o.snaps?.[snapshot];
}

/** Snapshots that a stored history offers (besides "today", always possible). */
export function availableSnapshots(h: FragHistory | null): FragSnapshotId[] {
  if (!h) return ["today"];
  const ids = new Set(h.windows.map((w) => w.id));
  return ["event", ...LATER_SNAPSHOTS.filter((s) => ids.has(s.id)).map((s) => s.id), "today"];
}

export function snapshotLabel(id: FragSnapshotId): string {
  if (id === "event") return "At the event";
  if (id === "today") return "Today";
  return LATER_SNAPSHOTS.find((s) => s.id === id)?.label ?? id;
}

/**
 * The event's objects with one element set each, for a snapshot: from the stored
 * history when there is one, else from today's catalogue (`main`, the fallback).
 * Today's catalogue also fills in, at the event, fragments catalogued after the
 * stored windows.
 */
export function buildEventSet(ev: FragEvent, history: FragHistory | null, main: SpaceObject[], snapshot: FragSnapshotId, nowMs = Date.now()): EventSetDraft {
  const parents = new Set<number>([...(history?.parents ?? []), ...ev.parents.map((p) => p.norad).filter((n): n is number => n !== null)]);
  const launches = new Set(history?.launches.length ? history.launches : eventLaunches(ev));
  const mainOfLaunch = main.filter((o) => parents.has(o.norad) || launches.has(launchOf(o.cospar)));
  const roleOf = new Map<number, FragRole>();
  const firstOf = new Map<number, number>();
  const lines: string[] = [];
  const meta: CatalogMetadata = { version: 1, generated: history?.downloaded ?? new Date(nowMs).toISOString(), source: "", objects: {} };
  let noOrbit = 0;
  let fromToday = 0;

  if (history) {
    const maxBeforeNorad = history.objects.reduce((m, o) => (o.before && o.norad < 80000 ? Math.max(m, o.norad) : m), 0);
    for (const o of history.objects) {
      const role = historyRole(o, parents, maxBeforeNorad);
      roleOf.set(o.norad, role);
      if (o.firstMs !== null && role === ROLE_FRAGMENT) firstOf.set(o.norad, o.firstMs);
    }
  }
  for (const o of mainOfLaunch) {
    if (!roleOf.has(o.norad)) roleOf.set(o.norad, catalogueRole(o, parents));
  }

  const add = (norad: number, name: string, tle: Tle, m: [string, string, string, string, string]) => {
    lines.push(`0 ${name}`, tle[0], tle[1]);
    meta.objects[String(norad)] = m;
  };

  if (history && snapshot !== "today") {
    const added = new Set<number>();
    const missing = new Set<number>();
    for (const o of history.objects) {
      const role = roleOf.get(o.norad) ?? ROLE_OTHER;
      const tle = chooseSet(o, role, snapshot);
      if (!tle) {
        missing.add(o.norad);
        continue;
      }
      if (role === ROLE_FRAGMENT && !firstOf.has(o.norad)) firstOf.set(o.norad, tleEpochMs(tle[0]));
      add(o.norad, o.name, tle, [o.type, o.country, o.rcs, o.launch, o.cospar]);
      added.add(o.norad);
    }
    // At the event: fragments catalogued after the stored windows, with today's element sets.
    if (snapshot === "event") {
      for (const o of mainOfLaunch) {
        if (added.has(o.norad) || roleOf.get(o.norad) !== ROLE_FRAGMENT) continue;
        add(o.norad, o.name, catalogueTle(o), [o.type, o.country, o.rcs, o.launch, o.cospar]);
        firstOf.set(o.norad, o.epochMs);
        missing.delete(o.norad);
        fromToday++;
      }
    }
    noOrbit = missing.size;
  } else {
    for (const o of mainOfLaunch) add(o.norad, o.name, catalogueTle(o), [o.type, o.country, o.rcs, o.launch, o.cospar]);
  }

  const source = history && snapshot !== "today" ? `space-track gp_history (${ev.eventId}, ${snapshot})` : `space-track gp (today, ${ev.eventId})`;
  meta.source = source;
  const catalog = parseCatalog(lines.join("\n"), source, meta);
  const later = LATER_SNAPSHOTS.find((s) => s.id === snapshot);
  const clockMs = snapshot === "event" ? ev.epochMs + 2 * 60e3 : later ? ev.epochMs + later.days * 86400e3 : nowMs;
  return { catalog, roleOf, firstOf, snapshot, source: history && snapshot !== "today" ? "history" : "catalogue", noOrbit, fromToday, clockMs };
}

/** Roles per catalogue index (after the catalogue was re-indexed). */
export function rolesFor(catalog: Catalog, roleOf: Map<number, FragRole>): Uint8Array {
  const out = new Uint8Array(catalog.objects.length);
  for (const o of catalog.objects) out[o.index] = roleOf.get(o.norad) ?? ROLE_OTHER;
  return out;
}

/** Element-set epochs of a catalogue: [min, max] (ms). */
export function epochSpan(catalog: Catalog): [number, number] {
  let a = Infinity;
  let b = -Infinity;
  for (const o of catalog.objects) {
    a = Math.min(a, o.epochMs);
    b = Math.max(b, o.epochMs);
  }
  return [a, b];
}
