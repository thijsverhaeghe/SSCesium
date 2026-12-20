// Server-side access to Space-Track.org (never import this from browser code).
// A person's account signs in for one download and is not stored.
//
// Space-Track asks API users to stay below 30 requests a minute and 300 an
// hour, and to download history (gp_history) once and keep it: every caller
// here makes a handful of queries and stores the result.

export const ST_BASE = "https://www.space-track.org";

function cookieHeaderFrom(setCookie: string | null): string | null {
  if (!setCookie) return null;
  const parts = setCookie.split(/,(?=\s*[^=;,:\s]+=[^;,:\s]+)/g);
  const pairs = parts.map((p) => p.trim().split(";")[0]).filter(Boolean);
  return pairs.length ? pairs.join("; ") : null;
}

/** Signs in and returns the session cookie. */
export async function spaceTrackLogin(username: string, password: string): Promise<string> {
  const res = await fetch(`${ST_BASE}/ajaxauth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `identity=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`,
  });
  if (!res.ok) throw new Error(`Space-Track login failed (HTTP ${res.status})`);
  const body = await res.text();
  if (/failed/i.test(body)) throw new Error("Space-Track login failed: check username and password");
  const cookie = cookieHeaderFrom(res.headers.get("set-cookie"));
  if (!cookie) throw new Error("Space-Track login returned no session cookie");
  return cookie;
}

/** Ends the session (best effort). */
export async function spaceTrackLogout(cookie: string): Promise<void> {
  try {
    await fetch(`${ST_BASE}/ajaxauth/logout`, { headers: { Cookie: cookie } });
  } catch {
    /* the session expires anyway */
  }
}

/**
 * GET /basicspacedata/query/<query> as text. Space-Track reports some errors
 * with HTTP 200 and a JSON body ({"error": …}): those throw too.
 */
export async function spaceTrackQuery(cookie: string, query: string): Promise<string> {
  const res = await fetch(`${ST_BASE}/basicspacedata/query/${query}`, { headers: { Cookie: cookie } });
  const text = await res.text();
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
