import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { type Commute, leaveAfter, LONGEST_NAME, minuteOf, MOST_COMMUTES, nearestFirst, putCommute, readCommutes, removeCommute, reverseCommute } from "./commutes";

const home = { name: "Judah & 19th Ave", detail: "San Francisco", lat: 37.7615, lon: -122.4769 };
const work = { name: "Embarcadero", detail: "Station", lat: 37.7929, lon: -122.397 };
const commute = (over: Partial<Commute> = {}): Commute => ({ id: "a", name: "Work", from: home, to: work, avoid: [], ...over });
const list = (saved: ReturnType<typeof putCommute>) => "commutes" in saved ? saved.commutes : saved.problem;

describe("saved commutes", () => {
  it("adds, edits in place and deletes", () => {
    const two = list(putCommute([commute()], commute({ id: "b", name: " Gym " }))) as Commute[];
    expect(two.map(c => c.name)).toEqual(["Work", "Gym"]);
    const edited = list(putCommute(two, commute({ name: "Office", avoid: ["bart"] }))) as Commute[];
    expect(edited.map(c => c.name)).toEqual(["Office", "Gym"]);
    expect(edited[0]!.avoid).toEqual(["bart"]);
    expect(removeCommute(edited, "a").map(c => c.id)).toEqual(["b"]);
    expect(readCommutes(JSON.stringify(edited))).toEqual(edited);
  });

  it("says why one can't be saved", () => {
    expect(putCommute([], commute({ name: "  " }))).toEqual({ problem: "name" });
    expect(putCommute([], commute({ name: "x".repeat(LONGEST_NAME + 1) }))).toEqual({ problem: "name" });
    expect(putCommute([], commute({ to: { ...work, lat: 1e9 } }))).toEqual({ problem: "place" });
    expect(putCommute([], commute({ to: "here" as never }))).toEqual({ problem: "place" });
    expect(putCommute([], commute({ to: { ...home, name: "Next door", lat: home.lat + 0.0003 } }))).toEqual({ problem: "same" });
    const full = Array.from({ length: MOST_COMMUTES }, (_, i) => commute({ id: `${i}` }));
    expect(putCommute(full, commute({ id: "one more" }))).toEqual({ problem: "full" });
    expect(list(putCommute(full, commute({ id: "3", name: "Edited" })))).toHaveLength(MOST_COMMUTES);
  });

  it("goes back the other way, unless it starts where the rider is", () => {
    expect(reverseCommute(commute())).toMatchObject({ id: "a", from: work, to: home });
    expect(reverseCommute(commute({ from: "here" }))).toBeNull();
  });

  it("keeps what the rider prefers, and nothing that isn't a time of day", () => {
    const kept = (over: object) => readCommutes(JSON.stringify([{ ...commute(), ...over }]))[0];
    expect(kept({ direct: true, after: 540 })).toEqual(commute({ direct: true, after: 540 }));
    expect(kept({ direct: true, after: 0 })).toEqual(commute({ direct: true, after: 0 }));
    for (const after of [-1, 1440, 9.5, "540", null]) expect(kept({ direct: "yes", after })).toEqual(commute());
  });

  it("leaves after a time of day in San Francisco, while that is still to come", () => {
    const morning = Date.parse("2027-01-04T08:41:20-08:00") / 1000;
    expect(minuteOf(morning)).toBe(8 * 60 + 41);
    expect(minuteOf(Date.parse("2027-01-04T00:05:00-08:00") / 1000)).toBe(5);
    expect(leaveAfter({ after: 600 }, morning)).toBe(Date.parse("2027-01-04T10:00:00-08:00") / 1000);
    for (const after of [undefined, 0, 8 * 60 + 41]) expect(leaveAfter({ after }, morning)).toBeUndefined();
    // On the nights that the clocks change.
    expect(leaveAfter({ after: 540 }, Date.parse("2027-03-14T00:30:00-08:00") / 1000)).toBe(Date.parse("2027-03-14T09:00:00-07:00") / 1000);
    expect(leaveAfter({ after: 540 }, Date.parse("2027-11-07T00:30:00-07:00") / 1000)).toBe(Date.parse("2027-11-07T09:00:00-08:00") / 1000);
  });

  it("puts those that start where the rider is first", () => {
    const back = commute({ id: "b", from: work, to: home }), here = commute({ id: "c", from: "here" });
    const ids = (spot?: { lat: number; lon: number }) => nearestFirst([commute(), back, here], spot).map(c => c.id).join("");
    expect([ids(), ids(home), ids(work), ids({ lat: 37.72, lon: -122.45 })]).toEqual(["abc", "acb", "bca", "cab"]);
  });

  it("reads what it can of a damaged list, and keeps nothing but the commute", () => {
    for (const bad of [null, undefined, "", "{", "3", "null", "{}"]) expect(readCommutes(bad)).toEqual([]);
    const kept = [null, 7, commute({ to: null as never }), { ...commute(), trip: { vehicleId: "1" }, avoid: ["f", "boats", 3] }, commute(), commute({ id: "b", from: "here" })];
    expect(readCommutes(JSON.stringify(kept))).toEqual([commute({ avoid: ["f"] }), commute({ id: "b", from: "here" })]);
  });
});

// The iOS app ships its own copy of the planner. Check both against fixed
// Pacific instants. Agreement alone would miss a shared calendar error.
const data = (file: string) => readFileSync(new URL("../data/" + file, import.meta.url), "utf8");
const packaged: { leaveAfter: typeof leaveAfter } = runInNewContext(data("city-planner.js") + "\nCityPlanner;", {
  cityNetworkJSON: data("city-network.json"),
});
const seconds = (iso: string) => Date.parse(iso) / 1000;

for (const [name, resolve] of [["shared", leaveAfter], ["iOS bundle", packaged.leaveAfter]] as const) {
  describe(name + " saved departure on the Pacific calendar", () => {
    it.each([
      ["2027-03-13T01:50-08:00", 150, "2027-03-13T02:30-08:00"],
      ["2027-03-14T01:50-08:00", 180, "2027-03-14T03:00-07:00"],
      ["2027-11-07T01:50-07:00", 150, "2027-11-07T02:30-08:00"],
      ["2027-11-07T01:10-08:00", 90, "2027-11-07T01:30-08:00"],
    ] as const)("keeps the date and clock from %s", (now, after, expected) => {
      expect(resolve({ after }, seconds(now))).toBe(seconds(expected));
    });

    it("does not substitute an earlier hour for a missing minute", () => {
      for (let after = 120; after < 180; after++) {
        expect(resolve({ after }, seconds("2027-03-14T01:50-08:00")), String(after)).toBeUndefined();
      }
    });

    it("keeps the last hour on the same short day", () => {
      const now = seconds("2027-03-14T00:30-08:00"), eleven = seconds("2027-03-14T23:00-07:00");
      for (let minute = 0; minute < 60; minute++) {
        expect(resolve({ after: 1380 + minute }, now), String(minute)).toBe(eleven + minute * 60);
      }
    });

    it("does not move midnight or a past choice to tomorrow", () => {
      for (const after of [0, 29, 30]) expect(resolve({ after }, seconds("2027-03-14T00:30-08:00"))).toBeUndefined();
    });
  });
}
