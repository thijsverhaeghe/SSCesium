// Server-side access to the EU SST Service Provision API and storage of the
// downloaded re-entry data. Never import this from browser code.
//
// Endpoints: GET only, through eusstApiUrl() (lib/eusstEndpoints.ts), which
// refuses every path outside the services the account is approved for
// (Re-entry, Fragmentation and Large vs. Large). Never add calls to collision
// avoidance (/api/ca/event, /api/ca/product) or any upload: EU SST logs them as
// errors on the account.
//
// Sign-in: OAuth2 password grant (Keycloak). The client id/secret identify
// this application (EUSST_CLIENT_ID, EUSST_CLIENT_SECRET); the username and
// password are a person's EU SST account, entered in the Re-entries panel
// (or EUSST_USERNAME / EUSST_PASSWORD on the server, if you accept that
// everyone with the site password can trigger a refresh with that account).
//
// Storage: Vercel Blob, private (falls back to a public blob with a random,
// unguessable name if the store does not support private blobs; it is only
// ever served through /api/eusst-data, behind the site password). Locally:
// data/eusst-reentry.json (git-ignored: EU SST data must not be committed).

import fs from "fs";
import path from "path";
import {
  ConjunctionEvent,
  EusstDataset,
  ReentryEvent,
  conjunctionFromApi,
  conjunctionHistoryItem,
  eventFromApi,
  historyItemFromProduct,
} from "./eusst";
import { Budget, timeoutError } from "./budget";
import { eusstApiUrl } from "./eusstEndpoints";
import { FragEvent, fragEventFromApi } from "./fragmentation";
import { PrivateFolder, onVercel, privateBlobAuth, privateBlobConfigured, privateStoreConnected } from "./privateStore";

const TOKEN_URL = "https://portalidp.eusst.eu/realms/EUSST/protocol/openid-connect/token";
const EVENT_DAYS = 150; // events updated within this many days
const HISTORY_DAYS = 10; // window history for events whose window ended at most this long ago
const BLOB_PREFIX = "eusst/";
const PDF_PREFIX = "eusst-pdf/";
const KEEP_BLOBS = 10;
const LOCAL_FILE = path.join(process.cwd(), "data", "eusst-reentry.json");
const LOCAL_PDF_DIR = path.join(process.cwd(), "data", "eusst-pdf");
const PDF_WINDOW_DAYS = 3; // PDFs for reports whose window ended at most this long ago
const PDFS_PER_UPDATE = 4; // new PDFs fetched per update (a few MB each)
const FG_PDF_DAYS = 45; // latest fragmentation report PDFs published at most this long ago
const FG_PDFS_PER_UPDATE = 2; // new fragmentation report PDFs fetched per update
// One update must be stored before Vercel stops the function (maxDuration 60 s; see lib/budget.ts).
const UPDATE_HARD_MS = 48000; // no EU SST request runs past this; then the dataset is saved
const HISTORY_BY_MS = 22000; // per-event history requests (optional) start before this
const PDF_BY_MS = 34000; // report PDF downloads (optional) start before this
const REQUEST_MS = 20000; // longest wait for one EU SST answer
const PDF_MS = 25000; // longest wait for one report PDF

/** Minimum time between two updates, whoever triggers them (EUSST_MIN_UPDATE_MINUTES, default 30). */
export function minUpdateMinutes(): number {
  const v = Number(process.env.EUSST_MIN_UPDATE_MINUTES);
  return Number.isFinite(v) && v >= 0 ? v : 30;
}

/** A scheduled refresh can run (CRON_SECRET and a server account are configured). */
export const scheduledRefreshConfigured = () => !!process.env.CRON_SECRET && !!serverCredentials();

export interface EusstCredentials {
  username: string;
  password: string;
}

export function serverCredentials(): EusstCredentials | null {
  const username = process.env.EUSST_USERNAME;
  const password = process.env.EUSST_PASSWORD;
  return username && password ? { username, password } : null;
}

