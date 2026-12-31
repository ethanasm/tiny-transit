// Small formatters shared by the trip rows and the vehicle card. Pure, no DOM.

const clockFmt = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles" });

/** "9:41", in San Francisco time, without AM or PM. */
export function clockTime(t: number): string {
  return clockFmt
    .formatToParts(new Date(t * 1000))
    .filter((p) => p.type === "hour" || p.type === "minute" || p.type === "literal")
    .map((p) => p.value)
    .join("")
    .trim();
}

/** "14 s ago" under a minute (to the nearest 5 s, so it doesn't flicker), then "3 min ago". */
export function ageText(seconds: number): string {
  const s = Math.max(0, seconds);
  if (s < 60) return `${Math.min(55, Math.max(5, Math.round(s / 5) * 5))} s ago`;
  return `${Math.floor(s / 60)} min ago`;
}

// The four BART initials and Muni's single-letter rail routes are distinct in the
// corridor. Keep the full line id for routing and speech. Unknown routes stay legible.
export const BART_BADGES = new Map([["Yellow", "Y"], ["Blue", "B"], ["Red", "R"], ["Green", "G"]]);
const squares = new Set(BART_BADGES.values());

export function badgeLabel(o: { agency: string; line: string }): string {
  return o.agency === "bart" ? BART_BADGES.get(o.line) ?? "BART" : o.line;
}

/**
 * Each service has its own outline: on the map until its vehicles show (`outline` in sf-marks.ts), in the
 * icons (public/sprites/*_icon.svg) and on every badge. Metro is a circle, BART a square, Caltrain a pill, the
 * F a diamond, cable cars a dome, and buses a rectangle with round corners.
 */
export function badgeShape(text: string): "square" | "circle" | "diamond" | "dome" | "pill" | "wide" {
  if (squares.has(text) || text === "BART") return "square";
  if (text === "F") return "diamond";
  if (/^(PH|PM|CA)$/.test(text)) return "dome";
  if (text.startsWith("CT") || text === "Caltrain") return "pill";
  return /^[JKLMNT]$/.test(text) ? "circle" : "wide";
}

/** Whether a time is the agency's own prediction. BART's are worked out from its schedule and train positions, so those are estimates. */
export const isLive = (t: { predicted?: boolean; mode: string }): boolean => !!t.predicted && t.mode !== "bart";
