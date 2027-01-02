// Whether the train of a trip under way has left with the rider, by the clock and the latest reports. For
// the website's guide and the updates sent to a locked iPhone.
import type { Leg, Trip } from "./city-planner";

/** Seconds after a train is due before it counts as gone. */
export const GRACE = 20;
/** Seconds that a train can slip and still be the one the rider waits for, not back on its next trip. */
const SLIP = 600;

type Call = NonNullable<Leg["calls"]>[number];
/** When to count a stop as passed. */
export const passed = (c: Call) => Math.max(c.at, c.by ?? 0);

/** The stops still ahead on a ride. */
export const ahead = (ride: Leg, now: number) => (ride.calls ?? []).filter(c => passed(c) > now);

/** When a ride's train leaves: when it is due, or once it can have got there from where it was last seen. One from the timetable, when it is due. */
export const departs = (ride: Leg) => (ride.vehicleId || ride.scheduled) && ride.startAt !== undefined ? Math.max(ride.startAt, ride.boardBy ?? 0) : undefined;

/** Whether the rider's train has left with them by now. */
export function boarded(trip: Trip, step: number, now: number): boolean {
  const leg = trip.legs[step];
  return leg?.kind === "ride" && now > (departs(leg) ?? Infinity) + GRACE;
}

/** Whether a train that was thought to have left, as in `before`, is still on its way to the rider by the `latest` report. */
export function slipped(before: Trip, latest: Trip, step: number, now: number): boolean {
  const was = before.legs[step], is = latest.legs[step];
  return is?.kind === "ride" && !boarded(latest, step, now) && (is.startAt ?? 0) - (was?.startAt ?? 0) < SLIP;
}
