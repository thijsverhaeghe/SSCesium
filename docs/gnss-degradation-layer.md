# GNSS degradation layer: analysis and v1 recommendations

Design note, revision 2, 15 December 2026. The primary source is now the **OpenSky Network**,
and the data is updated from the site through a sign-in window, as for EU SST. Analysis only:
nothing is built yet.

- *Measured* figures come from checks made for this note: one OpenSky token and three global
  snapshots (12 credits), taken at 18:47, 18:57 and 19:07 UTC on 15 December 2026.
- *Estimate* means the figure must be confirmed in the spike (step 0 of the rollout).

Section 2 lists what changed since revision 1 (adsb.lol daily history).

## 1. Executive summary

| Topic | v1 recommendation |
|---|---|
| Data | **OpenSky REST API** (`/states/all`), with an OAuth2 API client. OpenSky's research database (Trino) is phase 2, if research access is granted. |
| What the layer shows | Per hexagon, per hour or day: the share of aircraft that **stopped broadcasting a valid position while still transmitting** (a *position outage*). The REST data has no NIC or NACp, so this replaces "NIC < 7" in v1. It shows where outages were observed, not their cause and not the emitter's position. |
| Updating | A **sign-in window** on the GNSS page asks for an OpenSky API client ID and secret, used once and not stored. The server fetches 13 global snapshots covering the last hour (52 credits), bins them and stores the result in the site's private Blob store. An hourly scheduled update is optional. |
| Processing | Small, and on the site itself: ~19 MB of JSON per update, binned in about a second inside one function (limit 60 s). No separate pipeline repository and no public file hosting. |
| Metric | An aircraft is *in outage* when it was heard in the last 10 s but its last valid position is over 60 s old. Counted per **distinct aircraft** per cell per hour, along the aircraft's path. Colour by the **Wilson 95 % lower bound**. Secondary fields: GNSS altitude missing, implausible speed, below 10,000 ft, hours affected. |
| Binning | Unchanged H3 grid: resolution 4 for regions, resolution 3 for the globe. The native time unit is the hour. A day is the sum of its covered hours, with the coverage always shown. |
| Region scoping | Any continent-sized box costs the same 4 credits as the whole globe, so each update pulls the globe once. Regions become pre-cut files and view filters. |
| Viewer | Unchanged: a separate `/gnss` page with a batched Cesium `Primitive`, rendered on demand. Its data comes through a password-protected API route, like the EU SST data. |
| Main risks | (1) OpenSky says it "may block AWS and other hyperscalers", and Vercel runs on AWS: test this first. (2) The REST indicator misses degradation that does not cause position loss. Validate it against NIC data. (3) OpenSky's terms-of-use page has not been read yet. |

The *measured* snapshots already show the signal clearly. Share of airborne aircraft heard in
the last 10 s whose position was over 60 s old:

| Area | Share |
|---|---|
| Black Sea | 28–32 % |
| Baltic | 16–23 % |
| Rest of Europe | 3.6 % |
| North America | 0.3–0.4 % |

Non-goals, as in revision 1: no cause attribution, no emitter location, no operational use.

## 2. What changes with OpenSky

| Area | Revision 1 (adsb.lol history) | Revision 2 (OpenSky REST) | Reason |
|---|---|---|---|
| Quality field | NIC and NACp on every position | **None**: no NIC, NACp, NUCp or SIL | The 18 state-vector fields are position, velocity, altitudes, squawk, source and category (docs, and *measured*). |
| Primary metric | NIC < 7 | **Position outage while still heard** (a proxy) | It is the only degradation visible in REST data (§4). |
| Look-back | Any past day | **Last hour only**: `time` older than now − 3,600 s returns 400 | No backfill: the map starts empty and fills as updates are made. |
| Ingestion | 3.3 GB a day, processed off-site | 13 × 1.45 MB per hourly update, processed on the site | Small enough for a Vercel function. |
| Where processing runs | GitHub Actions → GitHub Pages | An API route on the site plus the private Blob store | Fits the sign-in model. The OpenSky terms (research, non-commercial use, citation) argue against public files. |
| Credentials | None | OAuth2 client ID and secret, entered in the window | The REST API no longer accepts username and password (Basic authentication). |
| Budget | Not applicable | **4,000 credits a day** (*measured*: standard account); 4 per global snapshot | Enough for 76 hourly updates a day at 5-minute spacing. |
| Region scoping | One file per region, cut from a global day | Same files, but every pull is global | Any box over 400 square degrees costs 4 credits, the same as the globe. |
| Openness | Public files (ODbL) | **Private**, behind the site password | Different licence; the terms are still to be read. |
| MLAT | Excluded by source type | Not in REST: *measured*, all positions are ADS-B | Nothing to exclude, but aircraft without an ADS-B position cannot be placed. |
| Validation | OpenSky, later | Trino NIC data (phase 2), or GPSJam by eye | — |

