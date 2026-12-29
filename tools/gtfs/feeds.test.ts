import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterAll, describe, expect, it } from "vitest";
import type { TripIndex } from "../../shared/src/lines";
import { feedVersion, Gtfs, replaceBart } from "./build-static";

const dir = mkdtempSync(join(tmpdir(), "gtfs-"));
afterAll(() => rmSync(dir, { recursive: true }));

function zip(name: string, files: Record<string, string>): string {
  const path = join(dir, `${name}.zip`);
  writeFileSync(path, zipSync(Object.fromEntries(Object.entries(files).map(([f, text]) => [`${f}.txt`, strToU8(text)]))));
  return path;
}
// BART's own feed_info.txt says August 30, 2026 in both of these schedules.
const info = "feed_version,feed_start_date,feed_end_date\n72,20260112,20260830\n";
const now = zip("now", {
  feed_info: info,
  calendar: "service_id,start_date,end_date\nwk,20260810,20270108\nsu,20260823,20270110\n",
  trips: "trip_id\n1\n2\n",
  stops: "stop_id,stop_name\nA,Old name\nB,Closed\n",
  shapes: "shape_id,shape_pt_sequence\nS,1\nS,2\n",
});
const next = zip("next", {
  feed_info: info,
  calendar: "service_id,start_date,end_date\nwk2,20270111,20270806\n",
  trips: "trip_id\n3\n",
  stops: "stop_id,stop_name\nA,New name\n",
  shapes: "shape_id,shape_pt_sequence\nS,1\nS,2\nS,3\n",
});

describe("two schedules read as one", () => {
  const both = new Gtfs(`${now},${next}`);
  it("has the trips of both", () => {
    expect(both.rows("trips").map((t) => t.trip_id).sort()).toEqual(["1", "2", "3"]);
  });
  it("reads a stop or shape once, from the later schedule, and keeps one only the earlier has", () => {
    expect(both.rows("stops").map((s) => s.stop_name).sort()).toEqual(["Closed", "New name"]);
    expect(both.rows("shapes")).toHaveLength(3);
  });
  it("refuses a trip id that two schedules use", () => {
    const clash = zip("clash", { trips: "trip_id\n2\n" });
    expect(() => new Gtfs(`${now},${clash}`).rows("trips")).toThrow("trip 2 is in more than one schedule");
  });
  it("dates a feed by its calendar, not its feed_info", () => {
    expect(feedVersion(new Gtfs(now))).toBe("72 (20260810-20270110)");
    expect(feedVersion(both)).toBe("72 (20260810-20270806)");
  });
});

it("replaces the BART trips and leaves Muni's headsign numbers alone", () => {
  const route = { line: "Red", direction: "inbound" as const, stations: ["POWL", "EMBR"], runTimes: [90], trips: 1 };
  const index: TripIndex = {
    generatedFrom: { muni: "m1", bart: "b1" },
    headsigns: ["Caltrain", "Richmond"],
    muni: { trips: { m: 0 }, routes: {} },
    bart: { routes: [{ ...route, headsign: 1 }], trips: { old: [0, 1] }, platforms: {} },
  };
  const fresh: TripIndex = {
    generatedFrom: { muni: "m2", bart: "b2" },
    headsigns: ["Millbrae", "Richmond"],
    muni: { trips: { other: 0 }, routes: {} },
    bart: { routes: [{ ...route, headsign: 1 }], trips: { new: [0, 0] }, platforms: { "M30-1": "POWL" } },
  };
  expect(replaceBart(index, fresh)).toEqual({
    generatedFrom: { muni: "m1", bart: "b2" },
    headsigns: ["Caltrain", "Richmond", "Millbrae"],
    muni: index.muni,
    bart: { routes: [{ ...route, headsign: 1 }], trips: { new: [0, 2] }, platforms: { "M30-1": "POWL" } },
  });
});
