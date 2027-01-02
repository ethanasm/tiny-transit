import type { Arrival, NearbyStop } from "@tms/shared/city-planner";
import { describe, expect, it } from "vitest";
import { runs } from "../../../shared/src/city-lines";
import { atStop } from "../../../shared/src/city-trip";
import { Fresh, type Row, clockAndHalf, heading, large, listStops, note, routeDirection, rowsFor, spokenLeave, toPlatform, tone, wayFor } from "./times";

// 9:41 AM on a Friday in San Francisco.
const NOW = Date.UTC(2027, 0, 8, 17, 41) / 1000;
const at = (minutes: number, over: Partial<Arrival> = {}): Arrival =>
  ({ id: `m${minutes}`, line: "7", mode: "bus", destination: "Ocean Beach", direction: 1, minutes, at: NOW + minutes * 60, predicted: true, ...over });
const planned = (minutes: number, over: Partial<Arrival> = {}) => at(minutes, { id: "", predicted: false, scheduled: true, ...over });
const muni = (age = 18) => new Fresh([{ line: "7", time: NOW - age }], NOW, NOW - 2, { muni: false, bart: false });
const row = (...times: Arrival[]): Row => ({ key: "k", line: "7", mode: "bus", sign: "Ocean Beach", direction: 1, times });

describe("what a time says", () => {
  it("keeps live, estimated and scheduled apart", () => {
    expect(large(at(7))).toEqual({ number: "7", unit: "min", clock: false });
    expect(large(at(7, { predicted: false }))).toEqual({ number: "~7", unit: "min", clock: false });
    expect(large(planned(34))).toEqual({ number: "10:15", unit: "AM", clock: true });
    expect(large(at(0)).number).toBe("Now");
    expect(tone(at(7, { mode: "bart", line: "Yellow" }))).toBe("estimated");
    expect(clockAndHalf(NOW + 3 * 3600)).toBe("12:41 PM");
    expect(clockAndHalf(NOW + 15 * 3600)).toBe("12:41 AM");
  });
  it("says what comes after the first", () => {
    expect(note(row(at(7), at(34)))).toBe("Then 34 min");
    expect(note(row(at(19), planned(34)))).toBe("10:15 scheduled");
    expect(note(row(at(4, { predicted: false }), at(9)))).toBe("Estimated · then 9 min");
    expect(note(row(planned(34), planned(43)))).toBe("Scheduled");
    expect(note(row(at(7)))).toBe("");
    expect(note(row())).toBe("No prediction");
  });
  it("says when to leave, beside the one that it is for", () => {
    const seen = (ready: number | undefined, ...times: Arrival[]) => {
      const r = { ...row(...times), ready };
      return [note(r, NOW), spokenLeave(r, NOW)];
    };
    expect(seen(5, at(7), at(34))).toEqual(["Leave in 2 min · then 34 min", ", leave in 2 minutes"]);
    expect(seen(5, at(3), at(34))).toEqual(["Then 34 min · leave in 29 min", ", leave in 29 minutes for the second"]);
    expect(seen(5, at(5), at(34))).toEqual(["Leave now · then 34 min", ", leave now"]);
    expect(seen(5, at(6, { predicted: false }), at(9))).toEqual(["Leave in ~1 min · then 9 min", ", leave in about 1 minute"]);
    expect(seen(6, at(6, { predicted: false }))).toEqual(["Estimated · leave now", ", leave now"]);
    expect(seen(5, at(3, { predicted: false }), at(9))).toEqual(["Estimated · then 9 min · leave in 4 min", ", leave in 4 minutes for the second"]);
    expect(seen(5, planned(34), planned(43))).toEqual(["Scheduled · leave in 29 min", ", leave in 29 minutes"]);
    // 4 minutes and some seconds away, for a walk that is shown as 5.
    expect(seen(4.6, at(4, { at: NOW + 290 }), at(13))).toEqual(["Then 13 min · leave in 8 min", ", leave in 8 minutes for the second"]);
    // None that the rider can walk to, one that is hours away, and no walk known.
    expect(seen(5, at(2), at(4))).toEqual(["Then 4 min", ""]);
    expect(seen(5, planned(2), planned(40))).toEqual(["Scheduled", ""]);
    expect(seen(5, planned(90))).toEqual(["Scheduled", ""]);
    expect(seen(undefined, at(7))).toEqual(["", ""]);
  });
});

