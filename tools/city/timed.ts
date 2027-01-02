// Checks trips at a chosen time against the agencies' own GTFS files, read here without the app's timetables: every
// ride has to be one of theirs on that day, and no trip may leave later and still be there in time.
// Usage: npx tsx tools/city/timed.ts SF.zip BA.zip CT.zip [how many pairs of places]
import bus from "../../web/public/sf/bus.json";
import busTimes from "../../shared/data/city-timetable.json";
import railTimes from "../../shared/data/rail-timetable.json";
import { type BusRoute, type Leg, locate, type Place, type RailTimetable, setBuses, setRailTimetable, setTimetable, type Timetable, timedJourneys, type Trip } from "../../shared/src/city-planner";
import { doors } from "../../shared/src/city-doors";
import { runs } from "../../shared/src/city-lines";
import { distance, project } from "../../shared/src/city-places";
import { atStop } from "../../shared/src/city-trip";
import { PACE, walksFrom } from "../../shared/src/city-walk";
import { Gtfs } from "../gtfs/build-static";

type Row = Record<string, string | undefined>;
type Stop = { id: string; place: Place; rail: boolean; platform: number; doors: Place[] };
/** A trip on one date, in Unix seconds. */
type Service = { line: string; rail: boolean; stops: Stop[]; at: number[] };

const files = process.argv.slice(2, 5), PAIRS = Number(process.argv[5] ?? 40);
if (files.length < 3) throw new Error("Usage: npx tsx tools/city/timed.ts SF.zip BA.zip CT.zip [pairs]");
const railLines = new Map(runs.map(r => [r.line, r.mode]));
const feeds = files.map((file, i) => {
  const g = new Gtfs(file);
  const lines = new Map((g.rows("routes") as Row[]).map(r => [r.route_id!, i === 0 ? r.route_id! : i === 1 ? r.route_short_name!.split("-")[0]! : "Caltrain"]));
  const raw = new Map((g.rows("stops") as Row[]).map(s => [s.stop_id!, s]));
  const times = new Map<string, { order: number; at: number; stop: string }[]>();
  g.each("stop_times", (r: Row) => {
    const list = times.get(r.trip_id!) ?? [], [h, m, s] = r.departure_time!.trim().split(":").map(Number);
    list.push({ order: Number(r.stop_sequence), at: h! * 3600 + m! * 60 + s!, stop: r.stop_id! });
    times.set(r.trip_id!, list);
  });
  for (const list of times.values()) list.sort((a, b) => a.order - b.order);
  return { lines, raw, times, trips: g.rows("trips") as Row[], calendar: g.rows("calendar") as Row[], dates: g.has("calendar_dates") ? g.rows("calendar_dates") as Row[] : [] };
});

/** Unix seconds of a clock time in San Francisco, found by trying both offsets. */
function pacific(date: string, clock: string): number {
  for (const offset of ["-08:00", "-07:00"]) {
    const t = Date.parse(`${date}T${clock}${offset}`);
    if (new Date(t).toLocaleTimeString("en-GB", { timeZone: "America/Los_Angeles" }) === clock) return t / 1000;
  }
  throw new Error(`No ${clock} on ${date}`);
}
const stops = new Map<string, Stop>();
function stopOf(feed: number, id: string, line: string): Stop {
  const mode = railLines.get(line), key = `${feed}|${id}|${line}`;
  let stop = stops.get(key);
  if (!stop) {
    const s = feeds[feed]!.raw.get(id)!, at = project(Number(s.stop_lat), Number(s.stop_lon));
    // The station's entrances and stairs are the app's, as GTFS has none.
    const call = mode ? runs.filter(r => r.line === line).flatMap(run => run.calls.map(call => ({ run, call, gap: distance(call, at) }))).sort((a, b) => a.gap - b.gap)[0]! : undefined;
    const ours = call && call.gap < 10;
    const place = ours ? { ...call.call } : { ...at, name: `${id} ${s.stop_name}`, detail: "" };
    stops.set(key, stop = { id, place, rail: !!mode, platform: ours ? atStop(call.run, call.call) * 60 : 0, doors: ours ? doors(call.run, call.call) as Place[] : [] });
  }
  return stop;
}
const inCity = (feed: number, id: string) => {
  const s = feeds[feed]!.raw.get(id)!;
  // The map has no Bayshore station.
  return !s.stop_name!.startsWith("Bayshore Caltrain") && Number(s.stop_lat) > 37.7 && Number(s.stop_lat) < 37.84 && Number(s.stop_lon) < -122.36;
};
/** Everything that runs on a date. */
const days = new Map<string, Service[]>();
function servicesOn(date: string): Service[] {
  if (days.has(date)) return days.get(date)!;
  const plain = date.replaceAll("-", ""), weekday = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"][new Date(`${date}T12:00Z`).getUTCDay()]!;
  const zero = pacific(date, "12:00:00") - 12 * 3600, out: Service[] = [];
  feeds.forEach((f, i) => {
    const on = new Set(f.calendar.filter(c => c[weekday] === "1" && c.start_date! <= plain && c.end_date! >= plain).map(c => c.service_id!));
    for (const e of f.dates) if (e.date === plain) on[e.exception_type === "1" ? "add" : "delete"](e.service_id!);
    for (const t of f.trips) {
      const line = f.lines.get(t.route_id!)!;
      if (!on.has(t.service_id!) || (!railLines.has(line) && !bus.routes.some(r => r.line === line))) continue;
      const calls = f.times.get(t.trip_id!)!.filter(c => inCity(i, c.stop));
      out.push({ line, rail: railLines.has(line), stops: calls.map(c => stopOf(i, c.stop, line)), at: calls.map(c => zero + c.at) });
    }
  });
  days.set(date, out);
  return out;
}

