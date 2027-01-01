// Muni's schedule by trip (tools/city/muni_schedule.py), to hold its live predictions against.

const HALF = 45;
/** One number a character, as `pack` writes them in timetable.py. shared/src/city-timetable.ts has the same, along with the whole map. */
function unpack(text: string): number[] {
  const out: number[] = [];
  let value = 0, scale = 1;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i), digit = c - (c > 92 ? 36 : 35);
    value += (digit % HALF) * scale;
    if (digit >= HALF) scale *= HALF;
    else {
      out.push(value);
      value = 0;
      scale = 1;
    }
  }
  return out;
}

/** Stops by their places in the line's list (packed), seconds between them for each profile (packed), and its trips (packed). */
type Packed = [direction: number, stops: string, profiles: string[], trips: string];
export interface ScheduleData {
  version: string;
  /** Each day that it covers: where its times count from, in Unix seconds, and the services that run. */
  days: [number, number[]][];
  /** The services that a trip runs in, by the number that the trip has for them. */
  sets: number[][];
  lines: Record<string, { stops: string[]; runs: Packed[] }>;
}

const dates = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" });
const STEP = 10;
/** A day's last trips run into the next morning. */
const DAY = 36 * 3600;
/** A prediction further than this from every day's run of the trip is for none of them. */
const FAR = 2 * 3600;

interface Pattern { direction: number; stops: string[]; /** Those that it calls at more than once. */ twice: string[]; /** Seconds from the first stop to each. */ offsets: number[][] }
interface Trip { pattern: Pattern; offsets: number[]; start: number; services: number[] }
interface Line { byId: Map<number, Trip[]>; trips: Trip[] }

/** One trip on one day. */
export interface Run { trip: Trip; /** When it leaves its first stop, in Unix seconds. */ start: number }

/** "12110831_M31" and "12110831" are the same trip. The ending is the service's, and some feeds leave it out. */
const number = (tripId: string) => /^\d+(?=_|$)/.exec(tripId)?.[0];

/** When the run is due at a stop, the first time if it calls there twice. */
export const at = (run: Run, stopId: string): number | null => {
  const i = run.trip.pattern.stops.indexOf(stopId);
  return i < 0 ? null : run.start + run.trip.offsets[i]!;
};

export class MuniSchedule {
  private readonly lines = new Map<string, Line | null>();

  constructor(private readonly data: ScheduleData) {}

  private line(name: string): Line | null {
    let line = this.lines.get(name);
    if (line !== undefined) return line;
    const packed = Object.hasOwn(this.data.lines, name) ? this.data.lines[name]! : null;
    line = packed && { byId: new Map(), trips: [] };
    for (const [direction, stops, profiles, trips] of packed?.runs ?? []) {
      const calls = unpack(stops).map((i) => packed!.stops[i]!);
      const pattern: Pattern = {
        direction,
        stops: calls,
        twice: new Set(calls).size < calls.length ? calls.filter((c, i) => calls.indexOf(c) !== i) : [],
        offsets: profiles.map((p) => {
          let s = 0;
          return [0, ...unpack(p).map((step) => (s += step * STEP))];
        }),
      };
      const numbers = unpack(trips);
      for (let i = 0, id = 0; i < numbers.length; i += 4) {
        id += numbers[i]!;
        const trip = { pattern, start: numbers[i + 1]! * STEP, offsets: pattern.offsets[numbers[i + 2]!]!, services: this.data.sets[numbers[i + 3]!]! };
        line!.trips.push(trip);
        const same = line!.byId.get(id);
        if (same) same.push(trip);
        else line!.byId.set(id, [trip]);
      }
    }
    this.lines.set(name, line);
    return line;
  }

  /** The days that can have trips out at a time. None once the schedule has ended. */
  private days(from: number, until: number) {
    return this.data.days.filter(([base]) => base <= until && base + DAY > from);
  }

  /**
   * The run that a prediction is for. Muni gives a trip that leaves after midnight the next day's date, though its
   * schedule counts it with the day before, so the day is the one whose times are nearest.
   */
  find(line: string, tripId: string, stopId: string, sequence: number | null, time: number): (Run & { /** When it is due at that stop. */ due: number }) | null {
    const id = number(tripId);
    let best: (Run & { due: number }) | null = null, off = FAR;
    for (const trip of (id && this.line(line)?.byId.get(Number(id))) || []) {
      const { stops } = trip.pattern;
      const i = sequence !== null && stops[sequence - 1] === stopId ? sequence - 1 : stops.indexOf(stopId);
      if (i < 0) continue;
      for (const [base, services] of this.days(time - FAR, time + FAR)) {
        if (!trip.services.some((s) => services.includes(s))) continue;
        const start = base + trip.start, due = start + trip.offsets[i]!, away = Math.abs(due - time);
        if (away < off) [best, off] = [{ trip, start, due }, away];
      }
    }
    return best;
  }

  /** The runs of a line that are out at some time between two others. */
  runs(name: string, from: number, until: number): Run[] {
    const out: Run[] = [];
    const days = this.days(from, until);
    for (const trip of days.length ? this.line(name)?.trips ?? [] : []) {
      for (const [base, services] of days) {
        const start = base + trip.start;
        if (start <= until && start + trip.offsets.at(-1)! >= from && trip.services.some((s) => services.includes(s))) out.push({ trip, start });
      }
    }
    return out;
  }

  /** Whether a run is that of a trip id on a date, YYYYMMDD or "" for any. Muni gives one after midnight either day's. */
  is(line: string, tripId: string, date: string, { trip, start }: Run): boolean {
    if (!this.line(line)?.byId.get(Number(number(tripId)))?.includes(trip)) return false;
    return !date || [start, start - trip.start + 43_200].some((t) => dates.format(t * 1000).replaceAll("-", "") === date);
  }

  /**
   * The run that Muni means by a trip id and a date, YYYYMMDD, when there is no time to go by. Its date is the one on
   * which the trip leaves, also after midnight: so it was for every trip in the feeds looked at, before and after it.
   */
  on(line: string, tripId: string, date: string): Run | null {
    const id = number(tripId);
    for (const trip of (id && date && this.line(line)?.byId.get(Number(id))) || []) {
      for (const [base, services] of this.data.days) {
        const start = base + trip.start;
        if (trip.services.some((s) => services.includes(s)) && dates.format(start * 1000).replaceAll("-", "") === date) return { trip, start };
      }
    }
    return null;
  }

  /** The stops of a trip, in order, when its stop number `sequence` is this one, or it just calls there if that isn't said. */
  stopsOf(line: string, tripId: string, stopId: string, sequence?: number): string[] | null {
    for (const { pattern: { stops } } of this.line(line)?.byId.get(Number(number(tripId))) ?? []) {
      if (sequence === undefined ? stops.includes(stopId) : stops[sequence - 1] === stopId) return stops;
    }
    return null;
  }

  names(): string[] {
    return Object.keys(this.data.lines);
  }
}
