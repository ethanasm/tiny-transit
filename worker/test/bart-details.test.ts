import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import type { StaticData } from "../../shared/src/contract";
import { decodeFeed } from "../../shared/src/gtfsrt";
import type { TripIndex } from "../../shared/src/lines";
import { encodeFeed, type EncTripUpdate } from "../../shared/src/testing/rt-encode";
import { BartDetails, departuresOf, elevatorsOf, joinTrains, madeAt } from "../src/bart-details";
import { memoryStore, Poller } from "../src/poller";
import { handleApi } from "../src/router";

const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const staticData = read<StaticData>("../../shared/data/static.json");
const index = read<TripIndex>("../../shared/data/trip-index.json");
const stations = new Set(Object.values(index.bart.platforms));
/** 10:30:03 PM on December 31, 2026 in San Francisco. */
const T = Date.parse("2027-01-01T06:30:03Z") / 1000;

type Row = { at?: string; to?: string; platform?: string; minutes?: string; length?: string; delay?: string; cancelflag?: string };
/** The shape BART answered with on that evening. */
const etd = (rows: Row[], time = "10:30:03 PM PST") => JSON.stringify({ root: { date: "12/31/2026", time, station: rows.map(({ at = "EMBR", to = "ANTC", ...t }) => ({
  name: at, abbr: at, etd: [{ destination: to, abbreviation: to, limited: "0", estimate: [{ minutes: "11", platform: "2", direction: "North", length: "9", color: "YELLOW", delay: "0", cancelflag: "0", ...t }] }] })) } });
const elevators = (said: string, time = "10:30:03 PM PST") => JSON.stringify({ root: { date: "12/31/2026", time, bsa: [{ "@id": "1", station: "BART", type: "ELEVATOR", description: { "#cdata-section": said } }], message: "" } });
const OUT = "There is 1 elevator out of service at this time: MCAR: Station - Richmond/Bay Point";

const trip = (tripId: string, ...stops: [string, number][]): EncTripUpdate => ({ trip: { tripId }, stops: stops.map(([stopId, at]) => ({ stopId, arrival: T + at - 20, departure: T + at })) });
const join = (trips: EncTripUpdate[], rows: Row[]) => joinTrains(decodeFeed(encodeFeed(T, { tripUpdates: trips })), departuresOf(etd(rows)).items, index);

describe("BART's older API", () => {
  it("reads its clock, in both of the ways it writes it", () => {
    expect(madeAt("12/31/2026", "10:30:03 PM PST")).toBe(T);
    expect(madeAt("12/31/2026", "22:30:03 PM PST")).toBe(T);
    expect(madeAt("07/04/2026", "12:05:00 AM PDT")).toBe(Date.parse("2026-07-04T07:05:00Z") / 1000);
    expect(madeAt("07/04/2026", "12:05:00 PM PDT")).toBe(Date.parse("2026-07-04T19:05:00Z") / 1000);
    expect(madeAt("01/01/2027", "12:00:01 AM PST")! - madeAt("12/31/2026", "11:59:59 PM PST")!).toBe(2);
    expect(madeAt("01/01/2027", "00:00:01 AM PST")! - madeAt("12/31/2026", "23:59:59 PM PST")!).toBe(2);
    expect(madeAt("02/29/2028", "1:00:00 AM PST")).not.toBeNull();
    for (const [date, time] of [["", "soon"], ["12/32/2026", "10:30:03 PM PST"], ["13/01/2026", "10:30:03 PM PST"], ["02/29/2027", "10:30:03 PM PST"], ["00/10/2027", "10:30:03 PM PST"], ["12/31/2026", "24:30:03 PM PST"], ["12/31/2026", "10:60:03 PM PST"]] as const) {
      expect(madeAt(date, time), `${date} ${time}`).toBeNull();
    }
  });

  it("reads departures, and doesn't believe an odd length", () => {
    expect(departuresOf(etd([{ minutes: "Leaving", delay: "186", length: "8" }, { length: "2" }, { length: "", delay: "" }, { minutes: "?" }])).items).toEqual([
      { station: "EMBR", destination: "ANTC", sign: "ANTC", line: "Yellow", direction: 0, platform: "2", time: T, cars: 8, delay: 186, cancelled: false },
      expect.objectContaining({ cars: null, time: T + 660 }), expect.objectContaining({ cars: null, delay: null }),
    ]);
    for (const bad of ["<html>", "{}", '{"root":{"date":"12/31/2026","time":"10:30:03 PM PST","message":{"error":"x"}}}']) expect(() => departuresOf(bad)).toThrow();
  });

  it("finds the stations that an elevator notice names", () => {
    expect(elevatorsOf(elevators(OUT), stations)).toEqual({ time: T, text: OUT, stations: ["MCAR"] });
    expect(elevatorsOf(elevators("2 elevators: EMBR: Street, NOTE: see 16TH: Platform"), stations).stations).toEqual(["EMBR", "16TH"]);
    expect(elevatorsOf(elevators("All elevators are in service."), stations).stations).toEqual([]);
    for (const bsa of [[], null, "", [{ station: "BART" }], [{ description: { "#cdata-section": "" } }]]) {
      expect(() => elevatorsOf(JSON.stringify({ root: { date: "12/31/2026", time: "10:30:03 PM PST", bsa } }), stations)).toThrow();
    }
  });
});

