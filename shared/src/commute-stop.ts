// The stop where a saved commute sets out, for a widget to list what leaves there.
import { busRuns } from "./city-bus";
import type { CommuteNow } from "./city-commute";
import { board, type Call, forward, runs } from "./city-lines";
import { distance } from "./city-places";
import type { Leg, Point } from "./city-planner";
import type { WatchedStop } from "./stop-departures";

/** Map units that a run's stop may be from where the ride is drawn from. */
const SAME = 20;
type Run = { line: string; mode: string; calls: (Point & { name: string })[] };
/** Where a run takes the ride's place, from its first stop to its last. */
function calls(run: Run, { from, to }: Leg, start: Point) {
  const at = run.calls.findIndex(c => c.name === from && distance(c, start) <= SAME);
  return at >= 0 && run.calls.slice(at + 1).some(c => c.name === to) ? run.calls[at] : undefined;
}

/**
 * Its stop, with every line that goes the same way from there, and the minutes to walk to it. Null for a commute
 * from wherever the rider is, as its stop changes with them, and for one that is all on foot.
 */
export function commuteStop(now: CommuteNow): (WatchedStop & { walk: number }) | null {
  if (now.state !== "trip" || now.commute.from === "here") return null;
  const { legs } = now.trip, ride = legs.find(l => l.kind === "ride"), start = ride?.path[0];
  if (!ride || !start) return null;
  const ways = [
    ...runs.map(run => ({ run: run as Run, way: forward(run) ? 0 : 1 })),
    ...busRuns().map(run => ({ run: { line: run.line, mode: "bus", calls: run.calls }, way: 1 - run.direction })),
  ].flatMap(({ run, way }) => {
    const call = calls(run, ride, start);
    return call ? [{ line: run.line, mode: run.mode, way, call }] : [];
  });
  const own = ways.find(w => w.line === ride.line);
  if (!own) return null;
  const { name, x, y } = own.call as Call;
  const toward = board({ name, x, y }, [], 0).directions[own.way]?.name;
  const lines = ways.filter(w => w === own || (w.way === own.way && !now.commute.avoid.includes(w.mode))).map(w => w.line);
  const walk = legs[0]!.kind === "walk" ? legs[0]!.minutes + (ride.platform ?? 0) : 0;
  return { name, x, y, lines: [...new Set(lines)], ...(toward && { toward }), walk };
}
