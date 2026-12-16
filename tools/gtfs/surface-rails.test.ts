import { describe, expect, it } from "vitest";
import type { Shape } from "../../shared/src/contract";
import type { Pt } from "../../shared/src/geo";
import { smoothSurfaceRails } from "./surface-rails";

function pair(offset: number): Shape[] {
  const out: Shape = {
    agency: "muni", line: "N", level: "street", direction: "outbound", seq: 0, id: "out",
    points: [[37.77, -122.4], [37.771, -122.4], [37.772, -122.4]],
  };
  return [out, {
    ...out, direction: "inbound", id: "back",
    points: [[37.772, -122.400002], [37.771, -122.4 + offset], [37.77, -122.4]],
  }];
}

describe("surface track pairing", () => {
  it("uses one centreline despite track switches and keeps each portal and clipped endpoint", () => {
    const shapes = pair(0.00006); // the match steps across the other lane by about five metres
    const ends = () => shapes.map(({ points }) => [points[0], points.at(-1)]);
    const before = ends();
    smoothSurfaceRails(shapes);
    expect(ends()).toEqual(before);
    const forward = shapes[0]!.points.slice(1, -1);
    expect(forward.length).toBeGreaterThan(1);
    expect(forward).toEqual(shapes[1]!.points.slice(1, -1).reverse());
  });

  it("straightens a Fourth Street track switch but preserves a wider detour", () => {
    const fourth = (shift: number) => {
      const portal: Pt = [37.780287, -122.399018];
      const south: Pt = [37.7755053, -122.3930311];
      const mid: Pt = [(portal[0] + south[0]) / 2 + shift, (portal[1] + south[1]) / 2];
      const shapes = pair(0);
      for (const s of shapes) {
        s.line = "T";
        s.points = s.direction === "outbound" ? [portal, mid, south] : [south, mid, portal];
      }
      smoothSurfaceRails(shapes);
      return shapes[0]!.points;
    };
    expect(fourth(0.00006)).toHaveLength(2);
    expect(fourth(0.0003).length).toBeGreaterThan(2);
  });

  it("keeps a paired Fourth Street course that overshoots the end and doubles back", () => {
    const portal: Pt = [37.780287, -122.399018];
    const south: Pt = [37.7755053, -122.3930311];
    const beyond: Pt = [south[0] + (south[0] - portal[0]) / 10, south[1] + (south[1] - portal[1]) / 10];
    const shapes = pair(0);
    for (const s of shapes) {
      s.line = "T";
      s.points = s.direction === "outbound" ? [portal, beyond, south] : [south, beyond, portal];
    }
    smoothSurfaceRails(shapes);
    for (const s of shapes) expect(Math.min(...s.points.map(([lat]) => lat))).toBeLessThan(south[0] - 0.0003);
  });

  it("leaves separate routings with common ends, one-way stretches, tunnels and buses alone", () => {
    const shapes: Shape[] = [
      ...pair(0.0004),
      { ...pair(0)[0]!, line: "T" },
      ...pair(0.00006).map((s) => ({ ...s, line: "J", level: "metro" as const })),
      ...pair(0.00006).map((s) => ({ ...s, line: "30" })),
    ];
    const before = structuredClone(shapes);
    smoothSurfaceRails(shapes);
    expect(shapes).toEqual(before);
  });
});
