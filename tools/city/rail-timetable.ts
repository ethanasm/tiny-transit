// Writes shared/data/rail-timetable.json: the trains' and streetcars' timetables for trips at a time that the rider
// picks, from each agency's GTFS. shared/src/city-timetable.ts reads it. Run it after the rail stops in
// shared/data/city-network.json change, and for each new schedule:
//
//   npx tsx tools/city/rail-timetable.ts SF.zip BA.zip CT.zip [BA-in-force.zip]
//
// BART's file for a new timetable only has the days from its start. Until then, add the one that is still in force,
// which BART keeps on its page for developers, as a fourth.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Run, runs } from "../../shared/src/city-lines";
import { distance, project } from "../../shared/src/city-places";
import type { Point } from "../../shared/src/city-planner";
import { callsKey, type RailTimetable, type Timetable } from "../../shared/src/city-timetable";
import { feedVersion, Gtfs } from "../gtfs/build-static";

/** Times are kept to ten seconds, as the buses' are. */
const STEP = 10;
const HALF = 45;
/** Map units between an agency's place for a stop and ours, about 120 m. BART's are of whole stations. */
const NEAR = 10;
type Row = Record<string, string | undefined>;

/** As `pack` in timetable.py. */
export function pack(numbers: number[]): string {
  const digit = (n: number) => String.fromCharCode(n + 35 + (n + 35 >= 92 ? 1 : 0));
  return numbers.map((n) => {
    if (n < 0) throw new Error("Only counts up");
    let text = "";
    for (; n >= HALF; n = Math.floor(n / HALF)) text += digit(HALF + n % HALF);
    return text + digit(n);
  }).join("");
}

const seconds = (clock: string) => clock.trim().split(":").reduce((sum, n) => sum * 60 + Number(n), 0);

/** Noon in San Francisco, less twelve hours: where GTFS counts a day's times from. */
export function dayStart(date: string): number {
  const noon = Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6), 12);
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hourCycle: "h23" }).format(noon));
  return noon / 1000 - hour * 3600;
}

/** Each date with its services. */
function serviceDays(g: Gtfs): [string, string[]][] {
  const days = new Map<string, Set<string>>();
  const on = (date: string) => days.get(date) ?? days.set(date, new Set()).get(date)!;
  const week = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  for (const c of g.rows("calendar") as Row[]) {
    for (let t = Date.UTC(+c.start_date!.slice(0, 4), +c.start_date!.slice(4, 6) - 1, +c.start_date!.slice(6)); ; t += 86400_000) {
      const day = new Date(t), date = day.toISOString().slice(0, 10).replaceAll("-", "");
      if (date > c.end_date!) break;
      if (c[week[day.getUTCDay()]!] === "1") on(date).add(c.service_id!);
    }
  }
  if (g.has("calendar_dates")) {
    for (const e of g.rows("calendar_dates") as Row[]) on(e.date!)[e.exception_type === "1" ? "add" : "delete"](e.service_id!);
  }
  return [...days].filter(([, s]) => s.size).sort(([a], [b]) => a < b ? -1 : 1).map(([date, s]) => [date, [...s].sort()]);
}

/** A trip's stops as places in the run's list, or as many as go the run's way. */
function along(run: Run, stops: { at: number; place: Point }[]): { index: number; at: number }[] {
  const out: { index: number; at: number; gap: number }[] = [];
  for (const { at, place } of stops) {
    let index = -1, gap = NEAR;
    run.calls.forEach((c, i) => {
      const d = distance(c, place);
      if (d < gap) [index, gap] = [i, d];
    });
    const last = out.at(-1);
    if (index < 0 || (last && index < last.index)) continue;
    // Two of the agency's stops at one of ours: the nearer is it.
    if (last?.index === index) {
      if (gap < last.gap) out[out.length - 1] = { index, at, gap };
    } else out.push({ index, at, gap });
  }
  return out;
}

