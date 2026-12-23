import type { NextApiRequest, NextApiResponse } from "next";
import { isAuthorized } from "@/lib/siteAuth";
import { GCAT_MIN_INTERVAL_MS, downloadPayloadList, loadPayloadList, savePayloadList } from "@/lib/gcatServer";
import { NO_STORAGE_MESSAGE, storageAvailable } from "@/lib/privateStore";

// Downloads GCAT's payload catalogue and stores the payloads of interest for the
// SATRAN tab (lib/gcatServer.ts). No credentials: GCAT is public (CC-BY-4.0).
// At most once every few hours, since GCAT itself changes every few days.

export const config = { maxDuration: 60 };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).json({ message: "Method not allowed" });
  if (!(await isAuthorized(req.cookies))) return res.status(401).json({ message: "Sign-in required" });
  const requiredToken = process.env.APP_UPDATE_TOKEN;
  if (requiredToken && req.headers["x-update-token"] !== requiredToken) return res.status(403).json({ message: "Forbidden: invalid update token" });
  if (!storageAvailable()) return res.status(503).json({ message: NO_STORAGE_MESSAGE, storage: "none" });

  try {
    const stored = await loadPayloadList();
    const last = stored ? Date.parse(stored.generated) : NaN;
    if (Number.isFinite(last) && Date.now() - last < GCAT_MIN_INTERVAL_MS) {
      return res.status(429).json({
        message: `The satellite purposes were updated less than ${GCAT_MIN_INTERVAL_MS / 3600e3} hours ago (GCAT itself changes every few days): try again later.`,
        nextUpdateMs: last + GCAT_MIN_INTERVAL_MS,
      });
    }
    const list = await downloadPayloadList();
    const storage = await savePayloadList(list);
    return res.status(200).json({
      message: `Satellite purposes updated: ${list.rows.length.toLocaleString("en-US")} operating imaging, radar, SIGINT and early-warning payloads${list.gcatUpdated ? ` (GCAT of ${list.gcatUpdated})` : ""}.`,
      count: list.rows.length,
      storage,
      generated: list.generated,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("gcat-update failed:", message);
    return res.status(500).json({ message: "The satellite purposes could not be updated", error: message });
  }
}
