import React from "react";
import {
  ESCAPE_SPEED_KMS,
  GREAT_PYRAMID_T,
  HOMES_PER_COOKIE,
  ISS_SPEED_KMS,
  PRESENTS_TOTAL,
  REINDEER,
  SantaApproach,
  SantaRoute,
  fmtOffset,
  localClock,
  santaAt,
  santaOrbit,
  santaTally,
  speedOfSoundKms,
} from "@/lib/santa";
import { fmtDeg, fmtInt, fmtKm, fmtUtc } from "@/lib/format";
import { Button, KeyValue, Note, Section, Segmented, Stat, Toggle } from "../ui/controls";

// Santa tab (seasonal, just for fun): where Santa is, how fast he goes, and a few
// figures for a space-surveillance audience. Everything follows from the route model
// in lib/santa.ts; nothing comes from NORAD.

/** Replay speeds (from the time bar's steps). */
export const REPLAY_SPEEDS = [60, 300, 1000];
const KCAL_PER_DAY = 2000;

export interface SantaPanelProps {
  route: SantaRoute | null;
  error: string | null;
  simMs: number;
  playing: boolean;
  multiplier: number;
  /** Tracked objects more than 30° above his horizon (null: not known yet). */
  overhead: number | null;
  /** Closest approach to the ISS (undefined: being computed; null: no ISS in the catalogue). */
  iss: SantaApproach | null | undefined;
  follow: boolean;
  onFollow: (v: boolean) => void;
  showSats: boolean;
  onShowSats: (v: boolean) => void;
  showAhead: boolean;
  onShowAhead: (v: boolean) => void;
  onLive: () => void;
  onReplay: (multiplier: number) => void;
  onSpeed: (multiplier: number) => void;
  onBelgium: () => void;
  onFly: () => void;
}

function fmtBig(n: number): string {
  if (!Number.isFinite(n)) return "—";
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e10 ? 1 : 3)} billion`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)} million`;
  return fmtInt(n);
}

function fmtIn(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
  const h = Math.floor(s / 3600);
  return `${h} h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")} min`;
}

const fmtLatLon = (lat: number, lon: number) => `${Math.abs(lat).toFixed(2)}° ${lat >= 0 ? "N" : "S"}, ${Math.abs(lon).toFixed(2)}° ${lon >= 0 ? "E" : "W"}`;

const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

