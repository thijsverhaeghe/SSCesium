import React from "react";

export type MapToolIcon = "telescope" | "flag" | "target";

const ICONS: Record<MapToolIcon, React.ReactNode> = {
  telescope: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m10.07 12.49-6.18 1.32a.93.93 0 0 1-1.11-.7l-.54-2.15a1.07 1.07 0 0 1 .69-1.27l13.5-4.44" />
      <path d="m13.56 11.75 4.33-.93" />
      <path d="M16.49 5.94a2 2 0 0 1 1.45-2.43l1.09-.27a1 1 0 0 1 1.21.73l1.52 6.06a1 1 0 0 1-.73 1.21l-1.09.27a2 2 0 0 1-2.42-1.45z" />
      <path d="m6.16 8.63 1.11 4.46" />
      <path d="m16 21-3.1-6.21" />
      <path d="m8 21 3.1-6.21" />
      <circle cx="12" cy="13" r="2" />
    </svg>
  ),
  flag: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 21V4.5M5 5c3-2 6 2 9 0s4.5-1 5 0v9c-.5-1-2-2-5 0s-6-2-9 0" />
    </svg>
  ),
  target: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="3.5" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
    </svg>
  ),
};

/** Camera shortcuts in the top-right corner: globe or map, global view and a scenario view. */
export function MapTools({
  onHome,
  second,
  viewMode,
  onViewMode,
}: {
  onHome: () => void;
  second: { icon: MapToolIcon; title: string; onClick: () => void; disabled?: boolean } | null;
  viewMode: "3d" | "2d";
  onViewMode: (v: "3d" | "2d") => void;
}) {
  const toMap = viewMode === "3d";
  const viewTitle = toMap ? "Switch to the flat map (2D)" : "Switch to the globe (3D)";
  return (
    <div className="map-tools" role="toolbar" aria-label="Camera">
      <button
        type="button"
        className="map-tools__btn map-tools__btn--text glass"
        onClick={() => onViewMode(toMap ? "2d" : "3d")}
        title={viewTitle}
        aria-label={viewTitle}
      >
        {toMap ? "2D" : "3D"}
      </button>
      <button type="button" className="map-tools__btn glass" onClick={onHome} title="Global view" aria-label="Global view">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 10.5 12 3l9 7.5" />
          <path d="M5.5 9v11a1 1 0 0 0 1 1H10v-6h4v6h3.5a1 1 0 0 0 1-1V9" />
        </svg>
      </button>
      {second && (
        <button
          type="button"
          className="map-tools__btn glass"
          onClick={second.onClick}
          disabled={second.disabled}
          title={second.title}
          aria-label={second.title}
        >
          {ICONS[second.icon]}
        </button>
      )}
    </div>
  );
}
