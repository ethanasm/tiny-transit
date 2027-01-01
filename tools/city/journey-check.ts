// Whether a trip can be made, worked out without the planner: each ride against its own vehicle's times.
import { type BusRoute, type Place, type Timetable, type Trip, type Vehicle } from "../../shared/src/city-planner";
import { goesOn, stopsKey, unpackTimes } from "../../shared/src/city-bus-times";
import { metres, PACE } from "../../shared/src/city-walk";

const DIGIT = (c: string) => c.charCodeAt(0) - (c > "\\" ? 36 : 35);
function numbers(text: string) {
  const out: number[] = [];
  let group: number[] = [];
  for (const c of text) {
    group.push(DIGIT(c) % 45);
    if (DIGIT(c) >= 45) continue;
    out.push(group.reduceRight((sum, d) => sum * 45 + d, 0));
    group = [];
  }
  return out;
}

/** Every time that a line's timetable has a bus at one stop and later at another. */
function inTimetable(timetable: Timetable, route: BusRoute, from: string, to: string, startAt: number, endAt: number) {
  for (const [, , stops, profiles, services] of timetable.lines[route.line]?.runs ?? []) {
    for (const [base, running] of timetable.days) {
      if (startAt < base || startAt > base + 36 * 3600) continue;
      for (const service of running) {
        const trips = numbers(services[service]!);
        let start = 0;
        for (let i = 0; i < trips.length; i += 2) {
          start += trips[i]!;
          if (base + start * 10 > startAt) break;
          const at = [base + start * 10];
          for (const step of numbers(profiles[trips[i + 1]!]!)) at.push(at.at(-1)! + step * 10);
          const a = at.findIndex((t, j) => t === startAt && route.stops![stops[j]!]!.name === from);
          if (a >= 0 && at.some((t, j) => j > a && t === endAt && route.stops![stops[j]!]!.name === to)) return true;
        }
      }
    }
  }
  return false;
}

