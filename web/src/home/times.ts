// What the home, a stop and one way from it say about departures. Live times, estimates and the timetable stay apart.
// The iPhone's rules are the same: PhoneStops.swift.
import { liveSeconds } from "@tms/shared";
import type { Arrival, NearbyStop, Point } from "@tms/shared/city-planner";
import type { Fix } from "../map/sf";
import { shortSign } from "../ui/departures";
import { BART_BADGES, clockTime, isLive } from "../ui/format";

export type Feed = "muni" | "bart" | "caltrain";
export const feedOf = (line: string): Feed => line === "Caltrain" ? "caltrain" : BART_BADGES.has(line) ? "bart" : "muni";

/** A feed that stopped answering this many seconds ago says nothing about now. */
export const PATIENCE = 60;
/** Seconds without an answer that a page stands, and how much older than on the map a report may be. */
export interface Allowance { silence: number; age: number }

/** What the line under a title says about the times below it. Ages are in seconds. */
export type Status = { is: "live" | "estimated"; age: number } | { is: "quiet"; checked: number } | { is: "old"; last?: number };

/** Which agencies' times are recent enough to show as minutes. */
export class Fresh {
  /** When each agency last reported anything, in Unix seconds. */
  private readonly reported = new Map<Feed, number>();

  /** `answered` is when the server last did. */
  constructor(vehicles: readonly Pick<Fix, "line" | "time">[], readonly now: number, private readonly answered?: number,
    private readonly stale?: { muni: boolean; bart: boolean }, private readonly allow: Allowance = { silence: PATIENCE, age: 0 }) {
    for (const { line, time } of vehicles) this.reported.set(feedOf(line), Math.max(this.reported.get(feedOf(line)) ?? 0, time));
  }

  private get answers() { return this.answered !== undefined && this.now - this.answered < this.allow.silence; }

  has(line: string): boolean {
    const feed = feedOf(line), time = this.reported.get(feed);
    if (!this.answers || time === undefined || (feed !== "caltrain" && this.stale?.[feed])) return false;
    return this.now - time < liveSeconds(line) + this.allow.age;
  }

  status(rows: readonly Row[]): Status {
    const last = (times: (number | undefined)[]) => {
      const known = times.filter((t) => t !== undefined);
      return known.length ? { last: Math.max(...known) } : {};
    };
    const lines = [...new Set(rows.map((r) => r.line))];
    if (lines.length && !lines.some((l) => this.has(l))) return { is: "old", ...last(lines.map((l) => this.reported.get(feedOf(l)))) };
    if (!this.answers) return { is: "old", ...last([...this.reported.values()]) };
    for (const is of ["live", "estimated"] as const) {
      const feeds = new Set(rows.filter((r) => r.times.some((t) => tone(t) === is)).map((r) => feedOf(r.line)));
      // The oldest of the agencies that the times are from, so that none is older than it says.
      if (feeds.size) return { is, age: Math.max(0, ...[...feeds].map((f) => this.now - (this.reported.get(f) ?? this.now))) };
    }
    return { is: "quiet", checked: Math.max(0, this.now - this.answered!) };
  }
}

/** BART's times and those worked out from where a vehicle is are estimates, never live. */
export const tone = (a: Arrival) => a.scheduled ? "scheduled" : isLive(a) ? "live" : "estimated";

const pacificHour = new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: "America/Los_Angeles" });
export const half = (t: number) => Number(pacificHour.format(new Date(t * 1000))) % 24 < 12 ? "AM" : "PM";
/** "9:48 AM", in San Francisco. */
export const clockAndHalf = (t: number) => `${clockTime(t)} ${half(t)}`;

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
 * When to set off for the first of the two listed that the rider can still walk to. Further off than an hour, it says
 * nothing. It counts in the whole minutes that the page shows, so that a 5 minute walk never catches what is 4 minutes off.
 */
function setOff({ times, ready }: Row, now: number): { for: Arrival; minutes: number } | undefined {
  if (!ready) return;
  const walk = Math.max(1, Math.round(ready));
  for (const a of times.slice(0, 2)) {
    const minutes = (a.scheduled ? Math.floor((a.at - now) / 60) : a.minutes) - walk;
    if (minutes >= 0) return minutes <= 60 ? { for: a, minutes } : undefined;
  }
}
const about = (a: Arrival) => tone(a) === "estimated";

/**
 * Under the destination: what kind of time the first is, the one after, and with `now` when to set off. That stands
 * beside the one that it is for, as the first can be too soon to walk to.
 */
export function note(row: Row, now?: number): string {
  const [first, next] = row.times, leave = now === undefined ? undefined : setOff(row, now);
  if (!first) return "No prediction";
  const going = (a: Arrival | undefined) => !leave || leave.for !== a ? [] : [leave.minutes ? `leave in ${about(a) ? "~" : ""}${leave.minutes} min` : "leave now"];
  const { number, unit } = next ? large(next) : { number: "", unit: "" };
  const later = !next || first.scheduled ? [] : [next.scheduled ? `${clockTime(next.at)} scheduled` : `then ${`${number} ${unit}`.trim().toLowerCase()}`, ...going(next)];
  // Where there is a time to leave, its "~" says that it is an estimate, as the large one's does.
  const kind = first.scheduled ? ["scheduled"] : about(first) && !(leave?.for === first && leave.minutes) ? ["estimated"] : [];
  const text = [...kind, ...going(first), ...later].join(" · ");
  return text && text[0]!.toUpperCase() + text.slice(1);
}
/** The same for a screen reader: ", leave in about 2 minutes", and which one for, if not the first. */
export function spokenLeave(row: Row, now: number): string {
  const leave = setOff(row, now);
  if (!leave || (leave.for !== row.times[0] && row.times[0]!.scheduled)) return "";
  const { minutes } = leave, later = leave.for === row.times[0] ? "" : " for the second";
  return (minutes ? `, leave in ${about(leave.for) ? "about " : ""}${minutes} ${minutes === 1 ? "minute" : "minutes"}` : ", leave now") + later;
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

const UNDERGROUND = new Set(["Embarcadero", "Montgomery", "Powell", "Civic Center", "Van Ness", "Church", "Castro", "Forest Hill",
  "Chinatown – Rose Pak", "Union Square/Market", "Yerba Buena/Moscone"]);
/** Minutes from the street down to the platform, as the planner counts them: `atStop`, which a test holds this to. The J stops on the street at Church. */
export const toPlatform = ({ line, mode }: Pick<Row, "line" | "mode">, stop: string) =>
  mode === "bart" || (mode === "metro" && UNDERGROUND.has(stop) && !(line === "J" && stop === "Church")) ? 1 : 0;

/** A stop in the home's list. */
export interface ListedStop extends Point {
  name: string;
  walk: number;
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
    const rows = rowsFor([...lines.flatMap((l) => l.times), ...live], here, fresh, 2, shown)
      .map((r) => ({ ...r, ready: walk + toPlatform(r, name) }));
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
