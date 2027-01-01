// Tries 200 trips across San Francisco with buses and trains, checks that each can be made, and times them.
// Usage: npx tsx tools/city/journeys.ts [--show]   It uses the recorded morning in web/public/demo/sf.json.
import bus from "../../web/public/sf/bus.json";
import demo from "../../web/public/demo/sf.json";
import timetable from "../../shared/data/city-timetable.json";
import { type BusRoute, journeys, locate, type Place, prepare, setBuses, setTimetable, type Timetable, type Trip, trips, type Vehicle } from "../../shared/src/city-planner";
import { problems } from "./journey-check";

const routes = bus.routes as BusRoute[];
setBuses(routes);
setTimetable(timetable as unknown as Timetable);

const places: [string, number, number][] = [
  ["Ferry Building", 37.7955, -122.3937], ["Salesforce Tower", 37.7897, -122.3969], ["Union Square", 37.788, -122.4075],
  ["City Hall", 37.7793, -122.4193], ["Oracle Park", 37.7786, -122.3893], ["Chase Center", 37.768, -122.3877],
  ["UCSF Parnassus", 37.7631, -122.4579], ["SF General", 37.7555, -122.4048], ["Dolores Park", 37.7596, -122.4269],
  ["24th St Mission", 37.7523, -122.4184], ["Bernal Heights", 37.7392, -122.4155], ["Glen Park", 37.7331, -122.4338],
  ["Balboa Park", 37.7215, -122.4475], ["City College", 37.7258, -122.4511], ["SF State", 37.7241, -122.4799],
  ["Stonestown", 37.7285, -122.4769], ["West Portal", 37.7404, -122.4661], ["SF Zoo", 37.7351, -122.5024],
  ["Ocean Beach", 37.7604, -122.5087], ["Inner Sunset", 37.764, -122.4664], ["de Young", 37.7715, -122.4687],
  ["Inner Richmond", 37.7811, -122.4642], ["Outer Richmond", 37.7799, -122.4937], ["Lands End", 37.7802, -122.5116],
  ["Presidio Main Post", 37.8005, -122.4586], ["Marina Green", 37.8053, -122.4386], ["Fort Mason", 37.8053, -122.4285],
  ["Fisherman's Wharf", 37.8081, -122.4157], ["Coit Tower", 37.8024, -122.4058], ["Chinatown", 37.7947, -122.4066],
  ["Nob Hill", 37.793, -122.4161], ["Japantown", 37.7853, -122.4297], ["Fillmore", 37.7886, -122.4337],
  ["Haight Ashbury", 37.77, -122.4469], ["Castro", 37.7609, -122.435], ["Noe Valley", 37.7513, -122.4311],
  ["Potrero Hill", 37.7601, -122.4009], ["Dogpatch", 37.7605, -122.3885], ["Bayview", 37.7344, -122.3909],
  ["Hunters Point", 37.7289, -122.3763], ["Visitacion Valley", 37.7135, -122.4095], ["Excelsior", 37.7247, -122.4275],
  ["Twin Peaks", 37.7525, -122.4476], ["Caltrain 4th & King", 37.7766, -122.3949], ["Caltrain 22nd St", 37.7573, -122.3924],
  ["Embarcadero", 37.7929, -122.397], ["Civic Center", 37.7797, -122.4139], ["16th St Mission", 37.7651, -122.4197],
];
const all = places.map(([name, lat, lon]): Place => ({ ...locate(lat, lon)!, name }));
const stations = all.filter(p => /Caltrain|Embarcadero|Civic|Mission|Glen|Balboa/.test(p.name));
const pairs: [Place, Place][] = [];
// Twenty along each of the busiest lines, to a station one way and from one the other.
for (const line of ["38R", "14R", "22", "49"]) {
  const stops = routes.find(r => r.line === line)!.stops!.filter(s => !s.variant);
  for (let i = 0; i < 20; i++) {
    const at = stops[Math.floor((i + 0.5) * stops.length / 20)]!, station = stations[i % stations.length]!;
    const place = { name: `near ${at.name}`, detail: "", x: at.x + 1.5, y: at.y + 1 };
    pairs.push(i % 2 ? [station, place] : [place, station]);
  }
}
for (let i = 0; pairs.length < 200; i++) pairs.push([all[i % all.length]!, all[(i * 7 + 11 + Math.floor(i / all.length) * 5) % all.length]!]);