describe("which train is which", () => {
  /** In the schedule, to Antioch and to Daly City. */
  const to = (end: string) => Object.entries(index.bart.trips).find(([, [r]]) => index.bart.routes[r]!.stations.at(-1) === end)![0];
  const A = to("ANTC");
  it("gives a train its length when only it leaves that platform then", () => {
    expect(join([trip(A, ["M16-2", 680]), trip("b", ["M16-1", 680]), trip("c", ["M16-2", 1900])], [{ delay: "120" }])).toEqual({ [A]: { cars: 9, delay: 120 } });
  });
  it("gives none when two trains, or two departures, could be it", () => {
    expect(join([trip("a", ["M16-2", 640]), trip("b", ["M16-2", 700])], [{}])).toEqual({});
    expect(join([trip("a", ["M16-2", 680])], [{}, { minutes: "12", to: "DUBL", length: "6" }])).toEqual({});
  });
  it("gives nothing when stations disagree about the train, and needs two of them for a trip outside the schedule", () => {
    for (const other of [{ length: "6" }, { to: "RICH" }]) {
      expect(join([trip("a", ["M16-2", 680], ["M10-2", 1100])], [{ delay: "387", ...other }, { at: "WOAK", minutes: "18" }])).toEqual({});
    }
    expect(join([trip("a", ["M16-2", 680])], [{ delay: "387", to: "RICH" }])).toEqual({});
    expect(join([trip("a", ["M16-2", 680], ["M10-2", 1100])], [{}, { at: "WOAK", minutes: "18" }])).toEqual({ a: { cars: 9, delay: 0 } });
  });
  it("goes by the train's destination, and takes the airport and Millbrae for one", () => {
    const airport = to("SFIA"), daly = to("DALY");
    const trains = [trip(airport, ["M16-1", 640]), trip(daly, ["M16-1", 700])];
    expect(join(trains, [{ platform: "1", to: "MLBR" }, { platform: "1", to: "DALY", length: "6" }])).toEqual({ [airport]: { cars: 9, delay: 0 }, [daly]: { cars: 6, delay: 0 } });
  });
  it("counts two platforms of one station as one, for a trip outside the schedule", () => {
    const both = [trip("a", ["M16-2", 680], ["M16-1", 900])];
    const rows = [{}, { platform: "1", minutes: "15" }];
    expect(join(both, rows)).toEqual({});
    expect(join([trip("a", ["M16-2", 680], ["M16-1", 900], ["M10-2", 1300])], [...rows, { at: "WOAK", minutes: "21" }])).toEqual({ a: { cars: 9, delay: 0 } });
  });
  it("leaves out cancelled trains", () => {
    expect(join([trip(A, ["M16-2", 680])], [{ cancelflag: "1" }])).toEqual({});
    expect(join([{ ...trip("a", ["M16-2", 680]), trip: { tripId: "a", relationship: 3 } }], [{}])).toEqual({});
  });
});

