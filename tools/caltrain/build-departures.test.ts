import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { Gtfs } from "../gtfs/build-static";
import { departures } from "./build-departures";

const read = (extra: { name: string; leaves: string; service?: string }[] = [], today = "20261230") => {
  const trips = ["trip_id,trip_short_name,service_id"], times = ["trip_id,stop_id,departure_time"];
  const add = (name: string, leaves: string, next: string, service = "week") => {
    const id = `t${trips.length}`;
    trips.push(`${id},${name},${service}`);
    times.push(`${id},70012,${leaves}`, `${id},70022,${next}`);
  };
  for (let i = 0; i < 40; i++) {
    add(`${100 + 2 * i}`, "16:20:00", "16:24:00");
    add(`${100 + 2 * i}`, "16:35:00", "16:39:00", "spring");
  }
  for (const { name, leaves, service } of extra) add(name, leaves, "24:10:00", service);
  trips.push("north,101,week");
  times.push("north,70021,08:00:00", "north,70011,08:07:00");
  const dir = mkdtempSync(join(tmpdir(), "caltrain-test-"));
  try {
    const path = join(dir, "gtfs.zip");
    writeFileSync(path, zipSync({
      "trips.txt": strToU8(trips.join("\n")), "stop_times.txt": strToU8(times.join("\n")),
      "calendar.txt": strToU8("service_id,start_date,end_date\nweek,20260131,20270131\nweekend,20260131,20270131\nspring,20270201,20270801"),
      "calendar_dates.txt": strToU8("service_id,date,exception_type\nholiday,20261224,1\nnext-holiday,20270527,1"),
    }));
    return departures(new Gtfs(path), today);
  } finally {
    rmSync(dir, { recursive: true });
  }
};

describe("Caltrain's departures", () => {
  it("reads southbound trains by number, past midnight and on holidays too", () => {
    const { trains, until } = read([{ name: "199", leaves: "24:05:00" }, { name: "M102", leaves: "23:55:00", service: "holiday" }]);
    expect(trains["100"]).toEqual([980, 984]);
    expect(trains["199"]).toEqual([1445, 1450]);
    expect(trains["M102"]).toEqual([1435, 1450]);
    expect(trains["101"]).toBeUndefined();
    expect(until).toBe("20270131");
  });

  it("takes the timetable in force from a feed that also holds the next one", () => {
    expect(read([{ name: "M100", leaves: "12:00:00", service: "next-holiday" }]).trains["M100"]).toBeUndefined();
    const spring = read([], "20270301");
    expect(spring.trains["100"]).toEqual([995, 999]);
    expect(spring.until).toBe("20270801");
    expect(() => read([], "20280101")).toThrow("no timetable covers");
  });

  it("refuses a number that has two times", () => {
    expect(() => read([{ name: "100", leaves: "17:00:00", service: "weekend" }])).toThrow("two timetables");
  });
});
