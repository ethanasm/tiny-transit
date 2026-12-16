import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { MapManifest } from "@tms/shared";
import { Windows, isNight } from "./lighting";
import { visibleTiles } from "./tiles";

const read = (path: string) => JSON.parse(readFileSync(new URL(`../../public/lidar/${path}`, import.meta.url), "utf8"));
const m = read("manifest.json") as MapManifest;

describe("San Francisco lighting", () => {
  it.each([
    ["2026-12-14T15:15:00Z", true], ["2026-12-14T15:20:00Z", false],
    ["2026-12-15T00:50:00Z", false], ["2026-12-15T00:57:00Z", true],
    ["2026-06-21T12:45:00Z", true], ["2026-06-21T12:51:00Z", false],
    ["2026-06-22T03:32:00Z", false], ["2026-06-22T03:38:00Z", true],
  ] as const)("follows Pacific sunrise/sunset at %s, unless overridden", (iso, night) => {
    expect(isNight("auto", Date.parse(iso))).toBe(night);
    expect(isNight("day", Date.parse(iso))).toBe(false);
    expect(isNight("night", Date.parse(iso))).toBe(true);
  });

  it("draws the same window across joins and levels and ignores mismatched art", () => {
    const p = [510, 60, 8, 10, 2, 1] as [number, number, number, number, number, number];
    const windows = new Windows(m, { ...m, panes: [p, [510, 60, 0, 10, 2, 1]] });
    const other = new Windows(m, { ...m, width: 1, panes: [p] });
    for (const level of m.levels.keys()) {
      for (const tile of visibleTiles(m, level, { x0: 508, y0: 50, x1: 515, y1: 70 })) {
        expect([...windows.near(tile)]).toEqual([p]);
        expect([...other.near(tile)]).toEqual([]);
      }
    }
  });

  it("indexes the shipped panes, including the Ferry Building clock", () => {
    const file = read("windows.json");
    const windows = new Windows(m, file);
    const panes = [...windows.near({ col: 0, row: 0, x: 0, y: 0, size: Math.max(m.width, m.height), url: "" })];
    expect(panes.length).toBe(file.panes.length);
    expect(panes.filter((pane) => pane[5] === 4)).toEqual([[10416, 23993, 35, 29, 3, 4]]);
  });
});
