import type { NextApiRequest, NextApiResponse } from "next";
import { isAuthorized } from "@/lib/siteAuth";
import { storedFgPdfIds } from "@/lib/eusstServer";
import { loadHistory, storedHistoryIndex } from "@/lib/fragHistoryServer";
import { isFragEventId } from "@/lib/fragmentation";

// What is stored for the Fragmentations tab, from this site's storage only
// (never calls Space-Track or EU SST). Behind the site password, never cached.
//   GET                 -> { history: [{ eventId, downloadedMs }], pdfs: [id] }
//   GET ?eventId=<id>   -> { history: FragHistory | null }

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") return res.status(405).json({ message: "Method not allowed" });
  if (!(await isAuthorized(req.cookies))) return res.status(401).json({ message: "Sign-in required" });
  res.setHeader("Cache-Control", "private, no-store");
  try {
    const eventId = typeof req.query.eventId === "string" ? req.query.eventId : null;
    if (eventId !== null) {
      if (!isFragEventId(eventId)) return res.status(400).json({ message: "Invalid event id" });
      return res.status(200).json({ success: true, history: await loadHistory(eventId) });
    }
    const [history, pdfs] = await Promise.all([storedHistoryIndex(), storedFgPdfIds()]);
    return res.status(200).json({ success: true, history, pdfs });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("frag-data failed:", message);
    return res.status(500).json({ success: false, message });
  }
}