setBuses(bus.routes as BusRoute[]);
setTimetable(busTimes as unknown as Timetable);
setRailTimetable(railTimes as unknown as RailTimetable);
const spots: [string, number, number][] = [
  ["Ferry Building", 37.7955, -122.3937], ["Union Square", 37.788, -122.4075], ["City Hall", 37.7793, -122.4193], ["Oracle Park", 37.7786, -122.3893],
  ["UCSF Parnassus", 37.7631, -122.4579], ["24th St Mission", 37.7523, -122.4184], ["Glen Park", 37.7331, -122.4338], ["Balboa Park", 37.7215, -122.4475],
  ["SF State", 37.7241, -122.4799], ["West Portal", 37.7404, -122.4661], ["Ocean Beach", 37.7604, -122.5087], ["Inner Richmond", 37.7811, -122.4642],
  ["Lands End", 37.7802, -122.5116], ["Marina Green", 37.8053, -122.4386], ["Coit Tower", 37.8024, -122.4058], ["Japantown", 37.7853, -122.4297],
  ["Castro", 37.7609, -122.435], ["Dogpatch", 37.7605, -122.3885], ["Bayview", 37.7344, -122.3909], ["Visitacion Valley", 37.7135, -122.4095],
  ["Caltrain 4th & King", 37.7766, -122.3949], ["Caltrain 22nd St", 37.7573, -122.3924], ["16th St Mission", 37.7651, -122.4197], ["Haight & Fillmore", 37.7721, -122.4302],
];
const places = spots.map(([name, lat, lon]): Place => ({ ...locate(lat, lon)!, name }));
// A weekday, a weekend, a holiday, a night that runs past midnight, and the early morning.
const when: [string, string][] = [["2027-01-13", "08:17:00"], ["2027-01-13", "17:43:00"], ["2027-01-16", "13:05:00"], ["2027-01-18", "09:31:00"], ["2027-01-17", "00:40:00"], ["2027-01-14", "05:25:00"]];
const now = pacific("2027-01-12", "12:00:00");

const clock = (t: number) => new Date(t * 1000).toLocaleTimeString("en-GB", { timeZone: "America/Los_Angeles" });
const before = (date: string) => new Date(Date.parse(`${date}T12:00Z`) - 86400_000).toISOString().slice(0, 10);
/** Seconds to the nearest ten, as the app keeps them. */
const near = (a: number, b: number) => Math.abs(a - b) <= 15;

function checkRides(trip: Trip, all: Service[], say: (what: string) => void) {
  for (const l of trip.legs.filter(l => l.kind === "ride")) {
    if (!l.scheduled || l.vehicleId || l.predicted || l.train) say(`${l.line} doesn't say that it is scheduled`);
    const on = l.path[0]!, off = l.path.at(-1)!;
    const real = all.some(s => s.line === l.line && s.at.some((t, i) => near(t, l.startAt!) && distance(s.stops[i]!.place, on) < 12 &&
      s.at.some((u, j) => j > i && near(u, l.endAt!) && distance(s.stops[j]!.place, off) < 12)));
    if (!real) say(`the agency has no ${l.line} from ${l.from} at ${clock(l.startAt!)} to ${l.to} at ${clock(l.endAt!)}`);
  }
  trip.legs.forEach((l, i) => {
    const last = trip.legs[i - 1];
    if (last && l.startAt! < last.endAt! - 1) say(`${l.line || "a walk"} begins before the one before ends`);
  });
}

