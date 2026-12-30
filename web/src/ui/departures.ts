// Live departures at the place in view, soonest first.
import type { Direction, LatLon, MapManifest, Place, Snapshot, StaticData, TripOption } from "@tms/shared";
import { metresBetween, project } from "@tms/shared";
import { type Rect, drawnArea, drawnDepth } from "../map/extent";
import { badgeLabel } from "./format";

/** At most this many times per line and destination. */
export const TIMES = 3;
/** Departures further off than this are left out. */
const HORIZON_SECONDS = 60 * 60;

export interface DepartureTime {
  tripId: string;
  vehicleId: string | null;
  at: number;
  /** Same meaning as a trip option's status. */
  status: TripOption["status"];
}

/** What a row in either map's list of departures shows. */
export interface RowView {
  /** Stays the same across refreshes, to keep the keyboard focus on the row. */
  key: string;
  agency: string;
  badge: string;
  color: string;
  textColor: string;
  title: string;
  sub: string;
  /** "3 min", "Now", "~4 min". */
  first: string;
  /** "then 11, 19 min", "estimated", "scheduled", or "". */
  next: string;
  live: boolean;
  tone: "live" | "estimated" | "scheduled";
}

/** One side of the direction switch. */
export interface DirectionOption {
  name: string;
  /** Which way it heads on the map, degrees clockwise from up. */
  angle: number;
}

export interface DepartureRow extends RowView {
  /** Identifies an agency, line, sign, direction and boarding stop across refreshes. */
  key: string;
  line: string;
  headsign: string;
  /** Which way it runs along Market Street, or null when the feed does not say. */
  direction: Direction | null;
  /** The signed destination, or the route name if no destination is reported. */
  title: string;
  /** Route name and boarding location, e.g. "San Bruno · Market & Beale". */
  sub: string;
  /** The first departure's vehicle is live on this run. */
  live: boolean;
  times: DepartureTime[];
  /** The soonest of its runs with a vehicle on it, to show on the map; null when none has one. */
  vehicleId: string | null;
}

/** Headsigns too long for a row. */
const SHORT_HEADSIGN = new Map([["San Francisco International Airport", "SFO Airport"]]);
const tidy = (s: string) => s.replace(/\s+/g, " ").trim();
/** A sign as a row shows it: "Balboa Park", not "Balboa Park Station". */
export function shortSign(headsign: string): string {
  const s = tidy(headsign).replace(/ Station$/, "");
  return SHORT_HEADSIGN.get(s) ?? s;
}

const minutes = (at: number, now: number) => Math.max(0, Math.floor((at - now) / 60));
const fold = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/**
 * Signs that name a place by another name, folded: the N's inbound runs are signed for the
 * Caltrain station and the ballpark and end at 4th & King, its terminus.
 */
const SIGN_PLACES: Record<string, string> = { "caltrain ballpark": "4th-king" };

