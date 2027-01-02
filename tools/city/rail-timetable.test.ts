import { expect, it } from "vitest";
import type { Timetable } from "../../shared/src/city-timetable";
import { after } from "./rail-timetable";

it("puts the days before a new timetable in front of it, and leaves the new one as it is", () => {
  const old: Timetable = { version: "old", days: [[1, [0]], [2, [1]], [3, [2]], [4, [1]]], lines: {
    Red: { key: 7, runs: [[0, "North", [0, 1], ["a"], ["zero", "one", ""]], [1, "South", [1, 0], ["b"], ["zero", "", ""]]] },
    Gone: { key: 8, runs: [[0, "Out", [0, 1], ["c"], ["", "", "two"]]] } } };
  const next: Timetable = { version: "new", days: [[4, [0, 1]], [5, [0]]], lines: { Red: { key: 7, runs: [[0, "North", [0, 1], ["d"], ["new", "more"]]] } } };
  expect(after(old, next, 2)).toEqual({ version: "new", days: [[2, [2]], [3, [3]], [4, [0, 1]], [5, [0]]], lines: {
    Red: { key: 7, runs: [[0, "North", [0, 1], ["d"], ["new", "more"]], [0, "North", [0, 1], ["a"], ["", "", "one", ""]]] },
    Gone: { key: 8, runs: [[0, "Out", [0, 1], ["c"], ["", "", "", "two"]]] } } });
  expect(next.lines.Red!.runs).toHaveLength(1);
});
