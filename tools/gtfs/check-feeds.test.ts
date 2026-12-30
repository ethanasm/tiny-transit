import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterAll, describe, expect, it } from "vitest";
import { Gtfs } from "./build-static";
import { appLines, compare, fingerprint, type Fingerprint, SOURCES } from "./check-feeds";

const dir = mkdtempSync(join(tmpdir(), "feeds-"));
afterAll(() => rmSync(dir, { recursive: true }));

let n = 0;
/** A one-line Golden Gate feed with a ferry; `over` replaces whole files. */
function feed(over: Record<string, string> = {}): Gtfs {
  const files = {
    calendar: "service_id,start_date,end_date\nwk,20261213,20270108\n",
    calendar_dates: "service_id,date,exception_type\nwk,20270118,2\n",
    routes: "route_id,route_short_name,route_type\n120-274,120,3\nF,Ferry,4\n",
    trips: "route_id,trip_id,direction_id,trip_short_name,trip_headsign\n120-274,a,0,1,SF\nF,f,0,2,SF\n",
    stops: "stop_id,stop_name,stop_lat,stop_lon\n1,First,37.8,-122.4\n2,Second,37.7,-122.4\n",
    stop_times: "trip_id,stop_id,departure_time\na,1,08:00:00\na,2,08:10:00\nf,2,08:00:00\n",
    ...over,
  };
  const path = join(dir, `${n++}.zip`);
  writeFileSync(path, zipSync(Object.fromEntries(Object.entries(files).map(([f, text]) => [`${f}.txt`, strToU8(text)]))));
  return new Gtfs(path);
}
const GG = SOURCES.GG!;
const CT = SOURCES.CT!;

describe("fingerprint", () => {
  it("reads the map's buses, and ends at the last day that runs", () => {
    const print = fingerprint(feed(), GG, new Set(["GG:120"]));
    expect(Object.keys(print.lines)).toEqual(["GG:120"]);
    expect(print.through).toBe("20270108");
    expect(print.trips).toBeUndefined();
    expect(fingerprint(feed({ calendar_dates: "service_id,date,exception_type\nwk,20270118,1\n" }), GG).through).toBe("20270118");
  });
  it("keeps when only the ids and times of a new schedule differ, for a line known by its stops", () => {
    const next = feed({
      routes: "route_id,route_short_name,route_type\n120-275,120,3\n",
      trips: "route_id,trip_id,direction_id,trip_short_name,trip_headsign\n120-275,b,0,1,SF\n",
      stop_times: "trip_id,stop_id,departure_time\nb,1,09:00:00\nb,2,09:10:00\n",
    });
    expect(fingerprint(next, GG).lines).toEqual(fingerprint(feed(), GG).lines);
  });
  it("changes with a stop's name, place or service, and with a train's times", () => {
    const was = fingerprint(feed(), GG).lines;
    expect(fingerprint(feed({ stops: "stop_id,stop_name,stop_lat,stop_lon\n1,First,37.8,-122.4\n2,Renamed,37.7,-122.4\n" }), GG).lines).not.toEqual(was);
    expect(fingerprint(feed({ stops: "stop_id,stop_name,stop_lat,stop_lon\n1,First,37.8,-122.4\n2,Second,37.71,-122.4\n" }), GG).lines).not.toEqual(was);
    const later = { stop_times: "trip_id,stop_id,departure_time\na,1,08:05:00\na,2,08:10:00\n" };
    expect(fingerprint(feed(later), GG).lines).toEqual(was);
    expect(fingerprint(feed(later), CT).trips).not.toBe(fingerprint(feed(), CT).trips);
  });
  it("refuses a feed with none of the app's lines or no calendar", () => {
    expect(() => fingerprint(feed(), GG, new Set(["GG:999"]))).toThrow("no trips");
    expect(() => fingerprint(feed({ calendar: "service_id,end_date\n" }), GG)).toThrow("no calendar");
  });
});

describe("compare", () => {
  const was: Fingerprint = { through: "20270129", lines: { "1": "a", "2": "b" }, trips: "t" };
  const status = (now: Partial<Fingerprint>, today = "20261230", bundled: string | undefined = "20270129") =>
    compare("Muni", was, { ...was, ...now }, today, bundled);
  it("is quiet when nothing changed and the schedule has time left", () => {
    expect(status({})).toMatchObject({ status: "ok", why: [] });
    expect(status({ through: "20270115" }).status).toBe("ok");
    expect(status({}, "20270114").status).toBe("ok");
  });
  it("names the lines whose stops changed, came or went", () => {
    expect(status({ lines: { "1": "x", "3": "c" } })).toMatchObject({ status: "new", why: ["stops changed on 1, 2, 3"] });
  });
  it("reports a later schedule and changed trips", () => {
    expect(status({ through: "20270604" })).toMatchObject({ status: "new", why: ["a schedule through 20270604 is out"] });
    expect(status({ trips: "u" }).status).toBe("new");
  });
  it("warns two weeks before a bundled schedule ends, and after", () => {
    expect(status({}, "20270115")).toMatchObject({ status: "ending", why: ["the bundled schedule ends in 14 days"] });
    expect(status({}, "20270130").why).toContain("the bundled schedule ended 20270129");
  });
  it("lets a stops-only agency's dates pass, until its source looks abandoned", () => {
    const stops = (today: string) => compare("SamTrans", was, was, today).status;
    expect(stops("20270205")).toBe("ok");
    expect(stops("20270213")).toBe("ending");
  });
});

it("has a fingerprint for every line the app bundles", () => {
  const baseline: Record<string, Fingerprint> = JSON.parse(readFileSync(new URL("feeds.json", import.meta.url), "utf8"));
  expect(Object.keys(baseline).sort()).toEqual(Object.keys(SOURCES).sort());
  // The substitute buses, which SFMTA's feed leaves out; UNSCHEDULED in art/sf/bus.py.
  const unscheduled = ["KLM", "LBUS"];
  for (const id of Object.keys(SOURCES)) {
    const missing = [...(appLines(id) ?? [])].filter((l) => !(l in baseline[id]!.lines) && !unscheduled.includes(l));
    expect(missing, id).toEqual([]);
  }
});