The sandbox choice (a separate `/gnss` page) and the rendering design do not change.

## 3. OpenSky: interfaces, access and the sign-in window (Q1)

### 3.1 What each interface offers

| Interface | Content | Access and limits | Verdict |
|---|---|---|---|
| **REST `/states/all`** | Live state vectors, and history up to 1 h back at 5 s resolution. Global or a bounding box. ADS-B positions only; no quality fields. | OAuth2 client credentials; the token lasts 30 min (*measured*: `expires_in` 1,800 s). Credits per call by box area: up to 25 sq° = 1, 25–100 = 2, 100–400 = 3, over 400 or global = 4. Daily credits: standard users 4,000, active feeders 8,000, licensed users 14,400 per hour. Header `X-Rate-Limit-Remaining`; when the credits run out, HTTP 429 with `X-Rate-Limit-Retry-After-Seconds`. | **v1 source** |
| REST `/states/own` | The same data, for aircraft seen by your own receivers | No credit cost, no time limit | Only if you run an OpenSky receiver; running one also raises the quota to 8,000 credits |
| REST `/tracks`, `/flights` | Flight lists, and sparse waypoints for one aircraft | 4–960 credits per call; tracks are "experimental" | Not useful here |
| **Trino historical database** | Decoded Mode S messages per hour. `position_data4` has `nic`, `hcr` (containment radius, m) and the NIC supplement bits. `operational_status_data4` has `positionnac` (NACp), `sourceintegritylevel` (SIL) and `version`. `readsb_mlat_sv` has MLAT positions. | By application only, for "university-affiliated researchers, governmental organisations, and aviation authorities". Login through the OpenSky website (browser). Strict performance rules: every query must filter on the hour partition, and repeat offenders are banned. The docs warn LLM users explicitly. | **Phase 2**: a local batch script for the NIC metric, backfill and validation. The same data and NIC-7 boundary as Figuet et al. (2022). |

*Measured* on REST:
- A global snapshot held 10,850–10,970 aircraft at about 19:00 UTC: 1.44–1.45 MB of JSON each.
- No compression is offered, even when gzip is requested.
- Each call took 0.5–0.8 s from Belgium.
- The `time` parameter worked 20 minutes in the past.
- `position_source` was 0 (ADS-B) for every aircraft.
- `category` (`extended=1`) was 0 ("no information") for 94 % of aircraft, so it is not useful.

Airborne aircraft with a position at about 19:00 UTC, by region: North America 6,626, Europe
1,753, Asia 722, Middle East 344, South America 332, Africa 219, Oceania 125. Coverage follows
both the receiver network and the time of day.

**Undocumented behaviour the indicator relies on.** The docs say `time_position` is null when
no position arrived within 15 s. In practice (*measured*), `/states/all` keeps an aircraft's
last valid position, with its old timestamp, for as long as other messages keep arriving: up
to 52 minutes in the sample. That is what makes the outage indicator possible.

Because it is undocumented, the adapter runs a canary check on every update: the share of heard
aircraft with stale positions in North America (*measured* 0.3–0.4 %). If it falls to exactly
0 % worldwide, the update is marked `suspect` and is not shown as data.

### 3.2 Can the site's server reach OpenSky?

- OpenSky's docs say: "we may block AWS and other hyperscalers". Vercel functions run on AWS.
  Not verified either way. **This is the first spike item**: from a preview deployment, request
  one token and one snapshot (4 credits).
- The browser cannot be used instead. *Measured* (CORS): the API answers browser requests
  only for the origin `https://opensky-network.org`.
