// Satellite purposes for the SATRAN tab (server only; never import this from browser code).
//
// Downloads GCAT's payload catalogue (psatcat.tsv, about 5 MB; J. McDowell,
// planet4589.org/space/gcat, CC-BY-4.0), keeps the payloads whose category is
// optical imaging (IMG), radar imaging (IMG-R), signals intelligence (SIG) or
// missile early warning (EW) and whose operations have not ended (TOp "*"), and
// stores that list (tens of kB) with this site's other downloads. One public file,
// no credentials, nothing sent but the request itself.

import { PrivateFolder, StoreKind } from "./privateStore";
import { SatranPayloadList, kindOfCategory } from "./satran";

export const GCAT_PSATCAT_URL = "https://planet4589.org/space/gcat/tsv/cat/psatcat.tsv";
/** GCAT itself is updated every few days: no need to download it more often. */
export const GCAT_MIN_INTERVAL_MS = 6 * 3600e3;
const DOWNLOAD_MS = 40_000;
const FILE = "satran-payloads.json";
const folder = new PrivateFolder("gcat/", "gcat");

/** The payloads of interest in GCAT's psatcat.tsv. Throws when the format is not the expected one. */
export function parsePsatcat(tsv: string, generated: string): SatranPayloadList {
  let header: string[] | null = null;
  let gcatUpdated: string | null = null;
  const rows: SatranPayloadList["rows"] = [];
  let col: { jcat: number; cls: number; cat: number; top: number; program: number } | null = null;
  for (const line of tsv.split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith("#")) {
      if (!header) {
        header = line.slice(1).split("\t").map((s) => s.trim());
        const at = (name: string) => header!.indexOf(name);
        col = { jcat: at("JCAT"), cls: at("Class"), cat: at("Category"), top: at("TOp"), program: at("Program") };
        if (Object.values(col).some((k) => k < 0)) throw new Error("GCAT's payload catalogue has an unexpected format (columns missing)");
      }
      const m = /Updated\s+(\d{4}\s+[A-Za-z]{3}\s+\d{1,2})/.exec(line);
      if (m) gcatUpdated = m[1].replace(/\s+/g, " ");
      continue;
    }
    if (!col) continue;
    const v = line.split("\t");
    const jcat = (v[col.jcat] ?? "").trim();
    if (!/^S\d+$/.test(jcat)) continue;
    const cat = (v[col.cat] ?? "").trim();
    if (!kindOfCategory(cat) || (v[col.top] ?? "").trim() !== "*") continue;
    rows.push([parseInt(jcat.slice(1), 10), (v[col.cls] ?? "").trim().slice(0, 4), cat.slice(0, 24), (v[col.program] ?? "").trim().slice(0, 40)]);
  }
  if (rows.length < 100) throw new Error(`GCAT's payload catalogue looks incomplete (${rows.length} payloads of interest)`);
  return { version: 1, generated, gcatUpdated, source: GCAT_PSATCAT_URL, rows };
}

export async function downloadPayloadList(): Promise<SatranPayloadList> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), DOWNLOAD_MS);
  try {
    const res = await fetch(GCAT_PSATCAT_URL, {
      signal: ctrl.signal,
      headers: { "User-Agent": "SSCesium satellite viewer (GCAT payload purposes)", Accept: "text/tab-separated-values,text/plain" },
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`GCAT answered HTTP ${res.status}`);
    return parsePsatcat(await res.text(), new Date().toISOString());
  } catch (e) {
    if (ctrl.signal.aborted) throw new Error(`GCAT did not answer within ${DOWNLOAD_MS / 1000} s`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export async function savePayloadList(list: SatranPayloadList): Promise<StoreKind> {
  return folder.put(FILE, Buffer.from(JSON.stringify(list)), "application/json");
}

export async function loadPayloadList(): Promise<SatranPayloadList | null> {
  const buf = await folder.get(FILE);
  if (!buf) return null;
  try {
    const v = JSON.parse(buf.toString("utf8")) as SatranPayloadList;
    return v && v.version === 1 && Array.isArray(v.rows) ? v : null;
  } catch {
    return null;
  }
}
