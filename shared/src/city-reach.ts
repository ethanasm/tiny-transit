// The iPhone asks for all the walks of its list at once, as each call into the planner costs it.
import type { Place, Point } from "./city-planner";
import { distance } from "./city-places";
import { readyFrom } from "./city-ready";

type Row = { line: string; mode: string; direction: number };
export interface Reach {
  /** Whole minutes on foot to the stop, to its trains where it has any. Null where no street leads. */
  walk: number | null;
  /** Minutes until the rider is where each line stops, in the order of `rows`. */
  ready: (number | null)[];
}

/** Map units that the rider moves before the walks are worked out again. */
const MOVED = 1;
let last: { from: Place; to: ReturnType<typeof readyFrom> } | undefined;

/** The rider's walk from `here` to each stop of a list around another place. */
export function reach(here: Place, stops: (Point & { name: string; rows: Row[] })[]): Reach[] {
  if (!last || distance(last.from, here) >= MOVED) last = { from: here, to: readyFrom(here) };
  const { to } = last;
  return stops.map((stop) => {
    const found = stop.rows.map((row) => ({ train: row.mode !== "bus", way: to(stop, row) }));
    const trains = found.some((f) => f.train);
    const walks = found.flatMap((f) => (f.train === trains && f.way ? [f.way.walk] : []));
    return { walk: walks.length ? Math.max(1, Math.round(Math.min(...walks))) : null, ready: found.map((f) => f.way?.ready ?? null) };
  });
}