/** Muni's times for a trip with the stops after them, from the trips to the same place that run that day and are the closest in time. */
function pace(timetable: Timetable, line: string, destination: string, told: { index: number; at: number }[]): { index: number; at: number; told?: boolean }[][] {
  const last = told.at(-1), plain = (name: string) => name.replace(/[`’]/g, "'"), found: { off: number; rest: { index: number; at: number }[] }[] = [];
  for (const [, name, stops, profiles, services] of timetable.lines[line]?.runs ?? []) {
    const from = last ? stops.indexOf(last.index) : -1;
    if (from < 0 || from === stops.length - 1 || plain(name) !== plain(destination)) continue;
    for (const [base, running] of timetable.days) {
      if (last!.at < base || last!.at > base + 36 * 3600) continue;
      for (const service of running) {
        const trips = numbers(services[service] ?? "");
        let start = 0;
        for (let i = 0; i < trips.length; i += 2) {
          start += trips[i]!;
          if (base + start * 10 > last!.at + 900) break;
          const at = [base + start * 10];
          for (const step of numbers(profiles[trips[i + 1]!]!)) at.push(at.at(-1)! + step * 10);
          const late = last!.at - at[from]!;
          if (Math.abs(late) < 900) found.push({ off: Math.abs(late), rest: stops.slice(from + 1).map((index, k) => ({ index, at: at[from + 1 + k]! + late })) });
        }
      }
    }
  }
  const least = Math.min(...found.map(f => f.off));
  return found.filter(f => f.off === least).map(({ rest }) => [...told.map(t => ({ ...t, told: true })), ...rest]);
}

export function problems(from: Place, to: Place, trips: Trip[], vehicles: Vehicle[], now: number, routes: BusRoute[], timetable: Timetable): string[] {
  const out: string[] = [];
  for (const trip of trips) {
    const rides = trip.legs.filter(l => l.kind === "ride"), name = rides.map(r => r.line).join("/") || "walk";
    const say = (what: string) => out.push(`${name}: ${what}`);
    if (rides.length > 2) say("more than one change");
    if (!rides.some(r => r.mode === "bus")) continue;
    if (!trip.legs[0]!.startAt || trip.legs[0]!.startAt < now) say("starts in the past");
    trip.legs.forEach((leg, i) => {
      const before = trip.legs[i - 1];
      if (leg.endAt! < leg.startAt!) say("a leg runs backwards");
      if (before && leg.startAt! < before.endAt! - 1) say(`${leg.line || "walk"} leaves before the rider is there`);
      if (leg.kind === "walk" && metres(leg.path) / PACE > leg.minutes + 2.5) say("a walk is too quick");
    });
    const [one, two] = rides;
    if (two) {
      const walk = trip.legs[trip.legs.indexOf(two) - 1]!;
      // The way between where one ride ends and the other starts. A platform is as long as 100 m.
      const gap = metres([one!.path.at(-1)!, two.path[0]!]), train = one!.mode !== "bus" || two.mode !== "bus";
      if (gap >= 12 && (walk.kind !== "walk" || walk.metres < gap - (train ? 100 : 1))) say(`${Math.round(gap)} m between its stops, and no such walk`);
      const spare = two.startAt! - one!.endAt! - (walk.kind === "walk" ? walk.metres / PACE * 60 : 0);
      if (spare < 58) say(`only ${Math.round(spare)} seconds over at the change`);
      if (two.margin === undefined || two.margin < 0 || two.margin > spare) say("the margin is wrong");
    }
    for (const ride of rides.filter(r => r.mode === "bus")) {
      const route = routes.find(r => r.line === ride.line)!;
      if (ride.calls!.at(-1)!.name !== ride.to) say("doesn't end where it says");
      if (ride.scheduled) {
        if (ride.predicted || ride.vehicleId) say("a timetable ride says that it is live");
        if (!inTimetable(timetable, route, ride.from, ride.to, ride.startAt!, ride.endAt!)) say(`no ${ride.line} at ${ride.from} then`);
        continue;
      }
      const fix = vehicles.find(v => v.id === ride.vehicleId && v.line === ride.line);
      if (!fix) say("no such vehicle");
      else {
        const key = stopsKey(route.stops!), times = [fix.due, fix.later?.due].map((due, i) => {
          const told = due && unpackTimes(key, due) || [], name = i ? fix.later?.destination : fix.destination;
          // Where Muni's times stop and the trip doesn't, the timetable has the rest.
          const ways: { index: number; at: number; told?: boolean }[][] = !ride.predicted && due && goesOn(due) ? pace(timetable, ride.line, name ?? "", told) : [told];
          return ways;
        }).flat();
        const calls = (due: typeof times[number], name: string, at: number) => due.findIndex(t => route.stops![t.index]!.name === name && Math.abs(t.at - at) < 1);
        const ok = times.some(due => {
          const a = calls(due, ride.from, ride.startAt!), b = calls(due, ride.to, ride.endAt!);
          // Each stop on the way has Muni's own time, so none is one that it skips.
          if (!ride.predicted && a >= 0 && b >= 0 && due[b]!.told) return false;
          return a >= 0 && b > a && ride.calls!.length === b - a && ride.calls!.every((c, i) => route.stops![due[a + 1 + i]!.index]!.name === c.name);
        });
        if (!ok) say(`Muni doesn't have ${ride.vehicleId} at ${ride.from} and ${ride.to} then`);
      }
    }
    if (trip.legs.some(l => l.path.length < 2)) say("a leg has no path");
    const first = trip.legs[0]!, last = trip.legs.at(-1)!;
    if (first.kind === "walk" && metres([first.path[0]!, from]) > 1) say("starts somewhere else");
    if (last.kind === "walk" && metres([last.path.at(-1)!, to]) > 1) say("ends somewhere else");
  }
  return out;
}
