import React from "react";
import type { BaseMap, DisplaySettings, OrbitMode, SkyMode, ViewMode } from "@/lib/engine";
import type { ScenarioId } from "@/lib/scenarios/types";
import { OrbitControl } from "./OrbitControl";
import type { ColorMode } from "@/lib/colors";
import { Button, Field, Section, Segmented, Slider, Toggle } from "../ui/controls";

const COLOR_NOTE: Partial<Record<ScenarioId, string>> = {
  sensor: "While the coverage simulation runs, dots are coloured by observation status instead.",
  country: "Objects over the country are orange; the others keep these colours (or are dimmed, see the Country tab).",
  reentry: "Re-entry objects are coloured by EU SST risk level; the rest of the catalogue (if shown) keeps these colours, dimmed.",
  fragmentation: "In an event, the parent, fragments and other pieces of the launch have their own colours (see the Fragmentations tab); in the list, the events' parents stand out.",
};

const BASEMAP_LABEL: Record<BaseMap, string> = { tiles: "Street map", natural: "Natural Earth", ion: "Satellite" };

export function DisplayPanel({
  display,
  baseMaps,
  onDisplay,
  onHome,
  view,
  scenario,
  orbitMode,
  onOrbitMode,
  viewMode,
  onViewMode,
}: {
  viewMode: ViewMode;
  onViewMode: (v: ViewMode) => void;
  scenario: ScenarioId;
  orbitMode: OrbitMode;
  onOrbitMode: (v: OrbitMode) => void;
  display: DisplaySettings;
  baseMaps: BaseMap[];
  onDisplay: (d: Partial<DisplaySettings>) => void;
  onHome: () => void;
  /** Camera shortcut of the scenario (sensor, country, re-entry). */
  view: { label: string; onClick: () => void } | null;
}) {
  return (
    <>
      <Section title="Objects">
        <Slider
          label="Dot size"
          value={display.dotSize}
          min={1}
          max={8}
          step={0.5}
          format={(v) => `${v} px`}
          onChange={(dotSize) => onDisplay({ dotSize })}
        />
        <Field label="Colour by">
          <Segmented<ColorMode>
            value={display.colorMode}
            onChange={(colorMode) => onDisplay({ colorMode })}
            options={[
              { value: "uniform", label: "Plain" },
              { value: "type", label: "Type" },
              { value: "regime", label: "Orbit" },
              { value: "country", label: "Country" },
            ]}
          />
        </Field>
        {COLOR_NOTE[scenario] && <p className="ui-muted small">{COLOR_NOTE[scenario]}</p>}
      </Section>

      <Section title="Orbits">
        <OrbitControl scenario={scenario} value={orbitMode} onChange={onOrbitMode} />
        <p className="ui-muted small">
          One revolution around the current time: on the globe in the inertial (TEME) frame, on the map as the ground track (the path
          beneath the object). Each scenario keeps its own choice.
          &ldquo;Filtered&rdquo; draws orbits only when the filter leaves 300 objects or fewer.
        </p>
      </Section>

      <Section title="Scene">
        <Field label="View">
          <Segmented<ViewMode>
            value={viewMode}
            onChange={onViewMode}
            options={[
              { value: "3d", label: "Globe (3D)" },
              { value: "2d", label: "Map (2D)" },
            ]}
          />
        </Field>
        {viewMode === "2d" && (
          <p className="ui-muted small">
            Objects are drawn at the point beneath them, whatever their altitude; geostationary objects line up on the equator.
          </p>
        )}
        <Field label="Map">
          <Segmented<BaseMap>
            value={baseMaps.includes(display.baseMap) ? display.baseMap : "natural"}
            onChange={(baseMap) => onDisplay({ baseMap })}
            options={baseMaps.map((b) => ({ value: b, label: BASEMAP_LABEL[b] }))}
          />
        </Field>
        <Slider
          label="Map brightness"
          value={display.mapBrightness}
          min={0.2}
          max={1.2}
          step={0.05}
          format={(v) => `${Math.round(v * 100)}%`}
          onChange={(mapBrightness) => onDisplay({ mapBrightness })}
        />
        <Toggle label="Day / night lighting" checked={display.lighting} onChange={(lighting) => onDisplay({ lighting })} />
        <Field label="Star background">
          <Segmented<SkyMode>
            value={display.sky}
            onChange={(sky) => onDisplay({ sky })}
            options={[
              { value: "realistic", label: "Milky Way" },
              { value: "default", label: "Standard" },
              { value: "off", label: "Off" },
            ]}
          />
        </Field>
        <div className="ui-row">
          <Button onClick={onHome}>Global view</Button>
          {view && <Button onClick={view.onClick}>{view.label}</Button>}
        </div>
      </Section>
    </>
  );
}
