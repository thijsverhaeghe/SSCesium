import type { NextApiRequest, NextApiResponse } from "next";
import fs from "fs";
import path from "path";
import { GpRecord, gpRecordsToCatalogFiles } from "@/lib/catalog";
import { isAuthorized } from "@/lib/siteAuth";
import { BLOB_DIR } from "@/lib/catalogStore";
import { NO_STORAGE_MESSAGE, blobConfigured, publicBlobAuth } from "@/lib/privateStore";
import { ST_BASE, spaceTrackLogin as login } from "@/lib/spaceTrack";

// Downloads the current Space-Track GP catalogue (on-orbit objects with an
// element set from the last 30 days) and stores it as
//   - a 3LE text file (what the viewer propagates), and
//   - a small metadata file (object type, country, RCS size, launch date).
// On Vercel both go to Blob storage; locally they are written to /public.

const GP_FILTER = "class/gp/decay_date/null-val/epoch/%3Enow-30/orderby/norad_cat_id";
const GP_FIELDS = "NORAD_CAT_ID,OBJECT_NAME,OBJECT_ID,OBJECT_TYPE,COUNTRY_CODE,RCS_SIZE,LAUNCH_DATE,TLE_LINE0,TLE_LINE1,TLE_LINE2";

export const config = { maxDuration: 60 };

async function downloadCatalog(cookie: string, generated: string) {
  // Preferred: GP class as JSON with metadata fields.
  try {
    const res = await fetch(`${ST_BASE}/basicspacedata/query/${GP_FILTER}/predicates/${GP_FIELDS}/format/json`, {
      headers: { Cookie: cookie },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const records = (await res.json()) as GpRecord[];
    if (!Array.isArray(records) || records.length < 100) throw new Error("unexpected JSON payload");
    return gpRecordsToCatalogFiles(records, generated, "space-track gp (json)");
  } catch (e) {
    console.warn("GP JSON download failed, falling back to 3LE:", e);
  }
  // Fallback: plain 3LE, no metadata (types are then guessed from names).
  const res = await fetch(`${ST_BASE}/basicspacedata/query/${GP_FILTER}/format/3le`, { headers: { Cookie: cookie } });
  if (!res.ok) throw new Error(`Failed to download TLE data (HTTP ${res.status})`);
  const tleText = await res.text();
  if (tleText.length < 1000) throw new Error("Received empty or invalid TLE data");
  return { tleText, metadata: null, count: Math.floor(tleText.split("\n").length / 3) };
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).json({ message: "Method not allowed" });
  // The middleware already checks this; repeated here as a second line of defence.
  if (!(await isAuthorized(req.cookies))) return res.status(401).json({ message: "Sign-in required" });

  const username = typeof req.body?.username === "string" ? req.body.username : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!username || !password) return res.status(400).json({ message: "Username and password are required" });

  const requiredToken = process.env.APP_UPDATE_TOKEN;
  if (requiredToken && req.headers["x-update-token"] !== requiredToken) {
    return res.status(403).json({ message: "Forbidden: invalid update token" });
  }

  const isVercel = process.env.VERCEL === "1";
  const hasBlob = blobConfigured();
  if (isVercel && !hasBlob) return res.status(503).json({ message: NO_STORAGE_MESSAGE, storageType: "none" });

  try {
    const cookie = await login(username, password);
    const generated = new Date().toISOString();
    const { tleText, metadata, count } = await downloadCatalog(cookie, generated);
    const metaText = metadata ? JSON.stringify(metadata) : null;

    let storageType: "vercel-blob" | "local-file" | "none" = "none";
    if (isVercel && hasBlob) {
      // Every download gets its own file name. Blob files are cached for a month
      // by browsers and the CDN, so overwriting one name would keep serving the
      // old catalogue. /api/get-tle picks the newest; older ones are the history.
      const { put } = await import("@vercel/blob");
      const opts = { access: "public" as const, addRandomSuffix: false, ...publicBlobAuth() };
      const stem = `${BLOB_DIR}catalog-${generated.replace(/[:.]/g, "-")}`;
      // Metadata first: get-tle looks for the .txt, so it never sees a half-written pair.
      if (metaText) await put(`${stem}-meta.json`, metaText, { ...opts, contentType: "application/json" });
      await put(`${stem}.txt`, tleText, { ...opts, contentType: "text/plain" });
      storageType = "vercel-blob";
    } else if (!isVercel) {
      const dir = path.join(process.cwd(), "public");
      fs.writeFileSync(path.join(dir, "new_tle.txt"), tleText);
      if (metaText) fs.writeFileSync(path.join(dir, "new_tle_meta.json"), metaText);
      storageType = "local-file";
    }

    return res.status(200).json({
      message:
        storageType === "none"
          ? "Catalogue downloaded, but no persistent storage is configured (set up Vercel Blob)."
          : `Catalogue updated: ${count.toLocaleString()} objects${metadata ? " with metadata" : ""}.`,
      count,
      withMetadata: !!metadata,
      storageType,
      generated,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("update-tle failed:", message);
    return res.status(500).json({ message: "Failed to update the catalogue", error: message });
  }
}