- **Fallback if blocked**: a small local collector (`npm run gnss:collect`) runs the same pull
  on your machine, or on an institute machine, and posts the binned result to a protected
  upload route. The sign-in window then explains that updates come from the collector. Do not
  route the traffic through proxies to get around a block; ask OpenSky instead.

### 3.3 The sign-in window (same pattern as EU SST)

- **Where**: the Data panel of `/gnss`, with an "Update from OpenSky" button.
- **Fields**:
  - API client ID, remembered in this browser;
  - client secret, used once and not stored;
  - the update token, only if the site requires one (`APP_UPDATE_TOKEN`, as for EU SST).

  Create the API client under My OpenSky → Account.
- **Server route** `POST /api/gnss-update`, behind the site password:
  1. Get a token.
  2. Choose the window: from 5 min after the last stored snapshot, or 55 min ago if that is
     later, up to now.
  3. Fetch one global snapshot every 5 min: at most 13 calls (52 credits), 2–3 at a time.
  4. Bin them, write the hourly file, then rebuild that day's region files and the manifest.
  5. Reply with the snapshots used, aircraft, cells, the window, and the credits left (from
     `X-Rate-Limit-Remaining`).
- **Pacing**: one update at a time (a lock in the Blob store), and at most one every 15 min.
  Consecutive updates join up without overlap. Several updates an hour bring nothing, since
  each one covers the hour before it.
- **Errors in plain words**:
  - 401: check the client ID and secret.
  - 429: "OpenSky credits used up; retry after …".
  - 403 or a timeout from OpenSky: "OpenSky refused this server" (the AWS case).
  - Canary failed: "OpenSky's data format may have changed".
- **Optional scheduled update**: `/api/gnss-cron`, protected by `CRON_SECRET` and using the
  server API client (`OPENSKY_CLIENT_ID` / `OPENSKY_CLIENT_SECRET`).
  - Vercel Hobby cron jobs run at most once a day, so hourly updates need an outside trigger,
    for example a scheduled GitHub Actions workflow that calls the route with the secret.
  - Without it, a day only covers the hours someone updated.
  - Hourly at 5-minute spacing costs 1,248 credits a day (31 % of the quota).
- **Secrets**: never log the secret or the token; the token's claims include the account's
  username.
- `OPENSKY_USERNAME` / `OPENSKY_PASSWORD` in `.env.local` do not work with the REST API, which
  refuses Basic authentication. Keep them only for Trino (phase 2).

### 3.4 Provider-agnostic adapter (generalised from revision 1)

Providers now report *indicators* rather than NIC alone. Each output file records which
indicator it used, so the legend wording follows the data, and files with different indicators
are never mixed in one view.

```ts
export type Indicator = "posOutage" | "nic<7";

/** One observation of one aircraft at one time. */
export interface QualitySample {
  t: number;                  // Unix ms, snapshot or message time (UTC)
  receiver: string;           // ICAO 24-bit address
  lat: number; lon: number;   // last valid position (WGS84 degrees)
  posAgeS: number;            // t minus the time of that position
  heard: boolean;             // any message within 10 s of t
  altFt: number | null;       // barometric; on-ground samples are dropped by the adapter
  speedMs: number | null;     // ground speed
  trackDeg: number | null;
  geoAltMissing?: boolean;    // no GNSS (geometric) altitude although the position is fresh
  nic?: number | null;        // providers with quality fields only (Trino, adsb.lol)
  nacp?: number | null;
  version?: number | null;
}

export interface ProviderInfo {
  id: string;                 // "opensky-rest"
  name: string;               // "OpenSky Network (REST state vectors)"
  licence: string;            // terms reference
  attribution: string;        // shown in the legend
  citation?: string;          // Schäfer et al., IPSN 2014
  url: string;
  cadence: "hourly" | "daily";
  maxLookbackS?: number;      // 3600 for REST
  indicators: Indicator[];    // REST: ["posOutage"]; Trino: ["nic<7", "posOutage"]
}

export interface SnapshotProvider {
  info: ProviderInfo;
  snapshots(window: Window, stepS: number, bbox?: BBox):
    AsyncIterable<{ t: number; samples: QualitySample[]; creditsLeft?: number }>;
}
```

The chain is unchanged:

`provider → classify(policy) → per-aircraft paths → screen faulty aircraft → bin (res 3 and 4) → cut per region → write files and manifest`

The binner, the regions and the schema are shared with a future Trino or adsb.lol provider.

