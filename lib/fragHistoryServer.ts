// Orbital data of a fragmentation event's objects at the time of the event,
// downloaded once from Space-Track and stored per event (never import this
// from browser code).
//
// One download, with a person's Space-Track account (used once, not stored):
//   - satcat: every piece of the parent's launch (YYYY-NNN), with type, size,
//     owner and decay date;
//   - gp_history for the launch: the event window (3 days before to 10 days
//     after the event), and a few days around +1 month, +3 months and +1 year
//     (those that have happened);
// i.e. two to five queries per launch, a few seconds apart. Each object keeps
// only the element sets the tab uses (see FragHistoryObject); the result is
// gzipped JSON, a few kB to a few hundred kB, stored privately and served from
// storage: opening the event later never calls Space-Track.

import zlib from "zlib";
import { parseNoradField } from "./catalog";
import {
  EVENT_WINDOW_DAYS,
  FragEvent,
  FragHistory,
  FragHistoryObject,
  LATER_SNAPSHOTS,
  Tle,
  eventLaunches,
  isFragEventId,
  tleEpochMs,
} from "./fragmentation";
import { Budget } from "./budget";
import { PrivateFolder, StoreKind } from "./privateStore";
import { spaceTrackLogin, spaceTrackLogout, spaceTrackQuery } from "./spaceTrack";

const DAY = 86400e3;
const folder = new PrivateFolder("frag/", "frag");
const fileOf = (eventId: string) => `${eventId}.json.gz`;
/** Two history downloads at least this far apart, whoever asks (Space-Track's rate limits). */
export const MIN_GAP_MS = 30e3;
/** An event's history again only after this long, and only if Space-Track has had new data since. */
export const REFRESH_MS = 24 * 3600e3;
// One download must be stored before Vercel stops the function (maxDuration 60 s; see lib/budget.ts).
const HARD_MS = 48e3; // no Space-Track request runs past this; then the result is stored
const LATER_BY_MS = 38e3; // later snapshots (optional) are queried only before this
const QUERY_MS = 30e3; // longest wait for one later snapshot (the satcat and event-window queries get all the time left)
const PAUSE_MS = 1500; // between two queries
const TRACK_STEP_MS = 6 * 3600e3; // parents' element sets kept over the event window: at most one per 6 h

export interface HistoryWindow {
  id: FragHistory["windows"][number]["id"];
  fromMs: number;
  toMs: number;
  /** For a later snapshot: the time it stands for. */
  targetMs?: number;
}

/** The windows queried for an event (those that have started by `nowMs`). */
export function historyWindows(epochMs: number, nowMs: number): HistoryWindow[] {
  const out: HistoryWindow[] = [{ id: "event", fromMs: epochMs - EVENT_WINDOW_DAYS[0] * DAY, toMs: epochMs + EVENT_WINDOW_DAYS[1] * DAY }];
  for (const s of LATER_SNAPSHOTS) {
    const target = epochMs + s.days * DAY;
    out.push({ id: s.id, fromMs: target - DAY, toMs: target + 2 * DAY, targetMs: target });
  }
  return out.filter((w) => w.fromMs < nowMs);
}

export async function storedHistoryIndex(): Promise<{ eventId: string; downloadedMs: number }[]> {
  return (await folder.list())
    .map((f) => ({ eventId: f.name.replace(/\.json\.gz$/, ""), downloadedMs: f.uploadedMs }))
    .filter((x) => isFragEventId(x.eventId));
}

export async function loadHistory(eventId: string): Promise<FragHistory | null> {
  if (!isFragEventId(eventId)) return null;
  const buf = await folder.get(fileOf(eventId));
  if (!buf) return null;
  // Gzipped as stored; a server that unpacked it on the way is fine too.
  const gz = buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b;
  return JSON.parse((gz ? zlib.gunzipSync(buf) : buf).toString("utf8")) as FragHistory;
}

/** What is in the history folder, random parts masked: for the logs when a stored file cannot be read back. */
export const historyPathnamesForLog = () => folder.pathnamesForLog();

/**
 * Whether a new download is allowed now: always when nothing is stored; else
 * only if a window has gained data since (it had not ended at the last
 * download, or was not stored) and the last download is at least REFRESH_MS old.
 */