/** The latest start after `floor` that gets there by `target`, over every ride and every change. */
function latest(from: Place, to: Place, target: number, all: Service[], floor: number): { leave: number; what: string } | undefined {
  const access = walksFrom(from), egress = walksFrom(to), ins = new Map<Stop, Leg | null>(), outs = new Map<Stop, Leg | null>();
  const walk = (stop: Stop, known: typeof ins, way: typeof access, reverse: boolean) => {
    if (!known.has(stop)) {
      const leg = way(stop.place, reverse, stop.doors);
      known.set(stop, leg && !stop.rail && leg.minutes > 12 ? null : leg);
    }
    return known.get(stop)!;
  };
  let best: { leave: number; what: string } | undefined;
  const better = (leave: number, what: string) => { if (leave > (best?.leave ?? floor)) best = { leave, what }; };
  const firsts: { s: Service; i: number; leave: number }[] = [], lasts: { s: Service; j: number }[] = [];
  for (const s of all) {
    if (s.at[0]! > target || s.at.at(-1)! < floor) continue;
    let leave = -Infinity, from = -1, end = -1;
    s.stops.forEach((stop, i) => {
      const out = s.at[i]! <= target ? walk(stop, outs, egress, true) : null;
      if (out && s.at[i]! + (out.metres < 12 ? 0 : stop.platform + out.metres / PACE * 60) <= target) {
        end = i;
        if (from >= 0) better(leave, `${s.line} ${s.stops[from]!.place.name} ${clock(s.at[from]!)} to ${stop.place.name} ${clock(s.at[i]!)}`);
      }
      const way = walk(stop, ins, access, false), own = way ? s.at[i]! - (way.metres < 12 ? 0 : way.minutes * 60 + stop.platform) : -Infinity;
      if (own > leave) [leave, from] = [own, i];
    });
    if (from >= 0 && leave > floor) firsts.push({ s, i: from, leave });
    if (end > 0) lasts.push({ s, j: end });
  }
  // Only what would beat the best so far is looked at, so the streets are searched for a few.
  for (const one of firsts.sort((a, b) => b.leave - a.leave)) {
    if (one.leave <= (best?.leave ?? floor)) break;
    for (const two of lasts) {
      if (two.s.line === one.s.line || two.s.at[two.j]! < one.s.at[one.i]!) continue;
      let found = false;
      for (let k = one.i + 1; k < one.s.stops.length && !found; k++) {
        for (let m = two.j - 1; m >= 0 && two.s.at[m]! > one.s.at[k]! && !found; m--) {
          const off = one.s.stops[k]!, on = two.s.stops[m]!, gap = distance(off.place, on.place) * 11;
          const both = one.s.rail && two.s.rail, same = both && gap < 2, spare = two.s.at[m]! - one.s.at[k]! - 120 - (same ? 0 : off.platform + on.platform);
          if (gap > (both ? 250 : 350) || gap / PACE * 60 > spare) continue;
          const way = same ? 0 : walksFrom(off.place)(on.place, false, on.doors)?.metres ?? Infinity;
          if (way > 600 || way / PACE * 60 > spare) continue;
          found = true;
          better(one.leave, `${one.s.line} ${one.s.stops[one.i]!.place.name} ${clock(one.s.at[one.i]!)} to ${off.place.name} ${clock(one.s.at[k]!)}, ${two.s.line} ${on.place.name} ${clock(two.s.at[m]!)} to ${two.s.stops[two.j]!.place.name} ${clock(two.s.at[two.j]!)}`);
        }
      }
      if (found) break;
    }
  }
  return best;
}

let agreed = 0, searches = 0, found = 0, trips = 0, wrong = 0, later = 0, longest = 0;
const took: number[] = [];
for (let n = 0; n < PAIRS; n++) {
  const from = places[n % places.length]!, to = places[(n * 7 + 5 + Math.floor(n / places.length) * 3) % places.length]!;
  if (from === to) continue;
  const [date, time] = when[n % when.length]!, at = pacific(date, time), all = [...servicesOn(before(date)), ...servicesOn(date)];
  for (const mode of ["leave", "arrive"] as const) {
    const start = performance.now(), { trips: list, missing } = timedJourneys(from, to, { mode, at }, [], now);
    took.push(performance.now() - start);
    searches++;
    if (list.length) found++;
    const say = (what: string) => { wrong++; console.log(`${from.name} to ${to.name}, ${mode} ${date} ${time}: ${what}`); };
    if (missing.length) say(`no timetable for ${missing}`);
    for (const t of list) {
      trips++;
      const first = t.legs[0]!.startAt!, last = t.legs.at(-1)!.endAt!;
      if (mode === "leave" ? first > at : last > at) say("is late");
      if (first < now) say("starts in the past");
      checkRides(t, all, say);
    }
    if (mode === "leave") continue;
    const ride = list.find(t => t.legs.some(l => l.kind === "ride")), own = ride?.legs[0]!.startAt ?? at - 3 * 3600;
    // Our stops are up to a minute's walk from the agency's own points.
    // The app's times are to ten seconds.
    const best = latest(from, to, at - 10, all, own - 1800);
    if (best && Math.abs(best.leave - own) <= 60) agreed++;
    if (best && best.leave > own + 60 && !(list[0] && list[0] !== ride)) {
      later++;
      longest = Math.max(longest, best.leave - own);
      console.log(`${from.name} to ${to.name}, ${mode} ${date} ${time}: ${ride ? `we leave ${clock(own)}` : "we have none"}, but ${clock(best.leave)} is possible by ${best.what}`);
    }
  }
}
took.sort((a, b) => a - b);
console.log(`${searches} searches, ${found} with trips, ${trips} trips, ${wrong} problems, ${later} with a later start possible (${Math.round(longest)} s at most), ${agreed} with the same latest start. Median ${took[took.length >> 1]!.toFixed(0)} ms, 95th ${took[Math.floor(took.length * 0.95)]!.toFixed(0)} ms.`);