/** One row per boarding choice, with up to three times in the next hour. */
export function departures(snapshot: Snapshot, staticData: StaticData, placeId: string, now: number): DepartureRow[] {
  const place = staticData.places.find((p) => p.id === placeId);
  if (!place) return [];
  const stops = new Map(place.stops.map((s) => [s.id, s]));
  // A platform farther along the line distinguishes a through trip from a terminal tail.
  const major = new Set(staticData.places.filter((p) => p.station && p.stops.some((s) => s.level !== "street")).map((p) => p.id));
  // The places each line calls at, with their names as words, for reading a run's sign.
  const calls = new Map<string, { id: string; words: string[] }[]>();
  for (const p of staticData.places) {
    const named = { id: p.id, words: fold(p.name).split(" ") };
    for (const key of new Set(p.stops.flatMap((s) => s.lines.map((l) => `${s.agency}:${l}`)))) calls.set(key, [...(calls.get(key) ?? []), named]);
  }
  const lines = new Map(staticData.lines.map((l) => [`${l.agency}:${l.line}`, l]));
  const hereWords = new Set(fold(place.name).split(" "));

  type Boarding = Omit<DepartureRow, "first" | "next" | "live" | "tone" | "vehicleId">;
  const rows = new Map<string, Boarding>();
  for (const t of snapshot.trips) {
    const callsHere: number[] = [];
    for (const [i, s] of t.stops.entries()) {
      if (s.placeId === placeId && s.depart >= now && s.depart - now <= HORIZON_SECONDS) callsHere.push(i);
    }
    if (!callsHere.length) continue;
    // Its sign names a place on its line that is not ahead of it, and no big station is ahead: it
    // ends here, or what is left is a tail past the place on its sign (a late K signed "Embarcadero
    // Station" runs on to the platform at Folsom). The sign means the place with the most words of
    // its name on it, whole words only: "Church + Duboce" is Duboce & Church, not Church.
    const sign = new Set(fold(t.headsign).split(" "));
    const called = calls.get(`${t.agency}:${t.line}`) ?? [];
    const signed =
      called.filter((c) => c.words.every((w) => sign.has(w))).sort((x, y) => y.words.length - x.words.length || x.id.localeCompare(y.id))[0] ??
      called.find((c) => c.id === SIGN_PLACES[fold(t.headsign)]);
    // A through bus can serve two corners in one place. Retain its first
    // valid departure at each stop, even when it loops back to the same one.
    const seen = new Set<string>();
    for (const i of callsHere) {
      const stop = t.stops[i]!;
      if (seen.has(stop.stopId)) continue;
      const ahead = t.stops.slice(i + 1);
      const bigAhead = ahead.some((s) => s.placeId !== placeId && major.has(s.placeId));
      if (signed && !ahead.some((s) => s.placeId === signed.id) && !bigAhead) continue;
      // Or its sign is part of this place's name and it calls nowhere else: the N signed "Folsom" ends
      // at Embarcadero & Folsom.
      if (!ahead.some((s) => s.placeId !== placeId) && [...sign].every((w) => hereWords.has(w))) continue;
      seen.add(stop.stopId);
      const key = `${t.agency}:${t.line}:${t.headsign}:${t.direction ?? "other"}:${stop.stopId}`;
      let row = rows.get(key);
      if (!row) {
        const info = lines.get(`${t.agency}:${t.line}`);
        const badge = badgeLabel(t);
        const name = tidy(info?.name ?? "") || (t.agency === "bart" ? `${t.line} Line` : "");
        // Strip the exact badge token only. "Y" must leave "Yellow Line" intact.
        const route = name === badge ? "" : name.startsWith(badge + " ") ? name.slice(badge.length + 1) : name;
        const destination = shortSign(t.headsign);
        const s = stops.get(stop.stopId);
        const where = s?.level === "bart" ? "BART platform" : s?.level === "metro" ? "Metro platform" :
          tidy(s?.name ?? "").replace(/ St(?= & |$)/g, "") || place.name;
        row = {
          key,
          agency: t.agency,
          line: t.line,
          headsign: t.headsign,
          direction: t.direction,
          badge,
          color: info?.color ?? "#5b6272",
          textColor: info?.textColor ?? "#ffffff",
          title: destination || route || t.line,
          sub: destination && route ? `${route} · ${where}` : where,
          times: [],
        };
        rows.set(key, row);
      }
      row.times.push({
        tripId: t.tripId,
        vehicleId: t.vehicleId,
        at: stop.depart,
        status: !(t.vehicleId !== null && t.vehicleOnTrip) ? "assigned" : t.agency === "bart" ? "estimated" : "live",
      });
    }
  }

  const board: DepartureRow[] = [];
  for (const row of rows.values()) {
    row.times.sort((a, b) => a.at - b.at);
    const times = row.times.slice(0, TIMES);
    const f = times[0]!;
    const bart = row.agency === "bart";
    const m = minutes(f.at, now);
    const tone: DepartureRow["tone"] = f.status === "live" ? "live" : bart ? "estimated" : "scheduled";
    const rest = times.slice(1).map((t) => String(minutes(t.at, now)));
    board.push({
      ...row,
      times,
      first: m === 0 ? "Now" : `${bart ? "~" : ""}${m} min`,
      next: [rest.length ? `then ${rest.join(", ")} min` : "", tone === "live" ? "" : tone].filter(Boolean).join(", "),
      live: tone === "live",
      tone,
      vehicleId: times.find((t) => t.status !== "assigned")?.vehicleId ?? null,
    });
  }
  // Stable sort keeps the feed order for ties across services.
  return board.sort((a, b) => a.times[0]!.at - b.times[0]!.at);
}

