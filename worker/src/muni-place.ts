// How far along its trip each Muni vehicle says it is: the stop that it is at or on its way to. That is its own
// word, where a prediction can drop a trip that hasn't started yet, or a stop that the vehicle is still waiting at.
import type { RtFeed } from "../../shared/src/gtfsrt";
import type { MuniSchedule } from "./muni-schedule";
import { namedStops } from "./sf-predictions";

/** GTFS-Realtime's words for it. */
const NEARLY = 0, STOPPED = 1, ON_THE_WAY = 2;

/**
 * By vehicle, kept small because all of it is saved: the stop's id, its place in the trip from 1, or 0 if that wasn't
 * said, and whether it is there. Null for a vehicle that is heard from but doesn't say which trip it is on.
 */
export type Places = Record<string, [stopId: string, sequence: number, status: number] | null>;

/** Muni has about 800 vehicles out at most. The saved row has a limit, so a feed gone wrong can't fill it. */
const MOST = 3_000, LONGEST = 20;

export function placesOf(feed: RtFeed): Places {
  const out: Places = {};
  for (const { vehicle: v } of feed.entities.slice(0, MOST)) {
    if (!v?.vehicleId || v.vehicleId.length > LONGEST || v.stopId.length > LONGEST) continue;
    if (!v.trip?.tripId) out[`muni:${v.vehicleId}`] = null;
    else if (v.stopId) out[`muni:${v.vehicleId}`] = [v.stopId, v.stopSequence ?? 0, v.currentStatus ?? ON_THE_WAY];
  }
  return out;
}

export interface Stop {
  name: string;
  /** Its place in a bus line's list of stops. */
  index?: number;
}

/** A trip's stops on the map: those that the vehicle has come to, and those still ahead of it. */
export interface Along {
  made: Stop[];
  left: Stop[];
}

/** Null for a trip that the schedule doesn't have, or has without that stop. */
export function along(place: Places[string], line: string, direction: number | null, tripId: string, schedule: MuniSchedule): Along | null {
  if (!place) return null;
  const [stopId, sequence, status] = place;
  const ids = schedule.stopsOf(line, tripId, stopId, sequence || undefined);
  if (!ids) return null;
  const stops = namedStops(line, direction, ids), at = sequence || ids.indexOf(stopId) + 1;
  // At the end of the line some say for ten minutes that they are nearly there, and never that they have stopped.
  const there = status === STOPPED || (status === NEARLY && at === ids.length), come = there ? at : at - 1;
  const known = (part: typeof stops) => part.filter((s) => s !== null);
  return { made: known(stops.slice(0, come)), left: known(stops.slice(come)) };
}