## 4. Degradation metric (Q2)

### 4.1 What the REST data can show (*measured*)

Airborne aircraft, heard in the last 10 s, with a position. Figures are for the three
snapshots (18:47 / 18:57 / 19:07 UTC):

| Area | n per snapshot | Position over 60 s old | GNSS altitude missing | Speed over 400 m/s |
|---|---|---|---|---|
| Baltic (13–30° E, 53–61° N) | 40–43 | 16–23 % | 16–23 % | 2–4 |
| Black Sea (27–42° E, 40.5–47.5° N) | 60–71 | 28–32 % | 10–12 % | 1 |
| Eastern Mediterranean (29–37° E, 31–37.5° N) | 45–49 | 2–7 % | 0–2 % | 0 |
| Iraq / Iran / Gulf (40–60° E, 24–38° N) | 78–85 | 0–3.5 % | 0–1 % | 0 |
| Europe outside these boxes | 1,537–1,612 | 3.5–3.6 % | 2.2–2.4 % | 12–15 |
| North America | 5,981–6,040 | 0.3–0.4 % | 0.3–0.5 % | 0–1 |
| Asia (outside the boxes) | 511–539 | 1.5–3.1 % | 3.5–3.9 % | 0 |

Observations:

- **Outages are the strongest signal.** Aircraft keep transmitting, and their last valid
  position stays frozen for 10–50 minutes. For example, one aircraft was heard 0 s before the
  snapshot, flying at 216 m/s, with its last position 20 minutes old near Burgas.
- **Losing the position entirely is rare.** Only 4 aircraft worldwide had a position at one
  snapshot and none ten minutes later, so the stale-position form is what matters.
- **GNSS altitude missing** tracks the Baltic signal. But 28 of 66 such aircraft in the rest of
  Europe never report it, so it needs a per-aircraft screen and stays secondary.
- **Impossible ground speeds** (up to 1,857 m/s) and jumps of over 1 km in GNSS minus
  barometric altitude within 10 min (34 aircraft) look like corrupted or spoofed GNSS. These
  are useful as an experimental secondary field.
- **What REST cannot see.** The Iraq / Iran / Gulf box was nearly clean, although it is often
  reported as affected. Aircraft that keep broadcasting a degraded or spoofed position never
  go stale, so REST misses them. Compare with a NIC-based map in the spike before claiming
  anything there.

Three snapshots from one evening are evidence that the indicator works, not a validation.

### 4.2 Definitions

| Step | Rule | Why |
|---|---|---|
| Heard | Last contact within 10 s of the snapshot time | The aircraft is still transmitting. |
| Outage sample | Heard, airborne, position age > 60 s | Normal positions are under 15 s old; the dense-coverage baseline is 0.3–0.4 % (North America). |
| Aircraft path | Fresh positions joined between snapshots (5 min ≈ 75 km) along great circles | Cells crossed between snapshots are counted too. |
| Outage path | From the last valid position to the next one along a great circle. If the aircraft does not recover within the window, dead-reckon along the current track and speed for at most 10 min; the rest is counted as "unplaced". | Places the outage where the aircraft flew, not only where it started. |
| Cell counts | `n` = distinct aircraft whose path crosses the cell in that hour; `bad` = those whose outage path crosses it | Counts aircraft, not messages; adds up across hours (unit: aircraft-hours). |
| Displayed value | **Wilson 95 % lower bound** of `bad / n` (toggle: observed share) | Conservative when `n` is small; unchanged from revision 1. |
| Confidence | `n` shown as two opacity tiers and in the datablock with the 95 % interval | Unchanged. |

### 4.3 Secondary fields

- `onset`: aircraft whose outage *began* in this cell. Useful to read the edges of an affected
  area.
- `geoMiss`: aircraft with a fresh position but no GNSS altitude, after the per-aircraft screen.
- `kin`: implausible kinematics, labelled experimental and spoofing-like. Either a ground speed
  over 400 m/s for an aircraft not in category 7, or a change of more than 1 km in GNSS minus
  barometric altitude between snapshots.
- `nLow`, `badLow`: the same counts below 10,000 ft.
- `hObs`, `hBad`: bit masks of the UTC hours with observations, and with at least one aircraft
  in outage.

### 4.4 Edge cases

