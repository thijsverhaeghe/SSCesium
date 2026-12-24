// Santa tab: the pictures drawn on the globe (our own drawings, as SVG data URLs).
// The sleigh faces right (the team ahead, on the right) or is mirrored to face left;
// the lead reindeer's nose glows on and off.

export const SLEIGH_W = 400;
export const SLEIGH_H = 150;

const OUTLINE = "#2a1a12";

function reindeer(x: number, y: number, tone: string, nose: "glow" | "dim" | "plain", stride: number): string {
  const legs =
    stride > 0
      ? "M10,4 L24,12 M7,5 L19,15 M-11,4 L-24,9 M-8,5 L-22,14"
      : "M10,4 L20,15 M7,5 L14,17 M-11,4 L-20,13 M-8,5 L-14,16";
  const noseFill = nose === "plain" ? "#3b2416" : "#ff2a2a";
  const glow =
    nose === "glow"
      ? `<circle cx="34" cy="-14" r="17" fill="url(#noseGlow)"/>`
      : nose === "dim"
        ? `<circle cx="34" cy="-14" r="7" fill="url(#noseGlow)" opacity="0.5"/>`
        : "";
  return `<g transform="translate(${x},${y})">
    <path d="${legs}" stroke="${OUTLINE}" stroke-width="5.2" stroke-linecap="round" fill="none"/>
    <path d="${legs}" stroke="${tone}" stroke-width="3" stroke-linecap="round" fill="none"/>
    <path d="M-18,-2 C-24,-6 -25,-9 -21,-10 C-19,-7 -17,-5 -15,-4 Z" fill="#f3ead8" stroke="${OUTLINE}" stroke-width="1"/>
    <path d="M22,-21 C21,-29 17,-33 11,-36 M19,-28 L13,-28 M21,-31 L19,-38 M25,-21 C27,-29 31,-32 36,-34 M28,-28 L33,-27 M30,-31 L31,-37"
      stroke="#6b4a2b" stroke-width="2.4" stroke-linecap="round" fill="none"/>
    <path d="M-18,0 C-18,-8 -8,-10 2,-9 C10,-9 14,-10 17,-14 L22,-20 C25,-22 30,-20 33,-17 C35,-15 34,-12 31,-11 C27,-10 24,-9 21,-5 C18,1 14,7 2,7 C-10,8 -18,6 -18,0 Z"
      fill="${tone}" stroke="${OUTLINE}" stroke-width="1.6" stroke-linejoin="round"/>
    <path d="M-12,3 C-6,6 6,6 12,3" stroke="#e9d2b0" stroke-width="2.4" stroke-linecap="round" fill="none" opacity="0.8"/>
    <path d="M21,-22 L19,-27 L24,-23 Z" fill="${tone}" stroke="${OUTLINE}" stroke-width="1"/>
    <circle cx="26.5" cy="-17.5" r="1.2" fill="${OUTLINE}"/>
    ${glow}
    <circle cx="33.6" cy="-14.2" r="${nose === "plain" ? 1.8 : nose === "glow" ? 3.4 : 2.8}" fill="${noseFill}" stroke="${OUTLINE}" stroke-width="0.8"/>
    <path d="M14,-8 L19,-4" stroke="#d4a62a" stroke-width="2.4" stroke-linecap="round"/>
  </g>`;
}

