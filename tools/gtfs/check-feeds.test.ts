import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterAll, describe, expect, it } from "vitest";
import { Gtfs } from "./build-static";
import { compare, fingerprint, type Fingerprint, lastDay, missingShare, SOURCES } from "./check-feeds";

const dir = mkdtempSync(join(tmpdir(), "feeds-"));
afterAll(() => rmSync(dir, { recursive: true }));

const calls = (...rows: string[]) => ["trip_id,stop_sequence,stop_id,departure_time", ...rows].join("\n") + "\n";
let n = 0;
/** A one-line Golden Gate feed with a ferry; `over` replaces whole files. */
function feed(over: Record<string, string> = {}): Gtfs {
  const files = {
    calendar: "service_id,start_date,end_date\nwk,20261213,20270108\n",
    calendar_dates: "service_id,date,exception_type\nwk,20270118,2\n",
    routes: "route_id,route_short_name,route_type\n120-274,120,3\nF,Ferry,4\n",
    trips: "route_id,trip_id,direction_id,trip_short_name,trip_headsign\n120-274,a,0,1,SF\nF,f,0,2,SF\n",
    stops: "stop_id,stop_name,stop_lat,stop_lon\n1,First,37.8,-122.4\n2,Second,37.75,-122.4\n",
    stop_times: calls("a,1,1,08:00:00", "a,2,2,08:10:00", "f,1,2,08:00:00"),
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
    const print = fingerprint(feed(), GG);
    expect(Object.keys(print.lines)).toEqual(["GG:120"]);
    expect(print.through).toBe("20270108");
    expect(print.trips).toBeUndefined();
    expect(fingerprint(feed({ calendar_dates: "service_id,date,exception_type\nwk,20270118,1\n" }), GG).through).toBe("20270118");
  });
  it("keeps when only the ids and times of a new schedule differ, for a line known by its stops", () => {
    const next = feed({
      routes: "route_id,route_short_name,route_type\n120-275,120,3\n",
      trips: "route_id,trip_id,direction_id,trip_short_name,trip_headsign\n120-275,b,0,1,SF\n",
      stop_times: calls("b,1,1,09:00:00", "b,2,2,09:10:00"),
    });
    expect(fingerprint(next, GG).lines).toEqual(fingerprint(feed(), GG).lines);
  });
  it("changes with a stop's name, place or service, and with a train's times", () => {
    const was = fingerprint(feed(), GG).lines;
    expect(fingerprint(feed({ stops: "stop_id,stop_name,stop_lat,stop_lon\n1,First,37.8,-122.4\n2,Renamed,37.75,-122.4\n" }), GG).lines).not.toEqual(was);
    expect(fingerprint(feed({ stops: "stop_id,stop_name,stop_lat,stop_lon\n1,First,37.8,-122.4\n2,Second,37.71,-122.4\n" }), GG).lines).not.toEqual(was);
    const later = { stop_times: calls("a,1,1,08:05:00", "a,2,2,08:10:00") };
    expect(fingerprint(feed(later), GG).lines).toEqual(was);
    expect(fingerprint(feed(later), CT).trips).not.toBe(fingerprint(feed(), CT).trips);
  });
  it("changes when the usual order of stops does", () => {
    const swapped = feed({ stop_times: calls("a,1,2,08:00:00", "a,2,1,08:10:00") });
    expect(fingerprint(swapped, GG).lines).not.toEqual(fingerprint(feed(), GG).lines);
  });
  it("finds a new line that stops on the map, and ignores stops and lines off it", () => {
    const wider = (stop: string) =>
      feed({
        routes: "route_id,route_short_name,route_type\n120-274,120,3\n130-274,130,3\n",
        trips: "route_id,trip_id,direction_id,trip_short_name,trip_headsign\n120-274,a,0,1,SF\n130-274,c,0,3,SF\n",
        stops: "stop_id,stop_name,stop_lat,stop_lon\n1,First,37.8,-122.4\n2,Second,37.75,-122.4\n3,San Rafael,37.97,-122.5\n",
        stop_times: calls("a,1,1,08:00:00", "a,2,2,08:10:00", "a,3,3,09:00:00", `c,1,${stop},08:00:00`),
      });
    const was = fingerprint(feed(), GG);
    expect(compare("GG", was, fingerprint(wider("3"), GG), "20261230").status).toBe("ok");
    expect(compare("GG", was, fingerprint(wider("1"), GG), "20261230").why).toEqual(["stops changed on GG:130"]);
  });
  it("changes with a BART trip's sign", () => {
    const signed = feed({ trips: "route_id,trip_id,direction_id,trip_short_name,trip_headsign\n120-274,a,0,1,Daly City\nF,f,0,2,SF\n" });
    expect(fingerprint(signed, SOURCES.BA!).trips).not.toBe(fingerprint(feed(), SOURCES.BA!).trips);
  });
  it("refuses a feed with nothing on the map or no calendar", () => {
    expect(() => fingerprint(feed({ stops: "stop_id,stop_name,stop_lat,stop_lon\n1,Far,38.5,-122.4\n" }), GG)).toThrow("no trips");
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

describe("Muni, whose trips come from 511 and not the public file", () => {
  const places = [{ stops: [{ id: "muni:11", agency: "muni" }] }] as unknown as Parameters<typeof missingShare>[1];
  const index = { headsigns: ["SF", "Zoo"], muni: { trips: { a_M31: 0 } } } as unknown as Parameters<typeof missingShare>[2];
  it("matches trips past 511's suffix, and counts the missing and those signed differently", () => {
    expect(missingShare(feed(), places, index)).toBe(0);
    const from511 = feed({ stops: "stop_id,stop_name,stop_lat,stop_lon\n11,First,37.8,-122.4\n", stop_times: calls("a,1,11,08:00:00") });
    expect(missingShare(from511, places, index)).toBe(0);
    expect(missingShare(feed(), places, { ...index, muni: { ...index.muni, trips: {} } })).toBe(1);
    expect(missingShare(feed(), places, { ...index, muni: { ...index.muni, trips: { a: 1 } } })).toBe(1);
  });
  const was: Fingerprint = { through: "20270115", lines: { "1": "a" } };
  const muni = (through: string, missing: number, line = "a") =>
    compare("Muni", was, { through, lines: { "1": line } }, "20261230", "20270129", missing);
  it("says nothing of an older public file but that it is older", () => {
    expect(muni("20270115", 0.5, "x")).toMatchObject({ status: "ok", why: [], note: expect.stringContaining("ends 20270115") });
    // Expired and still not replaced, with a newer schedule bundled from 511.
    expect(compare("Muni", was, was, "20270301", "20270604", 0)).toMatchObject({ status: "ok", why: [] });
  });
  it("stays quiet when the file catches up with the bundled schedule, unless something is missing", () => {
    expect(muni("20270129", 0.002)).toMatchObject({ status: "ok", why: [], note: undefined });
    expect(muni("20270129", 0.2).why).toEqual(["20% of trips are missing or signed differently"]);
    expect(muni("20270129", 0, "x").why).toEqual(["stops changed on 1"]);
    expect(muni("20270604", 1).status).toBe("new");
  });
});

it("reads the bundled end dates, and fails without one", () => {
  const { generatedFrom } = JSON.parse(readFileSync(new URL("../../shared/data/trip-index.json", import.meta.url), "utf8"));
  expect(lastDay(generatedFrom.muni)).toMatch(/^20\d{6}$/);
  expect(lastDay(generatedFrom.bart)).toMatch(/^20\d{6}$/);
  expect(() => lastDay("unknown")).toThrow("no end date");
});

it("has a fingerprint for every line the app bundles", () => {
  const baseline: Record<string, Fingerprint> = JSON.parse(readFileSync(new URL("feeds.json", import.meta.url), "utf8"));
  expect(Object.keys(baseline).sort()).toEqual(Object.keys(SOURCES).sort());
  // The substitute buses, which SFMTA's feed leaves out; UNSCHEDULED in art/sf/bus.py.
  const unscheduled = ["KLM", "LBUS"];
  const bus: { line: string }[] = JSON.parse(readFileSync(new URL("../../web/public/sf/bus.json", import.meta.url), "utf8")).routes;
  const have = new Set(Object.values(baseline).flatMap((f) => Object.keys(f.lines)));
  expect(bus.map((r) => r.line).filter((l) => !have.has(l) && !unscheduled.includes(l))).toEqual([]);
});