| Case | Handling |
|---|---|
| Degradation without position loss (low NIC, or spoofing with plausible positions) | Invisible to this indicator. A caveat is always shown, and the NIC metric arrives in phase 2 (Trino). |
| Aircraft that stop sending both position and velocity | OpenSky drops them after 15 s, so they are not counted (under-reporting). Caveat. |
| Aircraft never seen with a position (about 60 airborne per snapshot, *measured*) | Cannot be placed; counted in `stats` only. |
| Coverage edges (other messages arrive, but positions are not decoded) | Possible false outages. Handled by the faulty-aircraft screen and the confidence tiers; the spike compares onset cells with receiver coverage. |
| Chronic aircraft (bad avionics, never reports GNSS altitude) | The two-pass screen from revision 1: an aircraft whose outages, or missing GNSS altitude, fall mostly in clean cells is excluded. |
| On the ground | Excluded (`on_ground`). |
| Hours not updated | Treated as no observations. The day file records the covered hours, and a partial day shows its coverage (for example "9 of 24 h"). |
| Recovery lag, altitude smearing (radio horizon of ~400 km at FL350) | As in revision 1: stated as caveats, plus a below-10,000 ft view. |
| OpenSky behaviour changes | The canary check (§3.1) marks the update `suspect`. |

## 5. Spatial and temporal binning, region scoping (Q3)

### 5.1 Spatial scheme (unchanged)

| Option | Cell size | Verdict |
|---|---|---|
| **H3 resolution 4** | ~1,770 km², edge ~26 km; 288,122 cells worldwide | **Region views** |
| **H3 resolution 3** | ~12,393 km², edge ~69 km; 41,162 cells | **Global view** |
| H3 resolution 5 | ~253 km², edge ~9.9 km | Later, for small areas over longer windows |
| Lat/lon grid, adaptive grids | — | No (unequal areas, unstable cells) |

H3 shares its grid family with GPSJam and Flightradar24, so maps compare by eye. Resolution 3
is binned directly, not summed from resolution 4, so an aircraft is not counted more than once.

### 5.2 Time windows and caching

| Window | Built from | Verdict |
|---|---|---|
| Hour | One update | The internal unit; shown as the "last update" view |
| **Day (UTC)** | Sum of that day's hourly files, plus a 24-hour coverage strip | **v1 default** |
| **Rolling 24 h** | The last 24 hourly files | **v1** |
| 7 days | Sum of 7 days | v1.5: meaningful only with scheduled updates |

- Hourly files never change once written: cache them as immutable.
- Each update rewrites its day's region files.
- The manifest is short-lived (`no-store`, or a few seconds).

### 5.3 Region scoping

- Every continent box is over 400 square degrees, so it costs 4 credits, the same as the
  globe. Each update therefore **pulls the globe once** and bins it once.
- Region files are cut at write time from one shared `regions.ts`: Global (resolution 3),
  Europe, Middle East, Africa, Asia, North America, South America, Oceania. The page loads only
  the selected region's file; nothing is computed for the whole globe on any interaction.
- The custom-area filter works on the loaded file, as in revision 1.
- Small update boxes (25 square degrees or less, 1 credit) could pay off only for a dense
  local study, such as the Baltic at 1-minute spacing. That is v2.

### 5.4 Storage and compute budget

- **Storage**: the site's private Blob store, under a separate `gnss/` prefix. Served only by
  `/api/gnss-data`, behind the site password.
- **Retention** (*estimate*): hourly files for 7 days, day files for 90 days, about 100–150 MB
  in total. Check the Hobby Blob quota in the spike.
- **File sizes** (*estimate*):
  - an hourly global resolution-4 file holds 30,000–60,000 cells, about 0.3–0.6 MB gzipped;
  - a region day file is about 50–200 KB gzipped.
- **Compute per update** (*estimate*): 13 downloads at 0.5–2 s each, 2–3 at a time, take
  5–15 s. About 19 MB of JSON to parse. Around 130,000 samples go through path building and
  H3 indexing in roughly a second. Then about 5 Blob writes. This fits the 60 s limit already
  used by the EU SST routes.

## 6. Data schema

### 6.1 Manifest (`gnss/v1/manifest.json`, private)

