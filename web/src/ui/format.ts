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

/** What a line's badge says: "BART" for every BART line, else the line id. */
export function badgeLabel(o: { agency: string; line: string }): string {
  return o.agency === "bart" ? "BART" : o.line;
}
