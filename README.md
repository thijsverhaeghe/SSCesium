# Space Object Catalogue: SGP4 on the GPU, CesiumJS and Next.js

A browser viewer for the full Space-Track catalogue. Every object is propagated with
SGP4 on the GPU ([sgp4.gl](https://github.com/Kayhan-Space/sgp4gl)) and drawn as a dot
on a CesiumJS globe. Six scenarios share the same catalogue, filters and display settings:
the whole catalogue, the optical sensor at Utsteinen, Antarctica (station 818), or a proposed
LEO radar at Elsenborn, Belgium, overflights
of a country, EU SST re-entry predictions, conjunctions and RPO, and the GEO belt.

![Viewer](./demo.png)

## Features

### Scenarios (bar at the top)

- **Catalogue.** All objects, with the filters of the Objects tab.
- **Sensors.** Two sensors, chosen at the top of the tab: the optical sensor at Utsteinen,
  Antarctica (the priority sensor and the default), and a proposed LEO radar at Camp
  Elsenborn, Belgium (see *Radar model* below). Each keeps its own settings; switching
  starts the coverage simulation over. The field of regard (FOR) of the zenith-pointing sensor and the
  colouring simulation, with an optional simple orbit determination (OD) and uncertainty
  ellipsoids. The model is described below. The time bar shows when the site is dark.
  *Only observed objects* hides everything the sensor has not detected. The orbits of the
  observed objects are drawn either as the full revolution or *from detection*: a trail that
  starts where the sensor first detected the object and grows with the clock (at most one
  revolution). A slider sets how many of the most recently observed objects get an orbit
  (50 to 1,000; 300 by default). Each orbit is a separate Cesium polyline, i.e. a separate
  draw call, so the frame rate drops above about 500 on the map and 1,000 on the globe.
  These choices are remembered in the browser.

  **Sensor reach** (*Open sensor reach*) is a separate view of what the sensor can cover:
  the orbits of every object within its reach, all at once, one revolution each. Opening it
  stops the clock; the catalogue is then scanned on the CPU workers over the next 24 hours
  or 7 days in 60 s steps, and the orbits are computed on the GPU (a progress bar replaces
  the time bar meanwhile). *Within reach* means *Could see* (passes through the FOR, geometry
  only), *Could detect* (the full detection model below, so only dark epochs count) or
  *Detected* (detected by the coverage simulation so far). Orbits and dots within reach are
  green; *Only objects within reach* (on by default) hides the rest, otherwise they are
  grey. With thousands of overlapping orbits a low line opacity (8 % by default) keeps
  their density readable. The Objects filter applies, the counts are given per orbit regime,
  and *Screenshot* saves the view with a matching title and legend. In the daylight season
  *Could detect* finds nothing; the view then offers *Start at the next dark window*.
  *Close* (or another tab) puts the clock back where it was and lets it run again if it
  ran; the coverage simulation is held while the view is open. Measured on an Apple M3 Max
  (1600 × 1000, the full catalogue of about 33,000 objects): a 24-hour scan takes about
  7 s (about 20 s three months past the TLE epochs, where SGP4 is slower; 7 days takes
  seven times as long); the globe draws at 60 fps; the map at 60 fps with about 10,000
  orbits, 40 with 20,000 and 30 with every orbit. It needs WebGL 2.
- **Country overflights.** Belgium by default; any country can be picked. Highlights the
  borders and a translucent column up to an altitude limit, and marks every object whose
  ground point is inside the borders (plus an optional margin) and below that limit, with
  its name and altitude. *Side view* looks at the column from the side, *Keep the camera on
  the country* keeps it centred (rotate and zoom only), and the *altitude profile* panel is
  a 2D side view across the country. Objects that cross while playing are logged; *Find
  passes* lists every pass in a time range and shows them as rows in the time bar.
- **Re-entries (EU SST).** Only the objects in EU SST's re-entry list are shown, coloured by
  EU SST risk level and fading as their window passes. Each event has a card with the EU SST
  fields (risk, COSPAR/NORAD, window, nominal epoch ± uncertainty, inclination, apogee,
  perigee, direction, AOIs, FIRs, global regions, size, mass, product history, …) and a row
  in the time bar with the window, the nominal epoch and the earlier predictions. For the
  selected event the globe shows the re-entry probability along the ground track as a colour
  gradient (EU SST corridor width), the window start and end, the nominal point, arrows for
  the direction of flight, time ticks along the track, and EU SST's areas of interest with
  their share of the probability and the time of the first overflight. The card lists the
  overflown areas in time order. See *EU SST re-entry data*.
- **Conjunctions and RPO.** One primary and up to 8 secondaries, taken from an EU SST
  conjunction (*Analyse*) or picked from the catalogue (search by name, NORAD or COSPAR, or
  *Use selected*). For each pair the times of closest approach (TCA) in the time window are
  found with SGP4 (f64) and listed with the miss distance, its radial, in-track and
  cross-track parts and the relative speed; EU SST's own values are shown next to them. The
  *relative motion* plot shows each secondary's path in the primary's RIC frame (radial,
  in-track, cross-track; EU SST calls it RTN), as in-track × radial, in-track × cross-track or
  cross-track × radial, zoomed on the TCA, the current time or the whole window. A range
  strip below it (log scale) and the buttons step between approaches and jump to the closest
  one; the plot and the globe follow the same clock. *Ride with the primary* puts the 3D
  camera in the primary's RIC frame (the same view as the plot, *3D view* in the plot), with
  the R/I/C axes, dashed lines to the secondaries and their current ranges. *Play the
  closest approach* loops a short window around the TCA at a speed that makes it last about
  20 s. Time-window presets: ±30 min … ±3 d around the closest approach, the next 24 h, or the
  time bar's range. The time bar has a row per secondary with its approaches. See *EU SST
  conjunction data*.
- **GEO belt.** Switches to the about 1,800 objects in the GEO regime (period 1,300–1,800
  min; the Objects filter is restored when leaving the tab) and draws the GEO ring with
  longitude marks. The *waterfall* plot shows each object's sub-satellite longitude against
  time over a window around the clock (3–30 days back, 0–3 days ahead), coloured by drift:
  station-kept (|drift| ≤ 0.1°/day), drifting east or west. Hovering a trace names the object;
  clicking it adds it to the *objects of interest*, which are labelled on the globe with
  their longitude. The other objects can be shown, dimmed or hidden, in the plot and on the
  globe alike (*Only of interest* in the plot's toolbar; *Fit* zooms the plot to the objects
  of interest). Scroll to zoom in longitude, drag to pan; the date strip on the left, the
  clock line or Shift + click/drag move the clock. Region presets
  (Europe & Africa, Indian Ocean, Asia & Pacific, Americas) set the plot's range, which is
  marked on the ring, and *Show these longitudes in 3D* points the camera at it.
- **Fragmentations.** EU SST's fragmentation events (search by name, designator or NORAD
  number; filter by regime); on the globe the parents still in orbit stand out, and clicking
  one opens its event. Choosing an event loads its own objects in place of the catalogue: the
  parent, the fragments and the other pieces of the launch, with the element sets from the
  time of the event (*Space-Track history*, below), or today's catalogue as a fallback, said
  so on screen. Snapshots: at the event, one month, three months and a year later, and today.
  The clock goes to the event, the camera to the breakup point (the parent's position at the
  event epoch, marked with its altitude). *Replay* loops the first orbit, day or week in about
  half a minute. The colours change at the breakup: before it the intact parent is pale
  cyan; at the event epoch a pulse rings out from the breakup point, the parent turns pink,
  the fragments appear white-hot and cool to amber over 8 simulated minutes, and the other
  pieces of the launch dim. The legend shows both states of the parent.
  Two plots, switched in the dock or the tab: the *debris cloud* puts the parent at the
  centre and each fragment at its offset from it (in-track against radial or cross-track,
  curvilinear in the parent's orbit frame, so it still holds once the cloud wraps around the
  orbit). Its scale follows the cloud: a few kilometres in the first hour, when the whole
  cloud is one dot on the globe, then tens, hundreds and thousands of kilometres as it
  spreads along the orbit (*Fit* each axis, or *1:1* for the real shape). The *Gabbard
  diagram* plots each object's apogee (▲) and perigee (▼) against its period or
  inclination, osculating at the clock (live) or from the element sets' mean elements.
  An event's objects are always propagated with the f64 CPU SGP4 (the worker pool): the GPU
  kernels compute in f32, which weeks from an element set quantises time to about 0.2 s,
  one or two kilometres along the orbit.
  Fragments can be coloured by role or by their period against the parent's (shorter:
  energy lost; longer: gained); *All orbits* draws every orbit in the dots' colours. *Sensor
  reach* opens the Sensor tab's reach screen for the event's objects (could see or could
  detect, 24 h or 7 days from the clock, counted per role). The EU SST reports (short,
  medium and long term) open as PDFs. See *EU SST fragmentation data*.