```json
{
  "schema": "ssc.gnss-manifest/2",
  "generated": "2026-12-15T19:08:12Z",
  "pipeline": "gnss-binner 1.0.0",
  "provider": {
    "id": "opensky-rest", "name": "OpenSky Network (REST state vectors)",
    "attribution": "The OpenSky Network, https://opensky-network.org",
    "citation": "Schäfer et al., Bringing up OpenSky, IPSN 2014",
    "indicator": "posOutage"
  },
  "lastSnapshot": "2026-12-15T19:05:00Z",
  "updates": [
    { "at": "2026-12-15T19:08:03Z", "by": "user", "window": ["2026-12-15T18:10:00Z", "2026-12-15T19:05:00Z"],
      "snapshots": 12, "aircraft": 14210, "creditsLeft": 3940, "status": "ok" }
  ],
  "days": [
    { "date": "2026-12-15", "hoursMask": 786432, "status": "partial",
      "files": {
        "global": { "path": "day/2026-12-15/global-r3.json.gz", "bytes": 61200, "cells": 5210 },
        "europe": { "path": "day/2026-12-15/europe-r4.json.gz", "bytes": 48400, "cells": 4120 }
      } }
  ]
}
```

### 6.2 Region file (columnar; one per region, resolution and window)

```json
{
  "schema": "ssc.gnss-cells/2",
  "region": "europe",
  "bbox": [-25, 34, 45, 72],
  "res": 4,
  "window": { "kind": "day", "start": "2026-12-15T00:00:00Z", "end": "2026-12-16T00:00:00Z", "hoursMask": 786432 },
  "policy": { "indicator": "posOutage", "heardS": 10, "outageAgeS": 60, "deadReckonMaxS": 600,
              "stepS": 300, "lowAltFt": 10000, "faultyScreen": true },
  "source": { "provider": "opensky-rest", "attribution": "The OpenSky Network, https://opensky-network.org" },
  "generated": "2026-12-15T19:08:10Z",
  "stats": { "cells": 4120, "aircraftHours": 6850, "canary": 0.0035,
             "excluded": { "ground": 1140, "noPosition": 61, "faulty": 12 }, "unplacedMinutes": 410 },
  "columns": ["h3", "n", "bad", "onset", "geoMiss", "kin", "nLow", "badLow", "hObs", "hBad"],
  "rows": [
    ["841f91dffffffff", 54, 9, 3, 4, 0, 3, 1, 786432, 262144],
    ["841f93bffffffff", 2, 0, 0, 0, 0, 0, 0, 524288, 0]
  ]
}
```

- `hObs` and `hBad` are 24-bit masks, one bit per UTC hour (bit 0 = 00:00–01:00).
- As before:
  - the page computes the share, the bound and the class, so changing a threshold or a colour
    needs no re-processing;
  - files are validated against the schema when written and checked when loaded, so a bad file
    shows "no data" rather than a broken globe.

### 6.3 Page-side legend configuration

The rev. 1 classes and confidence tiers stay. Only the indicator labels are added:

```ts
export const GNSS_INDICATORS = {
  posOutage: {
    title: "GNSS position outages seen in aircraft broadcasts",
    value: "Aircraft still transmitting but without a valid position for over 60 s",
  },
  "nic<7": {
    title: "Degraded GNSS integrity reported by aircraft",
    value: "Aircraft reporting NIC below 7 (containment radius 0.2 NM or more)",
  },
} as const;
// Classes as before: < 2 %, 2–10 %, 10–30 %, ≥ 30 % in #8c5233, #c86830, #f28e42, #ffc282
// (validated on the site's dark background #060a12). Confidence: 1–2 aircraft = outline only,
// 3–9 = faded, 10 or more = full colour. No observations = nothing drawn.
```

Breaks at 2 % and 10 % still make GPSJam a useful visual reference. Because the indicators
differ, comparisons are qualitative only.

## 7. Cesium rendering and legend (Q4)

### 7.1 Rendering (unchanged from revision 1)

- One batched `Primitive` per loaded file: `PolygonGeometry` instances with a flat, translucent
  `PerInstanceColorAppearance`, built asynchronously.
  - It is one draw call, and colours can be changed per instance without a rebuild.
  - The instance id is the H3 index, which makes picking work.
  - Cells sit a few kilometres above the ellipsoid.