export function compile(g: Gtfs, lineOf: (route: Row) => string): Timetable {
  const lines = new Map((g.rows("routes") as Row[]).map((r) => [r.route_id, lineOf(r)]));
  const ours = new Set(runs.map((r) => r.line));
  const trips = new Map((g.rows("trips") as Row[]).filter((t) => ours.has(lines.get(t.route_id!)!)).map((t) => [t.trip_id!, t]));
  const places = new Map((g.rows("stops") as Row[]).map((s) => [s.stop_id!, project(Number(s.stop_lat), Number(s.stop_lon))]));
  const calls = new Map<string, { order: number; at: number; place: Point; closed: boolean }[]>();
  g.each("stop_times", (r: Row) => {
    if (!trips.has(r.trip_id!)) return;
    const list = calls.get(r.trip_id!) ?? [];
    // No value means a regular stop, as 0 does.
    list.push({ order: Number(r.stop_sequence), at: seconds(r.departure_time!), place: places.get(r.stop_id!)!, closed: [r.pickup_type, r.drop_off_type].some((k) => k && k !== "0") });
    calls.set(r.trip_id!, list);
  });
  const days = serviceDays(g);
  const services = [...new Set(days.flatMap(([, s]) => s).filter((s) => [...trips.values()].some((t) => t.service_id === s)))].sort();
  type Pattern = { run: Run; destination: string; stops: number[]; trips: Map<string, [start: number, profile: string][]> };
  const patterns = new Map<string, Pattern>();
  for (const [id, stops] of calls) {
    const t = trips.get(id)!, line = lines.get(t.route_id!)!;
    if (!services.includes(t.service_id!)) continue;
    stops.sort((a, b) => a.order - b.order);
    if (stops.some((s, i) => s.closed && i && i < stops.length - 1)) throw new Error(`Riders can't always board or get off on trip ${id} of ${line}, and the planner doesn't know that`);
    const [best] = runs.filter((r) => r.line === line).map((run) => ({ run, at: along(run, stops) })).sort((a, b) => b.at.length - a.at.length);
    if (!best || best.at.length < 2) continue;
    const { run, at } = best, indexes = at.map((a) => a.index), steps = at.map((a) => Math.round(a.at / STEP));
    const destination = (t.trip_headsign ?? "").trim().replaceAll(" + ", " & ");
    const key = [line, run.direction, destination, ...indexes].join("|");
    const pattern = patterns.get(key) ?? patterns.set(key, { run, destination, stops: indexes, trips: new Map() }).get(key)!;
    const own = pattern.trips.get(t.service_id!) ?? [];
    own.push([steps[0]!, pack(steps.slice(1).map((s, i) => s - steps[i]!))]);
    pattern.trips.set(t.service_id!, own);
  }
  const out: Timetable = { version: feedVersion(g), days: days.map(([date, s]): [number, number[]] => [dayStart(date), s.map((x) => services.indexOf(x)).filter((i) => i >= 0)]).filter(([, s]) => s.length), lines: {} };
  for (const [, { run, destination, stops, trips: by }] of [...patterns].sort(([a], [b]) => a < b ? -1 : 1)) {
    const profiles = [...new Set([...by.values()].flat().map(([, p]) => p))];
    const starts = services.map((service) => {
      let last = 0;
      return pack((by.get(service) ?? []).sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1)).flatMap(([start, profile]) => {
        const since = start - last;
        last = start;
        return [since, profiles.indexOf(profile)];
      }));
    });
    const entry = out.lines[run.line] ??= { key: callsKey(run.line), runs: [] };
    entry.runs.push([run.direction, destination, stops, profiles, starts]);
  }
  return out;
}

/** A timetable with the days before it from the one that it follows, from `since` on. */
export function after(old: Timetable, next: Timetable, since: number): Timetable {
  const days = old.days.filter(([base]) => base >= since && base < next.days[0]![0]);
  const used = [...new Set(days.flatMap(([, s]) => s))].sort((a, b) => a - b), lines = structuredClone(next.lines);
  let own = 0;
  for (const [, s] of next.days) own = Math.max(own, ...s.map((i) => i + 1));
  for (const [line, { key, runs: all }] of Object.entries(old.lines)) {
    const entry = lines[line] ??= { key, runs: [] };
    for (const [direction, destination, stops, profiles, starts] of all) {
      const kept = used.map((i) => starts[i]!);
      if (kept.some(Boolean)) entry.runs.push([direction, destination, stops, profiles, [...new Array<string>(own).fill(""), ...kept]]);
    }
  }
  return { ...next, days: [...days.map(([base, s]): [number, number[]] => [base, s.map((i) => own + used.indexOf(i))]), ...next.days], lines };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [muni, bart, caltrain, now] = process.argv.slice(2);
  const trains = (file: string) => compile(new Gtfs(file), (r) => r.route_short_name!.split("-")[0]!);
  if (!caltrain) throw new Error("Usage: npx tsx tools/city/rail-timetable.ts SF.zip BA.zip CT.zip [the BA.zip until then]");
  const all: RailTimetable = {
    muni: compile(new Gtfs(muni!), (r) => r.route_id!),
    bart: now ? after(trains(now), trains(bart!), Date.now() / 1000 - 36 * 3600) : trains(bart!),
    caltrain: compile(new Gtfs(caltrain), () => "Caltrain"),
  };
  writeFileSync(new URL("../../shared/data/rail-timetable.json", import.meta.url), JSON.stringify(all));
  for (const [name, t] of Object.entries(all)) console.log(name, t.version, t.days.length, "days", Object.entries(t.lines).map(([l, { runs: r }]) => `${l} ${r.length}`).join(", "));
}
