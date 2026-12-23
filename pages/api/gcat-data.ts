import type { NextApiRequest, NextApiResponse } from "next";
import { isAuthorized } from "@/lib/siteAuth";
import { GCAT_MIN_INTERVAL_MS, loadPayloadList } from "@/lib/gcatServer";
import { storageAvailable } from "@/lib/privateStore";

// The stored GCAT payload purposes for the SATRAN tab (never calls GCAT itself).
// Behind the site password, never cached.
//   GET -> { list: SatranPayloadList | null, nextUpdateMs, updateTokenRequired, storage }

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") return res.status(405).json({ message: "Method not allowed" });
  if (!(await isAuthorized(req.cookies))) return res.status(401).json({ message: "Sign-in required" });
  res.setHeader("Cache-Control", "private, no-store");
  try {
    const list = await loadPayloadList();
    const last = list ? Date.parse(list.generated) : NaN;
    return res.status(200).json({
      success: true,
      list,
      nextUpdateMs: Number.isFinite(last) ? last + GCAT_MIN_INTERVAL_MS : null,
      updateTokenRequired: !!process.env.APP_UPDATE_TOKEN,
      storage: storageAvailable(),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("gcat-data failed:", message);
    return res.status(500).json({ success: false, message });
  }
}
