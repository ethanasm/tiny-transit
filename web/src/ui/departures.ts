// Live departures from one place, grouped by direction: what the sheet shows before you have a
// trip. Pure, no DOM; sheet.ts draws it.
import type { Direction, LatLon, LineInfo, MapManifest, Place, Snapshot, StaticData, TripOption } from "@tms/shared";
import { metresBetween, project } from "@tms/shared";
import { type Rect, drawnArea, drawnDepth } from "../map/extent";
import { badgeLabel } from "./format";

/** At most this many times per line and destination. */
const TIMES = 3;
/** Departures further off than this are left out. */
const HORIZON_SECONDS = 60 * 60;

export interface DepartureTime {
  tripId: string;
  vehicleId: string | null;
  at: number;
  /** Same meaning as a trip option's status. */
  status: TripOption["status"];
}

export interface DepartureRow {
  /** Stable across refreshes: agency, line and headsign. */
  key: string;
  agency: string;
  line: string;
  headsign: string;
  badge: string;
  color: string;
  textColor: string;
  /** "M Ocean View", or the headsign for BART. */
  title: string;
  /** "To Balboa Park · outbound platform", "Lower level, BART platform", "To Castro · Market & 5th". */
  sub: string;
  /** "3 min", "now", "~4 min". */
  first: string;
  /** "then 11, 19", "estimated", "scheduled", or "". */
  next: string;
  /** The first departure's vehicle is live on this run. */
  live: boolean;
  tone: "live" | "estimated" | "scheduled";
  times: DepartureTime[];
  /** The soonest of its runs with a vehicle on it, to show on the map; null when none has one. */
  vehicleId: string | null;
}

export interface DepartureGroup {
  direction: Direction | "other";
  /** "Toward Castro", "Toward Embarcadero"; "Inbound" or "Outbound" when no one place says it. */
  title: string;
  rows: DepartureRow[];
}

/** Headsigns too long for a row. */
const SHORT_HEADSIGN: Record<string, string> = { "San Francisco International Airport": "SFO Airport" };
const tidy = (s: string) => s.replace(/\s+/g, " ").trim();

const minutes = (at: number, now: number) => Math.max(0, Math.floor((at - now) / 60));
const fold = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/**
 * Signs that name a place by another name, folded: the N's inbound runs are signed for the
 * Caltrain station and the ballpark and end at 4th & King, its terminus.
 */
const SIGN_PLACES: Record<string, string> = { "caltrain ballpark": "4th-king" };

/**
 * What leaves `placeId` in the next hour, grouped by direction (inbound toward Embarcadero first
 * when it has anything, then outbound), each line and destination one row with its next three
 * times. A run that finishes here is not a departure.
 */
