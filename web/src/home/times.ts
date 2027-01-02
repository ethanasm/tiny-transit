// What the home, a stop and one way from it say about departures. Live times, estimates and the timetable stay apart.
// The iPhone's rules are the same: PhoneStops.swift.
import { liveSeconds } from "@tms/shared";
import type { Arrival, NearbyStop, Point } from "@tms/shared/city-planner";
import { type MapAgency, busAgency } from "../map/agencies";
import type { Fix } from "../map/sf";
import { shortSign } from "../ui/departures";
import { BART_BADGES, clockTime as twelveHour, isLive } from "../ui/format";

export type Feed = "muni" | "bart" | "caltrain";
export const feedOf = (line: string): Feed => line === "Caltrain" ? "caltrain" : BART_BADGES.has(line) ? "bart" : "muni";

/** A feed that stopped answering this many seconds ago says nothing about now. */
export const PATIENCE = 60;
/** Seconds without an answer that a page stands, and how much older than on the map a report may be. */
export interface Allowance { silence: number; age: number }

/** What the line under a title says about the times below it. Ages are in seconds. */
export type Status = { is: "live" | "estimated"; age: number } | { is: "quiet"; checked: number } | { is: "old"; last?: number };

// Regional buses report separately. A Muni outage doesn't age their positions or vice versa.
const reportingAgency = (line: string): MapAgency => {
  const feed = feedOf(line);
  return feed === "muni" ? busAgency(line) : feed;
};

/** Which agencies' times are recent enough to show as minutes. */
export class Fresh {
  /** When each agency last reported anything, in Unix seconds. */
  private readonly reported = new Map<MapAgency, number>();

  /** `answered` is when the server last did. */
  constructor(vehicles: readonly Pick<Fix, "line" | "time">[], readonly now: number, private readonly answered?: number,
    private readonly stale?: { muni: boolean; bart: boolean }, private readonly allow: Allowance = { silence: PATIENCE, age: 0 }) {
    for (const { line, time } of vehicles) {
      const agency = reportingAgency(line);
      this.reported.set(agency, Math.max(this.reported.get(agency) ?? 0, time));
    }
  }

  private get answers() { return this.answered !== undefined && this.now - this.answered < this.allow.silence; }

  has(line: string): boolean {
    const feed = reportingAgency(line), time = this.reported.get(feed);
    if (!this.answers || time === undefined || ((feed === "muni" || feed === "bart") && this.stale?.[feed])) return false;
    return this.now - time < liveSeconds(line) + this.allow.age;
  }

  status(rows: readonly Row[]): Status {
    const last = (times: (number | undefined)[]) => {
      const known = times.filter((t) => t !== undefined);
      return known.length ? { last: Math.max(...known) } : {};
    };
    const lines = [...new Set(rows.map((r) => r.line))];
    if (lines.length && !lines.some((l) => this.has(l))) return { is: "old", ...last(lines.map((l) => this.reported.get(reportingAgency(l)))) };
    if (!this.answers) return { is: "old", ...last([...this.reported.values()]) };
    for (const is of ["live", "estimated"] as const) {
      const feeds = new Set(rows.filter((r) => r.times.some((t) => tone(t) === is)).map((r) => reportingAgency(r.line)));
      // The oldest of the agencies that the times are from, so that none is older than it says.
      if (feeds.size) return { is, age: Math.max(0, ...[...feeds].map((f) => this.now - (this.reported.get(f) ?? this.now))) };
    }
    return { is: "quiet", checked: Math.max(0, this.now - this.answered!) };
  }
}

/** BART's times and those worked out from where a vehicle is are estimates, never live. */
export const tone = (a: Arrival) => a.scheduled ? "scheduled" : isLive(a) ? "live" : "estimated";

const pacificHour = new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: "America/Los_Angeles" });
const pacificClock = new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "America/Los_Angeles" });
let own = false;
/** Goes by the rider's own clock, which can have 24 hours. Together with the choice of a time. */
export function ridersClock(on: boolean) { own = on; }
/** Whether times go to twelve. */
export const twelve = () => !own || new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12 !== false;
/** Empty on a clock with 24 hours. */
export const half = (t: number) => !twelve() ? "" : Number(pacificHour.format(new Date(t * 1000))) % 24 < 12 ? "AM" : "PM";
/** "9:48", or "09:48" on a clock with 24 hours. */
export const clockTime = (t: number) => twelve() ? twelveHour(t) : pacificClock.format(new Date(t * 1000));
/** "9:48 AM", in San Francisco. */
export const clockAndHalf = (t: number) => `${clockTime(t)} ${half(t)}`.trim();

