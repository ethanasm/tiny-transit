// What the agencies themselves say about service: their notices, the Muni trips they have cancelled and the
// stops they will skip. Only what a feed states outright. A vehicle or a time that is missing says nothing.
import type { RtFeed, RtTrip } from "../../shared/src/gtfsrt";
import type { MostChanges } from "./muni-cancelled";
import { stopNameOf, wayAt } from "./sf-predictions";

export type NoticeAgency = "muni" | "bart";

/** What a notice is about. Every part that is there narrows it, so none at all means the whole agency. */
export interface NoticeScope {
  line?: string;
  /** All of the agency's lines of one kind, as GTFS numbers them: 0 is light rail, 3 a bus. */
  routeType?: number;
  direction?: 0 | 1;
  stopId?: string;
  /** The stop's name on the city map, for Muni's stops. */
  stop?: string;
  tripId?: string;
}

export interface Notice {
  id: string;
  header: string;
  description?: string;
  url?: string;
  /** In capitals, as GTFS-Realtime names it, such as DETOUR. Left out when the agency doesn't say. */
  effect?: string;
  about: NoticeScope[];
  /** Unix seconds from and until when it holds, null for an open end. None at all: for as long as it is listed. */
  periods: [number | null, number | null][];
  /** It names more places, or more dates far ahead, than we keep. */
  shortened?: true;
}

/** One run of a Muni trip. A trip id comes back every day, so the day is part of which run it is. */
interface Run {
  tripId: string;
  line: string;
  direction: 0 | 1 | null;
  /** YYYYMMDD, the day its service began, or "" when the feed doesn't say. */
  serviceDay: string;
}
export type Cancelled = Run;
export interface Skipping extends Run {
  /** The one that makes the trip, as the live map has it, if Muni says. */
  vehicle?: string;
  /** In the order of the trip. One can come twice, on a loop. */
  stops: { stopId: string; stop?: string; sequence?: number }[];
}

export interface Notices {
  /** When the agency made the list, or null before the first. */
  time: number | null;
  items: Notice[];
  /** There were more than we keep, so the list isn't complete. */
  cut?: boolean;
}

/**
 * All of this is kept in one row with the rest of the poller's state, about 700 KB, and a row over 2 MB can't be
 * saved, which would stop the live map too. So each agency's notices get this many bytes of JSON, and the changes
 * to Muni's trips as many.
 */
const MOST_BYTES = 250_000;
const MOST_TEXT = 1_500;
const MOST_ABOUT = 100;
const MOST_PERIODS = 50;
const MOST_LINK = 500;

const utf8 = new TextEncoder();
/** Whether there is room for one more. What doesn't fit is left out whole. */
function room(): (entry: object) => boolean {
  let left = MOST_BYTES;
  return (entry) => {
    const bytes = utf8.encode(JSON.stringify(entry)).length + 1;
    if (bytes > left) return false;
    left -= bytes;
    return true;
  };
}

const EFFECTS = ["", "NO_SERVICE", "REDUCED_SERVICE", "SIGNIFICANT_DELAYS", "DETOUR", "ADDITIONAL_SERVICE", "MODIFIED_SERVICE", "OTHER_EFFECT", "", "STOP_MOVED", "NO_EFFECT", "ACCESSIBILITY_ISSUE"];