/** The recording as the page gets it: the first frame whole, then what changed. */
const vehicles = demo.frames[0]!.changed.concat(demo.frames[0]!.upcoming as never) as unknown as Vehicle[];
const now = demo.recordedAt;
/** What an app does between loading the planner and the first search. `--cold` leaves it out. */
let longest = 0, ready = 0;
if (!globalThis.process?.argv.includes("--cold")) {
  for (const steps = prepare(true);;) {
    const start = performance.now(), { done } = steps.next(), took = performance.now() - start;
    ready += took;
    longest = Math.max(longest, took);
    if (done) break;
  }
}
const cold: number[] = [], warm: number[] = [], bad: string[] = [], lines = new Map<string, number>();
const found: { from: string; to: string; trips: Trip[] }[] = [];
let faster = 0, only = 0, saved = 0;
for (const again of [false, true]) {
  for (const [from, to] of pairs) {
    const start = performance.now(), result = journeys(from, to, vehicles, now), took = performance.now() - start;
    if (!again) {
      cold.push(took);
      continue;
    }
    warm.push(took);
    found.push({ from: from.name, to: to.name, trips: result });
    bad.push(...problems(from, to, result, vehicles, now, routes, timetable as unknown as Timetable).map(p => `${from.name} to ${to.name}: ${p}`));
    for (const t of result) for (const l of t.legs) if (l.kind === "ride") lines.set(l.line, (lines.get(l.line) ?? 0) + 1);
    const train = trips(from, to, vehicles, now);
    const quick = (list: Trip[]) => Math.min(Infinity, ...list.map(t => t.minutes));
    if (!train.length) only += result.length ? 1 : 0;
    else if (quick(result) < quick(train)) {
      faster++;
      saved += quick(train) - quick(result);
    }
  }
}
const at = (list: number[], q: number) => list.slice().sort((a, b) => a - b)[Math.floor(q * list.length)]!.toFixed(1);
const every = found.flatMap(f => f.trips);
const rides = every.flatMap(t => t.legs.filter(l => l.kind === "ride"));
console.log(`${pairs.length} pairs, ${every.length} trips, ${found.filter(f => !f.trips.length).length} pairs with none`);
console.log(`${every.filter(t => t.legs.some(l => l.mode === "bus")).length} with a bus, ${every.filter(t => new Set(t.legs.filter(l => l.kind === "ride").map(l => l.mode === "bus")).size > 1).length} with a bus and a train, ${rides.filter(l => l.scheduled).length} of ${rides.length} rides from the timetable`);
console.log(`Quicker than by train alone: ${faster} pairs, by ${(saved / faster).toFixed(0)} minutes on average; only by bus: ${only}`);
console.log(`Getting ready: ${ready.toFixed(0)} ms, ${longest.toFixed(1)} at once. The very first search: ${cold[0]!.toFixed(0)} ms`);
console.log(`First time: median ${at(cold, 0.5)} ms, p95 ${at(cold, 0.95)}, slowest ${at(cold, 0.999)}. Again: median ${at(warm, 0.5)}, p95 ${at(warm, 0.95)}`);
console.log(["38R", "14R", "22", "49"].map(l => `${l}: ${lines.get(l) ?? 0} rides`).join(", "));
console.log(bad.length ? `${bad.length} PROBLEMS\n${bad.slice(0, 20).join("\n")}` : "Every trip can be made");
if (process.argv.includes("--show")) {
  for (const { from, to, trips } of found.filter((_, i) => i % 13 === 0)) {
    console.log(`\n${from} -> ${to}`);
    for (const t of trips) console.log(`  ${t.minutes} min, ${t.walking} on foot: ${t.legs.map(l => l.kind === "walk" ? `walk ${l.minutes}` : `${l.line} ${l.from} > ${l.to} (${Math.round((l.startAt! - now) / 60)}-${Math.round((l.endAt! - now) / 60)}${l.scheduled ? " sched" : ""}${l.margin === undefined ? "" : `, ${l.margin}s spare`})`).join(", ")}`);
  }
}
if (bad.length) process.exitCode = 1;
