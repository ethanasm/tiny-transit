// The street entrances of the underground stations, from the same file as the exits on the map.
import raw from "../data/city-stations.json";
import type { Call, Run } from "./city-lines";
import { distance } from "./city-places";
import type { Point } from "./city-planner";
import { atStop } from "./city-trip";

const stations = raw as { exits: { x: number; y: number; lift?: boolean }[] }[];
const found = new Map<Call, Point[]>();

/** Where to go down to a stop, without its elevators, or nothing for one on the street. */
export function doors(run: Run, call: Call): Point[] {
  const saved = found.get(call);
  if (saved) return saved;
  let best: Point[] = [], gap = 10;
  if (atStop(run, call)) {
    for (const { exits } of stations) {
      const near = Math.min(...exits.map(e => distance(e, call)));
      if (near < gap) [best, gap] = [exits.filter(e => !e.lift), near];
    }
  }
  found.set(call, best);
  return best;
}
