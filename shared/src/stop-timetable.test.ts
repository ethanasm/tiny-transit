import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { board, type BusRoute, setBuses, setCancelled, setTimetable, type Timetable, timetabled, type Vehicle } from "./city-planner";
import { busesAt } from "./city-bus";
import { scheduledTrips } from "./city-timetable";

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const demo = read("../../web/public/demo/sf.json"), vehicles: Vehicle[] = demo.frames[0].changed, now: number = demo.recordedAt;
const timetable: Timetable = read("../data/city-timetable.json");
const routes: BusRoute[] = read("../../web/public/sf/bus.json").routes;
const pierce = { name: "Haight St & Pierce St", x: 743, y: 517 };
setBuses(routes);

describe("timetabled", () => {
  afterEach(() => setCancelled(null));

  it("lists the buses after the last live one, each way", () => {
    setTimetable(timetable);
    const live = board(pierce, vehicles, now).arrivals.filter(a => a.line === "7");
    const [planned] = timetabled([pierce], vehicles, now);
    for (const direction of [0, 1]) {
      const last = Math.max(...live.filter(a => a.direction === direction).map(a => a.at));
      const mine = planned!.filter(a => a.direction === direction);
      expect(last).toBeGreaterThan(now);
      expect(mine.length).toBeGreaterThan(0);
      expect(mine.every(a => a.at > last + 300 && a.scheduled && !a.predicted && a.id === "")).toBe(true);
      // The signs that the live buses have, so both go in one row.
      expect(new Set(mine.map(a => a.destination))).toEqual(new Set(live.filter(a => a.direction === direction).map(a => a.destination)));
    }
  });

  it("answers for each stop, in order", () => {
    const [none, one] = timetabled([{ name: "Nowhere", x: 0, y: 0 }, pierce], vehicles, now);
    expect(none).toEqual([]);
    expect(one).toEqual(timetabled([pierce], vehicles, now)[0]);
  });

  it("gives the next buses on the timetable when Muni says nothing", () => {
    const [planned] = timetabled([pierce], [], now);
    expect(planned!.filter(a => a.direction === 1)).toHaveLength(3);
    expect(planned![0]!.at).toBeGreaterThanOrEqual(now);
  });

  it("leaves out a cancelled bus", () => {
    const first = timetabled([pierce], [], now)[0]!.find(a => a.direction === 1)!;
    const { call } = busesAt(pierce).find(c => c.run.line === "7" && c.run.direction === 0)!;
    const trip = scheduledTrips(now, now + 4500, r => r.line === "7" && r.direction === 0)
      .find(t => t.at[t.stops.indexOf(call.index)] === first.at)!;
    setCancelled({ expires: now + 600, trips: [{ line: "7", direction: 0, start: trip.at[0]!, end: trip.at.at(-1)! }] });
    expect(timetabled([pierce], [], now)[0]!.find(a => a.direction === 1)!.at).toBeGreaterThan(first.at);
  });

  it("has nothing without a timetable", () => {
    setTimetable(null);
    expect(timetabled([pierce], vehicles, now)).toEqual([[]]);
  });
});