describe("asking BART", () => {
  let asked: string[], logs: Record<string, unknown>[], answer: (url: string) => Response | Promise<Response>;
  const KEY = "secret-key";
  const make = (key = KEY) => new BartDetails({ key, stations, log: (e) => void logs.push(e), fetch: async (url) => { asked.push(url); return answer(url); } });
  beforeEach(() => {
    asked = []; logs = [];
    answer = (url) => new Response(url.includes("etd") ? etd([{}, { cancelflag: "1" }]) : elevators(OUT));
  });

  it("asks at most every 30 and 60 seconds, and shares one request", async () => {
    const d = make();
    await Promise.all([d.trains(T), d.trains(T), d.trains(T + 29), d.elevators(T), d.elevators(T + 59)]);
    expect(asked).toHaveLength(2);
    await d.trains(T + 30);
    await d.elevators(T + 60);
    expect(asked).toHaveLength(4);
  });
  it("doesn't pass off a failure as elevators that work", async () => {
    const d = make();
    answer = () => new Response("no", { status: 403 });
    expect(await d.elevators(T)).toEqual({ time: null, known: false, text: "", stations: [] });
    expect(await d.trains(T)).toEqual({ time: null, known: false, items: [] });
    answer = () => new Response(elevators(OUT));
    await d.elevators(T + 60);
    await new Promise((done) => setTimeout(done, 0));
    expect(await d.elevators(T + 61)).toMatchObject({ known: true, stations: ["MCAR"] });
    expect(await d.elevators(T + 300)).toMatchObject({ known: false, stations: ["MCAR"] });
  });
  it("doesn't take an answer from the future for a fresh one, and keeps the last list it could trust", async () => {
    for (const wrong of ["12/32/2026", "01/01/2027"]) {
      const d = make();
      await d.elevators(T);
      const at = (date: string, said: string) => new Response(elevators(said).replace("12/31/2026", date));
      answer = () => at(wrong, "EMBR: platform elevator out");
      await d.elevators(T + 60);
      await new Promise((done) => setTimeout(done, 0));
      expect(await d.elevators(T + 61)).toMatchObject({ known: true, time: T, stations: ["MCAR"] });
      answer = () => new Response("no", { status: 503 });
      expect(await d.elevators(T + 3600)).toMatchObject({ known: false, time: T, stations: ["MCAR"] });
      // BART is right again.
      answer = () => new Response(elevators("16TH: Platform", "11:31:03 PM PST"));
      expect(await d.elevators(T + 3660)).toMatchObject({ known: true, stations: ["16TH"] });
      answer = (url) => new Response(url.includes("etd") ? etd([{}]) : elevators(OUT));
    }
    expect(logs.filter((l) => l.feed === "bartElevators" && l.error)).toHaveLength(2);
  });
  it("lets BART's clock run a little ahead, without the answer lasting longer for it", async () => {
    const d = make();
    expect(await d.elevators(T - 50)).toMatchObject({ known: true });
    answer = () => new Response("no", { status: 503 });
    expect(await d.elevators(T + 250)).toMatchObject({ known: false });
  });
  it("logs a refused key as its own failure, and never the key", async () => {
    answer = () => new Response("Invalid key", { status: 400 });
    await make().trains(T);
    expect(logs).toEqual([{ event: "bart_key_failed", status: 400 }]);
    answer = (url) => { throw new TypeError(`failed: ${url}`); };
    await make().elevators(T);
    expect(logs[1]).toEqual({ event: "feed_error", feed: "bartElevators", error: "TypeError" });
    expect(JSON.stringify(logs)).not.toContain(KEY);
  });
  it("has an answer for the first rider after a quiet spell", async () => {
    const d = make();
    await d.trains(T);
    answer = (url) => new Response(url.includes("etd") ? etd([{}], "11:30:03 PM PST") : elevators(OUT, "11:30:03 PM PST"));
    expect(await d.trains(T + 3600)).toMatchObject({ known: true, time: T + 3600 });
    expect(await d.elevators(T + 3600)).toMatchObject({ known: true });
  });
  it("holds nobody up for long when BART hangs, and not at all with a recent answer", async () => {
    const d = make();
    await d.trains(T);
    answer = () => new Promise(() => {});
    const began = Date.now();
    expect(await d.trains(T + 30)).toMatchObject({ known: true });
    expect(Date.now() - began).toBeLessThan(500);
    expect(await d.elevators(T)).toMatchObject({ known: false });
    expect(Date.now() - began).toBeLessThan(3000);
  });
  it("asks nothing without a key", async () => {
    expect(await make("").elevators(T)).toMatchObject({ known: false });
    expect(asked).toEqual([]);
  });
});

