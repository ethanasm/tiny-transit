// What a rider can board at a stop, whatever is running now. The free map lists it, without times.
import { busesAt } from "./city-bus";
import { forward, runs } from "./city-lines";
import { distance } from "./city-places";
import type { Point } from "./city-planner";

/** `direction` is as an arrival has it. A bus's `destination` is its last stop, as its sign comes only from a bus that is out. */
export type Calling = { line: string; mode: string; direction: number; destination: string };

/** Each line each way that calls at a stop, except where its trip ends there or only a few of its trains stop. Buses need `setBuses`. */
export function calling(stop: Point & { name: string }): Calling[] {
  const rail = runs.flatMap((run): Calling[] => {
    const i = run.calls.findIndex(c => c.name === stop.name && distance(stop, c) <= 20);
    // BART and southbound Caltrain go on past the last stop on the map.
    const ends = i === run.calls.length - 1 && run.mode !== "bart" && !(run.mode === "train" && run.direction === 1);
    return i < 0 || ends || run.calls[i]!.rare ? [] : [{ line: run.line, mode: run.mode, direction: forward(run) ? 0 : 1, destination: run.destination }];
  });
  return [...rail, ...busesAt(stop).map(({ run }) => ({ line: run.line, mode: "bus", direction: 1 - run.direction, destination: run.calls.at(-1)!.name }))];
}