- One outline primitive for "insufficient data" cells.
- Throttled `scene.pick` for hover, with a single highlight outline.
- `requestRenderMode: true`: the GPU does no work while idle.
- Antimeridian: unwrap the cell longitudes before building the polygon.
- Budgets: up to 25,000 cells per view; first display within 2 s; at least 50 fps while
  moving; at most 300 KB gzipped per file. Fallback: resolution 3, or one canvas image layer.
- `h3-js` is loaded only on `/gnss`, and the `/` bundle stays as it is.

### 7.2 Page layout and datablock

The left panel uses the same style as the main site.

1. **Data**:
   - "GNSS position outages seen in aircraft broadcasts (ADS-B)".
   - Source: "OpenSky Network, REST state vectors", with the attribution and citation.
   - The window (UTC) and a **24-hour coverage strip** (updated vs. not updated hours).
   - Last update: time, and whether it was a person or the schedule.
   - Credits left after the last update.
   - **"Update from OpenSky"**, which opens the sign-in window (§3.3).
   - Data age: amber after 2 h, red after 24 h.
2. **Region**: Global, Europe, Middle East, Africa, Asia, North America, South America,
   Oceania, Custom area.
3. **Time**: last update, Day (date picker), rolling 24 h.
4. **View**:
   - all altitudes or below 10,000 ft;
   - colour by the lower bound or by the observed share;
   - optional overlays: onset cells, and the experimental `kin` field.
5. **Legend**:
   - the four classes, each in its full and faded tier;
   - "1–2 aircraft: insufficient data" (grey outline);
   - "Blank: no observations (no receivers, no traffic, or an hour not updated). Not the same
     as no interference."
6. **Coverage**: cells observed, aircraft-hours used, aircraft excluded (by reason), unplaced
   outage minutes, the canary value.
7. **Hotspots**: the top 15 cells by lower bound with n ≥ 10. Click a row to fly there. This
   table is also the accessible view of the map.
8. **Caveats**, always visible; the long form is collapsible:
   - Shows where aircraft stopped broadcasting a valid position, not why: jamming, spoofing,
     faulty equipment and the ionosphere all look alike here.
   - Shows outages, not reduced accuracy. Aircraft that keep broadcasting a degraded or spoofed
     position are not counted, so this map shows less than NIC-based maps such as GPSJam.
   - Outages are placed along the aircraft's path, from the last valid position to recovery,
     extrapolated for at most 10 min. This is not the emitter's position: aircraft at altitude
     are affected up to ~400 km away.
   - Aircraft that stop transmitting position and velocity altogether disappear from the data.
   - Coverage depends on OpenSky's volunteer receivers, and only the hours shown in the strip
     were sampled.
   - Indicative only; not for navigation or operational decisions.

**Cell datablock** (hover or click):
- H3 index and centre;
- aircraft-hours `n`; aircraft in outage, and the share with its 95 % interval;
- onsets in this cell; GNSS altitude missing; the experimental `kin`;
- the below-10,000 ft split; hours observed and hours affected (a small 24-hour strip);
- a "compare on GPSJam" link for the same date (link only).

## 8. Low-risk rollout checklist

**0. Spike (no site changes)**
- [ ] From a Vercel preview deployment: request one token and one snapshot (4 credits). If
      OpenSky refuses, switch to the local-collector fallback (§3.2) before building anything
      else.
- [ ] Read OpenSky's terms of use (https://opensky-network.org/about/terms-of-use). Settle the
      attribution and citation text, and confirm that private aggregates behind a password are
      fine.
- [ ] Locally, collect one day of hourly updates (about 1,250 credits) with a prototype binner.
      Compare the maps with GPSJam for the same day. Look at the onset cells against receiver
      coverage. Tune the 60 s and 10 min thresholds and the faulty-aircraft screen.
- [ ] Measure update time, cells per hour, file sizes and Blob usage.

**1. Server side (no UI, no changes to the viewer)**
- [ ] New files only:
      - `lib/gnss/*`: the adapter, path builder, binner, regions and schema;
      - `pages/api/gnss-update.ts`, `gnss-data.ts`, and optionally `gnss-cron.ts`.
- [ ] Use the `gnss/` Blob prefix; a lock and a minimum interval; the canary check.
- [ ] Unit tests on the three snapshots saved for this note (stale positions, paths across the
      antimeridian, the faulty-aircraft screen).