const way = (direction: number | null) => (direction === 0 || direction === 1 ? direction : null);
const cut = (text: string) => (text.length > MOST_TEXT ? `${text.slice(0, MOST_TEXT - 1)}…` : text);
/** 511 puts an operator's code before an id in some feeds. */
const local = (id: string) => id.replace(/^SF:/, "");
const OTHERS = /^(?!SF:)[A-Z0-9]{2}:/;
/** 511's codes for operators are two characters. */
const OTHER_AGENCY = /^(?!SF$)[A-Z0-9]{2}$/;
const link = (url: string) => (url.length <= MOST_LINK && /^https?:\/\//i.test(url) && URL.canParse(url) ? url : undefined);

export function noticesOf(feed: RtFeed, agency: NoticeAgency, now: number): Omit<Notices, "time"> {
  const items: Notice[] = [], fits = room();
  let cutShort = false;
  for (const { id, alert } of feed.entities) {
    if (!alert || !(alert.header || alert.description)) continue;
    const ours = agency === "bart" ? alert.informed : alert.informed.filter((e) => !OTHER_AGENCY.test(e.agencyId) && ![e.routeId, e.stopId, e.trip?.routeId ?? "", e.trip?.tripId ?? ""].some((x) => OTHERS.test(x)));
    // All of it is about other agencies.
    if (alert.informed.length && !ours.length) continue;
    // The next ones first, as only so many are kept. One whose dates are all past is over.
    const periods = alert.periods.filter((p) => p.end === null || p.end > now).sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
    if (alert.periods.length && !periods.length) continue;
    const about = ours.slice(0, MOST_ABOUT).map((e): NoticeScope => {
      const line = local(e.routeId || e.trip?.routeId || ""), stopId = local(e.stopId), tripId = local(e.trip?.tripId ?? "");
      const direction = way(e.directionId ?? e.trip?.directionId ?? null) ?? (agency === "muni" && stopId ? wayAt(line, stopId) : null), stop = agency === "muni" ? stopNameOf(stopId) : undefined;
      return { ...(line && { line }), ...(e.routeType !== null && { routeType: e.routeType }), ...(direction !== null && { direction }), ...(stopId && { stopId }), ...(stop && { stop }), ...(tripId && { tripId }) };
    });
    const effect = EFFECTS[alert.effect ?? 0], url = link(alert.url);
    const notice: Notice = {
      id: `${agency}:${id}`,
      header: cut(alert.header || alert.description),
      ...(alert.header && alert.description && { description: cut(alert.description) }),
      ...(url && { url }),
      ...(effect && { effect }),
      // One about the whole agency already covers the rest.
      about: about.some((a) => !Object.keys(a).length) ? [] : about,
      periods: periods.slice(0, MOST_PERIODS).map((p) => [p.start, p.end]),
      ...((ours.length > MOST_ABOUT || periods.length > MOST_PERIODS) && { shortened: true }),
    };
    if (fits(notice)) items.push(notice);
    else cutShort = true;
  }
  return cutShort ? { items, cut: true } : { items };
}

/** Those that hold now. */
export const inForce = (notices: Notice[], now: number) => notices.filter(({ periods }) =>
  !periods.length || periods.some(([from, until]) => (from ?? 0) <= now && now < (until ?? Infinity)));

const run = (trip: RtTrip): Run => ({ tripId: trip.tripId, line: trip.routeId, direction: way(trip.directionId), serviceDay: trip.startDate });

/** What Muni's trip updates say is cancelled or skipped. */
export interface Changes {
  /** When Muni made the update, or null before the first. */
  time: number | null;
  cancelled: Cancelled[];
  skipping: Skipping[];
  /** There were more than we keep. */
  cut?: boolean;
  /** How many there were at most. A version from before this didn't count. */
  most?: MostChanges;
}

/** Trips with no vehicle count too: a cancelled one never has any. */
export function muniChanges(feed: RtFeed): Omit<Changes, "time" | "most"> {
  const cancelled: Cancelled[] = [], skipping: Skipping[] = [], fits = room();
  let cutShort = false;
  const keep = <T extends object>(list: T[], entry: T) => void (fits(entry) ? list.push(entry) : (cutShort = true));
  for (const { tripUpdate } of feed.entities) {
    if (!tripUpdate?.trip.tripId) continue;
    if (tripUpdate.trip.scheduleRelationship === 3) {
      keep(cancelled, run(tripUpdate.trip));
      continue;
    }
    const stops = tripUpdate.stopTimeUpdates.filter((u) => u.scheduleRelationship === 1).map((u) => {
      const stop = stopNameOf(u.stopId);
      return { stopId: u.stopId, ...(stop && { stop }), ...(u.stopSequence !== null && { sequence: u.stopSequence }) };
    });
    if (stops.length) keep(skipping, { ...run(tripUpdate.trip), ...(tripUpdate.vehicleId && { vehicle: `muni:${tripUpdate.vehicleId}` }), stops });
  }
  return cutShort ? { cancelled, skipping, cut: true } : { cancelled, skipping };
}
