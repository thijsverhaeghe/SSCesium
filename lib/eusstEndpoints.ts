// The EU SST API endpoints this site may call, and nothing else.
//
// The EU SST account behind this site is approved for Re-entry Analysis (RE),
// Fragmentation Analysis (FG) and Large vs. Large screening (LvsL) only. EU SST
// logs every request to a service the account is not approved for, such as
// collision avoidance (/api/ca/event, /api/ca/product, ephemeris uploads), as an
// error, and its helpdesk asks the account holder about it. So every request to
// the API goes through eusstApiUrl(): GET only, and only to the paths below. A
// request to any other path fails here, before anything is sent.
//
// Add a path only after EU SST has approved the account for that service. Never
// probe an endpoint to find out whether the account has access to it.
//
// LvsL lives under /api/ca/lvsl/... but is its own, approved, service: only that
// prefix is allowed, never /api/ca/event or any other /api/ca/ path.

export const EUSST_API = "https://portalusersapi.eusst.eu";
export const EUSST_API_VERSION = "2.4";

// Matched against the normalised path (no query, dot segments resolved).
const APPROVED_PATHS: RegExp[] = [
  /^\/api\/re\/event$/, // RE: re-entry events
  /^\/api\/re\/product$/, // RE: product history of an event (OData filter)
  /^\/api\/re\/product\/\d{1,12}$/, // RE: report PDF
  /^\/api\/fg\/event$/, // FG: fragmentation events (latest product inline)
  /^\/api\/fg\/product$/, // FG: products (reports) of all events
  /^\/api\/fg\/product\/\d{1,12}$/, // FG: report PDF
  /^\/api\/ca\/lvsl\/event$/, // LvsL: events
  /^\/api\/ca\/lvsl\/event\/[A-Za-z0-9_-]{1,80}\/product$/, // LvsL: product history of an event
];

export class EusstEndpointError extends Error {}

export const isApprovedEusstPath = (pathname: string) => APPROVED_PATHS.some((re) => re.test(pathname));

/**
 * The full URL for a GET request to an approved EU SST endpoint (api-version
 * added). Throws EusstEndpointError, without sending anything, for any other path.
 */
export function eusstApiUrl(pathAndQuery: string): string {
  if (!pathAndQuery.startsWith("/")) throw new EusstEndpointError(`Not an EU SST API path: ${pathAndQuery}`);
  const sep = pathAndQuery.includes("?") ? "&" : "?";
  // The URL is checked as fetch() will resolve it, and that resolved URL is what gets requested.
  const url = new URL(`${EUSST_API}${pathAndQuery}${sep}api-version=${EUSST_API_VERSION}`);
  if (url.origin !== EUSST_API || !isApprovedEusstPath(url.pathname)) {
    throw new EusstEndpointError(
      `Blocked a request to EU SST ${url.pathname}: this site may call only the Re-entry, Fragmentation and Large vs. Large endpoints its account is approved for`
    );
  }
  return url.href;
}
