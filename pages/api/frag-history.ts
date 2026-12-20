import type { NextApiRequest, NextApiResponse } from "next";
import { isAuthorized } from "@/lib/siteAuth";
import { loadDataset } from "@/lib/eusstServer";
import { MIN_GAP_MS, downloadHistory, lastDownloadMs, loadHistory, redownloadCheck, storedHistoryIndex } from "@/lib/fragHistoryServer";
import { fmtInt } from "@/lib/format";
import { isFragEventId } from "@/lib/fragmentation";

// Downloads the orbital data of one fragmentation event's objects at the time
// of the event from Space-Track and stores it for everyone (see
// lib/fragHistoryServer.ts).
// Body: { eventId, username, password }: the user's own Space-Track account,
// used once and not stored. Only events in the stored EU SST list can be
// downloaded; each one once, and again only when Space-Track can have new data
// for it (at most once a day); two downloads at least MIN_GAP_MS apart.

export const config = { maxDuration: 60 };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).json({ message: "Method not allowed" });
  if (!(await isAuthorized(req.cookies))) return res.status(401).json({ message: "Sign-in required" });
  const requiredToken = process.env.APP_UPDATE_TOKEN;
  if (requiredToken && req.headers["x-update-token"] !== requiredToken) {
    return res.status(403).json({ message: "Forbidden: invalid update token" });
  }

  const eventId = typeof req.body?.eventId === "string" ? req.body.eventId : "";
  const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!isFragEventId(eventId)) return res.status(400).json({ message: "Invalid event id" });
  if (!username || !password) return res.status(400).json({ message: "Your Space-Track username and password are required" });

  try {
    const { dataset } = await loadDataset();
    const ev = dataset?.fg?.find((e) => e.eventId === eventId);
    if (!ev) return res.status(404).json({ message: "This event is not in the stored EU SST fragmentation list" });

    const nowMs = Date.now();
    const stored = (await storedHistoryIndex()).find((x) => x.eventId === eventId);
    const storedHistory = stored ? await loadHistory(eventId) : null;
    const check = redownloadCheck(ev, stored ? { lastMs: stored.downloadedMs, windows: storedHistory?.windows.map((w) => w.id) ?? [] } : null, nowMs);
    if (!check.ok) return res.status(429).json({ message: check.reason, nextMs: check.nextMs ?? null });
    const last = await lastDownloadMs();
    if (last !== null && nowMs - last < MIN_GAP_MS) {
      return res.status(429).json({ message: "Another event's data was downloaded a moment ago. To respect Space-Track's rate limits, try again in half a minute." });
    }

    const { history, storage, queries, skipped } = await downloadHistory(ev, { username, password }, nowMs);
    const withSets = history.objects.filter((o) => o.before || o.after || o.snaps).length;
    return res.status(200).json({
      message:
        storage === "none"
          ? "Downloaded, but no persistent storage is configured (set up Vercel Blob)."
          : `Stored: ${fmtInt(history.catalogued)} catalogued pieces of ${history.launches.join(", ")}, ${fmtInt(withSets)} with element sets around the event (${queries} Space-Track queries)${
              skipped.length ? `; ${skipped.length} later snapshot${skipped.length > 1 ? "s" : ""} skipped for time, download again tomorrow for ${skipped.length > 1 ? "them" : "it"}` : ""
            }.`,
      storage,
      downloaded: history.downloaded,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("frag-history failed:", message);
    return res.status(502).json({ message: "The download from Space-Track failed", error: message });
  }
}
