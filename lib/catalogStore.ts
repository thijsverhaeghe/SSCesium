// Where the server finds the catalogue (shared by /api/get-tle and /api/update-tle).
//
// Two sources:
//   - Vercel Blob: every download from the Data tab is stored as
//     tle/catalogs/catalog-<time>.txt (+ catalog-<time>-meta.json).
//     The old site's tle/latest.txt is still accepted.
//   - The catalogue committed to the repository: public/new_tle.txt
//     (+ public/new_tle_meta.json). Its download time is read at build time
//     (next.config.js -> BUNDLED_CATALOG_GENERATED).
// The newest of the two wins.

export const BLOB_DIR = "tle/catalogs/";
const LEGACY_TXT = "tle/latest.txt";
const LEGACY_META = "tle/latest-meta.json";

export type Located = { url: string; metaUrl: string | null; source: string; generatedMs: number | null };

type BlobInfo = { pathname: string; url: string; uploadedAt: Date };

/** Pick the newest Blob catalogue from a listing of the store. */
export function newestBlobCatalog(blobs: BlobInfo[]): Located | null {
  const byPath = new Map(blobs.map((b) => [b.pathname, b]));
  let best: BlobInfo | null = null;
  for (const b of blobs) {
    const isCatalog = (b.pathname.startsWith(BLOB_DIR) && b.pathname.endsWith(".txt")) || b.pathname === LEGACY_TXT;
    if (isCatalog && (!best || b.uploadedAt.getTime() > best.uploadedAt.getTime())) best = b;
  }
  if (!best) return null;
  const metaPath = best.pathname === LEGACY_TXT ? LEGACY_META : best.pathname.replace(/\.txt$/, "-meta.json");
  const meta = byPath.get(metaPath);
  // The legacy name was overwritten in place: add the upload time to the URL
  // so browsers holding an older copy fetch the new one.
  const bust = (b: BlobInfo) => (b.pathname.startsWith(BLOB_DIR) ? b.url : `${b.url}?v=${b.uploadedAt.getTime()}`);
  return {
    url: bust(best),
    metaUrl: meta ? bust(meta) : null,
    source: `vercel-blob:${best.pathname}`,
    generatedMs: best.uploadedAt.getTime(),
  };
}

/** Download time of the catalogue committed to public/, or null if unknown. */
export function bundledGeneratedMs(): number | null {
  const t = Date.parse(process.env.BUNDLED_CATALOG_GENERATED ?? "");
  return Number.isFinite(t) ? t : null;
}
