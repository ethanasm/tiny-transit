// Moves the recorded demo's bus times to changed stop lists. The times are packed by a stop's place in its
// line's list, so a new bus.json leaves them unreadable.
//   npm run rekey:demo -- [commit]   after rebuilding bus.json and sf-bus-stops.json
// The demo in the working tree must match the lists in that commit (HEAD unless given).
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { type BusTimes, goesOn, packTimes, stopsKey, unpackTimes } from "../shared/src/city-bus-times";

interface Route { line: string; stops?: { name: string; direction: number; variant?: boolean }[] }
interface Lists { routes: Route[]; codes: Record<string, string[]> }
type Trip = { due?: BusTimes };

const BUS = "web/public/sf/bus.json";
const CODES = "worker/src/sf-bus-stops.json";
const DEMO = "web/public/demo/sf.json";
const commit = process.argv[2] ?? "HEAD";
const lists = (read: (path: string) => string): Lists => ({ routes: JSON.parse(read(BUS)).routes, codes: JSON.parse(read(CODES)) });
const was = lists((path) => execFileSync("git", ["show", `${commit}:${path}`], { encoding: "utf8", maxBuffer: 1e8 }));
const now = lists((path) => readFileSync(path, "utf8"));

/** A line's stops, each by its code, direction and which visit it is: a loop calls at one twice. */
function stops({ routes, codes }: Lists, line: string) {
  const list = routes.find((r) => r.line === line)?.stops ?? [];
  const visits = new Map<string, number>();
  const ids = list.map((s, i) => {
    const stop = `${codes[line]?.[i]} ${s.direction}`;
    visits.set(stop, (visits.get(stop) ?? 0) + 1);
    return `${stop} ${visits.get(stop)}`;
  });
  return { key: stopsKey(list), ids };
}

const count = { kept: 0, moved: 0, dropped: 0 };
function move(line: string, trip: Trip): void {
  if (!trip.due) return;
  const [a, b] = [stops(was, line), stops(now, line)];
  const times = unpackTimes(a.key, trip.due);
  if (!times) throw new Error(`${line}'s times don't match its stops in ${commit}`);
  if (a.key === b.key) return void count.kept++;
  const to = times.map(({ index, at }) => ({ at, index: b.ids.indexOf(a.ids[index]!) }));
  if (to.every(({ index }, i) => index > (to[i - 1]?.index ?? -1))) {
    trip.due = packTimes(b.key, to, goesOn(trip.due));
    count.moved++;
  } else {
    delete trip.due;
    count.dropped++;
  }
}

const demo = JSON.parse(readFileSync(DEMO, "utf8")) as { frames: { changed: (Trip & { line: string; later?: Trip })[] }[] };
for (const { changed } of demo.frames) for (const bus of changed) for (const trip of [bus, bus.later ?? {}]) move(bus.line, trip);
writeFileSync(DEMO, JSON.stringify(demo));
console.log(count);
