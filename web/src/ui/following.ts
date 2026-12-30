// The following view as plain strings: once you pick a ride, where to be and by when, a countdown,
// and where the vehicle is along your stops. Pure, no DOM; follow-panel.ts draws it.
import { metresBetween, tripOptions, type LineInfo, type Snapshot, type StaticData, type TripOption, type TripPrediction, type Vehicle } from "@tms/shared";
import type { Freshness } from "../vehicles/freshness";
import { beyondCorridor, formatDistance, minutesUntil } from "./describe";
import { ageText, badgeLabel, clockTime } from "./format";
import { stopsBefore } from "./results";
import { shortName } from "./strip";

/** One corridor stop of your ride, from where you board to where you get off. */
export interface RouteStop {
  stopId: string;
  placeId: string;
  /** Departure there (arrival at the last one), as last predicted. */
  at: number;
}

/** What you chose to ride, kept even after the run has left your stop and drops out of the options. */
export interface Followed {
  option: TripOption;
  route: RouteStop[];
}

// A filter change can hide the ride or push it past the eight suggestions.
// Refresh this run independently until it leaves the boarding stop.
export function refreshFollowed(f: Followed, snapshot: Snapshot, data: StaticData, now: number) {
  const trip = snapshot.trips.find(t => t.tripId === f.option.tripId) ?? null;
  const from = f.route[0], to = f.route.at(-1);
  if (trip && from?.placeId && to?.placeId) {
    f.option = tripOptions({ ...snapshot, trips: [trip] }, data, from.placeId, to.placeId, now)[0] ?? f.option;
  }
  return trip;
}

export interface FollowStop {
  id: string;
  name: string;
  short: string;
  /** Clock time, shown for where you board and where you get off. */
  time: string | null;
  role: "board" | "mid" | "alight";
  passed: boolean;
}

export type Phase = "board" | "ride" | "arrived";

export interface FollowModel {
  phase: Phase;
  badge: string;
  color: string;
  textColor: string;
  /** "M Ocean View · to Balboa Park · 2-car train" */
  kicker: string;
  /** "Be on the outbound Metro platform by 9:43" */
  headline: string;
  /** The big number and what it counts: "3" "min", "Now" "", "6" "min to go". */
  count: string;
  unit: string;
  status: { text: string; tone: Freshness | "scheduled" };
  stops: FollowStop[];
  /**
   * The vehicle along the stops: `pos` counts stops from where you board (0) to where you get off;
   * below 0 it is still on its way to you, with `label` saying how far. Null when nothing is known.
   */
  at: { pos: number; label: string } | null;
  /** The whole view as one sentence, for screen readers. */
  label: string;
}

/**
 * Your ride's stops, from the one you board at to the one you get off at. A trip's stops are its
 * future corridor stops only, so take them when you pick it, while your stop is still ahead.
 */
export function routeFor(o: TripOption, trip: TripPrediction | null, staticData: StaticData): RouteStop[] {
  const stops = trip?.stops ?? [];
  const a = stops.findIndex((s) => s.stopId === o.boardStopId);
  const b = stops.findIndex((s) => s.stopId === o.alightStopId);
  if (a >= 0 && b > a) return stops.slice(a, b + 1).map((s, i, all) => ({ stopId: s.stopId, placeId: s.placeId, at: i === all.length - 1 ? s.arrive : s.depart }));
  // No trip to read (BART estimates can lack one): just the two ends.
  return [
    { stopId: o.boardStopId, placeId: placeOfStop(o.boardStopId, staticData) ?? "", at: o.boardAt },
    { stopId: o.alightStopId, placeId: placeOfStop(o.alightStopId, staticData) ?? "", at: o.arriveAt },
  ];
}

let stopPlace: Map<string, string> | null = null;
let stopPlaceFor: StaticData | null = null;
function placeOfStop(stopId: string, staticData: StaticData | null): string | null {
  if (staticData && staticData !== stopPlaceFor) {
    stopPlaceFor = staticData;
    stopPlace = new Map(staticData.places.flatMap((p) => p.stops.map((s) => [s.id, p.id] as const)));
  }
  return stopPlace?.get(stopId) ?? null;
}

/** The route with the latest predicted times from the trip, where it still lists the stop. */
export function updateRoute(route: RouteStop[], trip: TripPrediction | null): RouteStop[] {
  if (!trip) return route;
  return route.map((r, i) => {
    const s = trip.stops.find((x) => x.stopId === r.stopId);
    return s ? { ...r, at: i === route.length - 1 ? s.arrive : s.depart } : r;
  });
}

export interface FollowContext {
  staticData: StaticData;
  line: LineInfo | undefined;
  /** The run as the feed has it now, or null once it has left the feed. */
  trip: TripPrediction | null;
  vehicle: Vehicle | undefined;
  fresh: Freshness | null;
  now: number;
}

const tidy = (s: string) => s.replace(/\s+/g, " ").trim();
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