- **SATRAN.** Satellite reconnaissance advance notice: when imaging, radar, SIGINT and
  early-warning satellites can observe your sites, and the gaps between them. Add sites (a
  point and an optional radius, typed in or picked on the map, or a whole country), choose the
  satellites by type, operator and owner, adjust particular satellites (leave one out, always
  include one, its type and model values), and compute 24 h, 3 days or 7 days from the clock.
  The panel lists the coming windows (who, from when to when, highest elevation, the direction
  it comes from), says what is in view now and when the site is next free, and lists the gaps
  longer than a minimum you choose; *Export CSV* saves the windows, *Calendar* and *Free
  periods* save them or the gaps as calendar files (.ics). On the globe the satellites that
  can observe a site at the clock are larger and drawn in full colour, with their orbits; the
  others are dimmed or hidden. Coverage rings show how far from a site a satellite can be, and
  pass strips the ground track and observable swath of the windows now or in the next 3 hours.
  The time bar has one row per site with its windows by type. The *Our sensors* view turns it
  round: when the Utsteinen telescope and the Elsenborn radar can detect those satellites, and
  whether one of them saw a satellite shortly before each warning. Lines of sight join each
  site or sensor to the satellites in view. An indicative planning aid from open sources, not
  an official SATRAN product. See *SATRAN*.
- **Santa (seasonal, just for fun).** Shown from 24 December to 15 January (Brussels dates),
  every year. Santa's sleigh on Christmas Eve on a route of our own: about 1,250 towns,
  cities and Antarctic stations (Natural Earth populated places, public domain), each visited
  in the hour after its local midnight, zone by zone from UTC+14 to UTC−11. *Live* shows him
  where he is now, *Replay the night* plays the night at 60×, 300× or 1,000×, *Over Belgium*
  jumps to just before Brussels, and *Follow Santa* keeps the camera on the sleigh. The panel
  gives his position, speed (Mach, compared with the ISS and escape speed), presents
  delivered and a few figures for space surveillance (the orbit his speed would give him, the
  relativistic lag of his watch, his closest approach to the ISS). Not NORAD's data (NORAD
  Tracks Santa publishes none); the panel links to the official tracker. The route model, its
  data and the drawings load only when the tab is opened. See *Santa's route*.

The plots sit in a dock at the bottom right that can be resized from its top-left corner
(the size is remembered) or closed; they are not part of recorded movies.

