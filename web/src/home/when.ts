// The time that a trip is for: now, to leave by, or to be there by. Days and clock times are San Francisco's, wherever
// the browser is.
import type { When } from "@tms/shared/city-planner";
import { clockAndHalf, twelve } from "./times";

/** What the rider has chosen so far. `day` is "2027-01-13", or "" without one, and `minute` counts from midnight. */
export type Choice = { mode: "now" | When["mode"]; day: string; minute: number };
export const MODES = { now: "Leave now", leave: "Leave by", arrive: "Arrive at" } as const;

const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
function wall(at: number) {
  const { year, month, day, hour, minute } = Object.fromEntries(parts.formatToParts(at * 1000).map((p) => [p.type, p.value]));
  return { day: `${year}-${month}-${day}`, minute: Number(hour) * 60 + Number(minute) };
}
export const dayOf = (at: number) => wall(at).day;
const noon = (day: string) => Date.parse(`${day}T12:00Z`);
export const real = (day: string) => /^\d{4}-\d\d-\d\d$/.test(day) && !Number.isNaN(noon(day));
/** The day some days from another one. Stays where no such day can be written. */
export function addDays(day: string, n: number): string {
  if (!real(day)) return day;
  const next = new Date(noon(day) + n * 86400_000);
  return next.getUTCFullYear() > 0 && next.getUTCFullYear() < 10000 ? next.toISOString().slice(0, 10) : day;
}
const named = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" });
const long = named({ weekday: "short", month: "short", day: "numeric" }), other = named({ weekday: "short", month: "short", day: "numeric", year: "numeric" }), short = named({ month: "short", day: "numeric" });
/** "Today", "Tomorrow" or "Wed, Jan 13", and what to do where it isn't a day. */
export function dayName(day: string, now: number): string {
  const today = dayOf(now);
  // A date field gives whatever is typed in it, such as the year 20275.
  if (!real(day)) return "Choose a date";
  return day === today ? "Today" : day === addDays(today, 1) ? "Tomorrow" : (day.slice(0, 4) === today.slice(0, 4) ? long : other).format(noon(day));
}
export const shortDay = (at: number) => short.format(noon(dayOf(at)));

/** Every moment that the clocks there show this: two in the hour that autumn repeats, none in the one that spring skips. */
function moments({ day, minute }: Choice): number[] {
  const utc = Date.parse(`${day}T00:00Z`) / 1000 + minute * 60;
  return [7, 8].map((hours) => utc + hours * 3600).filter((at) => { const w = wall(at); return w.day === day && w.minute === minute; });
}
/** Why it can't be searched for, or nothing. */
export function problem(choice: Choice, now: number): string {
  if (choice.mode === "now") return "";
  if (!real(choice.day)) return "Choose a date.";
  const [at, again] = moments(choice);
  if (at === undefined) return "The clocks skip this time on that day. Choose another.";
  if (again !== undefined) return "The clocks show this time twice on that day. Choose another.";
  return at < now ? "That time has passed. Choose a later one." : "";
}
/** None for now, or for one with a `problem`. */
export function whenOf(choice: Choice, now: number): When | undefined {
  return choice.mode === "now" || problem(choice, now) ? undefined : { mode: choice.mode, at: moments(choice)[0]! };
}
/** What the editor starts with: the time that is set, or the next quarter of an hour that is some way off. */
export function choiceOf(when: When | undefined, now: number): Choice {
  return { mode: when?.mode ?? "now", ...wall(when?.at ?? Math.ceil((now + 900) / 900) * 900) };
}
/** "Arrive at 5:43 PM". */
export const said = (when: When) => `${MODES[when.mode]} ${clockAndHalf(when.at)}`;

const two = (n: number) => String(n).padStart(2, "0");
/** The choices for the hour and the minute, as the rider's own clock has them, and how they read a time. */
export const clock = {
  hours: (): [number, string][] => Array.from({ length: twelve() ? 12 : 24 }, (_, i) => twelve() ? [i + 1, String(i + 1)] : [i, two(i)]),
  minutes: (): [number, string][] => Array.from({ length: 60 }, (_, i) => [i, two(i)]),
  of: (minute: number) => ({ hour: twelve() ? Math.floor(minute / 60) % 12 || 12 : Math.floor(minute / 60), minute: minute % 60, half: twelve() ? minute < 720 ? 0 : 1 : undefined }),
  /** `half` is 0 in the morning, and nothing where the hour says it. */
  at: (hour: number, minute: number, half?: number) => (half === undefined ? hour : hour % 12 + half * 12) * 60 + minute,
};
