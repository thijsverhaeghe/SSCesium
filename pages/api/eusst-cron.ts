import type { NextApiRequest, NextApiResponse } from "next";
import { nextUpdateAllowedMs, runUpdate, serverCredentials } from "@/lib/eusstServer";
import { NO_STORAGE_MESSAGE, storageAvailable } from "@/lib/privateStore";

// Scheduled EU SST refresh (Vercel Cron, see vercel.json). Vercel calls it with
// "Authorization: Bearer <CRON_SECRET>". It runs only when CRON_SECRET and a
// server EU SST account (EUSST_USERNAME / EUSST_PASSWORD, ideally a dedicated
// account rather than a personal one) are configured, and it respects the same
// minimum interval as manual updates. Excluded from the site password in
// middleware.ts: the secret protects it.

export const config = { maxDuration: 60 };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ message: "Unauthorized" });
  const creds = serverCredentials();
  if (!creds) return res.status(200).json({ skipped: "No EU SST account is configured on the server" });
  if (!storageAvailable()) return res.status(200).json({ skipped: NO_STORAGE_MESSAGE });
  try {
    if ((await nextUpdateAllowedMs()) !== null) return res.status(200).json({ skipped: "Updated recently" });
    const { dataset, storage, pdfsFetched, timings } = await runUpdate(creds, "scheduled");
    console.log(`eusst-cron: storage ${storage}; ${dataset.events.length} re-entry, ${dataset.fg?.length ?? "no"} fragmentation events; ${timings}`);
    return res.status(200).json({ updated: dataset.events.length, fragmentations: dataset.fg?.length ?? null, storage, pdfsFetched, generated: dataset.generated });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("eusst-cron failed:", message);
    return res.status(502).json({ message });
  }
}
