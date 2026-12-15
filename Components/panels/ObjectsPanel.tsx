import React from "react";
import { Catalog, CountryCount, OBJECT_TYPES, REGIMES, SpaceObject } from "@/lib/catalog";
import { REGIME_COLORS, TYPE_COLORS } from "@/lib/colors";
import { Filters, EMPTY_FILTERS, isFiltering } from "@/lib/filters";
import { fmtInt } from "@/lib/format";
import { Button, Chip, Segmented, Toggle } from "../ui/controls";
import { VirtualList } from "../ui/VirtualList";
import { ObjectPicker } from "./ObjectPicker";

/** "Add the N listed" only for a filtered list up to this size. */
const MAX_ADD_LISTED = 500;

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
  mine,
  onMine,
  mineLabels,
  onMineLabels,
  mineMissing,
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
  /** The user's own objects ("My objects"), in the order they were added. */
  mine: number[];
  onMine: (indices: number[]) => void;
  mineLabels: boolean;
  onMineLabels: (v: boolean) => void;
  /** Objects in the list that are not in this catalogue (e.g. decayed). */
  mineMissing: number;
}) {
  const [sort, setSort] = React.useState<SortKey>("norad");
  const [countryQuery, setCountryQuery] = React.useState("");
  const [countriesOpen, setCountriesOpen] = React.useState(false);
  const [mineOpen, setMineOpen] = React.useState(filters.mineOnly);
  const objects = catalog.objects;
  const mineSet = React.useMemo(() => new Set(mine), [mine]);
  const toggleMine = (i: number) => onMine(mineSet.has(i) ? mine.filter((x) => x !== i) : [...mine, i]);
  const listedNew = React.useMemo(() => indices.filter((i) => !mineSet.has(i)), [indices, mineSet]);
  const offerAddListed = isFiltering(filters) && !filters.mineOnly;
  const canAddListed = offerAddListed && indices.length <= MAX_ADD_LISTED && listedNew.length > 0;
  // Objects of the list that the other filters hide while "only my objects" is on.
  const mineHidden = filters.mineOnly ? mine.length - indices.length : 0;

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

      <div className={`ui-dropdown mine${mineOpen ? " is-open" : ""}`}>
        <button type="button" className="ui-dropdown__head" onClick={() => setMineOpen(!mineOpen)}>
          <span className="ui-chevron" aria-hidden />
          <span className="mine__star" aria-hidden>
            ★
          </span>
          My objects
          <span className="ui-dropdown__value">{mine.length ? `${mine.length}${filters.mineOnly ? " · only these shown" : ""}` : "None"}</span>
        </button>
        {mineOpen && (
          <div className="ui-dropdown__body">
            <Toggle
              label="Show only my objects"
              hint={mineHidden > 0 ? `${mineHidden} hidden by the other filters` : "the other filters still apply"}
              checked={filters.mineOnly}
              disabled={!mine.length && !filters.mineOnly}
              onChange={(v) => onFilters({ ...filters, mineOnly: v })}
            />
            <Toggle label="Label them" hint="their names on the globe and the map" checked={mineLabels} onChange={onMineLabels} />
            <div className="conj-pick">
              <ObjectPicker objects={objects} onPick={(i) => onMine([...mine, i])} exclude={(i) => mineSet.has(i)} placeholder="Add: name, NORAD or COSPAR id" />
              <Button onClick={() => selected !== null && onMine([...mine, selected])} disabled={selected === null || mineSet.has(selected)} title="Add the selected object">
                Add selected
              </Button>
            </div>
            {(offerAddListed || mine.length > 0) && (
              <div className="conj-actions">
                {offerAddListed && (
                  <Button
                    onClick={() => onMine([...mine, ...listedNew])}
                    disabled={!canAddListed}
                    title={indices.length > MAX_ADD_LISTED ? `Narrow the list to ${MAX_ADD_LISTED} objects or fewer first` : "Add every object in the list below"}
                  >
                    Add the {fmtInt(listedNew.length)} listed
                  </Button>
                )}
                {mine.length > 0 && (
                  <Button
                    onClick={() => {
                      onMine([]);
                      if (filters.mineOnly) onFilters({ ...filters, mineOnly: false });
                    }}
                  >
                    Clear
                  </Button>
                )}
              </div>
            )}
            {mine.length > 0 && (
              <div className="conj-list mine__list">
                {mine.map((i) => {
                  const o = objects[i];
                  return (
                    <div key={i} className={`conj-obj conj-obj--click${selected === i ? " is-selected" : ""}`} onClick={() => onSelect(i)}>
                      <span className="ui-dot" style={{ background: swatch(o) }} />
                      <span className="conj-obj__name">
                        {o.name} <span className="ui-muted small">{o.norad}</span>
                      </span>
                      <span className="ui-muted small conj-obj__num">{o.regime}</span>
                      <button
                        type="button"
                        className="ui-close"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleMine(i);
                        }}
                        aria-label={`Remove ${o.name}`}
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            {mineMissing > 0 && <p className="ui-muted small">{mineMissing} more not in this catalogue (decayed or not downloaded); kept in the list.</p>}
            <p className="ui-muted small">
              Kept in this browser. The ☆ at the end of each row below adds or removes an object. For their orbits, choose <i>Filtered</i> under Orbits
              while only your objects are shown.
            </p>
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
          const isMine = mineSet.has(i);
          return (
            <div className={`obj-line${i === selected ? " is-selected" : ""}`}>
              <button type="button" className="obj-row" onClick={() => onSelect(i === selected ? null : i)}>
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
              <button
                type="button"
                className={`obj-row__star${isMine ? " is-on" : ""}`}
                onClick={() => toggleMine(i)}
                aria-pressed={isMine}
                title={isMine ? "Remove from my objects" : "Add to my objects"}
              >
                {isMine ? "★" : "☆"}
              </button>
            </div>
          );
        }}
      />
    </div>
  );
}
