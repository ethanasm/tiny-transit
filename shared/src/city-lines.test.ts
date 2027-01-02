import { expect, it } from "vitest";
import { type Run, runs } from "./city-lines";
import { distance } from "./city-places";
import type { Point } from "./city-planner";

const run = (line: string, direction: number) => runs.find((r) => r.line === line && r.direction === direction)!;
/** Where two lines cross, closest to a place. They do so more than once. */
function crossing(a: Run, b: Run, near: Point) {
  let best: Point | undefined;
  for (let i = 1; i < a.path.length; i++) for (let j = 1; j < b.path.length; j++) {
    const p = a.path[i - 1]!, q = b.path[j - 1]!, [dx, dy] = [a.path[i]!.x - p.x, a.path[i]!.y - p.y], [ex, ey] = [b.path[j]!.x - q.x, b.path[j]!.y - q.y];
    const d = dx * ey - dy * ex, t = ((q.x - p.x) * ey - (q.y - p.y) * ex) / d, u = ((q.x - p.x) * dy - (q.y - p.y) * dx) / d;
    if (d && t >= 0 && t <= 1 && u >= 0 && u <= 1) {
      const at = { x: p.x + dx * t, y: p.y + dy * t };
      if (!best || distance(at, near) < distance(best, near)) best = at;
    }
  }
  return best;
}

// Map units of about 11 m.
it.each([0, 1])("takes the N across the T to its platform beside Caltrain (direction %i)", (direction) => {
  const n = run("N", direction), end = direction ? n.path.at(-1)! : n.path[0]!, king = n.calls.at(direction ? -1 : 0)!;
  expect(king.name).toBe("4th & King");
  expect(distance(end, king)).toBeLessThan(0.3);
  for (const way of [0, 1]) {
    const t = run("T", way), at = crossing(n, t, king)!;
    expect(at).toBeDefined();
    // Past the crossing, on Caltrain's side, and no further than the platform.
    expect(end.x).toBeLessThan(at.x - 0.3);
    expect(distance(end, at)).toBeLessThan(1.5);
  }
});
