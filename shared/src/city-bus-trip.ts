// A trip with a bus, kept up to date once the rider has started it. `follow` (city-trip.ts) asks for what follows.
import type { Boarding, Leg, Trip, Vehicle } from "./city-planner";
import { working } from "./city-planner";
import { build, type Sailing, sailings } from "./city-journeys";
import { metres, PLATFORM } from "./city-walk";

/** One vehicle's times for a ride, with what differs from the ride before. */
export type Times = Required<Pick<Leg, "vehicleId" | "destination" | "startAt" | "endAt" | "predicted" | "calls">> & Pick<Leg, "scheduled">;
type Found = { sailing: Sailing; start: number; end: number };

/** Seconds: a vehicle's time doesn't move further than this between two reports, so past it, it is on another trip. */
const SHIFT = 1800;

/** The buses between the stops of a trip's rides. */
export function busesOf(trip: Trip, vehicles: Vehicle[], now: number) {
  build();
  const rides = trip.legs.filter(l => l.mode === "bus");
  const names = new Set(rides.flatMap(l => [l.from, l.to]));
  const all = sailings(vehicles, new Map(), now, [], working(vehicles, now), stop => names.has(stop.place.name));

  /** Where a bus calls at both ends of a ride. Two corners can share a name. */
  function places(sailing: Sailing, leg: Leg): Found | undefined {
    const at = (i: number, name: string, end: 0 | -1) => sailing.stops[i]!.place.name === name && metres([sailing.stops[i]!.place, leg.path.at(end)!]) <= PLATFORM;
    const start = sailing.stops.findIndex((_, i) => sailing.board[i] && at(i, leg.from, 0));
    const end = sailing.stops.findIndex((_, i) => i > start && at(i, leg.to, -1));
    return start < 0 || end < 0 ? undefined : { sailing, start, end };
  }
  const starts = ({ sailing, start }: Found) => sailing.at[start]!;
  const between = (leg: Leg, from: number) => all.flatMap(s => places(s, leg) ?? []).filter(f => starts(f) >= from).sort((a, b) => starts(a) - starts(b));
  function times({ sailing, start, end }: Found): Times {
    const { startAt, endAt, predicted, calls } = sailing.leg(start, end, now);
    return { vehicleId: sailing.vehicleId, destination: sailing.destination, startAt, endAt, predicted, calls, scheduled: sailing.scheduled || undefined };
  }

  /** The ride's stops and their times once its bus has left. A stop that the bus has passed keeps the time it was last expected there. */
  function aboard(leg: Leg): Pick<Times, "endAt" | "calls" | "predicted"> | undefined {
    const mine = leg.calls && all.flatMap(sailing => {
      const end = sailing.stops.findIndex(s => s.place.name === leg.to && metres([s.place, leg.path.at(-1)!]) <= PLATFORM);
      return sailing.vehicleId === leg.vehicleId && sailing.line === leg.line && end >= 0 && Math.abs(sailing.at[end]! - leg.endAt!) < SHIFT ? [{ sailing, end }] : [];
    })[0];
    if (!mine) return;
    const { sailing, end } = mine, calls = leg.calls!.slice();
    // Backwards from the end, because a loop can call at one name twice.
    let j = end;
    for (let i = calls.length - 1; i >= 0; i--) {
      const { name, at } = calls[i]!;
      let k = j;
      while (k >= 0 && sailing.stops[k]!.place.name !== name) k--;
      calls[i] = { name, at: k < 0 ? Math.min(at, Math.round(now) - 1) : Math.round(sailing.at[k]!) };
      if (k >= 0) j = k - 1;
    }
    return { calls, endAt: calls.at(-1)!.at, predicted: sailing.predicted[end]! };
  }

  return {
    aboard,
    /**
     * The ride's own bus, before the rider is on it. One that Muni has past the stop already, or that passes it
     * by, can't be boarded, so it counts as just gone.
     */
    own(leg: Leg): Pick<Times, "startAt" | "endAt" | "calls" | "predicted"> | undefined {
      if (!leg.vehicleId) return;
      const off = (f: Found) => Math.abs(starts(f) - (leg.startAt ?? now));
      const [mine] = between(leg, -Infinity).filter(f => f.sailing.vehicleId === leg.vehicleId && f.sailing.line === leg.line && off(f) < SHIFT)
        .sort((a, b) => off(a) - off(b));
      if (mine) return times(mine);
      const left = aboard(leg);
      return left && { ...left, startAt: Math.min(leg.startAt!, Math.round(now) - 1) };
    },
    /** The next buses of the ride's line, from `ready`. */
    next: (leg: Leg, ready: number): Times[] => between(leg, ready).filter(f => f.sailing.line === leg.line).map(times),
    /** The next two that a rider can take instead, of any line. */
    later: (leg: Leg, ready: number): Boarding[] => between(leg, ready)
      .filter(f => !leg.vehicleId || f.sailing.vehicleId !== leg.vehicleId || Math.abs(starts(f) - (leg.startAt ?? now)) > 300)
      .slice(0, 2).map(({ sailing, start, end }) => {
        const ride = sailing.leg(start, end, now);
        return { ...ride, vehicleId: sailing.vehicleId, line: sailing.line, destination: sailing.destination,
          minutes: Math.max(1, Math.round((ride.endAt - ride.startAt) / 60)) };
      }),
  };
}
