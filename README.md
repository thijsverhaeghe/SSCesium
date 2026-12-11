# Space Object Catalogue: SGP4 on the GPU, CesiumJS and Next.js

A browser viewer for the full Space-Track catalogue. Every object is propagated with
SGP4 on the GPU ([sgp4.gl](https://github.com/Kayhan-Space/sgp4gl)) and drawn as a dot
on a CesiumJS globe. The viewer also simulates the optical sensor at Utsteinen, Antarctica
(station 818): which objects it can observe and how well it constrains their orbits.

![Viewer](./demo.png)

## Features

- **Whole catalogue live.** About 30,000 objects are propagated each frame. WebGPU is
  used if available, otherwise WebGL; the CPU path (WebAssembly) runs in a pool of Web Workers.
- **Objects tab.** Search by name, NORAD id or COSPAR id. Filter by object type, orbit
  regime and country/owner. Sort the scrolling list (virtualised, arrow keys work) and
  click an object for its details.
- **Display tab.** Set the dot size, colour by type, regime or country, and choose which
  orbit tracks to draw. Change the base map (satellite imagery by default) and its brightness,
  day/night lighting and the star background.
- **Sensor tab.** Shows the field of regard (FOR) of the zenith-pointing sensor and runs
  the colouring simulation, with an optional simple orbit determination (OD) and uncertainty
  ellipsoids. The model is described below.
- **Data tab.** Download a fresh catalogue from Space-Track and switch between GPU and CPU
  propagation. It also shows performance figures.
- **Time bar.** Play/pause, speeds from 1× to 3600×, an editable UTC time, and the
  *Now* / *Epoch* buttons. Space toggles play; Escape clears the selection.
- **Map buttons.** Top right: the house returns to the global view and the telescope
  flies to the sensor view.

## Sensor model (indicative, not operational)

| Item | Value / assumption |
| --- | --- |
| Site | UTS Utsteinen, BEL, station 818: lat −71.950°, lon 23.350°, 1382 m |
| Range | 100 km to 40,000 km |
| Pointing | Zenith. The FOR is a cone from a minimum elevation (default 15°, adjustable), or a staring field of view |
| Telescope | PlaneWave Delta Rho 500 f/3: 508 mm aperture, 1537 mm focal length, 59 % central obstruction |
| Camera (assumed) | 4k × 4k, 9 µm pixels (GSENSE4040 class): 1.21″/px, field of view 1.37° × 1.37° |
| Detection | Inside the FOR and the range limits; site Sun elevation ≤ −12° (adjustable); object sunlit; predicted magnitude ≤ limiting magnitude |
| Brightness | Diffuse (Lambertian) sphere, same as ASTRA-Net `arc_gen.py`. Area from RCS size: large 10 m², medium 5 m², small 0.5 m², unknown 1 m². Albedo: payload and rocket body 0.20, debris 0.13 |
| Limiting magnitude | CCD equation: 2 s exposure, 2″ seeing, sky 21 mag/″², SNR 5. Streak loss for sidereal tracking: about 17.9 static, 16.7 at 15″/s, 14.5 at 1000″/s |
| OD | Covariance-only Kalman filter per object in the RTN frame. Clohessy–Wiltshire propagation from the TLE mean motion, angles-only updates (σ = 1.5″), process noise of about 1 km/day |

Detections are evaluated on a fixed cadence (default 10 s of simulated time), independent of
the frame rate. An object turns green when it is first detected and stays green. With OD
enabled, the shade of green gives the propagated 1σ position uncertainty: light at 10 km,
dark at 10 m.

Things to keep in mind:

- **Daylight season.** At 72° S the Sun never gets below −12° from about mid-November to
  early March. In that period the Sensor tab offers *Jump to dark window* and
  *Ignore daylight*.
- **GEO is outside the FOR.** From Utsteinen the GEO belt never rises above about 9.5°,
  so with a 15° minimum elevation no GEO object is detected.
- **GPU time limit.** sgp4.gl's GPU path is single precision and refuses times more than
  about 69 days (10⁵ min) from a TLE epoch. Beyond that the viewer switches to the CPU
  worker pool by itself; the badge then reads `CPU ×N (> 69 d from epoch)`.
- **Old catalogue.** When the catalogue is more than 14 days old, the clock starts at the
  catalogue epoch and a banner says so. Download a fresh catalogue in the Data tab.

## Password protection

Set `SITE_PASSWORD` and the whole site sits behind one shared password. Visitors
without a valid sign-in see only a login page: no app code, no API and no
catalogue files. `middleware.ts` does the check and [lib/siteAuth.ts](lib/siteAuth.ts)
holds the logic.

- After signing in, the browser keeps a signed, HttpOnly cookie for 30 days.
  *Sign out* is at the bottom of the Data tab (or open `/logout`).
- Changing `SITE_PASSWORD` signs everyone out. On Vercel, environment variable
  changes take effect at the next deployment.
- Wrong passwords are answered after a 1 s delay, but there is no lockout. Use a long
  password, e.g. four or five random words.
- Without `SITE_PASSWORD` the site is open, which is handy for local development.
  **Set it on Vercel before deploying.**
- Cesium's own library files under `/cesium` stay public; they hold nothing specific to this site.
- On Vercel the catalogue is stored as a public Blob file. Only signed-in users are
  told its address, but anyone who has that address can download the file.

## Running it locally

Requires Node.js 18.18 or later (tested with 22).

```bash
npm install
npm run dev            # http://localhost:3000
```

The page loads the catalogue from `public/new_tle.txt` (and `public/new_tle_meta.json`
when present). To get a current catalogue, open the **Data** tab, enter your Space-Track
username and password, and click *Download latest catalogue*. Locally this overwrites
`public/new_tle.txt` and writes `public/new_tle_meta.json`. The metadata file holds
object type, country and RCS size, which the country filter and the brightness model use.
Your password is sent only to this app's own API route, which forwards it to
Space-Track. It is never stored; the username is kept in the browser's local storage.

### Where the live site gets its catalogue

On Vercel, *Download latest catalogue* stores each download in Vercel Blob as
`tle/catalogs/catalog-<time>.txt`, plus `catalog-<time>-meta.json`. Every download
gets its own file name, because Blob files are cached by browsers for a month and an
overwritten file would keep showing the old catalogue. The older files form the history.

`/api/get-tle` compares the newest Blob download with the catalogue committed in
`public/`, using the download time recorded in `new_tle_meta.json` at build time.
The newer of the two is used, so a freshly committed catalogue goes live with the
deployment, and a later download from the Data tab replaces it. The old site's
`tle/latest.txt` is still recognised but loses to anything newer.

To check the production build before deploying:

```bash
npm run build
npm run start          # http://localhost:3000
```

`next start` warns that it "does not work with output: standalone". The warning is
harmless locally; Vercel handles the standalone output itself. Download the catalogue
before `npm run build`: `next start` only serves files that were in `public/` at build time.

## Environment variables

All variables are optional. Put them in `.env.local` locally and in the project
settings on Vercel.

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_TILES_URL` | Prefix of an XYZ tile server, e.g. `https://{s}.tile.openstreetmap.org/`. Enables the *Street map* base map |
| `NEXT_PUBLIC_CESIUM_TOKEN` | Cesium ion token. Enables the *Satellite* base map, which is then the default. Without a token, or if ion fails to load, the viewer uses Natural Earth |
| `BLOB_READ_WRITE_TOKEN` | Vercel Blob, where downloads from the Data tab are stored (see *Where the live site gets its catalogue*). Vercel sets it when a Blob store is connected to the project |
| `SITE_PASSWORD` | Turns on the site-wide password (see *Password protection*) |
| `SITE_SESSION_SECRET` | Optional extra secret mixed into the session signature. Use a long random string |
| `APP_UPDATE_TOKEN` | If set, `/api/update-tle` requires this value in the *Update token* field (`x-update-token` header) |

## Project layout

```
middleware.ts             password gate (active when SITE_PASSWORD is set)
pages/index.tsx           page shell (client-only App)
pages/api/get-tle.ts      tells the client where the catalogue is (newest of Blob and public/)
lib/catalogStore.ts       Blob naming and the newest-catalogue rule
pages/api/update-tle.ts   Space-Track download (GP class, last 30 days, with metadata)
Components/App.tsx        state, boot sequence, layout
Components/panels/*       Objects, Display, Sensor and Data tabs
lib/engine.ts             Cesium scene: points, FOR, orbits, ellipsoids, picking, render loop
lib/propagator.ts         GPU/CPU SGP4 front end (cpuPool.ts + sgp4.worker.ts for the CPU path)
lib/sensor.ts             detection simulation (FOR, range, lighting, photometry, OD bookkeeping)
lib/photometry.ts         diffuse-sphere magnitude and telescope limiting magnitude
lib/od.ts                 Clohessy–Wiltshire covariance filter
lib/astro.ts              time, frames (TEME/ECEF), Sun position, site geometry
lib/catalog.ts            3LE + metadata parsing, regimes, countries
```

## Cesium with Next.js

Cesium's static files (Workers, Assets, Widgets, ThirdParty) are copied to `public/cesium`
by `CopyWebpackPlugin` in `next.config.js`. Every copy pattern there must carry
`info: { minimized: true }`, so that the minifier does not process them again.

Cesium's Gaussian-splat decoder (`@spz-loader/core`) is replaced by a stub
(`lib/stubs/spz-loader.js`). The real package embeds its WebAssembly as a string, and
Next's minifier turns that string into invalid JavaScript, which breaks the production bundle.

## Resources

- sgp4.gl: [github.com/Kayhan-Space/sgp4gl](https://github.com/Kayhan-Space/sgp4gl) · [npm](https://www.npmjs.com/package/sgp4.gl)
- Barebones Cesium + Next.js example: [github.com/hyundotio/next-ts-pagerouter-cesium-example](https://github.com/hyundotio/next-ts-pagerouter-cesium-example)

## License

[MIT](LICENSE)