### Shared

- **Whole catalogue live.** About 33,000 objects are propagated each frame (5-digit and
  Alpha-5 NORAD numbers). WebGPU is used if available, otherwise WebGL; the CPU path
  (WebAssembly) runs in a pool of Web Workers. sgp4.gl's GPU kernels stop integrating the
  deep-space resonance terms 10 days from the epoch, so resonant orbits (GEO, Molniya) more
  than 10 days from their epoch are recomputed on the CPU (f64), about 10 ms per frame for
  all of them.
- **Objects, Display and Data tabs.** Search, filter and sort the catalogue; dot size,
  colours, orbit tracks, base map, lighting and sky; Space-Track download and GPU/CPU choice.
- **My objects.** In the Objects tab, your own list of objects: add them with the ☆ at the
  end of a row, the search box in *My objects*, *Add selected*, or *Add the N listed* (every
  object of a filtered list, up to 500). *Show only my objects* filters the view to them
  (combined with the other filters) in every scenario, and they are labelled with their
  names on the globe and the map. The list is kept in the browser (NORAD ids).
- **Orbits per scenario.** None, the selected object, the filtered objects, or the scenario's
  own set: the objects the sensor observed, the objects over the country, the re-entry
  objects, the primary and secondaries, the GEO objects of interest, or a fragmentation's parent. The choice is remembered per scenario and is also in each scenario's tab.
- **Earth occlusion.** Dots and labels behind the Earth are hidden.
- **Warnings.** The status row warns when the element sets are more than 3 days old and, in
  the Re-entries, Conjunctions and Fragmentations scenarios, when the EU SST data is more than
  6 h old (red after 24 h).
- **Data sources.** Bottom left on every screen: where the data on show comes from and how
  old it is (orbits: Space-Track catalogue, or an event's stored history or the fallback; EU
  SST data; country borders; the sensor model). Click it for the details.
- **Time bar.** Play forwards or backwards, step, speeds from 1× to 21,600×, an editable UTC
  time, *Now* and *Epoch*. The time axis can be dragged to scrub, scrolled to zoom
  (shift-scroll or right-drag to pan) and set to 1 h … 7 d or *Fit* the scenario. *In* and
  *Out* marks set the range for looping and movies. Keys: space play/pause, J/K/L backwards,
  pause, forwards, ←/→ step (shift ×10), I/O set In/Out, Escape clears the selection.
- **Screenshots and movies.** The camera button saves a PNG. The film button makes either a
  *time-lapse*, rendered frame by frame between two times (smooth at any speed, MP4/H.264
  through WebCodecs, WebM where H.264 is unavailable), or a *live recording* of the screen
  while you play. An optional caption adds a title, the UTC time, a legend and credits; it
  is laid out for the frame's shape (landscape, square or portrait). While the movie dialog
  is open the panels are hidden, the recorded area is marked on the view (the camera stays
  usable to frame it) and a live preview shows the output frame.
- **Globe or flat map.** The *2D* button (top right) or *View* in the Display tab switches
  between the 3D globe and a flat world map (equirectangular). The choice is remembered.
  On the map every object is drawn at the point on the ground below it, and orbits are drawn
  as ground tracks (one period, centred on the current time). *Follow* keeps the object in
  the middle of the map without changing the zoom. Some views exist only on the globe: the
  country column, *Side view*, *Keep the camera on the country*, the altitude profile, the
  uncertainty ellipsoids, and the RIC camera and axes of the Conjunctions scenario. The sensor's field of regard, country borders and labels,
  and the re-entry corridor are drawn on both.
