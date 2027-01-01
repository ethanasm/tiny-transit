// A bus trip's predictions, small enough to send for every bus in the city at once.

/**
 * The key of the list of stops they go by, the place in it of the first stop ahead, its time in Unix
 * seconds, then the seconds from each stop to the next, in tens. Null is a stop without a time, and one
 * at the end says that the trip goes on. Without it, the last stop is where the trip ends.
 */
export type BusTimes = (number | null)[];
/** Buses that Muni says won't run. */
export type CancelledBuses = {
  /** When this is too old to go by. */
  expires: number;
  /** Each with when it was due at its first and last stop, in Unix seconds. No two of the timetable's are the same. */
  trips: { line: string; direction: number; start: number; end: number }[] };
export type StopTime = { index: number; at: number };
type Listed = { name: string; direction: number; variant?: boolean };

const STEP = 10;

/**
 * Tells one version of a route's stops from another. An iPhone app keeps the list it was built with,
 * and against another one the times would land on the wrong stops.
 */
export function stopsKey(stops: readonly Listed[]): number {
  let key = keys.get(stops);
  if (key === undefined) {
    key = 5381;
    for (const { name, direction, variant } of stops) {
      for (const c of `${name}|${direction}${variant ? "v" : ""}`) key = (key * 33 + c.codePointAt(0)!) % 1_000_003;
    }
    keys.set(stops, key);
  }
  return key;
}
const keys = new WeakMap<readonly Listed[], number>();

/** `times` in the order of the route's stops. Times are rounded down, by less than ten seconds. */
export function packTimes(key: number, times: readonly StopTime[], goesOn = false): BusTimes {
  const [first] = times;
  if (!first) return [];
  const out: BusTimes = [key, first.index, first.at];
  let { index, at } = first;
  for (const next of times.slice(1)) {
    while (++index < next.index) out.push(null);
    const steps = Math.max(0, Math.floor((next.at - at) / STEP));
    out.push(steps);
    at += steps * STEP;
  }
  if (goesOn) out.push(null);
  return out;
}

/** Undefined when they were packed for another list of stops. */
export function unpackTimes(key: number, [packed, index, at, ...steps]: BusTimes): StopTime[] | undefined {
  if (packed !== key || index == null || at == null) return undefined;
  const out = [{ index, at }];
  let time = at;
  steps.forEach((step, i) => {
    if (step === null) return;
    time += step * STEP;
    out.push({ index: index + i + 1, at: time });
  });
  return out;
}

export const goesOn = (due: BusTimes): boolean => due.length > 3 && due.at(-1) === null;
