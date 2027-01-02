// The whole line of an open vehicle, in the order that it goes, with the others on it where they are.
import type { LineSelection } from "@tms/shared";
import type { NextStop, Point } from "@tms/shared/city-planner";

type At = Point & { name: string };
/** Another vehicle that goes the same way. */
export interface Other {
  id: string;
  side: "ahead" | "behind";
  destination: string;
  /** Minutes between the two at the first stop that both still come to. Without one, nobody knows. */
  gap?: number;
  /** One of the two times is worked out and not the agency's own. */
  about: boolean;
}
export interface Stretch {
  stop: At;
  /** When the open vehicle is due, if it is still to come. */
  call?: NextStop;
  /** On the way to this stop, the furthest back first. "own" is the open one. */
  trains: (Other | "own")[];
}

/** Which of the line's stops each call is at. A line can pass one corner twice, so they are gone through together, from the end that both share. */
function callsAt(stops: readonly At[], calls: readonly NextStop[]): Map<number, NextStop> {
  const at = new Map<number, NextStop>();
  let end = stops.length;
  for (const call of [...calls].reverse()) {
    const last = (fits: (s: At) => boolean) => stops.slice(0, end).map(fits).lastIndexOf(true);
    let i = last((s) => s.name === call.name && s.x === call.x && s.y === call.y);
    // A station's platforms are a little apart.
    if (i < 0) i = last((s) => s.name === call.name && Math.hypot(s.x - call.x, s.y - call.y) < 30);
    if (i < 0) continue;
    at.set(end = i, call);
  }
  return at;
}

/** `callsOf` are a vehicle's stops ahead with their times, nearest first. */
export function alongLine({ stops: line, ids, ahead }: LineSelection, own: { id: string }, vehicles: ReadonlyMap<string, Point & { destination?: string }>, callsOf: (id: string) => readonly NextStop[]): Stretch[] {
  const due = callsOf(own.id), known = new Set(callsAt(line, due).values()), past = due.map((c) => known.has(c)).lastIndexOf(true) + 1;
  // The M's list ends one stop before its trains do.
  const stops: readonly At[] = known.size ? [...line, ...due.slice(past)] : line;
  const calls = callsAt(stops, due), list: Stretch[] = stops.map((stop, i) => ({ stop, call: calls.get(i), trains: [] }));
  if (!list.length) return list;
  const last = list.length - 1;
  /** The stop that it goes to next, or without its times the closest. */
  const next = (id: string, theirs: ReadonlyMap<number, NextStop>) => {
    if (theirs.size) return Math.min(...theirs.keys());
    const v = vehicles.get(id);
    if (!v) return -1;
    const far = stops.map((s) => Math.hypot(s.x - v.x, s.y - v.y));
    return far.indexOf(Math.min(...far));
  };
  const other = (id: string, side: Other["side"], theirs: ReadonlyMap<number, NextStop>): Other => {
    const first = Math.min(...[...calls.keys()].filter((i) => theirs.has(i))), mine = calls.get(first), its = theirs.get(first), way = side === "behind" ? 1 : -1;
    return {
      id, side, destination: vehicles.get(id)?.destination ?? "", about: !mine?.predicted || !its?.predicted,
      // Of the minutes that are shown, so that it agrees with the times beside it and with the other one's own page.
      // The order on the track is known better than the times. Times that say otherwise are no use.
      ...(mine && its && way * (its.at - mine.at) >= 0 && { gap: way * (its.minutes - mine.minutes) }),
    };
  };
  const here = Math.max(0, next(own.id, calls));
  list[here]!.trains.push("own");
  let at = here;
  for (const id of ids) {
    const theirs = callsAt(stops, callsOf(id)), i = next(id, theirs);
    if (i >= 0) at = Math.min(at, i);
    list[at]!.trains.unshift(other(id, "behind", theirs));
  }
  at = here;
  for (const id of ahead) {
    const theirs = callsAt(stops, callsOf(id)), i = next(id, theirs);
    if (i >= 0) at = Math.min(last, Math.max(at, i));
    list[at]!.trains.push(other(id, "ahead", theirs));
  }
  return list;
}

/** "~6 min behind", "Right behind", or only "Behind" where no time is known. */
export function gapText({ side, gap, about }: Pick<Other, "side" | "gap" | "about">): string {
  if (gap === undefined) return side === "ahead" ? "Ahead" : "Behind";
  return gap ? `${about ? "~" : ""}${gap} min ${side}` : side === "ahead" ? "Just ahead" : "Right behind";
}
/** The nearest ahead and the nearest behind. */
export function beside(list: readonly Stretch[]): Other[] {
  const others = list.flatMap((s) => s.trains).filter((t): t is Other => t !== "own");
  return [others.find((t) => t.side === "ahead"), others.filter((t) => t.side === "behind").at(-1)].flatMap((t) => t ?? []);
}
