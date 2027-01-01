// A trip with a bus, kept up to date once the rider has started it. `follow` (city-trip.ts) asks for what follows.
import type { Boarding, Leg, Trip, Vehicle } from "./city-planner";
import { working } from "./city-planner";
import { type BusRun, busRuns } from "./city-bus";
import { build, calling, SAME, type Sailing, sailings } from "./city-journeys";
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
  const lines = calling(names);
  const all = sailings(vehicles, new Map(), now, [], working(vehicles, now), run => lines.has(run));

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

  /**
   * The order in which a bus calls at its route's stops. Muni has times only for those that the route lists in order.
   * The ones from the timetable can be on a branch, which are last in the list. They are left out where they
   * don't go the way that the ride did, as the bus's sign can be the same for two ways.
   */
  function along(sailing: Sailing, { run, start, end }: { run: BusRun; start: number; end: number }, calls: Leg["calls"]): { sailing: Sailing; order: number[] } {
    const stops = run.route.stops!, { rest } = sailing;
    if (!rest) return { sailing, order: stops.map((_, i) => i) };
    const on = new Set(calls?.map(c => c.name)), way = sailing.indexes!.slice(rest.from), there = new Set(rest.trip.map(i => stops[i]!.name));
    const same = rest.trip.includes(end) && (!calls || (calls.every(c => there.has(c.name)) && way.slice(0, way.indexOf(end) + 1).every(i => on.has(stops[i]!.name))));
    if (!same) {
      const cut = <T>(list: T[]) => list.slice(0, rest.from);
      return { sailing: { ...sailing, indexes: cut(sailing.indexes!), stops: cut(sailing.stops), at: cut(sailing.at), predicted: cut(sailing.predicted), board: cut(sailing.board), rest: undefined },
        order: stops.map((_, i) => i) };
    }
    const order = rest.trip.slice();
    for (const index of [start, ...sailing.indexes!]) {
      if (!order.includes(index)) order.splice(order.reduce((after, i, at) => i < index && !stops[i]!.variant ? at + 1 : after, 0), 0, index);
    }
    return { sailing, order };
  }

  /** What is known of the trip that a ride's own bus makes, or nothing while Muni doesn't predict it. */
  function ownTrip(leg: Leg) {
    const on = onRoute(leg);
    if (!on || !leg.vehicleId) return;
    const names = on.run.route.stops!;
    // How far its times are from those last known: on another trip of the same bus they are much further.
    const off = (s: Sailing) => Math.min(...s.indexes!.slice(0, s.rest?.from).map((index, i) => {
      const at = s.at[i]!, from = leg.startAt ?? now, to = leg.endAt ?? from;
      return Math.abs(at - (index <= on.start ? from : index >= on.end ? to : Math.max(from, Math.min(to, at))));
    }));
    const [mine] = all.filter(s => s.run === on.run && !s.scheduled && s.vehicleId === leg.vehicleId)
      .map(sailing => ({ sailing, off: off(sailing) })).filter(f => f.off < SHIFT).sort((a, b) => a.off - b.off);
    if (!mine) return;
    const { sailing, order } = along(mine.sailing, on, leg.calls), start = order.indexOf(on.start), end = order.indexOf(on.end);
    // From here on, stops go by their places in the order of the trip.
    const indexes = sailing.indexes!.map(i => order.indexOf(i)), last = indexes.filter(i => i < end).at(-1);
    // It still has stops to make before the rider's, but the rider's isn't among them.
    // Muni has no times for a branch, so there the next stop's time says that the bus comes by.
    const passes = !!names[on.end]!.variant && indexes.some(i => i > end);
    const without = !indexes.includes(end) && last !== undefined && !passes;
    // Muni's times reach 45 minutes ahead, and the trip goes on after the last of them.
    const unsure = without && !sailing.ends && !indexes.some(i => i > end);
    return { sailing, names: order.map(i => names[i]!.name), start, end, indexes, passes, branch: (i: number) => !!names[order[i]!]?.variant, unsure, short: without && !unsure ? names[order[last]!]!.name : undefined };
  }

  /** Where the stops of a ride are in the order of the trip. Backwards from its end, because a loop can call at one name twice. */
  function placed(calls: NonNullable<Leg["calls"]>, { names, start, end }: { names: string[]; start: number; end: number }): number[] {
    const out: number[] = [];
    let before = end + 1;
    for (let i = calls.length - 1; i >= 0; i--) {
      let index = before - 1;
      while (index > start && names[index] !== calls[i]!.name) index--;
      // One that isn't on the route any more is taken to be just before the next.
      out[i] = before = index > start ? index : before;
    }
    return out;
  }

  /**
   * Stops past the last one that Muni has a time for, which the bus still gets to. They stay as far apart as they
   * were, and never before that one.
   */
  function onward(calls: NonNullable<Leg["calls"]>, by: number, until: number) {
    const shift = calls.length ? Math.max(by, until - calls[0]!.at) : by;
    return calls.map(({ name, at }) => ({ name, at: at + shift }));
  }

  /** The ride's stops and their times once its bus has left. A stop that the bus has passed keeps the time it was last expected there. */
  function aboard(leg: Leg): Own | undefined {
    const mine = leg.calls && ownTrip(leg);
    if (!mine) return;
    const { sailing, indexes, end, short, unsure } = mine, was = leg.calls!, at = placed(was, mine);
    // It may have times past the rider's stop, which it skips.
    const last = (short ? indexes.filter(i => i < end) : indexes).at(-1)!;
    const cut = at.filter(i => i <= last).length;
    const calls: NonNullable<Leg["calls"]> = [];
    for (const [i, { name, at: known }] of was.slice(0, cut).entries()) {
      // The first that it has a time for from here on. One without a time before all of those has gone by, and one between two of them is skipped.
      const k = indexes.findIndex(index => index >= at[i]!), due = Math.round(sailing.at[k]!);
      const before = Math.max(calls.at(-1)?.at ?? -Infinity, k > 0 ? Math.round(sailing.at[k - 1]!) : -Infinity);
      calls.push({ name, at: indexes[k] === at[i] ? due : k > 0 ? Math.max(before, Math.min(due, known)) : Math.min(known, Math.round(now) - 1) });
    }
    const rest = was.slice(cut), until = Math.round(sailing.at[indexes.indexOf(last)]!);
    // Nobody knows about the stops after the one where it turns back, so those keep their times, if that isn't before it.
    calls.push(...onward(rest, unsure && at[cut - 1] === last ? until - was[cut - 1]!.at : 0, until));
    const exit = indexes.indexOf(end);
    return { calls, endAt: calls.at(-1)!.at, predicted: exit >= 0 && sailing.predicted[exit]!, short };
  }

  /** A bus that is coming, before the rider is on it, while the rider's stop is too far ahead for Muni to give a time. */
  function awaited(leg: Leg, mine: NonNullable<ReturnType<typeof ownTrip>>): Own {
    const { sailing, indexes, start } = mine, a = indexes.indexOf(start), until = Math.round(sailing.at.at(-1)!), last = indexes.at(-1)!;
    const startAt = a < 0 ? Math.max(leg.startAt!, until) : Math.round(sailing.at[a]!);
    const known = a < 0 ? [] : sailing.stops.slice(a + 1).map((s, i) => ({ name: s.place.name, at: Math.round(sailing.at[a + 1 + i]!) }));
    const was = leg.calls!, at = placed(was, mine), cut = at.filter(i => i <= last).length;
    const calls = [...known, ...onward(was.slice(cut), cut && at[cut - 1] === last ? until - was[cut - 1]!.at : startAt - leg.startAt!, until)];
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
      const { sailing, indexes, start, end, short, unsure, passes } = mine, a = indexes.indexOf(start), b = indexes.indexOf(end);
      if (a >= 0 && b > a && sailing.board[a]) {
        const known = times({ sailing, start: a, end: b });
        // Muni's times leave out the stops of a branch, and the bus still calls there.
        const all = leg.calls && placed(leg.calls, mine).some(i => mine.branch(i) && !indexes.includes(i));
        return { ...known, ...(all && { calls: aboard(leg)!.calls }), short: undefined };
      }
      if (passes && a >= 0 && leg.calls) return { ...aboard(leg), startAt: Math.round(sailing.at[a]!) };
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
