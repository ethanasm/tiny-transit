import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { Gtfs } from "../gtfs/build-static";
import { departures } from "./build-departures";

const read = (extra: { trip: string; name: string; leaves: string }[] = []) => {
  const trips = ["trip_id,trip_short_name"], times = ["trip_id,stop_id,departure_time"];
  const add = (trip: string, name: string, leaves: string, next: string) => {
    trips.push(`${trip},${name}`);
    times.push(`${trip},70012,${leaves}`, `${trip},70022,${next}`);
  };
  for (let i = 0; i < 40; i++) add(`t${i}`, `${100 + 2 * i}`, "16:20:00", "16:24:00");
  for (const { trip, name, leaves } of extra) add(trip, name, leaves, "24:10:00");
  trips.push("north,101");
  times.push("north,70021,08:00:00", "north,70011,08:07:00");
  const dir = mkdtempSync(join(tmpdir(), "caltrain-test-"));
  try {
    const path = join(dir, "gtfs.zip");
    writeFileSync(path, zipSync({
      "trips.txt": strToU8(trips.join("\n")), "stop_times.txt": strToU8(times.join("\n")),
      "calendar.txt": strToU8("service_id,start_date,end_date\na,20260131,20270131\nb,20260131,20261231"),
    }));
    return departures(new Gtfs(path));
  } finally {
    rmSync(dir, { recursive: true });
  }
};

describe("Caltrain's departures", () => {
  it("reads southbound trains by number, past midnight too", () => {
    const { trains, until } = read([{ trip: "late", name: "199", leaves: "24:05:00" }]);
    expect(trains["100"]).toEqual([980, 984]);
    expect(trains["199"]).toEqual([1445, 1450]);
    expect(trains["101"]).toBeUndefined();
    expect(until).toBe("20270131");
  });

  it("refuses a number that has two timetables", () => {
    expect(() => read([{ trip: "other", name: "100", leaves: "17:00:00" }])).toThrow("two timetables");
  });
});