export function followModel(f: Followed, c: FollowContext): FollowModel {
  const o = f.option;
  const now = c.now;
  const route = updateRoute(f.route, c.trip);
  const placeName = (id: string) => c.staticData.places.find((p) => p.id === id)?.name ?? "";
  const boardAt = route[0]!.at;
  const arriveAt = route[route.length - 1]!.at;
  const dest = placeName(route[route.length - 1]!.placeId);
  const tripStops = new Set(c.trip?.stops.map((s) => s.stopId) ?? []);
  const leftBoard = c.trip ? !tripStops.has(o.boardStopId) : false;
  const phase: Phase = now >= arriveAt + 30 || (c.trip && !tripStops.has(o.alightStopId) && leftBoard) ? "arrived" : leftBoard || now >= boardAt + 30 ? "ride" : "board";

  // Where to stand.
  const stop = c.staticData.places.flatMap((p) => p.stops).find((s) => s.id === o.boardStopId);
  const dir = c.trip?.direction ?? c.vehicle?.direction ?? null;
  const by = clockTime(boardAt);
  const headline =
    phase === "arrived"
      ? `You're at ${dest}`
      : phase === "ride"
        ? `Get off at ${dest} at ${clockTime(arriveAt)}`
        : stop?.level === "bart"
          ? `Be on the BART platform by ${by}`
          : stop?.level === "metro"
            ? `Be on the ${dir ? `${dir} ` : ""}Metro platform by ${by}`
            : `Be at ${tidy(stop?.name ?? o.boardStopName)} by ${by}`;

  const toBoard = minutesUntil(boardAt, now);
  const toArrive = minutesUntil(arriveAt, now);
  const [count, unit] =
    phase === "arrived" ? ["", ""] : phase === "ride" ? [toArrive === 0 ? "Now" : String(toArrive), toArrive === 0 ? "" : "min to go"] : toBoard === 0 ? ["Now", ""] : [String(toBoard), "min"];

  // How sure we are of where it is.
  const bart = o.agency === "bart";
  const onRun = o.status !== "assigned" && o.vehicleId !== null;
  const age = c.vehicle ? now - c.vehicle.fixTime : 0;
  const status: FollowModel["status"] = !onRun
    ? { text: bart ? "Estimated · not on the map yet" : "Scheduled · not on its way yet", tone: "scheduled" }
    : !c.fresh || !c.vehicle
      ? { text: "Not reporting a position", tone: "faded" }
      : c.fresh === "estimated"
        ? { text: "Estimated position", tone: "estimated" }
        : c.fresh === "faded"
          ? { text: `Last seen ${ageText(age)}`, tone: "faded" }
          : { text: `Live · ${ageText(age)}`, tone: "live" };

  const name = c.line?.name ?? (bart ? `${o.line} Line` : o.line);
  const headsign = tidy(o.headsign).replace(/ Station$/, "");
  const cars = c.vehicle && c.vehicle.cars > 1 ? `${c.vehicle.cars}-car train` : "";
  const kicker = [name, headsign ? `to ${headsign}` : "", cars].filter(Boolean).join(" · ");

  const stops: FollowStop[] = route.map((r, i) => {
    const n = placeName(r.placeId) || r.stopId;
    const role = i === 0 ? "board" : i === route.length - 1 ? "alight" : "mid";
    return {
      id: r.stopId,
      name: n,
      short: shortName(n),
      time: role === "mid" ? null : clockTime(r.at),
      role,
      passed: phase === "arrived" ? role !== "alight" : phase === "ride" && c.trip !== null && !tripStops.has(r.stopId),
    };
  });

  let at: FollowModel["at"] = null;
  if (phase === "arrived") at = { pos: route.length - 1, label: "" };
  else if (phase === "ride") {
    const next = c.trip?.stops.find((s) => route.some((r) => r.stopId === s.stopId));
    const i = next ? route.findIndex((r) => r.stopId === next.stopId) : -1;
    if (i > 0) {
      const prev = route[i - 1]!;
      const span = Math.max(1, route[i]!.at - prev.at);
      at = { pos: i - 1 + Math.min(1, Math.max(0, (now - prev.at) / span)), label: "" };
    } else at = { pos: 0, label: "" };
  } else if (onRun) {
    // The stops it makes before the corridor are not known: one still outside gets its distance.
    const outside = c.vehicle && stop && beyondCorridor(c.vehicle, c.staticData) ? metresBetween(c.vehicle, stop) : null;
    const away = c.trip ? stopsBefore(c.trip, o.boardStopId, now) : null;
    at = { pos: -0.5, label: outside !== null ? `${formatDistance(outside)} away` : away === null ? "" : away === 0 ? (toBoard === 0 ? "Here" : "Your stop is next") : `${plural(away, "stop")} away` };
  }

  const n = Number(count);
  const when = count === "" ? "" : count === "Now" ? ", now" : `, ${plural(n, "minute")}${unit === "min" ? "" : " to go"}`;
  const label = `${o.agency === "bart" ? "BART" : badgeLabel(o)} ${kicker}. ${headline}${when}. ${status.text}.`;
  return {
    phase,
    badge: badgeLabel(o),
    color: c.line?.color ?? "#5b6272",
    textColor: c.line?.textColor ?? "#ffffff",
    kicker,
    headline,
    count,
    unit,
    status,
    stops,
    at,
    label,
  };
}