export function redownloadCheck(
  ev: FragEvent,
  stored: { lastMs: number; windows: string[] } | null,
  nowMs: number
): { ok: boolean; reason?: string; nextMs?: number } {
  if (!stored) return { ok: true };
  const lastMs = stored.lastMs;
  const newData = historyWindows(ev.epochMs, nowMs).some((w) => w.toMs > lastMs || !stored.windows.includes(w.id));
  if (!newData) return { ok: false, reason: "The stored data already holds everything Space-Track has for this event's windows." };
  if (nowMs - lastMs < REFRESH_MS) return { ok: false, reason: "This event's data was downloaded less than a day ago.", nextMs: lastMs + REFRESH_MS };
  return { ok: true };
}

/** Time of the newest stored history download (any event), or null. */
export async function lastDownloadMs(): Promise<number | null> {
  const all = await storedHistoryIndex();
  return all.length ? Math.max(...all.map((x) => x.downloadedMs)) : null;
}

const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Element sets of a 2LE text, with their NORAD number and epoch. */
function parseTle(text: string): { norad: number; epochMs: number; tle: Tle }[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const out: { norad: number; epochMs: number; tle: Tle }[] = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    const l1 = lines[i];
    const l2 = lines[i + 1];
    if (!(l1.startsWith("1 ") && l2.startsWith("2 ") && l1.length >= 63 && l2.length >= 63)) continue;
    const norad = parseNoradField(l1.substring(2, 7));
    const epochMs = tleEpochMs(l1);
    if (Number.isFinite(norad) && Number.isFinite(epochMs)) out.push({ norad, epochMs, tle: [l1, l2] });
    i++;
  }
  return out;
}

type SatcatRow = Record<string, unknown>;
const field = (r: SatcatRow, ...names: string[]) => {
  for (const n of names) {
    const v = r[n];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number") return String(v);
  }
  return "";
};

/**
 * Downloads an event's history from Space-Track and stores it. Throws with a
 * readable message (wrong password, Space-Track error, nothing found).
 */
