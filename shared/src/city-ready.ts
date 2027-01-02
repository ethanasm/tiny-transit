// How long the rider needs to get to where one line stops. Apart from the planner, as only the web page asks for it.
import { busRuns, CORNER } from "./city-bus";
import { doors } from "./city-doors";
import { forward, runs } from "./city-lines";
import type { Place, Point } from "./city-planner";
import { distance } from "./city-places";
import { atStop } from "./city-trip";
import { walksFrom } from "./city-walk";

/** Map units along the streets: as far as the list of nearby stops looks. */
const REACH = 110;

/**
 * Minutes on foot from `here` to a line at a stop, down to the platform for a train: what `nearby` takes off for that
 * line. The lines of one station can have doors of their own. `direction` is an arrival's. Undefined beyond a walk.
 */
export function readyFrom(here: Place): (stop: Point & { name: string }, row: { line: string; mode: string; direction: number }) => number | undefined {
  const walk = walksFrom(here, REACH), known = new Map<string, number | undefined>();
  const look = (stop: Point & { name: string }, { line, mode, direction }: { line: string; mode: string; direction: number }) => {
    if (mode === "bus") {
      const calls = busRuns().filter(r => r.line === line && 1 - r.direction === direction).flatMap(r => r.calls)
        .filter(c => c.name === stop.name && distance(c, stop) <= CORNER);
      const minutes = calls.flatMap(c => walk(c)?.minutes ?? []);
      return minutes.length ? Math.min(...minutes) : undefined;
    }
    const run = runs.find(r => r.line === line && (forward(r) ? 0 : 1) === direction), call = run?.calls.find(c => c.name === stop.name);
    const way = run && call && walk(call, false, doors(run, call));
    return way ? way.minutes + atStop(run, call) : undefined;
  };
  return (stop, row) => {
    const key = [stop.name, stop.x, stop.y, row.line, row.direction].join();
    if (!known.has(key)) known.set(key, look(stop, row));
    return known.get(key);
  };
}