- **Map buttons.** Top right: *2D*/*3D* switches between the map and the globe; the house
  returns to the global view; the last button flies to the scenario's view (sensor, country,
  selected re-entry, the conjunction's primary, the waterfall's longitudes or the breakup
  point).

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

### Radar model (proposed design, indicative)

A second sensor for the Sensor tab: a Belgian LEO radar in the budget class of about
€10 million. Its geometry and noise are those of the land-based NLD sensor in the AS27
capstone sensor list (841, SMART-L MM LB) and of the list's modelling assumptions; its
sensitivity is set for the budget. Everything else in the tab works as for the optical
sensor: coverage simulation, sensor reach, OD, uncertainty ellipsoids, display.

| Item | Value / assumption |
| --- | --- |
| Site | ELS Elsenborn, BEL, station 819 (placeholder): Camp Elsenborn, Army training area of 28 km² on the Hautes Fagnes plateau, lat 50.4737°, lon 6.2196°, 564 m |
| Design | S-band (~3 GHz) active phased array on a two-axis positioner: surveillance by electronic scan, tracking of cued objects ("stare and chase") |
| Coverage | Azimuth 0–360°, elevation 15–85°, range 100–2,000 km (AS27: NLD land-based radar; zenith cone of 90° half-angle with elevation limits 15–85°) |
| Detection | Inside the coverage, day and night (no darkness or sunlight condition), and RCS ≥ 0.01 m² × (range / 1,000 km)⁴, i.e. about a 10 cm object at 1,000 km, 0.16 m² at 2,000 km |
| RCS | From Space-Track's size class, the middle of each class: small 0.03 m², medium 0.3 m², large 3 m², not given 0.1 m². A small object is then detected out to about 1,300 km, the others over the whole window |
| OD | As the optical sensor, with range and angle measurements: range σ 25 m, angles σ 0.003° (AS27 noise parameters; the biases, 20 m and 0.0025°, are not modelled) |

**Why these numbers.**

- **Sensitivity at this budget.** Greece's LEO tracking radar (HSTR, Greece's contribution
  to EU SST) was a €9.9 million ESA contract, specified for a 2.5 cm object at 1,000 km. It
  tracks one object at a time.
- **Surveillance radars cost more.** A radar that also surveys costs more for the same
  sensitivity:
  - Germany's GESTRA (L-band phased arrays, surveillance below 3,000 km) had €25 million
    of development funding.
  - Look Up's S-band SORASYS radars claim objects under 10 cm in LEO up to 2,000 km. Two
    of them in Tahiti are a €30 million investment.
- **The NLD sensor itself is out of scale.** SMART-L MM is a multi-mission air
  surveillance and ballistic-missile-defence radar with a space mode, far above €10 million.
- **The chosen figure.** About 10 cm at 1,000 km is therefore a moderate figure for a
  €10 million surveillance-and-tracking radar.

**Why Elsenborn.**

- **Military land.** It is military-owned land with a perimeter, away from towns and
  airports, which keeps the radar's exclusion zone and interference with air traffic radars
  small.
- **Open horizon.** It sits high on the plateau (one of the highest places in Belgium).
- **Close to German radars.** It is about 65 km from TIRA (Wachtberg) and 100 km from
  GESTRA (Koblenz), so joint campaigns and cross-calibration with the German radars are
  practical.

The alternative is Glons, the former air-defence radar site of the Control and Reporting
Centre (radar stopped in 2015, the centre moved to Beauvechain), which would reuse a military
radar site but is closer to Liège.

## EU SST re-entry data

The Re-entries scenario uses the EU SST Service Provision API (v2.4, re-entry events and
products). Signing in uses EU SST's OAuth2 password grant: the application is identified by
`EUSST_CLIENT_ID` (and `EUSST_CLIENT_SECRET`), the user by an EU SST account.

- **Updating.** The *EU SST data* block at the top of the Re-entries tab shows the age of the
  data and an *Update* button. Anyone signed in to the site can download with **their own**
  EU SST account; the password is used once to sign in and is not stored. Updates from the
  site always need a user's own account: a server account is never used for them. The download
  (events updated in the last 150 days, with the window history of recent ones) is stored
  once and served to everyone, as with the catalogue.
- **Rate limit.** One update per `EUSST_MIN_UPDATE_MINUTES` (default 30) for the whole site,
  whoever asks and with whichever account, so the EU SST service is not called too often.
- **Scheduled refresh (optional).** With `EUSST_USERNAME`/`EUSST_PASSWORD` and `CRON_SECRET`
  set on the server, Vercel Cron calls `/api/eusst-cron` (see `vercel.json`; daily at
  05:15 UTC, the Hobby plan's limit; hourly is possible on Pro). The route checks the secret
  and the rate limit. This is the only use of a server account; use a dedicated service
  account for it, not a personal one. Without these variables nothing runs.
- **PDF reports.** Each update also downloads the newest report PDF of the current events (at
  most 4 per update) and stores it with the data. Opening a report serves the stored copy and
  never calls EU SST; a report that is not stored yet comes with the next update. Reports no
  longer referenced are deleted.
- **Storage.** Vercel Blob, private (`eusst/private/…`, PDFs under `eusst-pdf/`), in the
  private store if one is connected (see *Deploying on Vercel*); in a public store, a public
  blob with a random name that is only served through `/api/eusst-data` and
  `/api/eusst-report`. Locally: `data/eusst-reentry.json` and
  `data/eusst-pdf/`, which are git-ignored. **EU SST data must never be
  committed** (this repository is public).
- **Terms.** Everyone with the site password sees the data. Check that your EU SST user terms
  allow that, and share the site password accordingly.
- **Method.** EU SST's prediction is the reference; there is no re-entry modelling here. The
  Space-Track element set gives the shape of the ground track, shifted in time (piecewise, a
  few minutes at most) so that it passes through EU SST's time-tagged track points (the entry
  and exit points of every overflown region, FIR and AOI). The re-entry time is spread over
  the window (normal distribution with the window as ±2σ around the nominal epoch, or uniform),
  each moment is mapped onto the ground track, and the probability is spread across the
  corridor width (Gaussian, the width as ±2σ) and shown per area. AOI shares are the
  probability of the track points that fall inside the AOI. Without an element set (decayed
  objects) the track is interpolated between EU SST's points. 30-day list entries (30DRL)
  have no track points or AOIs.

## EU SST conjunction data

The Conjunctions scenario uses EU SST's Large vs. Large screening (`/api/ca/lvsl/…`).

- **Approved services only.** The EU SST account is approved for Re-entry Analysis (RE),
  Fragmentation Analysis (FG) and Large vs. Large screening (LvsL), not for collision
  avoidance (CA). EU SST logs every request to a service an account is not approved for as
  an error. So every API request goes through `lib/eusstEndpoints.ts`: GET only, and only to
  the RE, FG and LvsL paths listed there. Anything else (`/api/ca/event`, ephemeris uploads, …)
  is refused before it is sent. Add a path there only after EU SST has approved the service,
  and never probe an endpoint to see whether the account has access.

- **Large vs. Large (LvsL).** EU SST's screening of large objects against each other. Each
  EU SST update (above) also downloads the LvsL events updated in the last 60 days, with the
  product history of recent ones, and stores them with the re-entry data, for everyone with
  the site password. The tab lists upcoming events, the last 30 days or all of them.
- **Method.** EU SST's values (TCA, miss distance, RTN components, probability) are shown as
  they come. The site's own numbers come from SGP4 with the Space-Track element sets and are
  indicative: element sets are not covariance-bearing ephemerides, and errors of a few km
  at a few days from the epoch are normal. The panel warns when an element set is more than
  3 days old.

## EU SST fragmentation data

The Fragmentations scenario uses EU SST's Fragmentation Analysis service (FG).

- **Events.** Each EU SST update (above) also downloads the fragmentation events and the list
  of their products (two GET requests) and stores them with the re-entry data. An event's
  designator sometimes comes as a NORAD number; it is then taken from the event id.
- **Reports.** Each update also stores the latest report of events updated in the last 45
  days (at most 2 per update). Any other report can be downloaded once with your own EU SST
  account (*Get PDF*, one request) and is then stored for everyone. Reports are marked
  "Unclassified / LIMITE (Official Use Only)": only people with the site password see them.
- **Orbits at the time of the event (Space-Track history).** Today's catalogue only has the
  pieces still in orbit, with today's element sets. For the orbits as they were, *Download
  from Space-Track* in the event (with your own Space-Track account; the password is used
  once and not stored) fetches the launch's pieces (`satcat`) and their element sets
  (`gp_history`) from 3 days before to 10 days after the event, plus a few days around one
  month, three months and a year later: a handful of queries, within Space-Track's limits.
  The result is reduced (each object's last element set before the event, first after it,
  the parent's track every 6 h, one per snapshot), gzipped (a few kB to a few hundred kB) and
  stored on the site for everyone: Vercel Blob (`frag/private/…`) or `data/frag/` locally
  (git-ignored). An event can be downloaded again only when Space-Track can have new data
  for it (a later snapshot has started) and at most once a day; downloads of different
  events are at least 30 s apart.
- **Fragments.** With the history: the pieces of the parent's launch first catalogued after
  the event (and not catalogued before it); fragments catalogued after the stored windows
  use today's element sets. In the fallback: the launch's pieces catalogued as debris.
  The counts are shown next to EU SST's.
- **Fragments at the breakup point (model).** A fragment's first element set is from days or
  weeks after the event; SGP4 propagated back from it drifts mostly along the orbit (drag,
  timing), so at the event epoch the fragments are spread over hundreds of kilometres
  instead of at the parent. At the event, each fragment is shifted along its own orbit
  (within half a period) to where it comes closest to the breakup point, and the shift fades
  out towards the fragment's own element set, where the set is exact (METEOR 2-7,
  2026-10-05: shifts of 3 s to 1 min, 1 to 3 km from the breakup point instead of 20 to
  450 km). *Fragments start at the breakup point* turns it off. A piece taken for a fragment
  whose orbit never comes within 150 km of the breakup point is older debris of the launch
  and is counted with the other pieces.
- **Fallback.** This is the only scenario where outdated orbits are shown when the right ones
  are missing; the panel and the data-source indicator say so.

## SATRAN

The SATRAN scenario answers "when can someone's imaging, radar or signals satellites see
this place, and when is it free?". It is an indicative aid built from open sources and a
generic sensor model, not an official SATRAN product, and it says so on screen and in the
CSV.

- **Which satellites.** The purpose of each payload comes from GCAT's payload catalogue
  (`psatcat`, J. McDowell, [planet4589.org/space/gcat](https://planet4589.org/space/gcat),
  CC-BY-4.0): the payloads still operating whose category is optical imaging (`IMG`), radar
  imaging (`IMG-R`), signals intelligence (`SIG`) or early warning (`EW`), with their class
  (military, commercial, civil, amateur) and program. The orbits are this site's Space-Track
  element sets; payloads without one are left out. *Update* in the tab downloads GCAT again
  (one request, about 5 MB, reduced to a list of about 1,300 payloads) and stores it for
  everyone: Vercel Blob (`gcat/private/…`) or `data/gcat/` locally (git-ignored). At most one
  download every 6 hours. GCAT's own uncertain entries (`?`) are left out unless you include
  them.
- **When a satellite can observe a site.** Spherical Earth, with the site's radius added to
  the footprint, and a margin before and after each window (default ±60 s):
  - optical: up to 45° off nadir, and only while the Sun is at least 10° above the site's
    horizon;
  - radar (SAR): incidence 15° to 50° at the site, so a ring around the ground track and not
    the point beneath it; day and night;
  - SIGINT: the satellite at least 5° above the site's horizon;
  - early warning: above the horizon.
  The assumptions can be changed in the tab, for all satellites or for particular ones (see
  below). The scan propagates every chosen satellite with
  the f64 SGP4 in Web Workers, in steps of 10 s (15 s for 7 days), and finds the window edges
  between steps. Seven days for three sites take about 1 s for the military optical and radar
  satellites (about 120), 2 s with SIGINT and early warning (about 270) and 6 s with the
  commercial ones too (about 900), on a recent laptop.
- **Countries as sites.** A site can be a whole country (Natural Earth borders, the same as
  the Country tab), all its parts or its main territory only. A window starts when the
  satellite can observe any point of it: the point beneath it within reach of the nearest
  border point or inside the country, and for radar the farthest point beyond the inner
  ring. The borders are simplified to at most 2,500 vertices (Belgium keeps 164, within about
  1 km; Norway 2,405, within 3 km) and every island is kept. The elevation, directions and
  range in the list are seen from the country's centre; for optical satellites the Sun is
  taken beneath the satellite, since a country's parts can be hours apart. Checked against a
  1 s brute-force search on the original borders: Belgium 19 of 19 windows over a day, France
  69 of 69 over two days and Norway 100 of 102 (the two missed lasted 3 and 7 s, less than
  a step), start and end within 3 s. A large country costs more: 7 days for the 38
  Chinese and Russian military imaging satellites take about 1.3 s for a point or Belgium,
  4 s for the United States and 6 s for Russia in one worker (the scan splits the satellites
  over several).
- **On the globe.** *Coverage rings* (Display) circle each point site: within the outer ring
  the point beneath an optical satellite is close enough to observe the site; for radar
  between the inner and outer ring. They are drawn for the selected satellites' median
  altitude (below 2,000 km) per type, so a satellite higher or lower reaches farther or
  less far. In the *Our sensors* view the rings circle our sensors (their elevation limits
  and range). *Pass strips* draw, for the windows now (or in the next 3 hours), the ground
  track over the window and the edges of the ground the satellite can observe, with each
  satellite's own model values; at most 12, imaging first. Countries are drawn with their
  borders.
- **Calendar files.** *Calendar* saves the warning windows from the clock on as an iCalendar
  file (.ics, margins included, the site chosen above or all), *Free periods* the gaps of at
  least the minimum, and in the *Our sensors* view *Calendar* the passes. The events are in
  UTC, do not block time and carry the notice that this is an indicative aid. Made in the
  browser, nothing is uploaded.
- **Satellite settings.** Your own assessment of particular satellites: leave one out
  whatever the filter, always include one (also one GCAT does not list, from the catalogue,
  e.g. a payload you know to be a reconnaissance satellite), give it a different type, or its
  own model values (off-nadir angle, Sun, incidence, elevation, margin; empty: the generic
  values). Search by name or NORAD number, or take the selected object. The scan, the CSV, the
  calendar and the strips use them. At most 300.
- **Our sensors on their satellites.** The *Our sensors* view runs the Sensor tab's
  detection models of the Utsteinen telescope and the Elsenborn radar, with that tab's settings
  (*Settings* opens it), over the same satellites in the same scan. A satellite counts when the
  sensor would detect it: its field of regard and range, and for the telescope a dark sky, the
  satellite in sunlight and bright enough; for the radar its radar cross-section at that range.
  Detections less than 2 minutes apart are one pass. The view lists the passes (highest
  elevation, brightest magnitude or margin above the radar's detection threshold, direction),
  the passes and satellites per sensor, the satellites never within reach (for the radar,
  everything beyond 2,000 km, such as geostationary satellites), and when a telescope is never
  dark enough (Utsteinen from about 8 October to 4 March, the Antarctic summer: the Sun stays
  above −12°) when it next is. *Ahead of the warnings* says, per site, how many warning windows come after a pass of
  ours of the same satellite that ended 10 minutes to 6, 12 or 24 hours before (a fresh own
  track confirms the warning and shows a manoeuvre); each warning's tooltip and the warnings
  CSV give that pass. *Export CSV* saves the passes. Simulated from the published orbits, not
  real observations. Checked against a 1 s brute-force search over a day: the radar's 120
  passes all found, start and end within 5 s.
- **Sites and satellite settings stay in your browser.** They are kept in this browser's
  storage (`localStorage`) and are never sent to the server; the scan runs in the browser.
  *Export* saves them to a JSON file and *Import…* reads one back, to keep them or share
  them. At most 20 sites.
- **What it does not know.** Real sensor modes and agility, tasking, which satellites are
  in use, cloud cover (no weather layer: it would send the sites to an outside service), and
  satellites with no public element sets. SIGINT and early
  warning satellites see most sites most of the time; they are off by default.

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
- `/api/eusst-cron` passes the password gate so that Vercel Cron can call it; the route itself
  accepts only calls that carry `CRON_SECRET`.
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

## Deploying on Vercel

The site runs on Vercel's Hobby plan. Every download made on the live site (catalogue, EU
SST update, fragmentation reports and histories) is stored in **Vercel Blob**; the function
that does it has nowhere else to write. Checklist:

1. **Blob store.** Project → *Storage* → create or connect a Blob store, for the
   *Production* environment (and *Preview* if previews should store too). Connecting adds
   `BLOB_READ_WRITE_TOKEN` or `BLOB_STORE_ID` to the project's environment variables. This
   store must be **public**: the browser loads the catalogue (`tle/`) straight from it.
2. **Private store** (recommended). A store's access mode is fixed when it is created, and
   a public store cannot hold private blobs: the EU SST data, its reports (LIMITE) and the
   fragmentation histories then go into the public store under unguessable names. To keep
   them private: *Storage* → *Create* → *Blob*, access **Private**, connect it to the project
   with the **custom environment variable prefix `PRIVATE_BLOB`**, and tick *Add a read-write
   token env var*. *Settings* → *Environment Variables* should then list
   `PRIVATE_BLOB_READ_WRITE_TOKEN` (or `PRIVATE_BLOB_STORE_ID`); if the names differ, add
   `PRIVATE_BLOB_READ_WRITE_TOKEN` yourself with the private store's read-write token. All
   private data then goes to that store, never to the public one. After the redeploy: run an
   EU SST update, download the Space-Track histories again, and delete the old copies in the
   public store (`eusst/`, `eusst-pdf/`, `eusst-fg-pdf/`, `frag/`; keep `tle/`).
3. **EU SST.** Project → *Settings* → *Environment Variables*: `EUSST_CLIENT_ID` (and
   `EUSST_CLIENT_SECRET` if the client has one) for *Production*.
4. **Redeploy** after any change to the store or the variables (*Deployments* → latest →
   *Redeploy*): a deployment keeps the variables it was built with.
5. **Check.** Run an update on the site, then *Storage* → the Blob store → *Browser*:
   `eusst/private/reentry-<time>.json` (or `eusst/public/…`) is the dataset, with the
   fragmentation events in its `fg` list; `eusst-fg-pdf/` holds the fragmentation reports
   and `frag/` the Space-Track histories. *Logs* (filter on `/api/eusst-update` or
   `/api/frag-history`) shows one line per download: where it was stored, the counts, and
   how long each step took. No account details are logged. A history that was stored but
   cannot be read back is logged as `stored … but not readable`, with the folder's paths.

**Time limit.** A function on Hobby stops after 60 s (`maxDuration` in each route); what it
had not stored by then is lost, and the browser shows that the server was stopped. The EU
SST update therefore downloads the event lists first and saves by about 50 s: per-event
histories and report PDFs are skipped when time runs short and fetched by the next update.
The Space-Track history download skips the later snapshots when time runs short (download
again later for them). With *Fluid compute* (Project → *Settings* → *Functions*) the limit
can be raised, but the routes do not need it.

**Size limit.** A function's request and answer are limited to 4.5 MB. Report PDFs are
stored by the server straight from EU SST, but they are also served through a function
(behind the site password): a report larger than 4.5 MB could not be opened on the site.

## Environment variables

All variables are optional. Put them in `.env.local` locally and in the project
settings on Vercel.

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_TILES_URL` | Prefix of an XYZ tile server, e.g. `https://{s}.tile.openstreetmap.org/`. Enables the *Street map* base map |
| `NEXT_PUBLIC_CESIUM_TOKEN` | Cesium ion token. Enables the *Satellite* base map, which is then the default. Without a token, or if ion fails to load, the viewer uses Natural Earth |
| `PRIVATE_BLOB_READ_WRITE_TOKEN` or `PRIVATE_BLOB_STORE_ID` | A private Blob store for the EU SST data, reports and fragmentation histories, connected with the prefix `PRIVATE_BLOB` (see *Deploying on Vercel*). Without it they go to the default store |
| `BLOB_READ_WRITE_TOKEN` or `BLOB_STORE_ID` | Vercel Blob, where everything downloaded on the live site is stored (catalogue, EU SST data, reports, fragmentation histories). Vercel sets one of them when a Blob store is connected to the project: older connections set the token, newer ones only the store id (the functions then sign in with the deployment's OIDC token). Without either, nothing downloaded on Vercel is kept (see *Deploying on Vercel*) |
| `SITE_PASSWORD` | Turns on the site-wide password (see *Password protection*) |
| `SITE_SESSION_SECRET` | Optional extra secret mixed into the session signature. Use a long random string |
| `APP_UPDATE_TOKEN` | If set, every download (`/api/update-tle`, `/api/eusst-update`, `/api/frag-history`, `/api/frag-report`, `/api/gcat-update`) requires this value in the *Update token* field (`x-update-token` header). The field is shown only when it is set |
| `EUSST_CLIENT_ID` | EU SST API client id. Required for EU SST updates |
| `EUSST_CLIENT_SECRET` | EU SST API client secret, if the client has one |
| `EUSST_USERNAME`, `EUSST_PASSWORD` | Optional EU SST account on the server, used only by the scheduled refresh (with `CRON_SECRET`). Use a dedicated service account, not a personal one. Locally they can be left out |
| `EUSST_MIN_UPDATE_MINUTES` | Minimum time between two EU SST updates, for the whole site (default 30) |
| `CRON_SECRET` | Enables the scheduled EU SST refresh (`/api/eusst-cron`, schedule in `vercel.json`). Vercel sends it with each cron call; needs the site account |

## Project layout

```
middleware.ts             password gate (active when SITE_PASSWORD is set)
pages/index.tsx           page shell (client-only App)
pages/api/get-tle.ts      tells the client where the catalogue is (newest of Blob and public/)
lib/catalogStore.ts       Blob naming and the newest-catalogue rule
pages/api/update-tle.ts   Space-Track download (GP class, last 30 days, with metadata)
pages/api/eusst-*.ts      EU SST update with a user's account (download + store), stored data, PDF reports,
                          scheduled refresh (eusst-cron.ts)
pages/api/frag-*.ts       fragmentations: stored index and histories (frag-data), Space-Track history download
                          (frag-history), EU SST FG report PDFs (frag-report)
lib/fragmentation.ts      fragmentation events (from the FG API), histories, an event's data set per snapshot
lib/fragHistoryServer.ts  Space-Track history download, reduction and storage (server only)
pages/api/gcat-*.ts       SATRAN: stored payload list (gcat-data), GCAT download (gcat-update)
lib/gcatServer.ts         GCAT psatcat download, reduction to the SATRAN payload list, storage (server only)
lib/satran.ts             SATRAN model: payload kinds, filters, access geometry, sites, windows, gaps, our
                          sensors' passes and the pass before each warning, satellite settings, rings, CSV, calendar
lib/satranArea.ts         SATRAN country sites: simplified borders, nearest and farthest distances
lib/satranScan.ts         SATRAN scan front end (satran.worker.ts: SGP4, access windows and our sensors' models per worker)
lib/santa.ts              Santa tab: route model (stops after local midnight), his state at any time, the panel's figures
lib/santaSeason.ts        Santa tab: when it shows (24 December to 15 January), legend colours
lib/santaSprite.ts        Santa tab: the sleigh, present and North Pole drawings (SVG)
lib/spaceTrack.ts         Space-Track sign-in and queries (server only)
lib/privateStore.ts       private Blob folder (local data/ fallback) for stored files
vercel.json               Vercel Cron schedule for the EU SST refresh
lib/eusstServer.ts        EU SST sign-in, download and storage (server only)
lib/eusstEndpoints.ts     the only EU SST endpoints the site may call (RE, FG and LvsL, GET only)
lib/eusst.ts              EU SST data model and conversion from the API
Components/App.tsx        state, boot sequence, scenarios, layout
Components/ScenarioBar.tsx, TimeBar.tsx, RecordDialog.tsx, CaptureGuide.tsx, ProfilePanel.tsx
Components/PlotDock.tsx   resizable dock for the plots; RicPlot.tsx (relative motion), WaterfallPlot.tsx (GEO),
                          GabbardPlot.tsx and FragCloudPlot.tsx (fragmentations)
Components/DataSources.tsx  data-source indicator (bottom left)
Components/panels/*       scenario tabs (Sensor, Country, Re-entries, Conjunctions, GEO, Fragmentations, SATRAN, Santa), the
                          object picker, and Objects, Display, Data
lib/engine.ts             Cesium scene: points, FOR, orbits, ellipsoids, picking, render loop,
                          scenario overlays, background scans, frame capture, 3D/2D view
lib/orbitLayer.ts         batched orbit renderer: every orbit in one draw call (sensor reach)
lib/sensorReach.ts        sensor-reach scan (could see / could detect over a window)
Components/ReachBar.tsx   bottom bar of the sensor-reach view
lib/cesiumPerf.ts         two speed fixes for Cesium's point collection (see Cesium with Next.js)
lib/scenarios/*           country, re-entry, conjunction (RIC frame, camera riding), GEO (ring, waterfall) and
                          fragmentation (roles, breakup point, osculating elements), SATRAN (sites and borders, in view, coverage rings,
                          pass strips) and Santa (sleigh, route, presents, sparkles) overlays
lib/conjunction.ts        closest-approach search and RIC decomposition (SGP4, f64)
lib/reentry/corridor.ts   track alignment to EU SST, re-entry probability map, AOI shares
lib/recorder.ts           screenshots, time-lapse (Mediabunny) and live recording
lib/geo/*                 country borders (point-in-country) and geodesy
scripts/build_countries.py  builds public/geo/countries.json from Natural Earth
scripts/build_santa_stops.py  builds public/santa/stops.json (the Santa tab's places) from Natural Earth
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

`lib/cesiumPerf.ts` changes two internals of Cesium's `PointPrimitiveCollection`, so check
it when upgrading Cesium:

- **Buffers stay in streaming mode.** Cesium picks a buffer type for each point property from
  what changed since the last rebuild. When positions change every frame but other properties
  only now and then, that choice flips and the whole buffer of 33,000 points is rebuilt, which
  took about 40% of the frame time. The fix keeps every buffer in streaming mode, so only the
  changed values are uploaded (3D: from about 40 to 60 frames per second).
- **Faster map projection in 2D.** On the flat map Cesium converts every point to latitude
  and longitude on the CPU each time positions change. The fix uses a closed-form formula
  (Bowring), which agrees with Cesium's result to within a few centimetres.

Both are applied only if the internals they rely on are found; otherwise Cesium's own code
runs unchanged.

`lib/orbitLayer.ts` (sensor reach) draws through Cesium's low-level renderer (`DrawCommand`,
`Buffer`, `VertexArray`, `ShaderProgram`), which is not public API, so also check it when
upgrading. All orbits are one indexed `LINE_STRIP` with primitive restart. Three choices
keep it fast:

- **No depth test.** With Cesium's logarithmic depth every line fragment would write its
  depth, which delayed the GPU propagation by about 50 ms per epoch. The fragment shader
  hides what the Earth covers with an exact line-of-sight test against the ellipsoid instead.
- **Only visible orbits are indexed.** Hidden orbits are left out of the index buffer
  (rewritten from a copy in memory when the set changes), so they cost the GPU nothing.
- **FXAA instead of multisampling** while the view is open: 4× MSAA brought the globe
  from 60 to 23 frames per second with every orbit drawn.

## Country borders

`public/geo/countries.json` holds the Natural Earth 1:10m admin-0 countries and map units
(public domain), simplified and delta-encoded, with ISO codes and EU SST-style sub-areas
(Azores PT-20, Madeira PT-30, Canary Islands ES-CN, French overseas regions, Svalbard, …).
Rebuild it with `python3 scripts/build_countries.py <folder with the two GeoJSON files> public/geo/countries.json`.

## Santa's route

`public/santa/stops.json` holds the 1:50m Natural Earth populated places (public domain):
name, country, position, time zone and population. A few time zones in that file are wrong
(Asunción and San Salvador as Asia/Manila, Colombo as America/Sao_Paulo); the build script
corrects those it knows and drops any zone more than 3.5 hours from the place's solar time.
A place without a zone takes that of the nearest place of the same country; Antarctic
stations use the solar zone of their longitude. The browser works out each zone's offset for
the night, so summer time in the south is right. Within a zone Santa snakes through bands of
latitude from the end nearer to him; between stops he follows the great circle, at rest at
each end and twice his mean speed halfway, so the speeds, accelerations and the relativistic
lag follow from the route. The presents assume one 1 kg present for each of the world's 2.4
billion children, shared out by population. Rebuild the file with
`python3 -I scripts/build_santa_stops.py <ne_50m_populated_places.geojson> public/santa/stops.json`.

## Resources

- sgp4.gl: [github.com/Kayhan-Space/sgp4gl](https://github.com/Kayhan-Space/sgp4gl) · [npm](https://www.npmjs.com/package/sgp4.gl)
- GCAT, General Catalog of Artificial Space Objects (J. McDowell, CC-BY-4.0):
  [planet4589.org/space/gcat](https://planet4589.org/space/gcat)
- Natural Earth: [naturalearthdata.com](https://www.naturalearthdata.com/) (public domain)
- Mediabunny (video encoding, MPL-2.0): [mediabunny.dev](https://mediabunny.dev/)
- Barebones Cesium + Next.js example: [github.com/hyundotio/next-ts-pagerouter-cesium-example](https://github.com/hyundotio/next-ts-pagerouter-cesium-example)

## License

[MIT](LICENSE)
