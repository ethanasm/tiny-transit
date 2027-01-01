// A trip with a bus, kept up to date once the rider has started it. `follow` (city-trip.ts) asks for what follows.
import type { Boarding, Leg, Trip, Vehicle } from "./city-planner";
import { working } from "./city-planner";
import { type BusRun, busRuns } from "./city-bus";
import { build, SAME, type Sailing, sailings } from "./city-journeys";
import { metres, PLATFORM } from "./city-walk";

/** One vehicle's times for a ride, with what differs from the ride before. */
export type Times = Required<Pick<Leg, "vehicleId" | "destination" | "startAt" | "endAt" | "predicted" | "calls">> & Pick<Leg, "scheduled">;
/** What the reports say of a ride's own bus. `short` as on a `Leg`. */
type Own = Partial<Pick<Leg, "startAt" | "endAt" | "calls" | "predicted" | "short">>;
type Found = { sailing: Sailing; start: number; end: number };

/** Seconds: a vehicle's time doesn't move further than this between two reports, so past it, it is on another trip. */
export const SHIFT = 1800;

/** The buses between the stops of a trip's rides. */
export function busesOf(trip: Trip, vehicles: Vehicle[], now: number) {
  build();
  const rides = trip.legs.filter(l => l.mode === "bus");
  const names = new Set(rides.flatMap(l => [l.from, l.to]));
  const all = sailings(vehicles, new Map(), now, [], working(vehicles, now), stop => names.has(stop.place.name));

  /** Where a bus calls at both ends of a ride. Two corners can share a name. */
  function places(sailing: Sailing, leg: Leg): Found | undefined {
    const near = (name: string, end: 0 | -1) => sailing.stops.flatMap(({ place }, i) => {
      const off = place.name === name ? metres([place, leg.path.at(end)!]) : Infinity;
      return off <= PLATFORM ? [{ i, off }] : [];
    });
    const offs = near(leg.to, -1);
    let best: Found | undefined, least = Infinity;
    for (const on of near(leg.from, 0)) {
      if (!sailing.board[on.i]) continue;
      for (const off of offs) {
        if (off.i <= on.i || on.off + off.off >= least) continue;
        best = { sailing, start: on.i, end: off.i };
        least = on.off + off.off;
      }
    }
    return best;
  }
  const starts = ({ sailing, start }: Found) => sailing.at[start]!;
  const between = (leg: Leg, from: number) => all.flatMap(s => places(s, leg) ?? []).filter(f => starts(f) >= from).sort((a, b) => starts(a) - starts(b));
  function times({ sailing, start, end }: Found): Times {
    const { startAt, endAt, predicted, calls } = sailing.leg(start, end, now);
    return { vehicleId: sailing.vehicleId, destination: sailing.destination, startAt, endAt, predicted, calls, scheduled: sailing.scheduled || undefined };
  }

  /** The direction that a ride goes in, and its two stops in the route's list. The bus's trip back can call at the same names. */
  function onRoute(leg: Leg): { run: BusRun; start: number; end: number } | undefined {
    const from = leg.path[0]!, to = leg.path.at(-1)!;
    let best: { run: BusRun; start: number; end: number } | undefined, least = Infinity;
    for (const run of busRuns()) {
      if (run.line !== leg.line) continue;
      const stops = run.route.stops!;
      stops.forEach((a, start) => {
        if (a.direction !== run.direction || a.name !== leg.from) return;
        stops.forEach((b, end) => {
          if (end <= start || b.direction !== run.direction || b.name !== leg.to) return;
          const off = metres([a, from]) + metres([b, to]);
          if (off < least) [best, least] = [{ run, start, end }, off];
        });
      });
    }
    return best;
  }

  /** What is known of the trip that a ride's own bus makes, or nothing while Muni doesn't predict it. */
  function ownTrip(leg: Leg) {
    const on = onRoute(leg);
    if (!on || !leg.vehicleId) return;
    const names = on.run.route.stops!;
    // How far its times are from those last known: on another trip of the same bus they are much further.
    const off = (s: Sailing) => Math.min(...s.indexes!.map((index, i) => {
      const at = s.at[i]!, from = leg.startAt ?? now, to = leg.endAt ?? from;
      return Math.abs(at - (index <= on.start ? from : index >= on.end ? to : Math.max(from, Math.min(to, at))));
    }));
    const [mine] = all.filter(s => s.run === on.run && !s.scheduled && s.vehicleId === leg.vehicleId)
      .map(sailing => ({ sailing, off: off(sailing) })).filter(f => f.off < SHIFT).sort((a, b) => a.off - b.off);
    if (!mine) return;
    const { sailing } = mine, indexes = sailing.indexes!;
    const last = indexes.filter(i => i < on.end).at(-1);
    // It still has stops to make before the rider's, but the rider's isn't among them.
    const without = !indexes.includes(on.end) && last !== undefined;
    // Muni's times reach 45 minutes ahead, and the trip goes on after the last of them.
    const unsure = without && !sailing.ends && !indexes.some(i => i > on.end);
    return { ...on, sailing, indexes, unsure, short: without && !unsure ? names[last]!.name : undefined };
  }

  /** The ride's stops and their times once its bus has left. A stop that the bus has passed keeps the time it was last expected there. */
  function aboard(leg: Leg): Own | undefined {
    const mine = leg.calls && ownTrip(leg);
    if (!mine) return;
    const { sailing, indexes, end, short, unsure } = mine, calls = leg.calls!.slice();
    // Backwards from the end, because a loop can call at one name twice.
    let j = indexes.filter(i => i <= end).length - 1, ahead = false;
    for (let i = calls.length - 1; i >= 0; i--) {
      const { name, at } = calls[i]!;
      let k = j;
      while (k >= 0 && sailing.stops[k]!.place.name !== name) k--;
      if (k >= 0) {
        calls[i] = { name, at: Math.round(sailing.at[k]!) };
        // The stops that it has no times for yet are as far behind as the last that it has.
        if (unsure && !ahead) for (let n = i + 1; n < calls.length; n++) calls[n] = { ...calls[n]!, at: calls[n]!.at + calls[i]!.at - at };
        j = k - 1;
        ahead = true;
      // Nobody knows about the stops after the one where it turns back.
      } else if (ahead || !(short || unsure)) calls[i] = { name, at: Math.min(at, Math.round(now) - 1) };
    }
    const exit = indexes.indexOf(end);
    if (unsure && !ahead) calls.forEach((c, i) => calls[i] = { ...c, at: Math.max(c.at, Math.round(sailing.at.at(-1)!)) });
    return { calls, endAt: calls.at(-1)!.at, predicted: exit >= 0 && sailing.predicted[exit]!, short };
  }

  /**
   * A bus that is coming, before the rider is on it, while the rider's stop is too far ahead for Muni to give a time.
   * From the last stop that has one, the rest stay as far apart as they were.
   */
  function awaited(leg: Leg, { sailing, indexes, run, start }: NonNullable<ReturnType<typeof ownTrip>>): Own {
    const a = indexes.indexOf(start), until = Math.round(sailing.at.at(-1)!);
    const startAt = a < 0 ? Math.max(leg.startAt!, until) : Math.round(sailing.at[a]!);
    const known = a < 0 ? [] : sailing.stops.slice(a + 1).map((s, i) => ({ name: s.place.name, at: Math.round(sailing.at[a + 1 + i]!) }));
    const passed = new Set(run.route.stops!.slice(start + 1, indexes.at(-1)! + 1).map(s => s.name));
    const was = leg.calls!, next = was.map(c => passed.has(c.name)).lastIndexOf(true) + 1;
    const from = was[next - 1], shift = known.length && from?.name === known.at(-1)!.name ? known.at(-1)!.at - from.at : startAt - leg.startAt!;
    const calls = [...known, ...was.slice(next).map(({ name, at }) => ({ name, at: Math.max(at + shift, until) }))];
    return { startAt, endAt: calls.at(-1)!.at, calls, predicted: false, short: undefined };
  }

  return {
    aboard,
    /**
     * The ride's own bus, before the rider is on it. One that Muni has past the stop already, or that passes it
     * by, can't be boarded, so it counts as just gone. For a bus from the timetable: the live one that it turned
     * out to be, or its time as long as it can still come.
     */
    own(leg: Leg): (Own & Partial<Times>) | undefined {
      if (!leg.vehicleId) {
        if (!leg.scheduled || leg.startAt === undefined) return;
        // By the trip's own order of stops, as a branch's come last in the route's list.
        const off = (f: Found) => Math.abs(starts(f) - leg.startAt!);
        const [found] = between(leg, -Infinity).filter(f => f.sailing.line === leg.line && off(f) <= SAME)
          .sort((a, b) => Number(a.sailing.scheduled) - Number(b.sailing.scheduled) || off(a) - off(b));
        return found && times(found);
      }
      const mine = ownTrip(leg);
      if (!mine) return;
      const { sailing, indexes, start, end, short, unsure } = mine, a = indexes.indexOf(start), b = indexes.indexOf(end);
      if (a >= 0 && b > a && sailing.board[a]) return { ...times({ sailing, start: a, end: b }), short: undefined };
      if (unsure && leg.calls && (a >= 0 || indexes.every(i => i < start))) return awaited(leg, mine);
      if (a >= 0) return { startAt: Math.round(sailing.at[a]!), predicted: false, short };
      // It turns back before it gets to the rider.
      if (indexes.every(i => i < start)) return { predicted: false, short };
      return { ...aboard(leg), startAt: Math.min(leg.startAt!, Math.round(now) - 1) };
    },
    /** The next buses of the ride's line, from `ready`. */
    next: (leg: Leg, ready: number): Times[] => between(leg, ready).filter(f => f.sailing.line === leg.line).map(times),
    /** The next two that a rider can take instead, of any line. */
    later: (leg: Leg, ready: number): Boarding[] => between(leg, ready)
      .filter(f => !leg.vehicleId || f.sailing.vehicleId !== leg.vehicleId || Math.abs(starts(f) - (leg.startAt ?? now)) > SAME)
      .slice(0, 2).map(({ sailing, start, end }) => {
        const ride = sailing.leg(start, end, now);
        return { ...ride, vehicleId: sailing.vehicleId, line: sailing.line, destination: sailing.destination,
          minutes: Math.max(1, Math.round((ride.endAt - ride.startAt) / 60)) };
      }),
  };
}
