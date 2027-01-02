import { describe, expect, it } from "vitest";
import { runs } from "./city-lines";
import { reach } from "./city-reach";
import { readyFrom } from "./city-ready";

describe("the walks of a list around another place", () => {
  const calls = runs.find((r) => r.line === "N")!.calls, powell = calls.find((c) => c.name === "Powell")!;
  const here = { name: "Here", detail: "", x: calls[0]!.x, y: calls[0]!.y };
  const rows = [0, 1].map((direction) => ({ line: "N", mode: "metro", direction }));
  it("is the nearest of a station's trains, with each line's own way down", () => {
    const ways = rows.map((row) => readyFrom(here)(powell, row)!);
    const [found] = reach(here, [{ name: powell.name, x: powell.x, y: powell.y, rows: [{ line: "none", mode: "bus", direction: 0 }, ...rows] }]);
    expect(found).toEqual({ walk: Math.max(1, Math.round(Math.min(...ways.map((w) => w.walk)))), ready: [null, ...ways.map((w) => w.ready)] });
  });
  it("follows the rider, and has none for a line that doesn't stop there", () => {
    const stop = { name: powell.name, x: powell.x, y: powell.y, rows }, near = { ...here, x: powell.x, y: powell.y };
    expect(reach(near, [stop])[0]!.walk).toBeLessThan(reach(here, [stop])[0]!.walk!);
    expect(reach(here, [{ ...stop, rows: [{ line: "none", mode: "metro", direction: 0 }] }])).toEqual([{ walk: null, ready: [null] }]);
  });
});