/** How long ago, in words. */
export const ago = (seconds: number) => seconds < 60 ? `${Math.max(0, Math.floor(seconds))}s ago` : `${Math.floor(seconds / 60)} min ago`;

/** The large time on a row: minutes, or the clock for a timetable's. */
export function large(a: Arrival): { number: string; unit: string; clock: boolean } {
  if (a.scheduled) return { number: clockTime(a.at), unit: half(a.at), clock: true };
  if (a.minutes === 0) return { number: "Now", unit: "", clock: false };
  return { number: (tone(a) === "estimated" ? "~" : "") + a.minutes, unit: "min", clock: false };
}
export function spoken(a: Arrival): string {
  if (a.scheduled) return `scheduled at ${clockAndHalf(a.at)}`;
  if (a.minutes === 0) return "now";
  return `${tone(a) === "estimated" ? "about " : ""}${a.minutes} ${a.minutes === 1 ? "minute" : "minutes"}`;
}

/** One line one way from a stop, with its next departures. */
export interface Row {
  /** Stays the same across refreshes. */
  key: string;
  line: string;
  mode: string;
  sign: string;
  /** As an arrival has it. */
  direction: number;
  /** Soonest first. Empty when there is nothing recent to say. */
  times: Arrival[];
  /** Minutes on foot from the rider to where it stops, where that is known. */
  ready?: number;
}

/**
 * When to set off for the first of those listed that the rider can still walk to. Further off than an hour, it says
 * nothing. It counts in the whole minutes that the page shows, so that a 5 minute walk never catches what is 4 minutes off.
 */
function setOff({ times, ready }: Row, now: number): { index: number; minutes: number } | undefined {
  if (ready === undefined) return;
  for (const [index, a] of times.entries()) {
    const left = Math.floor((a.at - now) / 60);
    // An estimate is shown rounded up, and nobody is told to come late.
    const minutes = (a.scheduled ? left : Math.min(a.minutes, left)) - ready;
    if (minutes >= 0) return minutes <= 60 ? { index, minutes } : undefined;
  }
}
const about = (a: Arrival) => tone(a) === "estimated";
const inWords = (a: Arrival) => {
  const { number, unit } = large(a);
  return `${number} ${unit}`.trim().toLowerCase();
};

/**
 * Under the destination: what kind of time the first is, the one after, and with `now` when to set off. That stands
 * after the one that it is for, as the first ones can be too soon to walk to.
 */
export function note(row: Row, now?: number): string {
  const [first, next] = row.times, leave = now === undefined ? undefined : setOff(row, now);
  if (!first) return "No prediction";
  const target = leave && row.times[leave.index]!;
  const going = leave ? [leave.minutes ? `leave in ${about(target!) ? "~" : ""}${leave.minutes} min` : "leave now"] : [];
  // Where there is a time to leave, its "~" says that it is an estimate, as the large one's does.
  const kind = first.scheduled ? ["scheduled"] : about(first) && !(leave?.index === 0 && leave.minutes) ? ["estimated"] : [];
  const then = !next ? "" : next.scheduled ? `${clockTime(next.at)} scheduled` : `then ${inWords(next)}`;
  const parts = leave?.index === 0 ? [...kind, ...going, first.scheduled ? "" : then]
    : !leave ? [...kind, first.scheduled ? "" : then]
    : first.scheduled ? [...kind, target!.scheduled ? clockTime(target!.at) : `then ${inWords(target!)}`, ...going]
    : [...kind, then + (leave.index > 1 ? `, ${target!.scheduled ? `${clockTime(target!.at)} scheduled` : inWords(target!)}` : ""), ...going];
  const text = parts.filter(Boolean).join(" · ");
  return text && text[0]!.toUpperCase() + text.slice(1);
}
/** The same for a screen reader, which hears of two departures before it: ", leave in about 2 minutes for the first". */
export function spokenLeave(row: Row, now: number): string {
  const leave = setOff(row, now);
  if (!leave) return "";
  const { index, minutes } = leave, target = row.times[index]!;
  const which = row.times.length < 2 ? "" : index < 2 ? ` for the ${["first", "second"][index]}` : ` for the one ${target.scheduled ? "" : "in "}${spoken(target)}`;
  return (minutes ? `, leave in ${about(target) ? "about " : ""}${minutes} ${minutes === 1 ? "minute" : "minutes"}` : ", leave now") + which;
}

