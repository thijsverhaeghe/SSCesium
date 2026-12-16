import React from "react";
import { fmtInt, fmtUtc } from "@/lib/format";
import type { ReachCriterion } from "@/lib/sensorReach";
import { Button } from "./ui/controls";

const CRITERION_TEXT: Record<ReachCriterion, string> = {
  for: "could see",
  model: "could detect",
  observed: "detected so far",
};

/**
 * Bottom bar of the sensor-reach screen, in place of the time bar (the clock is stopped
 * while the screen is open): what is on show, the buffering progress, and the way out.
 */
export function ReachBar({
  site,
  criterion,
  startMs,
  hours,
  scanning,
  building,
  stats,
  onScreenshot,
  busy,
  onClose,
}: {
  site: string;
  criterion: ReachCriterion;
  startMs: number;
  hours: number;
  /** Progress 0..1 of the scan behind the flags, null when done (or not needed). */
  scanning: number | null;
  /** Progress 0..1 of the orbit geometry, null when done. */
  building: number | null;
  stats: { total: number; inReach: number } | null;
  onScreenshot: () => void;
  busy: boolean;
  onClose: () => void;
}) {
  const rootRef = React.useRef<HTMLDivElement>(null);
  // The legend and panels sit above the bottom bar: expose its height as the time bar does.
  React.useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const set = () => document.documentElement.style.setProperty("--timebar-h", `${root.offsetHeight}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(root);
    return () => ro.disconnect();
  }, []);
  const buffering = scanning !== null || building !== null;
  // The scan and the geometry run side by side (CPU workers and GPU): show the one behind.
  const progress = Math.min(scanning ?? 1, building ?? 1);
  const windowText = hours >= 48 ? `${Math.round(hours / 24)} days` : `${hours} h`;
  const what = criterion === "observed" ? `detected by the simulation up to ${fmtUtc(startMs, false)}` : `${CRITERION_TEXT[criterion]} in ${windowText} from ${fmtUtc(startMs, false)}`;
  return (
    <div className="timebar glass reach-bar" ref={rootRef} role="group" aria-label="Sensor reach">
      <div className="reach-bar__row">
        <strong className="reach-bar__title">Sensor reach</strong>
        <span className="reach-bar__what">
          {site} · {what}
        </span>
        <span className="reach-bar__status">
          {buffering
            ? `Buffering… ${Math.round(progress * 100)}%${scanning !== null ? " (scanning the window)" : " (computing the orbits)"}`
            : stats
              ? `${fmtInt(stats.inReach)} of ${fmtInt(stats.total)} objects`
              : ""}
        </span>
        <span className="reach-bar__spacer" />
        <Button variant="ghost" onClick={onScreenshot} disabled={busy || buffering} title="Save a PNG of this view">
          Screenshot
        </Button>
        <Button variant="primary" onClick={onClose} title="Back to the sensor view (the clock runs again if it ran before)">
          Close
        </Button>
      </div>
      {buffering && (
        <div className="reach-bar__progress" aria-hidden>
          <div style={{ width: `${Math.round(progress * 100)}%` }} />
        </div>
      )}
    </div>
  );
}
