// Reading this site's API answers in the browser. The API answers JSON; when
// the platform answers instead (Vercel stopping a function at its time limit,
// an answer over its size limit), the body is a text or HTML page: those get a
// readable message instead of a JSON parse error.

export type ApiJson = { message?: string; error?: string; [key: string]: unknown };

export async function readApiJson(res: Response): Promise<ApiJson> {
  const text = await res.text().catch(() => "");
  try {
    const j = text ? JSON.parse(text) : {};
    if (j && typeof j === "object" && !Array.isArray(j)) return j as ApiJson;
  } catch {
    /* not JSON: the platform's own page */
  }
  if (res.status === 504 || /FUNCTION_INVOCATION_TIMEOUT/.test(text)) {
    return {
      message:
        "The server was stopped before the download had finished (Vercel's time limit for one request), so nothing was stored. Try again in a minute; if it keeps happening, see Deploying on Vercel in the README.",
    };
  }
  if (res.status === 413 || /PAYLOAD_TOO_LARGE/.test(text)) {
    return { message: "The answer was larger than the server allows (Vercel's 4.5 MB limit per request)." };
  }
  return { message: `HTTP ${res.status}${text ? `: ${text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 140)}` : ""}` };
}

/** The message of an API answer: "message: error" when both are there. */
export const apiMessage = (j: ApiJson, fallback: string) => (j.error ? `${j.message ?? fallback}: ${j.error}` : (j.message ?? fallback));