export function SantaPanel(p: SantaPanelProps) {
  const { route, simMs } = p;
  if (p.error) return <Note tone="warn">Santa&apos;s route could not be loaded: {p.error}</Note>;
  if (!route) {
    return (
      <p className="ui-muted small">
        <span className="spinner" /> Loading Santa&apos;s route…
      </p>
    );
  }
  const st = santaAt(route, simMs);
  const orbit = santaOrbit(st);
  const tally = santaTally(route, st);
  const stops = route.stops;
  const last = stops[st.last];
  const next = stops[st.next];
  const place = (s: (typeof stops)[number]) => (s.kind === "pole" ? s.name : `${s.name}${s.country ? `, ${s.country}` : ""}`);
  const live = p.playing && p.multiplier === 1 && Math.abs(simMs - Date.now()) < 15e3;
  const replaying = p.playing && REPLAY_SPEEDS.includes(p.multiplier);
  const nightMs = route.landMs - route.departMs;

  let status: React.ReactNode;
  if (st.phase === "before") {
    status = (
      <>
        Getting ready at the North Pole. Take-off in <b>{fmtIn(route.departMs - simMs)}</b> ({fmtUtc(route.departMs, false)}).
      </>
    );
  } else if (st.phase === "after") {
    status = (
      <>
        Back home at the North Pole since {fmtUtc(route.landMs, false)}, after {fmtInt(route.towns)} places. Replay the night below.
      </>
    );
  } else if (st.at >= 0) {
    status = (
      <>
        Delivering in <b>{place(stops[st.at])}</b>, at {localClock(simMs, st.offsetMin)} local time.
      </>
    );
  } else {
    status = (
      <>
        On his way to <b>{place(next)}</b>
        {last.kind !== "pole" ? <> from {last.name}</> : null}.
      </>
    );
  }

  const kmh = st.speedKms * 3600;
  const mach = st.speedKms / speedOfSoundKms(st.altKm);
  const compass = Number.isFinite(st.headingDeg) ? COMPASS[Math.round(st.headingDeg / 45) % 8] : "";
  const reached = st.phase === "before" ? 0 : Math.min(route.towns, st.at >= 0 ? st.at : st.last);
  const belgium = stops.find((s) => s.country === "Belgium");
  const kcalYears = tally.kcal / KCAL_PER_DAY / 365.25;

  let orbitText: React.ReactNode;
  if (orbit.kind === "rest") {
    orbitText = st.phase === "flying" ? "On a roof: moving only with the Earth's rotation" : "Parked: moving only with the Earth's rotation";
  } else if (orbit.kind === "escape") {
    orbitText = (
      <>
        Escape trajectory (e = {orbit.e.toFixed(2)}): fast enough to leave the Earth, {orbit.vInfKms.toFixed(1)} km/s to spare. Only Christmas magic keeps him here.
      </>
    );
  } else if (orbit.kind === "suborbital") {
    orbitText = <>Suborbital: perigee {fmtKm(-orbit.perigeeKm)} below the surface. Without magic he would be back on the ground in moments.</>;
  } else {
    orbitText = (
      <>
        In orbit! Perigee {fmtKm(orbit.perigeeKm)}, apogee {fmtKm(orbit.apogeeKm)}.
      </>
    );
  }

  let issText: React.ReactNode = "Computing…";
  if (p.iss === null) issText = "The ISS is not in the loaded catalogue";
  else if (p.iss) {
    const a = santaAt(route, p.iss.ms);
    const near = a.at >= 0 ? `over ${stops[a.at].name}` : `between ${stops[a.last].name} and ${stops[a.next].name}`;
    issText = (
      <>
        {fmtKm(p.iss.km)} at {fmtUtc(p.iss.ms, false)}, {near}
      </>
    );
  }

  return (
    <>
      <Section title="Santa now">
        <p className="santa-status">{status}</p>
        <div className="ui-stats santa-stats">
          <Stat label={`presents delivered (of ${fmtBig(PRESENTS_TOTAL)})`} value={fmtBig(tally.presents)} />
          <Stat label="speed" value={`${st.speedKms.toFixed(st.speedKms < 10 ? 2 : 1)} km/s`} />
          <Stat label="altitude" value={st.altKm < 1 ? `${Math.round(st.altKm * 1000)} m` : `${st.altKm.toFixed(1)} km`} />
          <Stat label="distance flown" value={fmtKm(st.distKm)} />
        </div>
        <KeyValue
          rows={[
            ["Position", fmtLatLon(st.latDeg, st.lonDeg)],
            ["Heading", Number.isFinite(st.headingDeg) ? `${fmtDeg(st.headingDeg, 0)} (${compass})` : st.at >= 0 && st.phase === "flying" ? "— (delivering)" : "— (parked)"],
            ["Local time below him", `${localClock(simMs, st.offsetMin)} (${fmtOffset(st.offsetMin)})`],
            [
              "Last stop",
              st.phase === "before" ? "—" : last.kind === "pole" && st.phase === "flying" ? "North Pole (take-off)" : `${place(last)}, ${localClock(last.arriveMs, last.offsetMin)} local`,
            ],
            ["Next stop", st.phase === "after" ? "—" : `${place(next)} in ${fmtIn(next.arriveMs - simMs)}`],
            ["Places visited", `${fmtInt(reached)} of ${fmtInt(route.towns)}`],
          ]}
        />
      </Section>

      <Section title="Watch">
        <div className="ui-row santa-row">
          <Button variant={live ? "primary" : "default"} onClick={p.onLive} title="Santa where he is right now (real time)">
            Live
          </Button>
          <Button variant={replaying ? "primary" : "default"} onClick={() => p.onReplay(replaying ? p.multiplier : 300)} title="The whole night from take-off">
            Replay the night
          </Button>
          {belgium && (
            <Button onClick={p.onBelgium} title={`Just before he reaches ${belgium.name} (${fmtUtc(belgium.arriveMs, false)})`}>
              Over Belgium
            </Button>
          )}
        </div>
        <Segmented
          size="sm"
          value={replaying ? p.multiplier : 0}
          options={REPLAY_SPEEDS.map((m) => ({
            value: m,
            label: `${m}×`,
            title: `The whole night in about ${Math.round(nightMs / m / 60000) || 1} min`,
          }))}
          onChange={(m) => (replaying ? p.onSpeed(m) : p.onReplay(m))}
        />
        <p className="ui-muted small">
          Replay speeds: the night ({(nightMs / 3600e3).toFixed(1)} h) in about {REPLAY_SPEEDS.map((m) => `${Math.max(1, Math.round(nightMs / m / 60000))} min`).join(", ")}.
        </p>
        <Toggle label="Follow Santa" hint="The camera stays with the sleigh" checked={p.follow} onChange={p.onFollow} />
        <div className="ui-row santa-row">
          <Button onClick={p.onFly} disabled={p.follow}>
            Fly to Santa
          </Button>
        </div>
      </Section>

      <Section title="Sleigh figures">
        <KeyValue
          rows={[
            ["Speed", `${fmtInt(kmh)} km/h · Mach ${mach.toFixed(mach < 10 ? 1 : 0)}`],
            ["Compared", `${(st.speedKms / ISS_SPEED_KMS).toFixed(1)}× the ISS · ${(st.speedKms / ESCAPE_SPEED_KMS).toFixed(1)}× escape speed`],
            ["Acceleration", st.speedKms > 0 ? `${st.accelG >= 0 ? "+" : "−"}${fmtInt(Math.abs(st.accelG))} g (${st.accelG >= 0 ? "speeding up" : "braking"})` : "0 g"],
            ["Top speed tonight", `${route.maxSpeedKms.toFixed(1)} km/s, up to ${fmtInt(route.maxG)} g`],
            ["Sleigh load", `${fmtBig(tally.massKg / 1000)} tonnes (${(tally.massKg / 1000 / GREAT_PYRAMID_T).toFixed(2)} Great Pyramids)`],
            [
              "Cookies nibbled",
              `${fmtBig(tally.cookies)} (${fmtBig(tally.kcal)} kcal${
                kcalYears >= 1 ? `: ${fmtInt(kcalYears)} years of meals for one person` : kcalYears * 365.25 >= 1 ? `: ${fmtInt(kcalYears * 365.25)} days of meals for one person` : ""
              })`,
            ],
            ["Carrots for the reindeer", `${fmtInt(tally.carrots)} (one per reindeer per place, ${REINDEER} reindeer)`],
          ]}
        />
      </Section>

      <Section title="For space surveillance">
        <KeyValue
          rows={[
            ["Orbit from his speed", orbitText],
            ["Inertial speed", `${orbit.inertialKms.toFixed(2)} km/s (the Earth's rotation included)`],
            ["Relativity", `His watch is ${(st.lagS * 1e6).toFixed(2)} µs behind ours (${(route.totalLagS * 1e6).toFixed(0)} µs by morning)`],
            ["Closest to the ISS", issText],
            ["Objects above him", p.overhead === null ? "—" : `${fmtInt(p.overhead)} tracked objects more than 30° above his horizon`],
          ]}
        />
      </Section>

      <Section title="Display" defaultOpen={false}>
        <Toggle label="Satellites" hint="Hidden in this tab unless switched on" checked={p.showSats} onChange={p.onShowSats} />
        <Toggle label="Route still to come" hint="Faint dashes; the route flown is gold" checked={p.showAhead} onChange={p.onShowAhead} />
      </Section>

      <Note>
        Just for fun: a route of our own. {fmtInt(route.towns)} towns, cities and stations ({route.source}), each visited in the hour after its local
        midnight. Not NORAD&apos;s data. The official tracker is{" "}
        <a className="ui-link" href="https://www.noradsanta.org" target="_blank" rel="noopener noreferrer">
          NORAD Tracks Santa
        </a>
        .
      </Note>
      <p className="ui-muted small">
        Assumptions: one present of 1 kg for each of the world&apos;s {fmtBig(PRESENTS_TOTAL)} children, shared out by population; two children per home; one cookie
        nibbled in every {fmtInt(HOMES_PER_COOKIE)} homes. Between stops he follows the great circle, at rest at each end and twice his mean speed halfway.
      </p>
    </>
  );
}

export default SantaPanel;
