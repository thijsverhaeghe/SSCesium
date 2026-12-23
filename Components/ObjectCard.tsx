import React from "react";
import { SpaceObject, countryName } from "@/lib/catalog";
import type { SelectedDetails } from "@/lib/engine";
import { rgbaToCss, sigmaColor } from "@/lib/colors";
import { fmtDeg, fmtDuration, fmtInt, fmtKm, fmtSigma, fmtUtc } from "@/lib/format";
import { Button, KeyValue } from "./ui/controls";

const fmtRcs = (m2: number) => `${m2 >= 0.1 ? m2.toFixed(m2 >= 10 ? 0 : 1) : m2.toPrecision(1)} m²`;
const marginDb = (rcs: number, min: number) => {
  const db = 10 * Math.log10(rcs / min);
  return `${db >= 0 ? "+" : "−"}${Math.abs(db).toFixed(1)} dB`;
};

export function ObjectCard({
  object,
  details,
  simMs,
  follow,
  onFollow,
  onFlyTo,
  onClose,
  showSensor = true,
  sensorName = "Utsteinen",
  sensorRangeKm,
}: {
  object: SpaceObject;
  details: SelectedDetails | null;
  simMs: number;
  follow: boolean;
  onFollow: (v: boolean) => void;
  onFlyTo: () => void;
  onClose: () => void;
  /** The "Seen from <sensor>" block (sensor scenario). */
  showSensor?: boolean;
  sensorName?: string;
  /** The sensor's range window (km): a radar's detection margin is given only inside it. */
  sensorRangeKm?: [number, number];
}) {
  const o = object;
  const d = details;
  const epochAge = simMs - o.epochMs;
  return (
    <aside className="object-card glass" aria-label={`Details for ${o.name}`}>
      <header className="object-card__head">
        <div>
          <h2>{o.name}</h2>
          <p>
            NORAD {o.norad} · {o.cospar || "—"}
          </p>
        </div>
        <button type="button" className="ui-close" onClick={onClose} aria-label="Close">
          ×
        </button>
      </header>

      <div className="object-card__tags">
        <span className="tag">{o.type.toLowerCase()}</span>
        <span className="tag">{o.regime}</span>
        <span className="tag" title={countryName(o.country)}>
          {countryName(o.country)}
        </span>
        {o.rcs && <span className="tag">RCS {o.rcs.toLowerCase()}</span>}
      </div>

      <h3>Orbit</h3>
      <KeyValue
        rows={[
          ["Perigee × apogee", `${fmtInt(o.perigeeKm)} × ${fmtKm(o.apogeeKm)}`],
          ["Inclination", fmtDeg(o.inclination, 2)],
          ["Period", `${o.periodMin.toFixed(1)} min`],
          ["Eccentricity", o.eccentricity.toFixed(5)],
          ["TLE epoch", `${fmtUtc(o.epochMs, false)} (${epochAge >= 0 ? "" : "−"}${fmtDuration(epochAge)})`],
          ["Launched", o.launch || "—"],
        ]}
      />

      {d && (
        <>
          <h3>Now</h3>
          <KeyValue
            rows={[
              ["Altitude", fmtKm(d.altitudeKm)],
              ["Sub-point", `${fmtDeg(d.latDeg)}, ${fmtDeg(d.lonDeg)}`],
              ["Speed", `${d.speedKmS.toFixed(2)} km/s`],
              ["Sunlit", d.sunlit ? "yes" : "no (Earth shadow)"],
            ]}
          />
          {showSensor && (
            <>
          <h3>Seen from {sensorName}</h3>
          <KeyValue
            rows={[
              ["Elevation · range", `${fmtDeg(d.elevationDeg)} · ${fmtKm(d.rangeKm)}`],
              ...(Number.isFinite(d.rcsM2)
                ? ([
                    ["Radar cross-section", `${fmtRcs(d.rcsM2)} (assumed from the size class)`],
                    [
                      "Radar detection",
                      d.elevationDeg <= 0
                        ? "below the horizon"
                        : sensorRangeKm && (d.rangeKm < sensorRangeKm[0] || d.rangeKm > sensorRangeKm[1])
                          ? `outside the ${fmtInt(sensorRangeKm[0])}–${fmtInt(sensorRangeKm[1])} km window`
                          : `needs ≥ ${fmtRcs(d.minRcsM2)} here · margin ${marginDb(d.rcsM2, d.minRcsM2)}`,
                    ],
                  ] as [string, React.ReactNode][])
                : ([
                    ["Phase angle", fmtDeg(d.phaseDeg)],
                    ["Predicted magnitude", d.elevationDeg > 0 && d.sunlit ? d.magnitude.toFixed(1) : "—"],
                  ] as [string, React.ReactNode][])),
              [
                "Sensor status",
                d.detectedNow ? (
                  <span className="ui-yes">detectable now</span>
                ) : d.observed ? (
                  <span className="ui-ok">observed</span>
                ) : (
                  "not observed"
                ),
              ],
              ...(d.observed
                ? ([
                    ["Detections", fmtInt(d.detections)],
                    ["First · last seen", `${fmtUtc(d.firstSeenMs, false).slice(5)} · ${fmtUtc(d.lastSeenMs, false).slice(11)}`],
                  ] as [string, React.ReactNode][])
                : []),
              ...(Number.isFinite(d.sigmaKm)
                ? ([
                    [
                      "Position 1σ (RSS)",
                      <span key="s" className="sigma-chip">
                        <span className="ui-dot" style={{ background: rgbaToCss(sigmaColor(d.sigmaKm)) }} />
                        {fmtSigma(d.sigmaKm)}
                      </span>,
                    ],
                  ] as [string, React.ReactNode][])
                : []),
            ]}
          />
            </>
          )}
        </>
      )}
      {!d && <p className="ui-muted small">No valid SGP4 state at this time (decayed or rejected element set).</p>}

      <footer className="ui-row">
        <Button onClick={onFlyTo} disabled={!d}>
          Fly to
        </Button>
        <Button variant={follow ? "primary" : "default"} onClick={() => onFollow(!follow)} disabled={!d}>
          {follow ? "Following" : "Follow"}
        </Button>
      </footer>
    </aside>
  );
}
