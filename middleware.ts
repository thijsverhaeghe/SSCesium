import { NextRequest, NextResponse } from "next/server";
import {
  AUTH_COOKIE,
  HINT_COOKIE,
  SESSION_DAYS,
  checkPassword,
  createSessionToken,
  loginPageHtml,
  safeNextPath,
  sitePassword,
  verifySessionToken,
} from "@/lib/siteAuth";

// Password gate for the whole site, active when SITE_PASSWORD is set (see
// lib/siteAuth.ts). Without a valid session a visitor gets only the login page:
// no app code, no API and no catalogue files.

/** Needed by the login page itself. */
// /api/eusst-cron is called by Vercel Cron and checks CRON_SECRET itself.
const OPEN_PATHS = new Set(["/ssc-logo.png", "/api/eusst-cron"]);

const NO_STORE = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" };

function loginResponse(next: string, error: string | null) {
  return new NextResponse(loginPageHtml(next, error), {
    status: 401,
    headers: { ...NO_STORE, "Content-Type": "text/html; charset=utf-8" },
  });
}

async function handleLogin(req: NextRequest) {
  const form = await req.formData().catch(() => null);
  const password = String(form?.get("password") ?? "");
  const next = safeNextPath(String(form?.get("next") ?? "/"));
  if (!(await checkPassword(password))) {
    // Slow down guessing; a long password is the real protection.
    await new Promise((r) => setTimeout(r, 1000));
    return loginResponse(next, "Wrong password.");
  }
  const res = NextResponse.redirect(new URL(next, req.url), 303);
  const cookie = {
    path: "/",
    sameSite: "lax" as const,
    secure: req.nextUrl.protocol === "https:",
    maxAge: SESSION_DAYS * 86400,
  };
  res.cookies.set(AUTH_COOKIE, await createSessionToken(), { ...cookie, httpOnly: true });
  res.cookies.set(HINT_COOKIE, "1", cookie);
  return res;
}

export async function middleware(req: NextRequest) {
  if (!sitePassword()) return NextResponse.next(); // protection off

  const { pathname, search } = req.nextUrl;
  if (pathname === "/login" && req.method === "POST") return handleLogin(req);
  if (pathname === "/logout") {
    const res = NextResponse.redirect(new URL("/", req.url), 303);
    res.cookies.delete(AUTH_COOKIE);
    res.cookies.delete(HINT_COOKIE);
    return res;
  }
  if (OPEN_PATHS.has(pathname)) return NextResponse.next();

  if (await verifySessionToken(req.cookies.get(AUTH_COOKIE)?.value)) {
    if (pathname === "/login") return NextResponse.redirect(new URL("/", req.url), 303);
    return NextResponse.next();
  }

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ message: "Sign-in required" }, { status: 401, headers: NO_STORE });
  }
  const wantsPage = req.method === "GET" && (req.headers.get("accept") ?? "").includes("text/html");
  if (wantsPage) return loginResponse(safeNextPath(pathname + search), null);
  return new NextResponse("Sign-in required", { status: 401, headers: NO_STORE });
}

export const config = {
  // Everything except Cesium's own static library files (public, nothing
  // private in them) and the favicon.
  matcher: ["/((?!cesium/|cesiumAssets/|favicon.ico).*)"],
};
