import type { NextApiRequest, NextApiResponse } from "next";
import { isAuthorized } from "@/lib/siteAuth";
import { EusstHttpError, downloadConjunctions, eusstToken } from "@/lib/eusstServer";

// The collision-avoidance events of the user's own organisation (EU SST /api/ca/event).
// Body: { username, password }: the user's EU SST account, used once and not stored.
// Unlike the re-entry and Large vs. Large data, these events are returned to the
// person who asked only and never stored on the site: they belong to that
// organisation. EU SST answers 403 for accounts without registered satellites.

export const config = { maxDuration: 60 };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).json({ message: "Method not allowed" });
  if (!(await isAuthorized(req.cookies))) return res.status(401).json({ message: "Sign-in required" });
  res.setHeader("Cache-Control", "no-store, max-age=0");

  const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!username || !password) return res.status(400).json({ message: "Your EU SST username and password are required" });

  try {
    const token = await eusstToken({ username, password });
    const events = await downloadConjunctions(token, "ca");
    return res.status(200).json({ events, generated: new Date().toISOString() });
  } catch (error) {
    if (error instanceof EusstHttpError && (error.status === 403 || error.status === 401)) {
      return res.status(403).json({
        message:
          "This EU SST account has no access to collision-avoidance events. EU SST provides them to organisations with satellites registered for its collision-avoidance service.",
      });
    }
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("eusst-ca failed:", message);
    return res.status(502).json({ message: "Could not load the collision-avoidance events", error: message });
  }
}
