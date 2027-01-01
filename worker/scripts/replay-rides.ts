// When shared ride links would have ended, on recorded Muni feeds, against when the vehicle came to the stop:
//   npx tsx worker/scripts/replay-rides.ts <folder>
// with pairs of files named <time>-muni-trips.pb.gz and <time>-muni-positions.pb.gz in it, minutes apart. It makes a
// link for every stop due in 3 to 20 minutes, from every third pair. "Without positions" goes by the predictions
// alone, as the first version did. A link ends too soon when the vehicle says afterwards that the stop is still
// ahead, or when Muni's predictions do and the vehicle hasn't said that it came. (They go on for a vehicle that waits
// at the end of the line.) With positions, "still open though it had come" is 0 by design: one report says both.
import { readdirSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { decodeFeed } from "../../shared/src/gtfsrt";
import { along, placesOf } from "../src/muni-place";
import { MuniSchedule, type ScheduleData } from "../src/muni-schedule";
import { callAt, callsOf, progress, type Ride } from "../src/ride";
import { cityTrips } from "../src/sf-predictions";

const folder = process.argv[2];
if (!folder) throw new Error("usage: replay-rides.ts <folder of recorded feeds>");
const feeds = (kind: string) => readdirSync(folder).filter((f) => f.endsWith(`-muni-${kind}.pb.gz`)).sort()
  .map((f) => decodeFeed(new Uint8Array(gunzipSync(readFileSync(`${folder}/${f}`)))));
const schedule = new MuniSchedule(JSON.parse(readFileSync(new URL("../src/muni-schedule.json", import.meta.url), "utf8")) as ScheduleData);

const trips = feeds("trips").map((f) => ({ at: f.timestamp, by: new Map(cityTrips(f).map((t) => [`${t.tripId}/${t.vehicleId}`, t])) }));
const positions = feeds("positions").map((f) => {
  const places = placesOf(f);
  return { at: f.timestamp, by: new Map<string, { trip?: string; time: number; place?: (typeof places)[string] }>(f.entities.flatMap(({ vehicle: v }) => (v ? [[`muni:${v.vehicleId}`, { trip: v.trip?.tripId, time: v.timestamp ?? f.timestamp, place: places[`muni:${v.vehicleId}`] }] as const] : []))) };
});
/** The server has each feed some seconds after it is made. */
const DELAY = 10;
const latest = <T extends { at: number }>(list: T[], now: number) => list.findLast(({ at }) => at + DELAY <= now);
const end = Math.min(trips.at(-1)!.at, positions.at(-1)!.at) + 60;

const names = ["without positions", "with positions"] as const;
const count = { links: 0, refused: 0 };
const results = names.map(() => ({ ended: 0, "too soon, by the vehicle": 0, "too soon, by the predictions": 0, "still open though it had come": 0 }));
for (let n = 0; n + 4 < trips.length; n += 3) {
  for (const [key, t] of trips[n]!.by) {
    const start = Math.max(trips[n]!.at, positions[n]!.at) + 2 * DELAY;
    /** What its own word says of a stop: 1 for made, -1 for still ahead. */
    const says = (p: (typeof positions)[number] | undefined, here: (s: { name: string; index?: number }) => boolean) => {
      const v = p?.by.get(t.vehicleId), found = v?.trip === t.tripId ? along(v.place ?? null, t.line, t.direction, t.tripId, schedule) : null;
      return found?.made.some(here) ? 1 : found?.left.some(here) ? -1 : 0;
    };
    if (latest(positions, start)?.by.get(t.vehicleId)?.trip !== t.tripId) continue;
    for (const c of callsOf(t) ?? []) {
      if (c.at - start < 180 || c.at - start > 1200) continue;
      const here = (s: { name: string; index?: number }) => s.name === c.name && s.index === c.index;
      if (says(latest(positions, start), here) > 0) {
        count.refused++;
        continue;
      }
      count.links++;
      const came = positions.some((p) => p.at >= start && says(p, here) > 0);
      for (const [i, own] of [false, true].entries()) {
        const ride: Ride = { vehicle: t.vehicleId, trip: t.tripId, line: t.line, stop: c.name, stopIndex: c.index ?? null, arrives: c.at };
        let over = 0;
        for (let now = start; now < end && !over; now += 30) {
          const planned = latest(trips, now)!.by.get(key), v = latest(positions, now)!.by.get(t.vehicleId);
          const p = progress(ride, {
            calls: planned ? callsOf(planned) : null, known: true,
            along: own && v?.trip === t.tripId ? along(v.place ?? null, t.line, t.direction, t.tripId, schedule) : null, unnamed: own && v?.place === null,
          }, now);
          if (p.over) over = now;
          ride.arrives = p.arrives;
        }
        const r = results[i]!;
        if (!over) {
          if (came) r["still open though it had come"]++;
          continue;
        }
        r.ended++;
        if (positions.some((p) => (p.by.get(t.vehicleId)?.time ?? 0) > over && says(p, here) < 0)) r["too soon, by the vehicle"]++;
        if (says(latest(positions, over), here) <= 0 && trips.some((f) => f.at > over && (callAt((f.by.has(key) && callsOf(f.by.get(key)!)) || [], c.name, c.index)?.at ?? 0) > over)) r["too soon, by the predictions"]++;
      }
    }
  }
}
console.log(`${trips.length} pairs of feeds over ${Math.round((end - trips[0]!.at) / 60)} minutes`, count);
names.forEach((name, i) => console.log(name, results[i]));
