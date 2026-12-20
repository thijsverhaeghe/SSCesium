import React from "react";
import type { OrbitMode } from "@/lib/engine";
import type { ScenarioId } from "@/lib/scenarios/types";
import { Segmented } from "../ui/controls";

// Orbit tracks: one setting per scenario. Every scenario offers None, Selected
// and (where it makes sense) Filtered, plus its own set of objects.

const SCENARIO_OPTION: Partial<Record<ScenarioId, { label: string; title: string }>> = {
  sensor: { label: "Observed", title: "Most recently observed objects (how many: Sensor tab)" },
  country: { label: "Over the country", title: "Objects over the country right now" },
  reentry: { label: "Re-entry objects", title: "All objects in the re-entry list that are still in orbit" },
  conjunction: { label: "Primary and secondaries", title: "The objects of the conjunction" },
  geo: { label: "Objects of interest", title: "The GEO objects you picked" },
  fragmentation: { label: "Parent", title: "The parent object(s) of the fragmentation (all orbits at once: Fragmentations tab)" },
};

export function orbitOptions(scenario: ScenarioId): { value: OrbitMode; label: string; title?: string }[] {
  const out: { value: OrbitMode; label: string; title?: string }[] = [
    { value: "none", label: "None" },
    { value: "selected", label: "Selected", title: "The selected object" },
  ];
  const own = SCENARIO_OPTION[scenario];
  if (own) out.push({ value: "scenario", ...own });
  if (scenario !== "reentry" && scenario !== "conjunction") out.push({ value: "filtered", label: "Filtered", title: "All filtered objects (up to 300)" });
  return out;
}

export function OrbitControl({ scenario, value, onChange }: { scenario: ScenarioId; value: OrbitMode; onChange: (v: OrbitMode) => void }) {
  const options = orbitOptions(scenario);
  return <Segmented<OrbitMode> size="sm" value={options.some((o) => o.value === value) ? value : "selected"} onChange={onChange} options={options} />;
}
