// Which way a line's trains stop at a place on the rail map.
import type { Point } from "./city-planner";

export type RailStop = Point & {
  name: string; lines: readonly string[];
  /** For a line whose trains stop here only one way, which. Those the other way have a stop at the next corner. */
  oneWay?: Readonly<Record<string, number | undefined>>;
  /** For a line that passes here, the ways in which only a few trains stop: early ones that start here, say. */
  rarely?: Readonly<Record<string, readonly number[] | undefined>>;
};

/** Whether the line's trains in that direction can be counted on to stop, or one that is `due` there. */
export function serves({ lines, oneWay, rarely }: Omit<RailStop, "name" | "x" | "y">, line: string, direction: number, due = false): boolean {
  return lines.includes(line) && (oneWay?.[line] ?? direction) === direction && (due || !rarely?.[line]?.includes(direction));
}
