import type { ObjectType, Regime, SpaceObject } from "./catalog";

export interface Filters {
  search: string;
  types: ObjectType[]; // empty = all
  regimes: Regime[]; // empty = all
  countries: string[]; // empty = all
  observedOnly: boolean;
  /** Only the user's own list of objects ("My objects", kept outside the filters). */
  mineOnly: boolean;
}

export const EMPTY_FILTERS: Filters = { search: "", types: [], regimes: [], countries: [], observedOnly: false, mineOnly: false };

export function isFiltering(f: Filters) {
  return !!(f.search.trim() || f.types.length || f.regimes.length || f.countries.length || f.observedOnly || f.mineOnly);
}

/** `mine`: NORAD ids of the user's own objects, used when `f.mineOnly` is set. */
export function applyFilters(objects: SpaceObject[], f: Filters, observed?: Uint8Array, mine?: Set<number>) {
  const mask = new Uint8Array(objects.length);
  const indices: number[] = [];
  const q = f.search.trim().toUpperCase();
  const qNum = /^\d+$/.test(q) ? q : null;
  const types = f.types.length ? new Set(f.types) : null;
  const regimes = f.regimes.length ? new Set(f.regimes) : null;
  const countries = f.countries.length ? new Set(f.countries) : null;
  for (const o of objects) {
    if (types && !types.has(o.type)) continue;
    if (regimes && !regimes.has(o.regime)) continue;
    if (countries && !countries.has(o.country)) continue;
    if (f.observedOnly && !(observed && observed[o.index])) continue;
    if (f.mineOnly && !(mine && mine.has(o.norad))) continue;
    if (q) {
      const hit = qNum
        ? String(o.norad).startsWith(qNum)
        : o.name.toUpperCase().includes(q) || o.cospar.toUpperCase().startsWith(q);
      if (!hit) continue;
    }
    mask[o.index] = 1;
    indices.push(o.index);
  }
  return { mask, indices };
}
