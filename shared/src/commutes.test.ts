import { describe, expect, it } from "vitest";
import { type Commute, LONGEST_NAME, MOST_COMMUTES, putCommute, readCommutes, removeCommute, reverseCommute } from "./commutes";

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
    expect(putCommute([], commute({ to: { ...home, name: "Next door", lat: home.lat + 0.0001 } }))).toEqual({ problem: "same" });
    const full = Array.from({ length: MOST_COMMUTES }, (_, i) => commute({ id: `${i}` }));
    expect(putCommute(full, commute({ id: "one more" }))).toEqual({ problem: "full" });
    expect(list(putCommute(full, commute({ id: "3", name: "Edited" })))).toHaveLength(MOST_COMMUTES);
  });

  it("goes back the other way, unless it starts where the rider is", () => {
    expect(reverseCommute(commute())).toMatchObject({ id: "a", from: work, to: home });
    expect(reverseCommute(commute({ from: "here" }))).toBeNull();
  });

  it("reads what it can of a damaged list, and keeps nothing but the commute", () => {
    for (const bad of [null, undefined, "", "{", "3", "null", "{}"]) expect(readCommutes(bad)).toEqual([]);
    const kept = [null, 7, commute({ to: null as never }), { ...commute(), trip: { vehicleId: "1" }, avoid: ["f", "boats", 3] }, commute(), commute({ id: "b", from: "here" })];
    expect(readCommutes(JSON.stringify(kept))).toEqual([commute({ avoid: ["f"] }), commute({ id: "b", from: "here" })]);
  });
});
