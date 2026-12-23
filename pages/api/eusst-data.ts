import type { NextApiRequest, NextApiResponse } from "next";
import { isAuthorized } from "@/lib/siteAuth";
import { loadDataset, minUpdateMinutes, nextUpdateAllowedMs, scheduledRefreshConfigured } from "@/lib/eusstServer";
import { storageAvailable } from "@/lib/privateStore";

// Returns the stored EU SST re-entry data (never cached: it changes with each update).

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") return res.status(405).json({ message: "Method not allowed" });
  if (!(await isAuthorized(req.cookies))) return res.status(401).json({ message: "Sign-in required" });
  res.setHeader("Cache-Control", "no-store, max-age=0");
  try {
    const { dataset, storage } = await loadDataset();
    return res.status(200).json({
      success: true,
      dataset,
      storage,
      clientConfigured: !!process.env.EUSST_CLIENT_ID,
      // False on Vercel without a Blob store: updates could not be kept.
      storageConfigured: storageAvailable(),
      // The forms show the update-token field only when the site asks for one.
      updateTokenRequired: !!process.env.APP_UPDATE_TOKEN,
      minUpdateMinutes: minUpdateMinutes(),
      nextUpdateMs: await nextUpdateAllowedMs(),
      scheduledRefresh: scheduledRefreshConfigured(),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("eusst-data failed:", message);
    return res.status(500).json({ success: false, message });
  }
}
