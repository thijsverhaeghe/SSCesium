import { Catalog, CatalogMetadata, parseCatalog } from "./catalog";

const STATIC_URL = "/new_tle.txt";
const STATIC_META_URL = "/new_tle_meta.json";

/** Locate the catalogue through /api/get-tle and download it (3LE + optional metadata). */
export async function loadCatalog(): Promise<Catalog> {
  let url = STATIC_URL;
  let metaUrl: string | null = STATIC_META_URL;
  let source = "static:new_tle.txt";
  try {
    const res = await fetch("/api/get-tle");
    const info = await res.json();
    if (info.success && info.url) {
      url = info.url;
      metaUrl = info.metaUrl ?? null;
      source = info.source ?? source;
    }
  } catch (e) {
    console.warn("get-tle failed; using the bundled catalogue", e);
  }

  try {
    return await download(url, metaUrl, source);
  } catch (e) {
    if (url === STATIC_URL) throw e;
    // E.g. the Blob store unreachable: use the catalogue that ships with the site.
    console.warn(`Could not download ${source}; using the bundled catalogue`, e);
    return download(STATIC_URL, STATIC_META_URL, "static:new_tle.txt");
  }
}

async function download(url: string, metaUrl: string | null, source: string): Promise<Catalog> {
  const [text, metadata] = await Promise.all([
    fetch(url).then((r) => {
      if (!r.ok) throw new Error(`Catalogue download failed (${r.status})`);
      return r.text();
    }),
    metaUrl
      ? fetch(metaUrl)
          .then((r) => (r.ok ? (r.json() as Promise<CatalogMetadata>) : null))
          .catch(() => null)
      : Promise.resolve(null),
  ]);
  return parseCatalog(text, source, metadata);
}