export function departures(snapshot: Snapshot, staticData: StaticData, placeId: string, now: number): DepartureGroup[] {
  const place = staticData.places.find((p) => p.id === placeId);
  if (!place) return [];
  const stopName = new Map(place.stops.map((s) => [s.id, s]));
  const placeName = new Map(staticData.places.map((p) => [p.id, p.name]));
  // The big stations, with a BART or Metro platform underground: the names a heading can lean on.
  const major = new Set(staticData.places.filter((p) => p.station && p.stops.some((s) => s.level !== "street")).map((p) => p.id));
  const stations = new Set(staticData.places.filter((p) => p.station).map((p) => p.id));
  // The places each line calls at, with their names as words, for reading a run's sign.
  const calls = new Map<string, { id: string; words: string[] }[]>();
  for (const p of staticData.places) {
    const named = { id: p.id, words: fold(p.name).split(" ") };
    for (const key of new Set(p.stops.flatMap((s) => s.lines.map((l) => `${s.agency}:${l}`)))) calls.set(key, [...(calls.get(key) ?? []), named]);
  }
  const lines = new Map<string, LineInfo>(staticData.lines.map((l) => [`${l.agency}:${l.line}`, l]));
  const hereWords = new Set(fold(place.name).split(" "));

  type Acc = { row: Omit<DepartureRow, "first" | "next" | "live" | "tone" | "vehicleId">; dir: Direction | "other"; ends: Ends };
  const rows = new Map<string, Acc>();
  for (const t of snapshot.trips) {
    const i = t.stops.findIndex((s) => s.placeId === placeId && s.depart >= now && s.depart - now <= HORIZON_SECONDS);
    if (i < 0) continue;
    const stop = t.stops[i]!;
    const last = t.stops[t.stops.length - 1]!;
    // Its sign names a place on its line that is not ahead of it, and no big station is ahead: it
    // ends here, or what is left is a tail past the place on its sign (a late K signed "Embarcadero
    // Station" runs on to the platform at Folsom). The sign means the place with the most words of
    // its name on it, whole words only: "Church + Duboce" is Duboce & Church, not Church.
    const sign = new Set(fold(t.headsign).split(" "));
    const called = calls.get(`${t.agency}:${t.line}`) ?? [];
    const signed =
      called.filter((c) => c.words.every((w) => sign.has(w))).sort((x, y) => y.words.length - x.words.length || x.id.localeCompare(y.id))[0] ??
      called.find((c) => c.id === SIGN_PLACES[fold(t.headsign)]);
    const ahead = t.stops.slice(i + 1);
    const bigAhead = ahead.filter((s) => s.placeId !== placeId && major.has(s.placeId));
    if (signed && !ahead.some((s) => s.placeId === signed.id) && bigAhead.length === 0) continue;
    // Or its sign is part of this place's name and it calls nowhere else: the N signed "Folsom" ends
    // at Embarcadero & Folsom.
    if (!ahead.some((s) => s.placeId !== placeId) && [...sign].every((w) => hereWords.has(w))) continue;
    const dir: Direction | "other" = t.direction ?? "other";
    const key = `${t.agency}:${t.line}:${t.headsign}:${dir}`;
    let acc = rows.get(key);
    if (!acc) {
      const info = lines.get(`${t.agency}:${t.line}`);
      const s = stopName.get(stop.stopId);
      const bart = t.agency === "bart";
      const where =
        s?.level === "bart" ? "BART platform" : s?.level === "metro" ? "Metro platform" : s ? tidy(s.name) : "";
      // The group already says which way: "To Embarcadero", not "To Embarcadero Station".
      const headsign = SHORT_HEADSIGN[t.headsign] ?? tidy(t.headsign).replace(/ Station$/, "");
      acc = {
        dir,
        ends: { last: [], major: [], signed: [] },
        row: {
          key,
          agency: t.agency,
          line: t.line,
          headsign: t.headsign,
          badge: badgeLabel(t),
          color: info?.color ?? "#5b6272",
          textColor: info?.textColor ?? "#ffffff",
          title: bart ? headsign || `${t.line} Line` : (info?.name ?? t.line),
          sub: bart ? `${info?.name ?? `${t.line} Line`} · ${where}` : [headsign ? `To ${headsign}` : "", where].filter(Boolean).join(" · "),
          times: [],
        },
      };
      rows.set(key, acc);
    }
    acc.ends.last.push(last.placeId);
    if (signed?.id === last.placeId) acc.ends.signed.push(last.placeId);
    if (bigAhead.length) acc.ends.major.push(bigAhead[bigAhead.length - 1]!.placeId);
    acc.row.times.push({
      tripId: t.tripId,
      vehicleId: t.vehicleId,
      at: stop.depart,
      status: !(t.vehicleId !== null && t.vehicleOnTrip) ? "assigned" : t.agency === "bart" ? "estimated" : "live",
    });
  }

  const groups = new Map<Direction | "other", { rows: DepartureRow[]; ends: Ends }>();
  for (const { row, dir, ends } of rows.values()) {
    row.times.sort((a, b) => a.at - b.at);
    const times = row.times.slice(0, TIMES);
    const f = times[0]!;
    const bart = row.agency === "bart";
    const m = minutes(f.at, now);
    const tone: DepartureRow["tone"] = f.status === "live" ? "live" : bart ? "estimated" : "scheduled";
    const rest = times.slice(1).map((t) => String(minutes(t.at, now)));
    const g = groups.get(dir) ?? { rows: [], ends: { last: [], major: [], signed: [] } };
    g.rows.push({
      ...row,
      times,
      first: m === 0 ? "now" : `${bart ? "~" : ""}${m} min`,
      next: rest.length ? `then ${rest.join(", ")}` : bart ? "estimated" : tone === "scheduled" ? "scheduled" : "",
      live: tone === "live",
      tone,
      vehicleId: times.find((t) => t.status !== "assigned")?.vehicleId ?? null,
    });
    g.ends.last.push(...ends.last);
    g.ends.major.push(...ends.major);
    g.ends.signed.push(...ends.signed);
    groups.set(dir, g);
  }

  const order: (Direction | "other")[] = ["inbound", "outbound", "other"];
  return order
    .filter((d) => groups.has(d))
    .map((d) => {
      const g = groups.get(d)!;
      g.rows.sort((a, b) => a.times[0]!.at - b.times[0]!.at);
      return { direction: d, title: groupTitle(d, g.ends, placeId, placeName, major, stations), rows: g.rows };
    });
}

