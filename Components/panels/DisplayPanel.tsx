import React from "react";
import type { BaseMap, DisplaySettings, OrbitMode, SkyMode } from "@/lib/engine";
import type { ColorMode } from "@/lib/colors";
import { Button, Field, Section, Segmented, Slider, Toggle } from "../ui/controls";

const BASEMAP_LABEL: Record<BaseMap, string> = { tiles: "Street map", natural: "Natural Earth", ion: "Satellite" };

export function DisplayPanel({
  display,
  baseMaps,
  onDisplay,
  onHome,
  onSensorView,
}: {
  display: DisplaySettings;
  baseMaps: BaseMap[];
  onDisplay: (d: Partial<DisplaySettings>) => void;
  onHome: () => void;
  onSensorView: () => void;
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
        <p className="ui-muted small">While the sensor simulation is active, dots are coloured by observation status instead.</p>
      </Section>

      <Section title="Orbits">
        <Segmented<OrbitMode>
          value={display.orbitMode}
          onChange={(orbitMode) => onDisplay({ orbitMode })}
          options={[
            { value: "none", label: "None" },
            { value: "selected", label: "Selected" },
            { value: "filtered", label: "Filtered", title: "All filtered objects (up to 300)" },
            { value: "observed", label: "Observed", title: "Most recently observed objects (up to 300)" },
          ]}
        />
        <p className="ui-muted small">
          One revolution around the current time, drawn in the inertial (TEME) frame. &ldquo;Filtered&rdquo; draws orbits
          only when the filter leaves 300 objects or fewer.
        </p>
      </Section>

      <Section title="Scene">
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
          <Button onClick={onSensorView}>View sensor</Button>
        </div>
      </Section>
    </>
  );
}
