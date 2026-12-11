import type { NextApiRequest, NextApiResponse } from "next";
import fs from "fs";
import path from "path";
import { isAuthorized } from "@/lib/siteAuth";

// Tells the client where to download the catalogue from (the files are large,
// so they are never proxied through this function):
//   1. Vercel Blob  tle/latest.txt (+ tle/latest-meta.json)
//   2. static files in /public (new_tle.txt + new_tle_meta.json, then older fallbacks)

const STATIC_FILES = ["new_tle.txt", "tle_04_13_2024.txt"];
const STATIC_META = "new_tle_meta.json";

type Located = { url: string; metaUrl: string | null; source: string };

async function fromBlob(): Promise<Located | null> {
  if (!process.env.VERCEL || !process.env.BLOB_READ_WRITE_TOKEN) return null;
  try {
    const { list } = await import("@vercel/blob");
    const { blobs } = await list({ prefix: "tle/latest", limit: 10 });
    const tle = blobs.find((b) => b.pathname === "tle/latest.txt");
    if (!tle) return null;
    const meta = blobs.find((b) => b.pathname === "tle/latest-meta.json");
    return { url: tle.url, metaUrl: meta?.url ?? null, source: "vercel-blob" };
  } catch (e) {
    console.error("Vercel Blob lookup failed:", e);
    return null;
  }
}

function fromPublic(): Located | null {
  const dir = path.join(process.cwd(), "public");
  for (const file of STATIC_FILES) {
    if (process.env.VERCEL || fs.existsSync(path.join(dir, file))) {
      const hasMeta = file === "new_tle.txt" && (process.env.VERCEL || fs.existsSync(path.join(dir, STATIC_META)));
      return { url: `/${file}`, metaUrl: hasMeta ? `/${STATIC_META}` : null, source: `static:${file}` };
    }
  }
  return null;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") return res.status(405).json({ message: "Method not allowed" });
  if (!(await isAuthorized(req.cookies))) return res.status(401).json({ message: "Sign-in required" });
  const located = (await fromBlob()) ?? fromPublic();
  if (!located) return res.status(404).json({ success: false, message: "No catalogue found" });
  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json({ success: true, ...located });
}