export async function downloadHistory(
  ev: FragEvent,
  creds: { username: string; password: string },
  nowMs = Date.now()
): Promise<{ history: FragHistory; storage: StoreKind; queries: number; skipped: string[]; timings: string }> {
  const budget = new Budget(HARD_MS);
  const launches = eventLaunches(ev);
  if (!launches.length) throw new Error("EU SST gives no international designator for this event's parent, so its pieces cannot be found.");
  const parents = ev.parents.map((p) => p.norad).filter((n): n is number => n !== null);
  const E = ev.epochMs;
  const windows = historyWindows(E, nowMs);
  const objects = new Map<number, FragHistoryObject>();
  const sets = new Map<string, { norad: number; epochMs: number; tle: Tle }[]>(); // per window
  const counts = new Map<string, number>();
  const skipped: string[] = [];
  let queries = 0;

  const cookie = await spaceTrackLogin(creds.username, creds.password, budget.timeout(20e3));
  budget.lap("login");
  try {
    for (const launch of launches) {
      // Every piece of the launch (including decayed ones: their decay date tells whether they were there).
      if (queries) await sleep(PAUSE_MS);
      const satcatText = await spaceTrackQuery(cookie, `class/satcat/INTLDES/^${launch}/orderby/NORAD_CAT_ID%20asc/format/json`, budget.timeout(HARD_MS));
      queries++;
      budget.lap(`satcat ${launch}`);
      let rows: SatcatRow[] = [];
      try {
        const parsed = JSON.parse(satcatText || "[]");
        rows = Array.isArray(parsed) ? parsed : [];
      } catch {
        throw new Error("Space-Track returned an unreadable catalogue list");
      }
      for (const r of rows) {
        const norad = parseInt(field(r, "NORAD_CAT_ID"), 10);
        if (!Number.isFinite(norad)) continue;
        const decay = field(r, "DECAY", "DECAY_DATE") || null;
        const decayMs = decay ? Date.parse(`${decay.slice(0, 10)}T00:00:00Z`) : NaN;
        if (Number.isFinite(decayMs) && decayMs < E - DAY && !parents.includes(norad)) continue; // gone before the event
        objects.set(norad, {
          norad,
          name: field(r, "OBJECT_NAME", "SATNAME") || `NORAD ${norad}`,
          cospar: field(r, "INTLDES", "OBJECT_ID"),
          type: field(r, "OBJECT_TYPE").toUpperCase(),
          rcs: field(r, "RCS_SIZE").toUpperCase(),
          country: field(r, "COUNTRY", "COUNTRY_CODE"),
          launch: field(r, "LAUNCH", "LAUNCH_DATE").slice(0, 10),
          decay,
          firstMs: null,
        });
      }

      for (const w of windows) {
        // Later snapshots are optional: skipped when time is short (download again later for them).
        const later = w.id !== "event";
        if (later && (budget.elapsed() > LATER_BY_MS || budget.left() < 8e3)) {
          if (!skipped.includes(w.id)) skipped.push(w.id);
          continue;
        }
        await sleep(PAUSE_MS);
        const to = Math.min(w.toMs, nowMs + DAY);
        let text: string;
        try {
          text = await spaceTrackQuery(
            cookie,
            `class/gp_history/OBJECT_ID/^${launch}/EPOCH/${ymd(w.fromMs)}--${ymd(to + DAY)}/orderby/EPOCH%20asc/format/tle`,
            budget.timeout(later ? QUERY_MS : HARD_MS)
          );
        } catch (e) {
          // The event window is needed; a slow later snapshot is left for another download.
          if (!later) throw e;
          console.warn(`Space-Track ${w.id} snapshot of ${launch} skipped:`, e instanceof Error ? e.message : e);
          if (!skipped.includes(w.id)) skipped.push(w.id);
          continue;
        }
        queries++;
        budget.lap(`${w.id} ${launch}`);
        const list = parseTle(text).filter((s) => s.epochMs >= w.fromMs && s.epochMs <= w.toMs);
        const prev = sets.get(w.id) ?? [];
        sets.set(w.id, prev.concat(list));
        counts.set(w.id, (counts.get(w.id) ?? 0) + list.length);
      }
    }
  } finally {
    await spaceTrackLogout(cookie);
  }
  if (!objects.size) throw new Error(`Space-Track lists no pieces of launch ${launches.join(", ")}.`);

  // Event window: per object, the last set at or before the event, the first after it, and (parents) the track.
  const byObject = new Map<number, { epochMs: number; tle: Tle }[]>();
  for (const s of sets.get("event") ?? []) {
    if (!objects.has(s.norad)) continue;
    const l = byObject.get(s.norad);
    if (l) l.push(s);
    else byObject.set(s.norad, [s]);
  }
  for (const [norad, list] of byObject) {
    const o = objects.get(norad)!;
    list.sort((a, b) => a.epochMs - b.epochMs);
    o.firstMs = list[0].epochMs;
    const before = list.filter((s) => s.epochMs <= E);
    const after = list.find((s) => s.epochMs > E);
    if (before.length) o.before = before[before.length - 1].tle;
    if (after) o.after = after.tle;
    if (parents.includes(norad)) {
      const track: Tle[] = [];
      let lastMs = -Infinity;
      for (const s of list) {
        if (s.epochMs - lastMs >= TRACK_STEP_MS) {
          track.push(s.tle);
          lastMs = s.epochMs;
        }
      }
      o.track = track;
    }
  }
  // Later snapshots: per object, the set nearest the snapshot's time.
  for (const w of windows) {
    if (w.id === "event" || w.targetMs === undefined) continue;
    const best = new Map<number, { d: number; tle: Tle }>();
    for (const s of sets.get(w.id) ?? []) {
      if (!objects.has(s.norad)) continue;
      const d = Math.abs(s.epochMs - w.targetMs);
      const b = best.get(s.norad);
      if (!b || d < b.d) best.set(s.norad, { d, tle: s.tle });
    }
    for (const [norad, b] of best) {
      const o = objects.get(norad)!;
      o.snaps = { ...(o.snaps ?? {}), [w.id]: b.tle };
    }
  }

  const history: FragHistory = {
    version: 1,
    eventId: ev.eventId,
    eventEpochMs: E,
    launches,
    parents,
    downloaded: new Date(nowMs).toISOString(),
    source: "Space-Track.org satcat and gp_history",
    windows: windows
      .filter((w) => !skipped.includes(w.id))
      .map((w) => ({ id: w.id, fromMs: w.fromMs, toMs: Math.min(w.toMs, nowMs), sets: counts.get(w.id) ?? 0 })),
    catalogued: objects.size,
    objects: Array.from(objects.values()).sort((a, b) => a.norad - b.norad),
  };
  const body = zlib.gzipSync(Buffer.from(JSON.stringify(history)));
  const storage = await folder.put(fileOf(ev.eventId), body, "application/gzip");
  budget.lap("stored");
  return { history, storage, queries, skipped, timings: budget.summary() };
}
