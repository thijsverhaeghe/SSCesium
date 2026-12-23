// Server-side access to Space-Track.org (never import this from browser code).
// A person's account signs in for one download and is not stored.
//
// Space-Track asks API users to stay below 30 requests a minute and 300 an
// hour, and to download history (gp_history) once and keep it: every caller
// here makes a handful of queries and stores the result.

import { timeoutError } from "./budget";

export const ST_BASE = "https://www.space-track.org";

function cookieHeaderFrom(setCookie: string | null): string | null {
  if (!setCookie) return null;
  const parts = setCookie.split(/,(?=\s*[^=;,:\s]+=[^;,:\s]+)/g);
  const pairs = parts.map((p) => p.trim().split(";")[0]).filter(Boolean);
  return pairs.length ? pairs.join("; ") : null;
}

/** Signs in and returns the session cookie. */
export async function spaceTrackLogin(username: string, password: string, timeoutMs = 30000): Promise<string> {
  let res: Response;
  let body: string;
  try {
    res = await fetch(`${ST_BASE}/ajaxauth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `identity=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`,
      signal: AbortSignal.timeout(timeoutMs),
    });
    body = await res.text();
  } catch (e) {
    throw timeoutError(e, "Space-Track login", timeoutMs);
  }
  if (!res.ok) throw new Error(`Space-Track login failed (HTTP ${res.status})`);
  if (/failed/i.test(body)) throw new Error("Space-Track login failed: check username and password");
  const cookie = cookieHeaderFrom(res.headers.get("set-cookie"));
  if (!cookie) throw new Error("Space-Track login returned no session cookie");
  return cookie;
}

/** Ends the session (best effort). */
export async function spaceTrackLogout(cookie: string): Promise<void> {
  try {
    await fetch(`${ST_BASE}/ajaxauth/logout`, { headers: { Cookie: cookie }, signal: AbortSignal.timeout(5000) });
  } catch {
    /* the session expires anyway */
  }
}

/**
 * GET /basicspacedata/query/<query> as text. Space-Track reports some errors
 * with HTTP 200 and a JSON body ({"error": …}): those throw too.
 */
export async function spaceTrackQuery(cookie: string, query: string, timeoutMs = 120000): Promise<string> {
  let res: Response;
  let text: string;
  try {
    res = await fetch(`${ST_BASE}/basicspacedata/query/${query}`, { headers: { Cookie: cookie }, signal: AbortSignal.timeout(timeoutMs) });
    text = await res.text();
  } catch (e) {
    throw timeoutError(e, `Space-Track ${query.split("/")[1] ?? "query"}`, timeoutMs);
  }
  if (!res.ok) throw new Error(`Space-Track query failed (HTTP ${res.status})${text ? `: ${text.slice(0, 160)}` : ""}`);
  const head = text.trimStart().slice(0, 1);
  if (head === "{") {
    let message = text.slice(0, 160);
    try {
      const j = JSON.parse(text) as { error?: string };
      if (j.error) message = j.error;
    } catch {
      /* keep the text */
    }
    throw new Error(`Space-Track: ${message}`);
  }
  return text;
}