/** Where a group's runs go, one entry per run. */
interface Ends {
  /** The last place each run calls at; here itself for a run with nothing beyond. */
  last: string[];
  /** The last big station each run reaches beyond here, for the runs that reach one. */
  major: string[];
  /** The last place of each run whose sign names that place: it is where the run says it is going. */
  signed: string[];
}

/** The commonest entry and how often it comes, ties to the first by id; null for none. */
function commonest(ids: string[]): [id: string, count: number] | null {
  const count = new Map<string, number>();
  for (const id of ids) count.set(id, (count.get(id) ?? 0) + 1);
  return [...count].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0] ?? null;
}

/**
 * "Toward Castro": the place most of the group's runs reach last, other than here, when that is a
 * big station a rider knows by name. When it is a small stop past the big ones (the N's platforms
 * on The Embarcadero, the F's stops on the waterfront), the heading names the last big station
 * most of the runs reach instead, so the N at Duboce Park still reads "Toward Embarcadero". With no big station
 * ahead, a small stop is named if it is a station and most of the group's runs go there: for an
 * outbound group, where they end ("Toward Duboce Park" at Duboce & Church); for an inbound group,
 * only where their own signs say they end (the late J signed "Church + Duboce" reads "Toward Duboce
 * & Church"). Inbound means toward downtown, and a run that only happens to leave the corridor at
 * a small stop past downtown's last big station is not going there: the heading is "Inbound" at
 * Embarcadero, and for the F at the Ferry Building, whose runs go on to street stops up the
 * waterfront. The N's runs are signed for Caltrain and the ballpark, which is 4th & King
 * (SIGN_PLACES), so on The Embarcadero and King St its inbound heading is "Toward 4th & King".
 */
function groupTitle(
  d: Direction | "other",
  ends: Ends,
  here: string,
  names: Map<string, string>,
  major: Set<string>,
  stations: Set<string>,
): string {
  const toward = (id: string) => `Toward ${names.get(id) ?? id}`;
  const top = commonest(ends.last.filter((e) => e !== here));
  if (top && major.has(top[0])) return toward(top[0]);
  const station = commonest(ends.major);
  if (station && station[1] * 2 > ends.last.length) return toward(station[0]);
  const small = d === "inbound" ? commonest(ends.signed.filter((e) => e !== here)) : top;
  if (small && stations.has(small[0]) && small[1] * 2 > ends.last.length) return toward(small[0]);
  return d === "inbound" ? "Inbound" : d === "outbound" ? "Outbound" : "Other departures";
}

/** The row as one sentence, for screen readers. */
export function departureLabel(r: DepartureRow, now: number): string {
  const m = minutes(r.times[0]!.at, now);
  const when = m === 0 ? "leaving now" : `in ${m} ${m === 1 ? "minute" : "minutes"}`;
  const state = r.tone === "live" ? ", live" : r.tone === "estimated" ? ", estimated" : ", scheduled";
  const then = r.next.startsWith("then") ? `, ${r.next} minutes` : "";
  return `${r.title}, ${r.sub}: ${when}${state}${then}.`;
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
