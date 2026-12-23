import type { NextApiRequest, NextApiResponse } from "next";
import { isAuthorized } from "@/lib/siteAuth";
import { minUpdateMinutes, nextUpdateAllowedMs, runUpdate } from "@/lib/eusstServer";
import { NO_STORAGE_MESSAGE, storageAvailable } from "@/lib/privateStore";

// Downloads the current EU SST re-entry predictions, Large vs. Large
// conjunctions and fragmentation events and stores them for everyone using the
// site (see lib/eusstServer.ts).
// Body: { username, password }: the user's own EU SST account, used once to sign
// in and not stored. A server account (EUSST_USERNAME / EUSST_PASSWORD) is never
// used here; only the optional scheduled refresh (eusst-cron.ts) uses it.
// At most one update per EUSST_MIN_UPDATE_MINUTES (default 30), whoever asks:
// this spares EU SST's service and the accounts used.

export const config = { maxDuration: 60 };

const hhmm = (ms: number) => `${new Date(ms).toISOString().slice(11, 16)} UTC`;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).json({ message: "Method not allowed" });
  if (!(await isAuthorized(req.cookies))) return res.status(401).json({ message: "Sign-in required" });

  const requiredToken = process.env.APP_UPDATE_TOKEN;
  if (requiredToken && req.headers["x-update-token"] !== requiredToken) {
    return res.status(403).json({ message: "Forbidden: invalid update token" });
  }

  const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!username || !password) return res.status(400).json({ message: "Your EU SST username and password are required" });
  const creds = { username, password };
  // Without storage the download would be lost: do not spend EU SST requests on it.
  if (!storageAvailable()) return res.status(503).json({ message: NO_STORAGE_MESSAGE, storage: "none" });

  try {
    const next = await nextUpdateAllowedMs();
    if (next !== null) {
      return res.status(429).json({
        message: `The EU SST data was updated less than ${minUpdateMinutes()} min ago. To spare the EU SST service and the accounts used, the next update is possible at ${hhmm(next)}.`,
        nextUpdateMs: next,
      });
    }
    const { dataset, storage, pdfsFetched, pdfsDeferred, timings } = await runUpdate(creds, "user-account");
    const upcoming = dataset.events.filter((e) => e.windowEndMs >= Date.now()).length;
    // One line per update in the function logs (Vercel: Logs), without any account details.
    console.log(
      `eusst-update: storage ${storage}; ${dataset.events.length} re-entry, ${dataset.lvsl?.length ?? "no"} LvsL, ${dataset.fg?.length ?? "no"} fragmentation events; ${pdfsFetched} PDFs (${pdfsDeferred} deferred); ${timings}${
        dataset.fgError ? `; FG error: ${dataset.fgError}` : ""
      }`
    );
    if (storage === "none") {
      return res.status(500).json({
        message:
          "Downloaded from EU SST, but this server has no storage, so nothing was kept: connect a Vercel Blob store to the project (Storage tab) and redeploy.",
        storage,
      });
    }
    return res.status(200).json({
      message: `EU SST data updated: ${dataset.events.length} re-entry events, ${upcoming} current or upcoming${pdfsFetched ? `, ${pdfsFetched} new report PDF${pdfsFetched > 1 ? "s" : ""}` : ""}; ${
        dataset.lvsl ? `${dataset.lvsl.length} Large vs. Large conjunction${dataset.lvsl.length === 1 ? "" : "s"}` : `Large vs. Large conjunctions unavailable (${dataset.lvslError ?? "unknown error"})`
      }; ${dataset.fg ? `${dataset.fg.length} fragmentation event${dataset.fg.length === 1 ? "" : "s"}` : `fragmentation events unavailable (${dataset.fgError ?? "unknown error"})`}.${
        pdfsDeferred ? ` ${pdfsDeferred} report PDF${pdfsDeferred > 1 ? "s" : ""} left for the next update.` : ""
      }`,
      count: dataset.events.length,
      upcoming,
      storage,
      generated: dataset.generated,
      fragmentations: dataset.fg?.length ?? null,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("eusst-update failed:", message);
    return res.status(502).json({ message: "Failed to update the EU SST data", error: message });
  }
}
