// Muni's timetable at a stop: the buses after the last one that is out. The iPhone's stop list puts them after the live times.
import type { Arrival, Point, Vehicle, Working } from "./city-planner";
import { working } from "./city-planner";
import { busesAt, busesOnRuns } from "./city-bus";
import { build, SAME, sailings } from "./city-journeys";
import { minutesTo } from "./city-lines";

/** For each line and way at a stop. */
const TIMES = 3;

/**
 * For each stop, soonest first. A bus is left out where Muni would have predicted it by now, where it can be one that is
 * listed already, and where it is cancelled. Empty without `setTimetable`.
 */
export function timetabled(stops: readonly (Point & { name: string })[], vehicles: Vehicle[], now: number, known: Working = working(vehicles, now)): Arrival[][] {
  const calls = stops.map(busesAt), wanted = new Set(calls.flatMap(list => list.map(c => c.run)));
  if (!wanted.size) return stops.map(() => []);
  build();
  const planned = sailings(vehicles, new Map(), now, [], known, run => wanted.has(run)).filter(s => s.scheduled);
  const out = busesOnRuns(vehicles.filter(v => calls.some(list => list.some(c => c.run.line === v.line))), now);
  return calls.map(list => list.flatMap(({ run, call }) => {
    const last = Math.max(...(out.get(run) ?? []).map(b => b.times.get(call.index)?.at ?? -Infinity));
    return planned.flatMap((s): Arrival[] => {
      const i = s.run === run ? s.indexes!.indexOf(call.index) : -1;
      if (i < 0 || !s.board[i] || s.at[i]! <= last + SAME) return [];
      const time = { at: s.at[i]!, predicted: false, scheduled: true as const };
      return [{ id: "", line: run.line, mode: "bus", destination: s.destination, direction: 1 - run.direction, minutes: minutesTo(time, now), ...time }];
    }).sort((a, b) => a.at - b.at).slice(0, TIMES);
  }).sort((a, b) => a.at - b.at));
}
