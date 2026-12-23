import type { NextApiRequest, NextApiResponse } from "next";
import { isAuthorized } from "@/lib/siteAuth";
import { eusstToken, fetchFgReportPdf, fgPdfFolder, isDownloadId, loadDataset } from "@/lib/eusstServer";
import { NO_STORAGE_MESSAGE, storageAvailable } from "@/lib/privateStore";

// EU SST fragmentation report PDFs, behind the site password.
//   GET ?id=<product id>  opens a stored PDF (never calls EU SST).
//   POST { id, username, password }  downloads one report from EU SST with the
//     user's own account (used once, not stored) and stores it for everyone.
//     Only products of the stored fragmentation events; one request per report.

export const config = { maxDuration: 60 };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await isAuthorized(req.cookies))) return res.status(401).json({ message: "Sign-in required" });

  if (req.method === "GET") {
    const id = typeof req.query.id === "string" ? req.query.id : "";
    if (!isDownloadId(id)) return res.status(400).json({ message: "Invalid product id" });
    try {
      const pdf = await fgPdfFolder.get(`${id}.pdf`);
      if (!pdf) return res.status(404).json({ message: "This report is not stored on this site yet: download it in the Fragmentations tab." });
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="eusst-fragmentation-${id}.pdf"`);
      res.setHeader("Cache-Control", "private, no-store");
      return res.status(200).send(pdf);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("frag-report failed:", message);
      return res.status(500).json({ message: "Could not read the stored report", error: message });
    }
  }

  if (req.method !== "POST") return res.status(405).json({ message: "Method not allowed" });
  const requiredToken = process.env.APP_UPDATE_TOKEN;
  if (requiredToken && req.headers["x-update-token"] !== requiredToken) {
    return res.status(403).json({ message: "Forbidden: invalid update token" });
  }
  const id = typeof req.body?.id === "string" ? req.body.id : "";
  const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!isDownloadId(id)) return res.status(400).json({ message: "Invalid product id" });
  if (!username || !password) return res.status(400).json({ message: "Your EU SST username and password are required" });
  if (!storageAvailable()) return res.status(503).json({ message: NO_STORAGE_MESSAGE, stored: false });
  try {
    const { dataset } = await loadDataset();
    const known = dataset?.fg?.some((e) => e.products.some((p) => p.id === id));
    if (!known) return res.status(404).json({ message: "This report is not in the stored EU SST fragmentation list" });
    if (await fgPdfFolder.get(`${id}.pdf`)) return res.status(200).json({ message: "This report is already stored.", stored: true });
    const token = await eusstToken({ username, password });
    const bytes = await fetchFgReportPdf(token, id);
    const storage = await fgPdfFolder.put(`${id}.pdf`, Buffer.from(bytes), "application/pdf");
    if (storage === "none") {
      return res.status(500).json({
        message: "Downloaded from EU SST, but this server has no storage, so nothing was kept: connect a Vercel Blob store to the project (Storage tab) and redeploy.",
        stored: false,
      });
    }
    return res.status(200).json({ message: "Report stored.", stored: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("frag-report download failed:", message);
    return res.status(502).json({ message: "The download from EU SST failed", error: message });
  }
}