/** What the answers say of the departure that BART cancelled. */
const GONE = { station: "EMBR", destination: "ANTC", sign: "ANTC", line: "Yellow", direction: 0, platform: "2", time: T + 1800 };

describe("the answers", () => {
  const calls: string[] = [];
  const make = (feedAge = 5) => new Poller({
    token: "tok", bartKey: "k", staticData, index, store: memoryStore(), log: () => {},
    fetch: async (url) => {
      calls.push(url);
      if (url.includes("etd.aspx")) return new Response(etd([{}, { at: "WOAK", minutes: "18" }, { minutes: "30", cancelflag: "1" }]));
      if (url.includes("bsa.aspx")) return new Response(elevators(OUT));
      if (url.includes("tripupdate.aspx")) return new Response(encodeFeed(T - feedAge, { tripUpdates: [trip("a", ["M16-2", 680], ["M10-2", 1100])] }).slice());
      return new Response("no", { status: 503 });
    },
  });
  beforeEach(() => void (calls.length = 0));

  it("gives each train's length, and what BART cancelled", async () => {
    expect(await make().bartTrains(T)).toEqual({ generatedAt: T, time: T, known: true, trains: { a: { cars: 9, delay: 0 } }, cancelled: [GONE], platforms: { a: { EMBR: "2" } } });
    // The notice is for everyone.
    expect((await make().service(T)).trains).toEqual({ time: T, known: true, cancelled: [GONE] });
  });
  it("joins nothing to live trains from minutes earlier", async () => {
    // Which platform comes with the trip, not with BART's list.
    expect(await make(200).bartTrains(T)).toMatchObject({ known: false, trains: {}, cancelled: [{ station: "EMBR" }], platforms: { a: { EMBR: "2" } } });
  });
  it.each([15, 20, 30, 45, 60, 90])("matches every time for a rider who asks every %i seconds, though BART's list is 23 seconds old when it comes", async (every) => {
    let now = T;
    const clock = (at: number) => new Date((at - 8 * 3600) * 1000).toISOString().slice(11, 19);
    const p = new Poller({
      token: "tok", bartKey: "k", staticData, index, store: memoryStore(), log: () => {},
      fetch: async (url) => {
        const at = now;
        await new Promise((done) => setTimeout(done, 5));
        if (url.includes("etd.aspx")) return new Response(etd([{ minutes: "40" }, { at: "WOAK", minutes: "47" }], `${clock(at - 23)} PM PST`));
        if (url.includes("tripupdate.aspx")) return new Response(encodeFeed(at - 2, { tripUpdates: [trip("a", ["M16-2", at - T + 2400], ["M10-2", at - T + 2820])] }).slice());
        return new Response("no", { status: 503 });
      },
    });
    for (let i = 0; i < 12; i++, now += every) {
      expect(await p.bartTrains(now), `request ${i + 1}`).toMatchObject({ known: true, trains: { a: { cars: 9 } } });
      await new Promise((done) => setTimeout(done, 10));
    }
  });
  it("puts elevators in the public answer, and lengths and times nowhere in it", async () => {
    const service = await make().service(T);
    expect(service.elevators).toEqual({ time: T, known: true, text: OUT, stations: ["MCAR"] });
    expect(JSON.stringify(service)).not.toMatch(/"cars"|"delay"/);
  });
  it("asks for none of it for the maps that are out today", async () => {
    const p = make();
    await p.snapshot(T);
    await p.sfVehicles(T, true);
    expect(calls.some((url) => url.includes("api.bart.gov/api/"))).toBe(false);
  });
  it("has an address of its own, which says so when it fails", async () => {
    const logs: string[] = [];
    const get = (bartTrains: () => Promise<never>) => handleApi(new Request("https://x/api/bart-trains"), { bartTrains, log: (l: string) => void logs.push(l), staticJson: "{}" } as never);
    expect((await get(async () => { throw new Error("x"); }))!.status).toBe(503);
    expect(JSON.parse(logs[0]!)).toEqual({ event: "bart_trains_failed", error: "Error" });
    expect(JSON.parse(logs[1]!)).toMatchObject({ event: "http.request", route: "/api/bart-trains", status: 503 });
  });
});
