import type { NextApiRequest, NextApiResponse } from "next";
import { isAuthorized } from "@/lib/siteAuth";
import { isDownloadId, readStoredPdf } from "@/lib/eusstServer";

// Opens the PDF of an EU SST re-entry report. PDFs are downloaded together with
// the data (with the account of whoever updates it) and served from storage only:
// opening a report never calls EU SST. Behind the site password, never cached.

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") return res.status(405).json({ message: "Method not allowed" });
  if (!(await isAuthorized(req.cookies))) return res.status(401).json({ message: "Sign-in required" });
  const id = typeof req.query.id === "string" ? req.query.id : "";
  if (!isDownloadId(id)) return res.status(400).json({ message: "Invalid product id" });
  try {
    const pdf = await readStoredPdf(id);
    if (!pdf) {
      return res.status(404).json({ message: "This report PDF is not stored yet. It is downloaded with the next EU SST data update." });
    }
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="eusst-reentry-${id}.pdf"`);
    res.setHeader("Cache-Control", "private, no-store");
    return res.status(200).send(pdf);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("eusst-report failed:", message);
    return res.status(500).json({ message: "Could not read the stored EU SST report", error: message });
  }
}