function sleighSvg(nose: "glow" | "dim"): string {
  // Reindeer in pairs (the farther one darker), the leader alone in front.
  const team: [number, number, string, "glow" | "dim" | "plain", number][] = [];
  const pairs = [
    [176, 86],
    [216, 74],
    [256, 62],
    [296, 50],
  ];
  pairs.forEach(([x, y], k) => {
    team.push([x + 6, y - 6, "#7a4e30", "plain", k % 2 ? 1 : -1]);
    team.push([x, y, "#9a6640", "plain", k % 2 ? -1 : 1]);
  });
  team.push([342, 36, "#a06a42", nose, 1]);
  // The traces: from the sleigh's front through every reindeer's chest.
  const trace = "M126,92 C150,90 160,88 192,80 L232,68 L272,56 L312,44 L356,30";
  const reins = "M112,63 C150,60 190,56 232,52 C270,48 310,34 356,26";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SLEIGH_W}" height="${SLEIGH_H}" viewBox="0 0 ${SLEIGH_W} ${SLEIGH_H}">
  <defs>
    <radialGradient id="noseGlow"><stop offset="0" stop-color="#ff5a4a" stop-opacity="0.95"/><stop offset="0.45" stop-color="#ff3b30" stop-opacity="0.45"/><stop offset="1" stop-color="#ff3b30" stop-opacity="0"/></radialGradient>
    <linearGradient id="body" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e53935"/><stop offset="1" stop-color="#a31515"/></linearGradient>
    <linearGradient id="gold" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#f6d365"/><stop offset="1" stop-color="#d4a62a"/></linearGradient>
  </defs>
  <path d="${trace}" stroke="${OUTLINE}" stroke-width="3.4" fill="none" stroke-linecap="round"/>
  <path d="${trace}" stroke="#d4a62a" stroke-width="1.8" fill="none" stroke-linecap="round"/>
  ${team.map(([x, y, tone, n, s]) => reindeer(x, y, tone, n, s)).join("\n")}
  <path d="${reins}" stroke="#5a3a22" stroke-width="1.4" fill="none"/>
  <!-- sack of presents -->
  <path d="M22,82 C10,60 22,40 40,38 C54,37 64,50 62,66 C61,76 56,82 50,84 Z" fill="#8b5e34" stroke="${OUTLINE}" stroke-width="1.6"/>
  <rect x="24" y="30" width="16" height="14" rx="1.5" fill="#2e7d32" stroke="${OUTLINE}" stroke-width="1.2"/>
  <path d="M32,30 V44 M24,37 H40" stroke="#f6d365" stroke-width="2"/>
  <rect x="40" y="25" width="13" height="16" rx="1.5" fill="#1e88e5" stroke="${OUTLINE}" stroke-width="1.2"/>
  <path d="M46.5,25 V41 M40,33 H53" stroke="#ffffff" stroke-width="2"/>
  <!-- Santa -->
  <path d="M64,84 C62,62 68,48 82,46 C96,45 104,58 104,84 Z" fill="url(#body)" stroke="${OUTLINE}" stroke-width="1.6"/>
  <path d="M93,56 C100,58 106,60 112,62" stroke="${OUTLINE}" stroke-width="8" stroke-linecap="round" fill="none"/>
  <path d="M93,56 C100,58 106,60 112,62" stroke="#d32f2f" stroke-width="6" stroke-linecap="round" fill="none"/>
  <circle cx="113" cy="62.5" r="3.6" fill="#1b5e20" stroke="${OUTLINE}" stroke-width="1"/>
  <circle cx="85" cy="36" r="9.5" fill="#f6c9a0" stroke="${OUTLINE}" stroke-width="1.4"/>
  <path d="M75,37 C74,50 82,58 88,58 C95,58 99,49 96,38 C92,42 80,42 75,37 Z" fill="#ffffff" stroke="${OUTLINE}" stroke-width="1.2"/>
  <path d="M80,40.5 C83,39 86,39.5 88,41 C90,39.5 93,39.2 95,40.5" stroke="#e8e8e8" stroke-width="2.2" fill="none" stroke-linecap="round"/>
  <circle cx="89.5" cy="34" r="1.2" fill="${OUTLINE}"/>
  <circle cx="93.5" cy="37.5" r="2" fill="#f19a8a"/>
  <path d="M75,30 C75,18 86,12 95,16 C101,19 104,25 106,31" fill="#d32f2f" stroke="${OUTLINE}" stroke-width="1.4"/>
  <circle cx="106.5" cy="31.5" r="4" fill="#ffffff" stroke="${OUTLINE}" stroke-width="1.2"/>
  <rect x="73" y="27" width="24" height="7" rx="3.5" fill="#ffffff" stroke="${OUTLINE}" stroke-width="1.2"/>
  <!-- sleigh -->
  <path d="M10,72 L112,74 C124,74 132,68 132,60 C132,54 126,52 122,56 C120,60 124,63 127,61"
    fill="none" stroke="${OUTLINE}" stroke-width="5" stroke-linecap="round"/>
  <path d="M10,72 L112,74 C124,74 132,68 132,60 C132,54 126,52 122,56 C120,60 124,63 127,61"
    fill="none" stroke="url(#gold)" stroke-width="3" stroke-linecap="round"/>
  <path d="M8,70 L114,74 C128,76 130,90 120,100 C112,108 100,110 86,110 L34,110 C18,110 6,100 8,86 Z" fill="url(#body)" stroke="${OUTLINE}" stroke-width="1.8" stroke-linejoin="round"/>
  <path d="M12,80 L118,84" stroke="url(#gold)" stroke-width="3"/>
  <path d="M40,92 C48,86 58,86 64,92 C70,86 80,86 88,92" stroke="#f6d365" stroke-width="2" fill="none" opacity="0.9"/>
  <path d="M36,110 L34,124 M92,110 L94,124" stroke="${OUTLINE}" stroke-width="5" stroke-linecap="round"/>
  <path d="M36,110 L34,124 M92,110 L94,124" stroke="url(#gold)" stroke-width="3" stroke-linecap="round"/>
  <path d="M6,124 L120,124 C134,124 142,116 140,106 C139,100 132,99 130,104"
    fill="none" stroke="${OUTLINE}" stroke-width="6" stroke-linecap="round"/>
  <path d="M6,124 L120,124 C134,124 142,116 140,106 C139,100 132,99 130,104"
    fill="none" stroke="url(#gold)" stroke-width="3.6" stroke-linecap="round"/>