/**
 * What the two directions are called at a place, inbound first, in All SF's words; none when no row
 * says which way it runs.
 */
export function departureDirections(placeId: string, rows: readonly DepartureRow[]): { direction: Direction; name: string }[] {
  if (!rows.some((r) => r.direction)) return [];
  const [inbound, outbound] =
    rows.every((r) => r.agency === "bart") ? ["East Bay", "Daly City"] :
    placeId === "church" ? ["Downtown", "Outbound"] :
    placeId === "castro" ? ["Downtown", "West Portal"] :
    rows.every((r) => r.line === "T") ? ["Chinatown", "Sunnydale"] : ["Inbound", "Outbound"];
  return [{ direction: "inbound", name: inbound! }, { direction: "outbound", name: outbound! }];
}

/**
 * Which way inbound heads on the drawn map at a place, degrees clockwise from up: the run of the
 * nearest directed track or street of a line in the rows. 0, up the map, when none is drawn.
 */
export function inboundAngle(place: LatLon, rows: readonly DepartureRow[], staticData: StaticData, m: MapManifest): number {
  const lines = new Set(rows.map((r) => `${r.agency}:${r.line}`));
  const at = project(m, place);
  let best = Infinity;
  let angle = 0;
  for (const s of staticData.shapes) {
    if (!s.direction || !lines.has(`${s.agency}:${s.line}`)) continue;
    const pts = s.points.map(([lat, lon]) => project(m, { lat, lon }));
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!, b = pts[i]!;
      const dx = b.x - a.x, dy = b.y - a.y;
      const d2 = dx * dx + dy * dy;
      if (!d2) continue;
      const t = Math.max(0, Math.min(1, ((at.x - a.x) * dx + (at.y - a.y) * dy) / d2));
      const gap = Math.hypot(a.x + dx * t - at.x, a.y + dy * t - at.y);
      if (gap >= best) continue;
      best = gap;
      angle = (Math.atan2(dx, -dy) * 180) / Math.PI + (s.direction === "outbound" ? 180 : 0);
    }
  }
  return (angle + 360) % 360;
}

/** The row as one sentence, for screen readers. */
export function departureLabel(r: DepartureRow, now: number): string {
  const m = minutes(r.times[0]!.at, now);
  const when = m === 0 ? "leaving now" : `in ${m} ${m === 1 ? "minute" : "minutes"}`;
  const state = r.tone === "live" ? ", live" : r.tone === "estimated" ? ", estimated" : ", scheduled";
  const then = r.next.startsWith("then") ? `, ${r.next.replace(/ min.*/, "")} minutes` : "";
  // The visible badge is hidden from assistive technology. Include the Muni
  // line here. BART's full line name is already part of the row.
  const title = r.agency === "bart" ? r.title : `Muni ${r.line}` + (r.title === r.line ? "" : `, ${r.title}`);
  return `${title}, ${r.sub}: ${when}${state}${then}.`;
}

/**
 * The places the art shows: those whose own point is on the drawn map (`drawn` is the art's extent,
 * null when it fills the image). The sheet follows only these as the map moves, so a stop just past
 * the map's edge does not take the board from the station the rider is looking at: the Ferry
 * Building's stop is 16 m beyond today's art, and nearer the bay end's middle than Embarcadero.
 */
export function placesOnArt(places: Place[], m: MapManifest, drawn: Rect[] | null): Place[] {
  const area = drawnArea(drawn, m.width, m.height);
  return places.filter((p) => drawnDepth(area, project(m, p)) >= 0);
}

/**
 * The place nearest `at`, the middle of the open map. It stays `current` until another place is
 * `slackM` metres nearer, so the sheet does not flick between two neighbouring stops as the map drifts.
 */
export function placeInView(places: Place[], at: LatLon, current: Place | null, slackM = 40): Place | null {
  let best: Place | null = null;
  let bestD = Infinity;
  for (const p of places) {
    const d = metresBetween(at, p);
    if (d < bestD) {
      best = p;
      bestD = d;
    }
  }
  if (current && best && current.id !== best.id && metresBetween(at, current) - bestD < slackM) return current;
  return best;
}
