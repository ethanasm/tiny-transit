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

const same = (a: At, b: At) => a.name === b.name && Math.hypot(a.x - b.x, a.y - b.y) < 30;

/** `callsOf` are a vehicle's stops ahead with their times, nearest first. */
export function alongLine({ stops, ids, ahead }: LineSelection, own: { id: string }, vehicles: ReadonlyMap<string, Point & { destination?: string }>, callsOf: (id: string) => readonly NextStop[]): Stretch[] {
  const calls = callsOf(own.id), list: Stretch[] = stops.map((stop) => ({ stop, call: calls.find((c) => same(c, stop)), trains: [] }));
  if (!list.length) return list;
  const last = list.length - 1;
  /** The stop that it goes to next, or without its times the closest. */
  const next = (id: string, theirs: readonly NextStop[]) => {
    const at = theirs[0] ? stops.findIndex((s) => same(s, theirs[0]!)) : -1, v = vehicles.get(id);
    if (at >= 0 || !v) return at;
    const far = stops.map((s) => Math.hypot(s.x - v.x, s.y - v.y));
    return far.indexOf(Math.min(...far));
  };
  const other = (id: string, side: Other["side"], theirs: readonly NextStop[]): Other => {
    const shared = calls.flatMap((mine) => theirs.filter((t) => same(t, mine)).slice(0, 1).map((t) => ({ mine, t })))[0];
    // Of the minutes that are shown, so that it agrees with the times beside it and with the other one's own page.
    const way = side === "behind" ? 1 : -1, gap = shared && way * (shared.t.minutes - shared.mine.minutes), agrees = shared && way * (shared.t.at - shared.mine.at) >= 0;
    return {
      id, side, destination: vehicles.get(id)?.destination ?? "", about: !shared?.mine.predicted || !shared.t.predicted,
      // The order on the track is known better than the times. Times that say otherwise are no use.
      ...(agrees && { gap }),
    };
  };
  const here = Math.max(0, next(own.id, calls));
  list[here]!.trains.push("own");
  let at = here;
  for (const id of ids) {
    const theirs = callsOf(id), i = next(id, theirs);
    if (i >= 0) at = Math.min(at, i);
    list[at]!.trains.unshift(other(id, "behind", theirs));
  }
  at = here;
  for (const id of ahead) {
    const theirs = callsOf(id), i = next(id, theirs);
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
