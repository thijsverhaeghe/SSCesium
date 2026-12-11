// Site-wide password protection (one shared password, no user accounts).
//
// When SITE_PASSWORD is set, middleware.ts lets a request through only if it
// carries a valid session cookie. The cookie is "<expiry>.<HMAC-SHA256>"; the
// HMAC key is derived from SITE_PASSWORD (plus SITE_SESSION_SECRET if set), so
// changing the password signs everyone out. Web Crypto only: this runs both in
// the Edge middleware and in Node API routes.

export const AUTH_COOKIE = "ssc_auth";
/** Not secret: lets the client know it may offer "Sign out". */
export const HINT_COOKIE = "ssc_signed_in";
export const SESSION_DAYS = 30;

const enc = new TextEncoder();

export function sitePassword(): string | null {
  return process.env.SITE_PASSWORD || null;
}

async function hmac(message: string): Promise<string> {
  const password = sitePassword() ?? "";
  const secret = process.env.SITE_SESSION_SECRET ?? "";
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(`ssc-site-auth-v1\u0000${password}\u0000${secret}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(message)));
  let bin = "";
  for (const b of sig) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Constant-time comparison of two strings. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Compare a submitted password with SITE_PASSWORD without leaking timing. */
export async function checkPassword(input: string): Promise<boolean> {
  const password = sitePassword();
  if (!password) return false;
  const [a, b] = await Promise.all([hmac(`pw|${input}`), hmac(`pw|${password}`)]);
  return safeEqual(a, b);
}

export async function createSessionToken(nowMs = Date.now()): Promise<string> {
  const exp = Math.floor(nowMs / 1000) + SESSION_DAYS * 86400;
  return `${exp}.${await hmac(`session|${exp}`)}`;
}

export async function verifySessionToken(token: string | undefined | null, nowMs = Date.now()): Promise<boolean> {
  if (!token || !sitePassword()) return false;
  const dot = token.indexOf(".");
  if (dot < 1) return false;
  const expText = token.slice(0, dot);
  if (!/^\d{1,12}$/.test(expText)) return false;
  if (Number(expText) * 1000 <= nowMs) return false;
  return safeEqual(token.slice(dot + 1), await hmac(`session|${expText}`));
}

/** For API routes: true when protection is off or the request has a valid session. */
export async function isAuthorized(cookies: Partial<Record<string, string>>): Promise<boolean> {
  if (!sitePassword()) return true;
  return verifySessionToken(cookies[AUTH_COOKIE]);
}

/** Only same-site paths are allowed as the post-login destination. */
export function safeNextPath(next: string | null | undefined): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return "/";
  if (next === "/login" || next.startsWith("/login?") || next === "/logout") return "/";
  return next;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The login page: plain HTML and inline CSS, so it needs none of the app's files. */
export function loginPageHtml(next: string, error: string | null): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Sign in · Space Object Catalogue</title>
<style>
  * { box-sizing: border-box; margin: 0; }
  html, body { height: 100%; }
  body {
    display: grid; place-items: center; padding: 20px;
    background: radial-gradient(1200px 700px at 70% 20%, #10203a 0%, #060a12 60%);
    color: #e6edf6; font: 14px/1.45 Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  }
  form {
    width: min(360px, 100%); display: grid; gap: 14px; padding: 24px;
    background: rgba(10, 15, 25, 0.85); border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 14px; box-shadow: 0 12px 40px rgba(0, 0, 0, 0.45);
  }
  header { display: flex; gap: 12px; align-items: center; }
  header img { border-radius: 10px; }
  h1 { font-size: 15px; font-weight: 650; }
  header p, .hint { color: #8b98ab; font-size: 12px; }
  label { display: grid; gap: 6px; font-size: 12.5px; color: #8b98ab; }
  input[type=password] {
    width: 100%; padding: 10px 12px; border-radius: 9px; font: inherit; color: inherit;
    background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.16); outline: none;
  }
  input[type=password]:focus { border-color: #4cc9f0; }
  button {
    padding: 10px 12px; border: 0; border-radius: 9px; cursor: pointer;
    background: #4cc9f0; color: #04131b; font: inherit; font-weight: 650;
  }
  .error { color: #ff6b6b; font-size: 12.5px; }
</style>
</head>
<body>
<form method="post" action="/login">
  <header>
    <img src="/ssc-logo.png" alt="" width="40" height="40">
    <div><h1>Space Object Catalogue</h1><p>Belgian Space Security Centre</p></div>
  </header>
  <input type="text" name="username" value="ssc" autocomplete="username" hidden>
  <label>Password
    <input type="password" name="password" autocomplete="current-password" required autofocus>
  </label>
  ${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ""}
  <input type="hidden" name="next" value="${escapeHtml(next)}">
  <button type="submit">Sign in</button>
  <p class="hint">This site is private. Ask the site owner for access.</p>
</form>
</body>
</html>`;
}
