import { expect, it } from "vitest";
import { marketPoint, trackStrokes } from "./sf-tracks";
import { modes, type Mode } from "./sf";

it("gives each mode a distinct cross section and reserves ties for Caltrain", () => {
  for (const night of [false, true]) {
    const styles = (Object.keys(modes) as Mode[]).map(mode => trackStrokes(mode, night));
    expect(new Set(styles.map(style => JSON.stringify(style))).size).toBe(5);
    for (const mode of Object.keys(modes) as Mode[]) {
      expect(trackStrokes(mode, night).some(([, , ties]) => ties)).toBe(mode === "train");
    }
  }
});

it("separates Market services only at overview and medium scales", () => {
  const point = { x: 953, y: 426 };
  for (const s of [.26, 1, 3, 5]) {
    expect(marketPoint(point, "bart", s).x).toBeGreaterThan(point.x);
    expect(marketPoint(point, "f", s).x).toBeLessThan(point.x);
    expect(marketPoint(point, "metro", s)).toEqual(point);
  }
  expect(marketPoint(point, "bart", 7)).toEqual(point);
  const pier = { x: 967, y: 251 };
  expect(marketPoint(pier, "f", 1)).toEqual(pier);
});
