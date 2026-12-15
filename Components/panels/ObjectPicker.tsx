import React from "react";
import type { SpaceObject } from "@/lib/catalog";

/** Search box for one catalogue object (name, NORAD id or COSPAR id). */
export function ObjectPicker({
  objects,
  onPick,
  placeholder = "Search name, NORAD or COSPAR id",
  exclude,
  limitTo,
}: {
  objects: SpaceObject[];
  onPick: (index: number) => void;
  placeholder?: string;
  exclude?: (i: number) => boolean;
  /** Only these objects (indices), e.g. the GEO belt. */
  limitTo?: Uint8Array;
}) {
  const [q, setQ] = React.useState("");
  const [open, setOpen] = React.useState(false);
  const [cursor, setCursor] = React.useState(0);
  const results = React.useMemo(() => {
    const t = q.trim().toUpperCase();
    if (!t) return [];
    const num = /^\d+$/.test(t);
    const out: SpaceObject[] = [];
    for (const o of objects) {
      if (limitTo && !limitTo[o.index]) continue;
      if (exclude?.(o.index)) continue;
      const hit = num ? String(o.norad).startsWith(t) : o.name.toUpperCase().includes(t) || o.cospar.toUpperCase().startsWith(t);
      if (hit) out.push(o);
      if (out.length >= 40) break;
    }
    // Exact NORAD ids and names that start with the query first.
    return out
      .sort((a, b) => {
        const sa = num ? (String(a.norad) === t ? 0 : 1) : a.name.toUpperCase().startsWith(t) ? 0 : 1;
        const sb = num ? (String(b.norad) === t ? 0 : 1) : b.name.toUpperCase().startsWith(t) ? 0 : 1;
        return sa - sb || a.norad - b.norad;
      })
      .slice(0, 8);
  }, [q, objects, exclude, limitTo]);

  const pick = (o: SpaceObject) => {
    onPick(o.index);
    setQ("");
    setOpen(false);
  };

  return (
    <div className="object-picker">
      <input
        className="ui-input"
        value={q}
        placeholder={placeholder}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setCursor(0);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => window.setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setCursor((c) => Math.min(results.length - 1, c + 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setCursor((c) => Math.max(0, c - 1));
          } else if (e.key === "Enter" && results[cursor]) {
            e.preventDefault();
            pick(results[cursor]);
          } else if (e.key === "Escape") setOpen(false);
        }}
      />
      {open && results.length > 0 && (
        <ul className="object-picker__list" role="listbox">
          {results.map((o, k) => (
            <li key={o.index}>
              <button
                type="button"
                role="option"
                aria-selected={k === cursor}
                className={k === cursor ? "is-active" : ""}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(o)}
              >
                <span>{o.name}</span>
                <span className="ui-muted small">
                  {o.norad} · {o.regime}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
