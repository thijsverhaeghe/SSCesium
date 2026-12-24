// Scenarios: what the user is working on. Display settings (dot size, colour
// mode, base map, …), filters and the catalogue are shared by all scenarios;
// each scenario adds its own overlay and settings on top.

export type ScenarioId = "catalogue" | "sensor" | "country" | "reentry" | "conjunction" | "geo" | "fragmentation" | "satran" | "santa";

export const SCENARIOS: { id: ScenarioId; label: string; short: string; description: string }[] = [
  { id: "catalogue", label: "Catalogue", short: "Catalogue", description: "All objects, with filters" },
  { id: "sensor", label: "Sensors", short: "Sensor", description: "Optical sensor at Utsteinen, Antarctica, or a proposed radar at Elsenborn, Belgium" },
  { id: "country", label: "Country overflights", short: "Country", description: "Objects flying over a country" },
  { id: "reentry", label: "Re-entries (EU SST)", short: "Re-entries", description: "EU SST re-entry predictions" },
  { id: "conjunction", label: "Conjunctions and RPO", short: "Conjunctions", description: "Close approaches and relative motion between objects" },
  { id: "geo", label: "GEO belt", short: "GEO", description: "Geostationary objects: waterfall plot of longitude over time" },
  { id: "fragmentation", label: "Fragmentations (EU SST)", short: "Fragmentations", description: "EU SST fragmentation events: the parent and its fragments at the time of the event" },
  {
    id: "satran",
    label: "SATRAN",
    short: "SATRAN",
    description: "Satellite reconnaissance advance notice: when imaging, radar and SIGINT satellites can observe your sites (indicative, open sources)",
  },
  // Seasonal: shown from 24 December to 15 January only (lib/santaSeason.ts).
  {
    id: "santa",
    label: "Santa's flight",
    short: "Santa",
    description: "Just for fun: Santa's sleigh on Christmas Eve, on a route of our own (shown from 24 December to 15 January)",
  },
];

/** What the engine hands an overlay every frame. */
export interface OverlayFrame {
  /** Display-epoch states: [x, y, z, vx, vy, vz] per object, TEME, km and km/s (NaN = invalid). */
  pv: Float32Array;
  ms: number;
  /** TEME -> Earth-fixed rotation: x_f = c·x + s·y, y_f = −s·x + c·y. */
  rotC: number;
  rotS: number;
  /** True when pv changed since the previous call. */
  positionsChanged: boolean;
}

/**
 * A scenario overlay draws its own primitives and may override how catalogue
 * objects are shown. All hooks are optional except destroy().
 */
export interface ScenarioOverlay {
  /** Called with new positions, before they are applied to the points. */
  beforeApply?(frame: OverlayFrame): void;
  /** Extra visibility on top of the filters. */
  visible?(i: number): boolean;
  /** Shown even when the filters exclude it (visible() still applies). */
  forceShow?(i: number): boolean;
  /** Packed RGBA colour override (see colors.pack); 0 keeps the default colour. */
  color?(i: number): number;
  /** Dot size override. */
  size?(i: number, base: number): number;
  /** Objects whose orbits are drawn in the "scenario" orbit mode. */
  orbitCandidates?(): number[];
  /** Every frame, after the points were updated. */
  update?(frame: OverlayFrame): void;
  /** The view switched between the 3D globe and the 2D map. */
  setViewMode?(mode: "3d" | "2d"): void;
  /** Maps a Cesium pick result from the overlay's own primitives to a catalogue index. */
  pick?(picked: unknown): number | null;
  destroy(): void;
}
