// Santa tab (seasonal, just for fun): when the tab shows, and the colours of its
// legend. Kept apart from lib/santa.ts so that the rest of the app does not load the
// route model: that is loaded only when the tab is opened.

const brusselsParts = (() => {
  let f: Intl.DateTimeFormat | null = null;
  return (ms: number) => {
    f ??= new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Brussels", year: "numeric", month: "numeric", day: "numeric" });
    const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return { y: Number(p.year), m: Number(p.month), d: Number(p.day) };
  };
})();

/** The tab shows from 24 December to 15 January (Brussels dates), every year. */
export function santaSeason(ms: number): boolean {
  const { m, d } = brusselsParts(ms);
  return (m === 12 && d >= 24) || (m === 1 && d <= 15);
}

/** The Christmas Eve the tab shows: this year's in December, last year's in January. */
export function seasonYear(ms: number): number {
  const { y, m } = brusselsParts(ms);
  return m === 12 ? y : y - 1;
}

export const SANTA_PAST_HEX = "#ffd54a";
export const SANTA_AHEAD_HEX = "#9fb3c8";
export const SANTA_GIFT_HEX = "#e53935";