</svg>`;
}

function mirrored(svg: string): string {
  return svg.replace(/(<svg[^>]*>)/, `$1<g transform="translate(${SLEIGH_W},0) scale(-1,1)">`).replace(/<\/svg>\s*$/, "</g></svg>");
}

const url = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

/** The sleigh: facing right or left, the nose glowing or dimmed. */
export function sleighImages() {
  const glow = sleighSvg("glow");
  const dim = sleighSvg("dim");
  return {
    right: [url(glow), url(dim)],
    left: [url(mirrored(glow)), url(mirrored(dim))],
  };
}

/** A small wrapped present, for the places visited. */
export const GIFT_URL = url(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
  <rect x="5" y="12" width="22" height="16" rx="2" fill="#e53935" stroke="#3a1010" stroke-width="1.6"/>
  <rect x="3" y="8" width="26" height="6" rx="1.5" fill="#ef5350" stroke="#3a1010" stroke-width="1.6"/>
  <path d="M16,8 V28" stroke="#f6d365" stroke-width="3.2"/>
  <path d="M16,8 C11,2 6,4 8,7 C9,9 13,8 16,8 C19,8 23,9 24,7 C26,4 21,2 16,8 Z" fill="#f6d365" stroke="#7a5a10" stroke-width="1"/>
</svg>`);

/** The North Pole: a striped pole with a star. */
export const POLE_URL = url(`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="64" viewBox="0 0 40 64">
  <defs><pattern id="s" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(35)"><rect width="10" height="10" fill="#ffffff"/><rect width="5" height="10" fill="#e53935"/></pattern></defs>
  <rect x="16" y="14" width="8" height="46" rx="3" fill="url(#s)" stroke="#3a1010" stroke-width="1.4"/>
  <path d="M20,1 L23.5,9 L32,9.6 L25.5,15 L27.6,23.4 L20,18.8 L12.4,23.4 L14.5,15 L8,9.6 L16.5,9 Z" fill="#f6d365" stroke="#7a5a10" stroke-width="1.2"/>
</svg>`);
