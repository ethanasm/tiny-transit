// How long the rider needs to get to where one line stops. Apart from the planner, as only the web page asks for it.
import { busRuns, CORNER } from "./city-bus";
import { doors } from "./city-doors";
import { forward, runs } from "./city-lines";
import type { Place, Point } from "./city-planner";
import { distance } from "./city-places";
import { atStop } from "./city-trip";
import { walksFrom } from "./city-walk";

/** Minutes on foot to a stop, as its `walk` in `nearby`, and until a rider is where the line stops, down at the platform for a train. */
export interface Ready { walk: number; ready: number }
/**
 * How far a line at a stop is on foot from `here`, however far that is: what `nearby` takes off for that line.
 * The lines of one station can have doors of their own. `direction` is an arrival's. Undefined where no street leads.
 */
export function readyFrom(here: Place): (stop: Point & { name: string }, row: { line: string; mode: string; direction: number }) => Ready | undefined {
  const walk = walksFrom(here, Infinity), known = new Map<string, Ready | undefined>();
  const look = (stop: Point & { name: string }, { line, mode, direction }: { line: string; mode: string; direction: number }): Ready | undefined => {
    if (mode === "bus") {
      const calls = busRuns().filter(r => r.line === line && 1 - r.direction === direction).flatMap(r => r.calls)
        .filter(c => c.name === stop.name && distance(c, stop) <= CORNER);
      const minutes = calls.flatMap(c => walk(c)?.minutes ?? []);
      if (!minutes.length) return;
      const nearest = Math.min(...minutes);
      return { walk: nearest, ready: nearest };
    }
    const run = runs.find(r => r.line === line && (forward(r) ? 0 : 1) === direction), call = run?.calls.find(c => c.name === stop.name);
    const way = run && call && walk(call, false, doors(run, call));
    return way ? { walk: way.minutes, ready: way.minutes + atStop(run, call) } : undefined;
  };
  return (stop, row) => {
    const key = [stop.name, stop.x, stop.y, row.line, row.direction].join();
    if (!known.has(key)) known.set(key, look(stop, row));
    return known.get(key);
  };
}
