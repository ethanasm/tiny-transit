import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { commuteEnd, commuteNow, commuteStop, search, setBuses, setTimetable, type Vehicle } from "./city-planner";
import type { Commute, CommuteEnd } from "./commutes";
import { stopDepartures } from "./stop-departures";

const json = (path: string) => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"));
const demo = json("web/public/demo/sf.json"), now: number = demo.recordedAt;
const { changed, upcoming } = demo.frames[0];
const fleet: Vehicle[] = [...changed, ...upcoming.map((t: object) => ({ ...t, x: 0, y: 0, angle: 0 }))];
const end = (name: string) => commuteEnd(search(name)[0]!) as CommuteEnd;
const commute = (from: string, to: string, avoid: string[] = []): Commute => ({ id: "a", name: to, from: end(from), to: end(to), avoid });
const names = ["Powell", "Church", "Glen Park", "Balboa Park", "Ferry Building", "Chase Center", "Golden Gate Park", "Pier 39", "West Portal"];

describe("the stop of a commute", () => {
  beforeAll(() => {
    setBuses(json("web/public/sf/bus.json").routes);
    setTimetable(json("shared/data/city-timetable.json"));
  });

  it("is where the planned vehicle boards, with that vehicle listed there", () => {
    let trains = 0, buses = 0;
    for (const a of names) for (const b of names) {
      if (a === b) continue;
      const planned = commuteNow(commute(a, b), null, fleet, now, { known: { muni: true, bart: true }, buses: true });
      const ride = planned.state === "trip" ? planned.trip.legs.find(l => l.kind === "ride") : undefined;
      if (!ride?.vehicleId) continue;
      const stop = commuteStop(planned)!;
      expect(stop.name, `${a} to ${b}`).toBe(ride.from);
      expect(stop.lines).toContain(ride.line);
      const rows = stopDepartures(JSON.stringify({ vehicles: changed, upcoming }), stop, now);
      const own = rows.filter(r => r.line === ride.line).flatMap(r => r.times.map(t => t.at));
      // A time further off than the board looks is not on it.
      if (ride.startAt! - now < 3600) expect(own.some(t => Math.abs(t - ride.startAt!) < 60), `${a} to ${b}: the ${ride.line}`).toBe(true);
      if (ride.mode === "bus") buses++; else trains++;
    }
    expect(trains).toBeGreaterThan(20);
    expect(buses).toBeGreaterThan(0);
  });

  it("has the lines that share the way, but for services that the commute avoids", () => {
    const stop = (avoid: string[]) => commuteStop(commuteNow(commute("Castro", "Montgomery", avoid), null, fleet, now))!;
    expect(stop([])).toMatchObject({ name: "Castro", toward: "Downtown" });
    expect(new Set(stop([]).lines)).toEqual(new Set(["K", "L", "M", ...(stop([]).lines!.includes("S") ? ["S"] : [])]));
    expect(stop([]).walk).toBeGreaterThanOrEqual(0);
    expect(commuteStop(commuteNow(commute("Powell", "Glen Park", ["metro"]), null, fleet, now))!.lines!.every(l => !"JKLMN".includes(l))).toBe(true);
  });

  it("is nowhere for a commute from wherever the rider is", () => {
    const here = { ...search("Castro")[0]!, name: "My location" };
    const planned = commuteNow({ ...commute("Castro", "Powell"), from: "here" }, here, fleet, now);
    expect(planned.state).toBe("trip");
    expect(commuteStop(planned)).toBeNull();
    expect(commuteStop({ state: "none" })).toBeNull();
  });
});
