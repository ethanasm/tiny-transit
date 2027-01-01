import { describe, expect, it } from "vitest";
import { doors } from "./city-doors";
import { project, runs } from "./city-lines";
import { locate, type Place } from "./city-planner";
import { metres, walksFrom } from "./city-walk";

const home: Place = { ...locate(37.7652, -122.4300)!, name: "Home" };

describe("a walk", () => {
  const run = runs.find(r => r.line === "J")!, church = { ...run.calls.find(c => c.name.startsWith("Church"))!, detail: "" };

  it("has the path that it was measured along, whenever that is read", () => {
    const walk = walksFrom(home)({ ...home, x: home.x + 20, y: home.y + 15, name: "Work" })!;
    const copy = { ...walk }, text = JSON.parse(JSON.stringify(walk));
    expect(walk.path.length).toBeGreaterThan(3);
    expect(walk.path[0]).toEqual(expect.objectContaining({ x: home.x, y: home.y }));
    expect(walk.path.at(-1)).toMatchObject({ x: home.x + 20, y: home.y + 15 });
    expect(Math.abs(metres(walk.path) - walk.metres)).toBeLessThanOrEqual(0.5);
    expect(walk.path).toBe(walk.path);
    expect(copy.path).toEqual(walk.path);
    expect(text.path.map(({ x, y }: Place) => [x, y])).toEqual(walk.path.map(({ x, y }) => [x, y]));
  });

  it("is the same the other way round, and through a station's entrance", () => {
    const from = walksFrom(home), entrances = doors(run, church);
    const there = from(church, false, entrances)!, back = from(church, true, entrances)!;
    expect(back).toMatchObject({ from: there.to, to: there.from, metres: there.metres, minutes: there.minutes });
    expect(back.path.map(({ x, y }) => [x, y])).toEqual(there.path.map(({ x, y }) => [x, y]).reverse());
    expect(there.path.at(-1)).toMatchObject({ x: church.x, y: church.y });
  });
});

it("finds the nearest piece of a line, however much of the line is passed over", () => {
  let found = 0;
  for (const run of runs) {
    for (let n = 0; n < 200; n++) {
      // Spread around the line's own points, some too far off.
      const near = run.path[(n * 37) % run.path.length]!, q = { x: near.x + ((n * 7) % 25) - 12, y: near.y + ((n * 11) % 25) - 12 };
      let gap = Infinity;
      for (let i = 1; i < run.path.length; i++) {
        const a = run.path[i - 1]!, b = run.path[i]!, dx = b.x - a.x, dy = b.y - a.y, d = dx * dx + dy * dy;
        if (!d) continue;
        const t = Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / d));
        gap = Math.min(gap, Math.hypot(q.x - a.x - dx * t, q.y - a.y - dy * t));
      }
      const at = project(run, q);
      if (gap > 10) expect(at).toBeUndefined();
      else {
        found++;
        expect(at!.error).toBeCloseTo(gap, 6);
      }
    }
  }
  expect(found).toBeGreaterThan(1000);
});