**2. Page behind a flag (preview deployment only)**
- [ ] `pages/gnss.tsx` and `Components/gnss/*`, including the sign-in window. No edits to
      `lib/engine.ts` or `Components/App.tsx`.
- [ ] `h3-js` imported dynamically; `next build` shows the `/` first-load size unchanged.
- [ ] Empty states: no data yet, update refused, credits used up, suspect update.
- [ ] Check the §7.1 budgets in 3D and 2D.
- [ ] `NEXT_PUBLIC_GNSS_LAYER` flag: when off, there is no link and `/gnss` returns 404.

**3. Release**
- [ ] A link from the scenario bar, and a link back to the viewer.
- [ ] A README section and a methodology note covering the indicator, thresholds, exclusions,
      caveats and citation.
- [ ] Production deploy after your review. Optionally, the hourly schedule.

**4. Later**
- [ ] Trino provider (local script, after access is approved), for:
      - the NIC < 7 indicator;
      - validation of the outage indicator;
      - backfill of past days;
      - MLAT positions to place outages exactly.
- [ ] 7-day windows; a NOAA Kp and aurora context chip; the spoofing indicator out of the
      experimental label.

## 9. Decisions needed before implementation

1. **Indicator**: accept "position outages" from REST as the v1 indicator, with NIC from Trino
   as phase 2 (recommended)? Or wait for Trino access and build only the NIC map?
2. **Trino access**: do you already have historical-data access? If not, should it be requested
   under My OpenSky → Request Data Access (research use)?
3. **Update model**: manual sign-in updates only, or also an hourly scheduled update? The
   schedule needs an outside trigger and the server API client, and costs about 1,250 credits
   a day.
4. **Classes and default value**: as in revision 1 (four classes; colour by the lower bound)?

Revision 1's decisions on hosting and openness are settled by this design: the site's private
Blob store, behind the password.

## 10. Sources

- OpenSky REST API (authentication, endpoints, fields, credits, limits):
  https://openskynetwork.github.io/opensky-api/rest.html
- OpenSky API introduction (state vectors, research and non-commercial scope, citation, the
  hyperscaler note): https://openskynetwork.github.io/opensky-api/index.html
- OpenSky Trino database (eligibility, tables and columns, query rules):
  https://openskynetwork.github.io/opensky-api/trino.html
- OpenSky terms of use (not read; automated access refused):
  https://opensky-network.org/about/terms-of-use
- Schäfer, Strohmeier, Lenders, Martinovic, Wilhelm, "Bringing Up OpenSky: A Large-scale ADS-B
  Sensor Network for Research", IPSN 2014: the citation OpenSky asks for.
- Figuet, Waltert, Felux, Olive, "GNSS Jamming and Its Effect on Air Traffic in Eastern Europe",
  Engineering Proceedings 28(1):12, 2022 (OpenSky data, NIC 7 as EASA's boundary):
  https://mdpi.com/2673-4591/28/1/12
- Felux et al., GNSS jamming, ION ITM 2023:
  https://srv-clst-301-data66.zhaw.ch/bitstream/11475/27083/3/2023_Felux-etal_GNSS-Jamming_ION-ITM.pdf
- ADS-B quality indicators for interference (Stanford, ION ITM 2022):
  https://web.stanford.edu/group/scpnt/gpslab/pubs/papers/Liu_ION_ITM_2022_ADSB.pdf
- Spoofing not visible in public NIC maps (Stanford, ION ITM 2026):
  https://web.stanford.edu/group/scpnt/gpslab/pubs/papers/Lo_ION_ITM_2026_Observations_of_Spoofing.pdf
- EASA, GNSS outages and alterations:
  https://www.easa.europa.eu/en/domains/air-operations/global-navigation-satellite-system-outages-and-alterations
- GPSJam FAQ (method and colour breaks, for comparison): https://gpsjam.org/faq/
- H3 cell statistics: https://h3geo.org/docs/core-library/restable/
- Possible second providers from revision 1 (still valid):
  - adsb.lol daily history and its ODbL licence: https://www.adsb.lol/docs/open-data/historical/
  - adsb.lol API limits: https://www.adsb.lol/docs/open-data/api
  - readsb trace format: https://raw.githubusercontent.com/wiedehopf/readsb/dev/README-json.md