describe("fresh", () => {
  it("counts an agency's times only while it reports and the server answers", () => {
    expect(muni().has("7")).toBe(true);
    expect(muni().has("Yellow")).toBe(false);
    expect(muni(200).has("7")).toBe(false);
    expect(new Fresh([{ line: "7", time: NOW }], NOW, NOW - 61).has("7")).toBe(false);
    expect(new Fresh([{ line: "7", time: NOW }], NOW).has("7")).toBe(false);
    expect(new Fresh([{ line: "7", time: NOW }], NOW, NOW, { muni: true, bart: false }).has("7")).toBe(false);
  });
  it("says how old the times are, or that there are none", () => {
    expect(muni().status([row(at(7))])).toEqual({ is: "live", age: 18 });
    expect(muni().status([row(at(7, { predicted: false }))])).toEqual({ is: "estimated", age: 18 });
    expect(muni().status([row(planned(34))])).toEqual({ is: "quiet", checked: 2 });
    expect(muni(200).status([row(planned(34))])).toEqual({ is: "old", last: NOW - 200 });
    expect(new Fresh([], NOW).status([])).toEqual({ is: "old" });
  });
  it("takes the older of two agencies, so that no time is older than it says", () => {
    const fresh = new Fresh([{ line: "N", time: NOW - 10 }, { line: "Caltrain", time: NOW - 90 }], NOW, NOW);
    expect(fresh.status([row(at(7)), { ...row(at(9, { mode: "train" })), line: "Caltrain" }])).toEqual({ is: "live", age: 90 });
  });
});

describe("rows", () => {
  const east = { destination: "Transit Center", direction: 0 };
  it("stay in one order, with the timetable after the live times", () => {
    const rows = rowsFor([at(2, { line: "22" }), at(3, east), at(7)], [planned(34), planned(43)], muni(), 4);
    expect(rows.map((r) => [r.line, r.sign, r.times.length])).toEqual([["7", "Ocean Beach", 3], ["7", "Transit Center", 1], ["22", "Ocean Beach", 1]]);
  });
  it("keep a line without its old minutes", () => {
    expect(rowsFor([at(7)], [planned(34)], muni(400), 4)[0]!.times.map(tone)).toEqual(["scheduled"]);
    expect(rowsFor([at(7)], [], muni(400), 4)).toMatchObject([{ times: [] }]);
  });
  it("list a line by the timetable alone at only the nearest stop that has it", () => {
    const stop = (name: string, times: Arrival[]): NearbyStop => ({ name, x: 0, y: 0, walk: 1, lines: [{ leave: 0, times }] });
    const stops = listStops([stop("A", [at(7)]), stop("B", [at(2, { line: "22" })]), stop("C", [])],
      [[planned(34)], [planned(40), planned(20, east)], [planned(21, east)]], muni(), () => []);
    expect(stops.map((s) => [s.name, s.rows.map((r) => `${r.line} ${r.sign}`)])).toEqual([["A", ["7 Ocean Beach"]], ["B", ["7 Transit Center", "22 Ocean Beach"]]]);
  });
});

describe("a line whose nearest stop isn't listed", () => {
  const stops: NearbyStop[] = [{ name: "A", x: 0, y: 0, walk: 1, lines: [{ leave: 0, times: [at(7)] }] }];
  const rows = (live: Arrival[]) => listStops(stops, [[planned(40, { line: "5R" })]], muni(), () => live)[0]!.rows.map((r) => [r.line, r.times.map((t) => t.minutes)]);
  it("has its live times here before the timetable's", () => expect(rows([at(2, { line: "5R" }), at(7)])).toEqual([["5R", [2, 40]], ["7", [7]]]));
  it("knows the walk to each, down to the platform for a train", () => {
    const near: NearbyStop[] = [{ name: "Church", x: 0, y: 0, walk: 3, lines: [{ leave: 0, times: [at(7, { line: "N", mode: "metro" })] }] }];
    const walks = listStops(near, [[planned(40)]], new Fresh([{ line: "N", time: NOW }], NOW, NOW), () => [])[0]!.rows.map((r) => [r.line, r.ready]);
    expect(walks).toEqual([["7", 3], ["N", 4]]);
  });
  it("counts the way down to every platform as the planner does", () => {
    const calls = runs.flatMap((run) => run.calls.map((call) => ({ run, call })));
    expect(calls.length).toBeGreaterThan(200);
    for (const { run, call } of calls) expect([run.line, call.name, toPlatform(run, call.name)]).toEqual([run.line, call.name, atStop(run, call)]);
  });
  it("counts one destination in two spellings once", () => {
    expect(rowsFor([at(2, { destination: "Fisherman's Wharf" })], [planned(40, { destination: "Fisherman`s Wharf" })], muni(), 4)).toHaveLength(1);
  });
  it("has the timetable's when nothing is live", () => expect(rows([])).toEqual([["5R", [40]], ["7", [7]]]));
});

describe("ways", () => {
  it("names the nearest of four", () => {
    expect([-90, 350, 44, 46, 180].map(wayFor)).toEqual(["west", "north", "north", "east", "south"]);
  });
  it("reads a bus's from its next stop, and from the one before at the end", () => {
    const calls = [10, 20, 30].map((x) => ({ name: `s${x}`, x, y: 5 }));
    expect(wayFor(heading(calls, calls[0]!)!)).toBe("east");
    expect(wayFor(heading(calls, calls[2]!)!)).toBe("east");
    expect(heading([], calls[0]!)).toBeUndefined();
    expect(heading(calls, { name: "far", x: 90, y: 5 })).toBeUndefined();
  });
  it("turns an arrival's direction into the route's", () => {
    expect([routeDirection("7", "bus", 1), routeDirection("T", "metro", 1), routeDirection("Yellow", "bart", 0)]).toEqual([0, 1, 0]);
  });
});