export async function eusstToken(creds: EusstCredentials, timeoutMs = REQUEST_MS): Promise<string> {
  const clientId = process.env.EUSST_CLIENT_ID;
  if (!clientId) throw new Error("EUSST_CLIENT_ID is not configured on the server");
  const body = new URLSearchParams({
    grant_type: "password",
    client_id: clientId,
    username: creds.username,
    password: creds.password,
    scope: "sstservices",
  });
  if (process.env.EUSST_CLIENT_SECRET) body.set("client_secret", process.env.EUSST_CLIENT_SECRET);
  let res: Response;
  try {
    res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw timeoutError(e, "EU SST sign-in", timeoutMs);
  }
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const j = (await res.json()) as { error?: string; error_description?: string };
      detail = j.error_description || j.error || detail;
    } catch {
      // keep the status
    }
    throw new Error(`EU SST sign-in failed: ${detail}`);
  }
  const j = (await res.json()) as { access_token?: string };
  if (!j.access_token) throw new Error("EU SST sign-in returned no access token");
  return j.access_token;
}

export class EusstHttpError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

async function apiGet(token: string, pathAndQuery: string, timeoutMs = REQUEST_MS): Promise<unknown> {
  const what = `EU SST API ${pathAndQuery.split("?")[0]}`;
  try {
    const res = await fetch(eusstApiUrl(pathAndQuery), {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new EusstHttpError(`${what}: HTTP ${res.status}`, res.status);
    return await res.json();
  } catch (e) {
    throw timeoutError(e, what, timeoutMs);
  }
}

/** A report PDF (GET, approved path only), waiting at most `timeoutMs`. */
async function apiPdf(token: string, path: string, timeoutMs: number): Promise<ArrayBuffer> {
  const what = `EU SST API ${path.replace(/\/\d+$/, "")}`;
  try {
    const res = await fetch(eusstApiUrl(path), {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/pdf" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`${what}: HTTP ${res.status}`);
    return await res.arrayBuffer();
  } catch (e) {
    throw timeoutError(e, what, timeoutMs);
  }
}

/** The PDF of a re-entry report, by EU SST's numeric product id (ReentryEvent.downloadId). */
export async function fetchReportPdf(token: string, downloadId: string, timeoutMs = PDF_MS): Promise<ArrayBuffer> {
  if (!isDownloadId(downloadId)) throw new Error("Invalid product id");
  return apiPdf(token, `/api/re/product/${downloadId}`, timeoutMs);
}

export const isDownloadId = (id: string) => /^\d{1,12}$/.test(id);

const odataTime = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** Downloads recent re-entry events (latest product each) plus window history for current ones. */
export async function downloadReentryDataset(token: string, nowMs = Date.now(), budget?: Budget): Promise<EusstDataset> {
  const q = new URLSearchParams({
    $top: "300",
    $orderby: "updateDate desc",
    $filter: `updateDate gt ${odataTime(nowMs - EVENT_DAYS * 86400000)}`,
  });
  const raw = await apiGet(token, `/api/re/event?${q}`, budget?.timeout(REQUEST_MS));
  if (!Array.isArray(raw)) throw new Error("EU SST API returned an unexpected event list");
  const events = raw
    .map((e) => eventFromApi(e as Record<string, unknown>))
    .filter((e): e is ReentryEvent => !!e);

  // Window history (how the prediction evolved) for current events: small with $select.
  const current = events.filter((e) => e.windowEndMs > nowMs - HISTORY_DAYS * 86400000);
  const select = "productID,eventId,productType,publishDate,windowStart,windowEnd,reentryEpoch,reentryEpochUncertainty,riskLevel";
  let next = 0;
  const worker = async () => {
    while (next < current.length) {
      const ev = current[next++];
      // Optional: late in the update, the events keep their latest product only.
      if (budget && budget.elapsed() > HISTORY_BY_MS) continue;
      try {
        const hq = new URLSearchParams({
          $filter: `eventId eq '${ev.eventId.replace(/'/g, "''")}'`,
          $select: select,
          $orderby: "publishDate asc",
          $top: "100",
        });
        const list = await apiGet(token, `/api/re/product?${hq}`, budget?.timeout(REQUEST_MS));
        if (Array.isArray(list)) {
          ev.history = list
            .map((p) => historyItemFromProduct(p as Record<string, unknown>))
            .filter((h): h is NonNullable<typeof h> => !!h)
            .sort((a, b) => (a.publishMs ?? 0) - (b.publishMs ?? 0));
        }
      } catch (e) {
        console.warn(`EU SST history for ${ev.eventId} unavailable:`, e instanceof Error ? e.message : e);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, current.length) }, worker));

  events.sort((a, b) => b.windowStartMs - a.windowStartMs);
  return { version: 1, generated: new Date(nowMs).toISOString(), source: "EU SST Service Provision API v2.4", events };
}

// ---------------------------------------------------------------------------
// Conjunctions

const CONJ_EVENT_DAYS = 60; // events updated within this many days
const CONJ_HISTORY_DAYS = 10; // product history for events whose TCA is at most this long ago

/**
 * EU SST's Large vs. Large conjunction events, with the product history of
 * recent events. (Collision-avoidance events, /api/ca/event, are a different
 * service that the account is not approved for: never request them.)
 */
export async function downloadLvsl(token: string, nowMs = Date.now(), budget?: Budget): Promise<ConjunctionEvent[]> {
  const base = "/api/ca/lvsl/event";
  const q = new URLSearchParams({
    $top: "300",
    $orderby: "updateDate desc",
    $filter: `updateDate gt ${odataTime(nowMs - CONJ_EVENT_DAYS * 86400000)}`,
  });
  const raw = await apiGet(token, `${base}?${q}`, budget?.timeout(REQUEST_MS));
  if (!Array.isArray(raw)) throw new Error("EU SST API returned an unexpected conjunction list");
  const events = raw
    .map((e) => conjunctionFromApi(e as Record<string, unknown>))
    .filter((e): e is ConjunctionEvent => !!e);

  const recent = events.filter((e) => e.tcaMs > nowMs - CONJ_HISTORY_DAYS * 86400000 && e.totalProducts > 1);
  let next = 0;
  const worker = async () => {
    while (next < recent.length) {
      const ev = recent[next++];
      if (budget && budget.elapsed() > HISTORY_BY_MS) continue;
      try {
        const hq = new URLSearchParams({ $orderby: "publishDate asc", $top: "100" });
        const list = await apiGet(token, `${base}/${encodeURIComponent(ev.eventId)}/product?${hq}`, budget?.timeout(REQUEST_MS));
        if (Array.isArray(list)) {
          ev.history = list
            .map((p) => conjunctionHistoryItem(p as Record<string, unknown>))
            .filter((h): h is NonNullable<typeof h> => !!h)
            .sort((a, b) => (a.publishMs ?? 0) - (b.publishMs ?? 0));
        }
      } catch (e) {
        console.warn(`EU SST conjunction history for ${ev.eventId} unavailable:`, e instanceof Error ? e.message : e);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, recent.length) }, worker));
  events.sort((a, b) => b.tcaMs - a.tcaMs);
  return events;
}

// ---------------------------------------------------------------------------
// Fragmentations

/**
 * EU SST's fragmentation events (all of them: a few dozen) with their products.
 * Two requests: the events (latest product inline) and the product list, which
 * gives the earlier reports' PDF ids. Without the product list, each event keeps
 * its latest product only.
 */
export async function downloadFragmentations(token: string, budget?: Budget): Promise<FragEvent[]> {
  const raw = await apiGet(token, `/api/fg/event?${new URLSearchParams({ $top: "300" })}`, budget?.timeout(REQUEST_MS));
  if (!Array.isArray(raw)) throw new Error("EU SST API returned an unexpected fragmentation event list");
  const byEvent = new Map<string, Record<string, unknown>[]>();
  try {
    const list = await apiGet(token, `/api/fg/product?${new URLSearchParams({ $top: "500" })}`, budget?.timeout(REQUEST_MS));
    if (Array.isArray(list)) {
      for (const p of list as Record<string, unknown>[]) {
        const id = typeof p.eventId === "string" ? p.eventId : null;
        if (!id) continue;
        const l = byEvent.get(id);
        if (l) l.push(p);
        else byEvent.set(id, [p]);
      }
    }
  } catch (e) {
    console.warn("EU SST fragmentation products unavailable:", e instanceof Error ? e.message : e);
  }
  const events = (raw as Record<string, unknown>[])
    .map((e) => fragEventFromApi(e, byEvent.get(String(e.eventId ?? ""))))
    .filter((e): e is FragEvent => !!e);
  events.sort((a, b) => b.epochMs - a.epochMs);
  return events;
}

/** Fragmentation report PDFs stored on this site (by EU SST's numeric product id). */
export const fgPdfFolder = new PrivateFolder("eusst-fg-pdf/", "eusst-fg-pdf");

export async function storedFgPdfIds(): Promise<string[]> {
  return (await fgPdfFolder.list()).map((f) => /^(\d{1,12})\.pdf$/.exec(f.name)?.[1]).filter((x): x is string => !!x);
}

/** The PDF of a fragmentation report, by EU SST's numeric product id. */
export async function fetchFgReportPdf(token: string, id: string, timeoutMs = PDF_MS): Promise<ArrayBuffer> {
  if (!isDownloadId(id)) throw new Error("Invalid product id");
  return apiPdf(token, `/api/fg/product/${id}`, timeoutMs);
}

// ---------------------------------------------------------------------------
// Storage

export type EusstStorage = "vercel-blob-private" | "vercel-blob-public" | "local-file" | "none";

const hasBlob = privateBlobConfigured;

async function datasetBlobs() {
  const { list } = await import("@vercel/blob");
  const { blobs } = await list({ prefix: BLOB_PREFIX, limit: 1000, ...privateBlobAuth() });
  return blobs
    .filter((b) => b.pathname.includes("/reentry-"))
    .sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime());
}

/** Time of the last stored download (null if none). */
export async function lastUpdateMs(): Promise<number | null> {
  if (onVercel() && hasBlob()) {
    const newest = (await datasetBlobs())[0];
    return newest ? new Date(newest.uploadedAt).getTime() : null;
  }
  if (!onVercel() && fs.existsSync(LOCAL_FILE)) return fs.statSync(LOCAL_FILE).mtimeMs;
  return null;
}

/** When the next update is allowed (null: now). */
export async function nextUpdateAllowedMs(nowMs = Date.now()): Promise<number | null> {
  const last = await lastUpdateMs();
  const next = last === null ? null : last + minUpdateMinutes() * 60000;
  return next !== null && next > nowMs ? Math.round(next) : null;
}

export async function saveDataset(dataset: EusstDataset): Promise<EusstStorage> {
  const text = JSON.stringify(dataset);
  if (onVercel() && hasBlob()) {
    const { put, del } = await import("@vercel/blob");
    const auth = privateBlobAuth();
    const stamp = dataset.generated.replace(/[:.]/g, "-");
    let storage: EusstStorage;
    try {
      await put(`${BLOB_PREFIX}private/reentry-${stamp}.json`, text, {
        access: "private",
        addRandomSuffix: false,
        contentType: "application/json",
        ...auth,
      });
      storage = "vercel-blob-private";
    } catch (e) {
      if (privateStoreConnected()) throw e; // never public when a private store is connected
      console.warn("Private blob refused, storing with a random public name:", e instanceof Error ? e.message : e);
      await put(`${BLOB_PREFIX}public/reentry-${stamp}.json`, text, {
        access: "public",
        addRandomSuffix: true,
        contentType: "application/json",
        ...auth,
      });
      storage = "vercel-blob-public";
    }
    // Keep only the newest few downloads.
    try {
      const old = (await datasetBlobs()).slice(KEEP_BLOBS).map((b) => b.url);
      if (old.length) await del(old, auth);
    } catch (e) {
      console.warn("Could not prune old EU SST blobs:", e instanceof Error ? e.message : e);
    }
    return storage;
  }
  if (!onVercel()) {
    fs.mkdirSync(path.dirname(LOCAL_FILE), { recursive: true });
    fs.writeFileSync(LOCAL_FILE, text);
    return "local-file";
  }
  return "none";
}

export async function loadDataset(): Promise<{ dataset: EusstDataset | null; storage: EusstStorage }> {
  if (onVercel() && hasBlob()) {
    const { get } = await import("@vercel/blob");
    const newest = (await datasetBlobs())[0];
    if (!newest) return { dataset: null, storage: "none" };
    const isPrivate = newest.pathname.startsWith(`${BLOB_PREFIX}private/`);
    if (isPrivate) {
      const r = await get(newest.url, { access: "private", useCache: false, ...privateBlobAuth() });
      if (!r || r.statusCode !== 200) throw new Error("Stored EU SST data could not be read");
      const text = await new Response(r.stream).text();
      return { dataset: JSON.parse(text) as EusstDataset, storage: "vercel-blob-private" };
    }
    const res = await fetch(newest.url, { cache: "no-store" });
    if (!res.ok) throw new Error(`Stored EU SST data could not be read (HTTP ${res.status})`);
    return { dataset: (await res.json()) as EusstDataset, storage: "vercel-blob-public" };
  }
  if (!onVercel() && fs.existsSync(LOCAL_FILE)) {
    return { dataset: JSON.parse(fs.readFileSync(LOCAL_FILE, "utf8")) as EusstDataset, storage: "local-file" };
  }
  return { dataset: null, storage: "none" };
}

// ---------------------------------------------------------------------------
// Report PDFs: downloaded with the data (by whichever account updates it), so
// that nobody needs an EU SST account to open them.

async function pdfBlobs() {
  const { list } = await import("@vercel/blob");
  const { blobs } = await list({ prefix: PDF_PREFIX, limit: 1000, ...privateBlobAuth() });
  return blobs;
}

const pdfIdOf = (pathname: string) => /\/(\d+)(?:-[^/]*)?\.pdf$/.exec(pathname)?.[1] ?? null;

async function storedPdfIds(): Promise<Set<string>> {
  if (onVercel() && hasBlob()) return new Set((await pdfBlobs()).map((b) => pdfIdOf(b.pathname)).filter((x): x is string => !!x));
  if (!onVercel() && fs.existsSync(LOCAL_PDF_DIR)) {
    return new Set(fs.readdirSync(LOCAL_PDF_DIR).map((f) => /^(\d+)\.pdf$/.exec(f)?.[1]).filter((x): x is string => !!x));
  }
  return new Set();
}

async function storePdf(id: string, bytes: ArrayBuffer): Promise<boolean> {
  if (onVercel() && hasBlob()) {
    const { put } = await import("@vercel/blob");
    const auth = privateBlobAuth();
    const body = Buffer.from(bytes);
    try {
      await put(`${PDF_PREFIX}private/${id}.pdf`, body, { access: "private", addRandomSuffix: false, contentType: "application/pdf", ...auth });
    } catch (e) {
      if (privateStoreConnected()) throw e;
      await put(`${PDF_PREFIX}public/${id}.pdf`, body, { access: "public", addRandomSuffix: true, contentType: "application/pdf", ...auth });
    }
    return true;
  }
  if (!onVercel()) {
    fs.mkdirSync(LOCAL_PDF_DIR, { recursive: true });
    fs.writeFileSync(path.join(LOCAL_PDF_DIR, `${id}.pdf`), Buffer.from(bytes));
    return true;
  }
  return false;
}

/** A stored report PDF, or null. */
export async function readStoredPdf(id: string): Promise<Buffer | null> {
  if (!isDownloadId(id)) return null;
  if (onVercel() && hasBlob()) {
    const blob = (await pdfBlobs()).find((b) => pdfIdOf(b.pathname) === id);
    if (!blob) return null;
    if (blob.pathname.startsWith(`${PDF_PREFIX}private/`)) {
      const { get } = await import("@vercel/blob");
      const r = await get(blob.url, { access: "private", useCache: false, ...privateBlobAuth() });
      if (!r || r.statusCode !== 200) return null;
      return Buffer.from(await new Response(r.stream).arrayBuffer());
    }
    const res = await fetch(blob.url, { cache: "no-store" });
    return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
  }
  const file = path.join(LOCAL_PDF_DIR, `${id}.pdf`);
  return !onVercel() && fs.existsSync(file) ? fs.readFileSync(file) : null;
}

async function prunePdfs(keep: Set<string>) {
  try {
    if (onVercel() && hasBlob()) {
      const { del } = await import("@vercel/blob");
      const old = (await pdfBlobs()).filter((b) => !keep.has(pdfIdOf(b.pathname) ?? "")).map((b) => b.url);
      if (old.length) await del(old, privateBlobAuth());
    } else if (!onVercel() && fs.existsSync(LOCAL_PDF_DIR)) {
      for (const f of fs.readdirSync(LOCAL_PDF_DIR)) {
        const id = /^(\d+)\.pdf$/.exec(f)?.[1];
        if (id && !keep.has(id)) fs.unlinkSync(path.join(LOCAL_PDF_DIR, f));
      }
    }
  } catch (e) {
    console.warn("Could not prune old EU SST PDFs:", e instanceof Error ? e.message : e);
  }
}

// ---------------------------------------------------------------------------
// One update: sign in, download events (+ history and new report PDFs), store.

export interface UpdateResult {
  dataset: EusstDataset;
  storage: EusstStorage;
  pdfsFetched: number;
  /** Report PDFs left for the next update (no time left in this one). */
  pdfsDeferred: number;
  /** Time of each step since the start, for the logs: "signIn 0.8 s · reentry 3.1 s · …". */
  timings: string;
}

/**
 * One update, stored before Vercel's 60 s limit: the event lists first (re-entry, Large vs.
 * Large, fragmentation: a handful of requests), then, while time is left, the optional extras
 * (per-event histories, new report PDFs), and the dataset is saved last but always in time.
 */
export async function runUpdate(creds: EusstCredentials, trigger: NonNullable<EusstDataset["trigger"]>): Promise<UpdateResult> {
  const budget = new Budget(UPDATE_HARD_MS);
  const token = await eusstToken(creds, budget.timeout(REQUEST_MS));
  budget.lap("signIn");
  const dataset = await downloadReentryDataset(token, Date.now(), budget);
  dataset.trigger = trigger;
  budget.lap("reentry");
  try {
    dataset.lvsl = await downloadLvsl(token, Date.now(), budget);
  } catch (e) {
    dataset.lvslError = e instanceof Error ? e.message : String(e);
    console.warn("EU SST Large vs. Large conjunctions unavailable:", dataset.lvslError);
  }
  budget.lap("lvsl");
  try {
    dataset.fg = await downloadFragmentations(token, budget);
  } catch (e) {
    dataset.fgError = e instanceof Error ? e.message : String(e);
    console.warn("EU SST fragmentation events unavailable:", dataset.fgError);
  }
  budget.lap("fragmentations");

  // Report PDFs: re-entry reports of current windows, then the latest fragmentation reports.
  let fetched = 0;
  let deferred = 0;
  const pdfTime = () => budget.elapsed() < PDF_BY_MS && budget.left() > 5000;
  const have = await storedPdfIds().catch((e) => {
    console.warn("Could not list the stored report PDFs:", e instanceof Error ? e.message : e);
    return null;
  });
  const wanted = dataset.events.filter(
    (e) => e.downloadId && e.productType === "report" && e.windowEndMs >= Date.now() - PDF_WINDOW_DAYS * 86400000
  );
  // Soonest windows first.
  wanted.sort((a, b) => a.windowStartMs - b.windowStartMs);
  for (const e of wanted) {
    if (!have) break;
    const id = e.downloadId!;
    if (have.has(id)) {
      e.pdf = true;
      continue;
    }
    if (fetched >= PDFS_PER_UPDATE) continue;
    if (!pdfTime()) {
      deferred++;
      continue;
    }
    try {
      const bytes = await fetchReportPdf(token, id, budget.timeout(PDF_MS));
      if (await storePdf(id, bytes)) {
        e.pdf = true;
        have.add(id);
      }
      fetched++;
    } catch (err) {
      console.warn(`EU SST PDF ${id} unavailable:`, err instanceof Error ? err.message : err);
    }
  }
  budget.lap("reentryPdfs");
  if (dataset.fg) {
    try {
      const haveFg = new Set(await storedFgPdfIds());
      const recent = dataset.fg
        .map((e) => e.products[e.products.length - 1])
        .filter((p) => p && !haveFg.has(p.id) && (p.publishMs ?? 0) >= Date.now() - FG_PDF_DAYS * 86400000)
        .sort((a, b) => (b.publishMs ?? 0) - (a.publishMs ?? 0));
      let fgFetched = 0;
      for (const p of recent) {
        if (fgFetched >= FG_PDFS_PER_UPDATE) break;
        if (!pdfTime()) {
          deferred++;
          continue;
        }
        try {
          const bytes = await fetchFgReportPdf(token, p.id, budget.timeout(PDF_MS));
          await fgPdfFolder.put(`${p.id}.pdf`, Buffer.from(bytes), "application/pdf");
          fgFetched++;
          fetched++;
        } catch (err) {
          console.warn(`EU SST fragmentation PDF ${p.id} unavailable:`, err instanceof Error ? err.message : err);
        }
      }
    } catch (e) {
      console.warn("Could not store fragmentation PDFs:", e instanceof Error ? e.message : e);
    }
  }
  budget.lap("fragmentationPdfs");
  const storage = await saveDataset(dataset);
  budget.lap("saved");
  // Stored: a failure from here on does not lose the update.
  await prunePdfs(new Set(dataset.events.filter((e) => e.pdf && e.downloadId).map((e) => e.downloadId!))).catch((e) =>
    console.warn("Could not prune old report PDFs:", e instanceof Error ? e.message : e)
  );
  budget.lap("done");
  return { dataset, storage, pdfsFetched: fetched, pdfsDeferred: deferred, timings: budget.summary() };
}
