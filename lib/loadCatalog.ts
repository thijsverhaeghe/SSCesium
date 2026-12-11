import { Catalog, CatalogMetadata, parseCatalog } from "./catalog";

/** Locate the catalogue through /api/get-tle and download it (3LE + optional metadata). */
export async function loadCatalog(): Promise<Catalog> {
  let url = "/new_tle.txt";
  let metaUrl: string | null = "/new_tle_meta.json";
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
