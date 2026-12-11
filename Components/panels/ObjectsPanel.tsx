import React from "react";
import { Catalog, CountryCount, OBJECT_TYPES, REGIMES, SpaceObject } from "@/lib/catalog";
import { REGIME_COLORS, TYPE_COLORS } from "@/lib/colors";
import { Filters, EMPTY_FILTERS, isFiltering } from "@/lib/filters";
import { fmtInt } from "@/lib/format";
import { Button, Chip, Segmented, Toggle } from "../ui/controls";
import { VirtualList } from "../ui/VirtualList";

type SortKey = "norad" | "name" | "perigee" | "launch" | "seen";

const TYPE_LABEL: Record<string, string> = {
  PAYLOAD: "Payload",
  "ROCKET BODY": "Rocket body",
  DEBRIS: "Debris",
  UNKNOWN: "Unknown",
};

function toggle<T>(list: T[], v: T): T[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

export function ObjectsPanel({
  catalog,
  countries,
  filters,
  onFilters,
  indices,
  selected,
  onSelect,
  observed,
  lastSeen,
  sensorActive,
  swatch,
  tick,
}: {
  catalog: Catalog;
  countries: CountryCount[];
  filters: Filters;
  onFilters: (f: Filters) => void;
  indices: number[];
  selected: number | null;
  onSelect: (i: number | null) => void;
  observed?: Uint8Array;
  lastSeen?: Float64Array;
  sensorActive: boolean;
  swatch: (o: SpaceObject) => string;
  tick: number;
}) {
  const [sort, setSort] = React.useState<SortKey>("norad");
  const [countryQuery, setCountryQuery] = React.useState("");
  const [countriesOpen, setCountriesOpen] = React.useState(false);
  const objects = catalog.objects;

  const sorted = React.useMemo(() => {
    const ids = indices.slice();
    switch (sort) {
      case "name":
        ids.sort((a, b) => objects[a].name.localeCompare(objects[b].name));
        break;
      case "perigee":
        ids.sort((a, b) => objects[a].perigeeKm - objects[b].perigeeKm);
        break;
      case "launch":
        ids.sort((a, b) => (objects[b].launch || "").localeCompare(objects[a].launch || ""));
        break;
      case "seen":
        if (lastSeen) ids.sort((a, b) => lastSeen[b] - lastSeen[a]);
        break;
    }
    return ids;
    // `tick` re-sorts "last seen" as observations come in
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [indices, sort, objects, sort === "seen" ? tick : 0]);

  const activeRow = selected === null ? -1 : sorted.indexOf(selected);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    e.preventDefault();
    const next = Math.min(sorted.length - 1, Math.max(0, activeRow + (e.key === "ArrowDown" ? 1 : -1)));
    if (sorted[next] !== undefined) onSelect(sorted[next]);
  };

  const shownCountries = React.useMemo(() => {
    const q = countryQuery.trim().toLowerCase();
    return q ? countries.filter((c) => c.code.toLowerCase().includes(q) || c.name.toLowerCase().includes(q)) : countries;
  }, [countries, countryQuery]);

  return (
    <div className="panel-objects" onKeyDown={onKeyDown}>
      <div className="ui-search">
        <input
          type="search"
          placeholder="Search name, NORAD id or COSPAR id"
          value={filters.search}
          onChange={(e) => onFilters({ ...filters, search: e.target.value })}
        />
      </div>

      <div className="ui-chips">
        {OBJECT_TYPES.map((t) => (
          <Chip
            key={t}
            color={TYPE_COLORS[t]}
            active={filters.types.includes(t)}
            onClick={() => onFilters({ ...filters, types: toggle(filters.types, t) })}
          >
            {TYPE_LABEL[t]}
          </Chip>
        ))}
      </div>
      <div className="ui-chips">
        {REGIMES.map((r) => (
          <Chip
            key={r}
            color={REGIME_COLORS[r]}
            active={filters.regimes.includes(r)}
            onClick={() => onFilters({ ...filters, regimes: toggle(filters.regimes, r) })}
          >
            {r}
          </Chip>
        ))}
      </div>

      <div className={`ui-dropdown${countriesOpen ? " is-open" : ""}`}>
        <button type="button" className="ui-dropdown__head" onClick={() => setCountriesOpen(!countriesOpen)}>
          <span className="ui-chevron" aria-hidden />
          Country / owner
          <span className="ui-dropdown__value">
            {filters.countries.length ? `${filters.countries.length} selected` : "All"}
          </span>
        </button>
        {countriesOpen && (
          <div className="ui-dropdown__body">
            {!catalog.hasMetadata && (
              <p className="ui-muted small">
                This catalogue has no owner metadata. Update it from Space-Track (Data tab) to filter by country.
              </p>
            )}
            <div className="ui-row">
              <input
                className="ui-input"
                placeholder="Find country"
                value={countryQuery}
                onChange={(e) => setCountryQuery(e.target.value)}
              />
              <Button variant="ghost" onClick={() => onFilters({ ...filters, countries: [] })}>
                Clear
              </Button>
            </div>
            <div className="ui-checklist">
              {shownCountries.map((c) => (
                <label key={c.code || "?"} className="ui-check">
                  <input
                    type="checkbox"
                    checked={filters.countries.includes(c.code)}
                    onChange={() => onFilters({ ...filters, countries: toggle(filters.countries, c.code) })}
                  />
                  <span className="ui-check__code">{c.code || "—"}</span>
                  <span className="ui-check__name">{c.name}</span>
                  <span className="ui-check__count">{fmtInt(c.count)}</span>
                </label>
              ))}
            </div>
          </div>
        )}
      </div>

      <Toggle
        label="Only objects seen by the sensor"
        checked={filters.observedOnly}
        disabled={!sensorActive}
        onChange={(v) => onFilters({ ...filters, observedOnly: v })}
      />

      <div className="panel-objects__bar">
        <span>
          <strong>{fmtInt(indices.length)}</strong> of {fmtInt(objects.length)}
        </span>
        {isFiltering(filters) && (
          <button type="button" className="ui-link" onClick={() => onFilters(EMPTY_FILTERS)}>
            reset filters
          </button>
        )}
        <Segmented<SortKey>
          size="sm"
          value={sort}
          onChange={setSort}
          options={[
            { value: "norad", label: "ID", title: "Sort by NORAD id" },
            { value: "name", label: "A–Z", title: "Sort by name" },
            { value: "perigee", label: "Alt", title: "Sort by perigee altitude" },
            { value: "launch", label: "New", title: "Newest launches first" },
            ...(sensorActive ? [{ value: "seen" as SortKey, label: "Seen", title: "Most recently observed first" }] : []),
          ]}
        />
      </div>

      <VirtualList
        items={sorted}
        rowHeight={34}
        activeIndex={activeRow}
        renderRow={(i) => {
          const o = objects[i];
          return (
            <button
              type="button"
              className={`obj-row${i === selected ? " is-selected" : ""}`}
              onClick={() => onSelect(i === selected ? null : i)}
            >
              <span className="ui-dot" style={{ background: swatch(o) }} />
              <span className="obj-row__name" title={o.name}>
                {o.name}
              </span>
              <span className="obj-row__meta">
                {o.country || "—"} · {o.regime}
              </span>
              <span className="obj-row__id">
                {observed?.[i] ? <span className="obj-row__seen" title="Observed by the sensor">●</span> : null}
                {o.norad}
              </span>
            </button>
          );
        }}
      />
    </div>
  );
}
