import type { NextApiRequest, NextApiResponse } from "next";
import fs from "fs";
import path from "path";
import { isAuthorized } from "@/lib/siteAuth";
import { Located, bundledGeneratedMs, newestBlobCatalog } from "@/lib/catalogStore";
import { blobConfigured, publicBlobAuth } from "@/lib/privateStore";

// Tells the client where to download the catalogue from. The files are large,
// so they are never proxied through this function. Sources (lib/catalogStore.ts):
//   - the newest catalogue in Vercel Blob (downloads made from the Data tab)
//   - the catalogue committed to public/ (new_tle.txt + new_tle_meta.json)
// The newer one wins.

const STATIC_FILES = ["new_tle.txt", "tle_04_13_2024.txt"];
const STATIC_META = "new_tle_meta.json";

async function fromBlob(): Promise<Located | null> {
  if (!process.env.VERCEL || !blobConfigured()) return null;
  try {
    const { list } = await import("@vercel/blob");
    const blobs: { pathname: string; url: string; uploadedAt: Date }[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const res = await list({ prefix: "tle/", limit: 1000, cursor, ...publicBlobAuth() });
      blobs.push(...res.blobs);
      if (!res.hasMore || !res.cursor) break;
      cursor = res.cursor;
    }
    return newestBlobCatalog(blobs);
  } catch (e) {
    console.error("Vercel Blob lookup failed:", e);
    return null;
  }
}

function fromPublic(): Located | null {
  const dir = path.join(process.cwd(), "public");
  for (const file of STATIC_FILES) {
    // On Vercel, public/ is served by the CDN and is not on the function's disk.
    if (process.env.VERCEL || fs.existsSync(path.join(dir, file))) {
      const main = file === STATIC_FILES[0];
      const hasMeta = main && (process.env.VERCEL || fs.existsSync(path.join(dir, STATIC_META)));
      return {
        url: `/${file}`,
        metaUrl: hasMeta ? `/${STATIC_META}` : null,
        source: `static:${file}`,
        generatedMs: main ? bundledGeneratedMs() : null,
      };
    }
  }
  return null;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") return res.status(405).json({ message: "Method not allowed" });
  if (!(await isAuthorized(req.cookies))) return res.status(401).json({ message: "Sign-in required" });
  const blob = await fromBlob();
  const local = fromPublic();
  // Newest wins; a Blob catalogue beats a committed file of unknown age.
  const located = blob && local && (local.generatedMs ?? 0) > (blob.generatedMs ?? 0) ? local : (blob ?? local);
  if (!located) return res.status(404).json({ success: false, message: "No catalogue found" });
  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json({ success: true, ...located });
}
