// The extent.json the art ships, checked against the rules the page relies on: every rectangle lies inside the
// map, in whole px, with no two overlapping (overlaps would count the same ground twice in the bands and leave
// rectangle sides inside the art, which the page fogs over).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseExtent } from "./extent";

const read = (path: string) => JSON.parse(readFileSync(new URL(`../../public/lidar/${path}`, import.meta.url), "utf8"));
const m = read("manifest.json") as { width: number; height: number };
const raw = read("extent.json") as { rects: number[][] };

describe("the shipped extent.json", () => {
  it("is whole-px rectangles inside the map, which the page reads unclipped", () => {
    for (const r of raw.rects) {
      const [x0, y0, x1, y1] = r as [number, number, number, number];
      expect(r.every(Number.isInteger), `${r}`).toBe(true);
      expect(0 <= x0 && x0 < x1 && x1 <= m.width && 0 <= y0 && y0 < y1 && y1 <= m.height, `${r}`).toBe(true);
    }
    expect(parseExtent(raw, m)).toEqual(raw.rects.map(([x0, y0, x1, y1]) => ({ x0, y0, x1, y1 })));
  });

  it("has no two rectangles overlapping", () => {
    const rs = raw.rects;
    for (let i = 0; i < rs.length; i++)
      for (let j = i + 1; j < rs.length; j++) {
        const [a, b] = [rs[i]!, rs[j]!];
        const overlap = a[0]! < b[2]! && b[0]! < a[2]! && a[1]! < b[3]! && b[1]! < a[3]!;
        expect(overlap, `${a} and ${b}`).toBe(false);
      }
  });
});