/** The timetable writes "Fisherman`s Wharf". */
const signOf = (a: Arrival) => shortSign(a.destination).replaceAll("`", "'");
const wayOf = (a: Arrival) => `${a.line}:${a.direction}`;
const inOrder = new Intl.Collator("en", { numeric: true });

/**
 * Every line each way, in an order that the times don't change. Minutes that are no longer recent are left out, and the
 * timetable's buses come after the rest. `elsewhere` has the lines that another stop in the list shows, which get no
 * row here for the timetable alone.
 */
export function rowsFor(arrivals: readonly Arrival[], planned: readonly Arrival[], fresh: Fresh, limit: number, elsewhere?: ReadonlySet<string>): Row[] {
  const rows = new Map<string, Row>();
  const row = (a: Arrival) => {
    const sign = signOf(a), key = `${a.line}:${a.direction}:${sign}`;
    if (!rows.has(key)) rows.set(key, { key, line: a.line, mode: a.mode, sign, direction: a.direction, times: [] });
    return rows.get(key)!;
  };
  for (const a of arrivals) {
    const { times } = row(a);
    if (a.scheduled || fresh.has(a.line)) times.push(a);
  }
  for (const a of planned) {
    if (rows.has(`${a.line}:${a.direction}:${signOf(a)}`) || !elsewhere?.has(wayOf(a))) row(a).times.push(a);
  }
  for (const r of rows.values()) r.times = r.times.sort((a, b) => a.at - b.at).slice(0, limit);
  return [...rows.values()].sort((a, b) => inOrder.compare(a.line, b.line) || b.direction - a.direction || inOrder.compare(a.sign, b.sign));
}

/** A stop in the home's list. */
export interface ListedStop extends Point {
  name: string;
  /** Minutes on foot from the rider. Left out while nobody knows where they are. */
  walk?: number;
  rows: Row[];
}

/**
 * `planned` has a list for each stop, in the same order. A line can be in the timetable here and in no stop's live times,
 * as its nearest stop is one that isn't listed. `board` has what is live for it at this one, by the stop's index.
 */
export function listStops(stops: readonly NearbyStop[], planned: readonly Arrival[][], fresh: Fresh, board: (i: number) => readonly Arrival[]): ListedStop[] {
  const shown = new Set(stops.flatMap((s) => s.lines.flatMap((l) => l.times)).map(wayOf));
  return stops.map(({ name, x, y, walk, lines }, i) => {
    const here = planned[i] ?? [];
    const missing = new Set(here.map(wayOf).filter((w) => !shown.has(w)));
    const live = missing.size ? board(i).filter((a) => missing.has(wayOf(a))) : [];
    const rows = rowsFor([...lines.flatMap((l) => l.times), ...live], here, fresh, 3, shown);
    for (const a of here) shown.add(wayOf(a));
    return { name, x, y, walk, rows };
  }).filter((s) => s.rows.length);
}

export type Way = "north" | "east" | "south" | "west";
export const bound = (way: Way) => `${way[0]!.toUpperCase()}${way.slice(1)}bound`;
/** Degrees clockwise from up, to the nearest of four. */
export const wayFor = (angle: number): Way => (["north", "east", "south", "west"] as const)[Math.round((((angle % 360) + 360) % 360) / 90) % 4]!;

/** An arrival's direction has inbound first, but on BART, Caltrain and the T. The routes' is the feed's. */
export const routeDirection = (line: string, mode: string, direction: number) =>
  mode === "bart" || mode === "train" || line === "T" ? direction : 1 - direction;

/** Map units. A line whose nearest call is further than this doesn't stop here. */
export const HERE = 30;

/** Degrees clockwise from up that a bus goes on from a stop. `calls` are its stops one way, in order. */
export function heading(calls: readonly (Point & { name: string })[], stop: Point & { name: string }): number | undefined {
  if (calls.length < 2) return;
  const gaps = calls.map((c) => Math.hypot(c.x - stop.x, c.y - stop.y) + (c.name === stop.name ? 0 : 8));
  if (Math.min(...gaps) > HERE) return;
  const i = Math.min(gaps.indexOf(Math.min(...gaps)), calls.length - 2);
  const a = calls[i]!, b = calls[i + 1]!;
  return Math.atan2(b.x - a.x, a.y - b.y) * 180 / Math.PI;
}

type Named = Point & { name: string };
export const byName = (stop: Named) => `${stop.name}@${stop.x},${stop.y}`;
/** Only what says which stop it is, for the browser's history. */
export const keptStop = ({ name, x, y }: Named): Named => ({ name, x, y });
