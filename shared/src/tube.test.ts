import { describe, expect, it } from "vitest";
import type { Shape } from "./contract";
import { isTransbayTube, joinStretches } from "./tube";

const shape = (id: string, seq: number, points: [number, number][], over: Partial<Shape> = {}): Shape => ({
  id,
  agency: "bart",
  line: "Blue",
  direction: "outbound",
  level: "bart",
  seq,
  points,
  ...over,
});

describe("isTransbayTube", () => {
  it("picks out BART's stretch under the bay by its id", () => {
    expect(isTransbayTube(shape("bart:Blue:outbound:tube", 0, []))).toBe(true);
    expect(isTransbayTube(shape("bart:Blue:outbound:1", 1, []))).toBe(false);
    expect(isTransbayTube(shape("muni:N:outbound:tube", 0, [], { agency: "muni" }))).toBe(false);
  });
});

describe("joinStretches", () => {
  const tube = shape("bart:Blue:outbound:tube", 0, [[37.8, -122.38], [37.7957, -122.3921]]);
  const subway = shape("bart:Blue:outbound:1", 1, [[37.7957, -122.3921], [37.7929, -122.3969]]);

  it("joins a line's stretches in seq order, keeping a shared end once", () => {
    // Listed out of order, as the build lists the tubes last.
    const [joined, ...rest] = joinStretches([subway, tube]);
    expect(rest).toEqual([]);
    // Its own id, so the whole track does not read as the tube.
    expect(joined).toMatchObject({ id: "bart:Blue:outbound", seq: 0, level: "bart" });
    expect(isTransbayTube(joined!)).toBe(false);
    expect(joined!.points).toEqual([[37.8, -122.38], [37.7957, -122.3921], [37.7929, -122.3969]]);
  });

  it("bridges ends that are close and leaves stretches far apart separate", () => {
    const near = shape("near", 1, [[37.79572, -122.3921], [37.7929, -122.3969]]); // 2 m from the tube's end
    expect(joinStretches([tube, near])[0]!.points).toHaveLength(4);
    const far = shape("far", 1, [[37.79, -122.3921], [37.7929, -122.3969]]); // 630 m away
    expect(joinStretches([tube, far]).map((s) => s.id)).toEqual([tube.id, "far"]);
  });

  it("keeps lines and directions apart, in the order they first appear", () => {
    const back = shape("bart:Blue:inbound:0", 0, [[37.7929, -122.3969], [37.7957, -122.3921]], { direction: "inbound" });
    const red = shape("bart:Red:outbound:1", 1, [[37.7957, -122.3921], [37.7929, -122.3969]], { line: "Red" });
    expect(joinStretches([back, subway, red, tube]).map((s) => s.id)).toEqual([back.id, "bart:Blue:outbound", red.id]);
  });

  it("leaves its input untouched", () => {
    const before = JSON.stringify([tube, subway]);
    joinStretches([tube, subway]);
    expect(JSON.stringify([tube, subway])).toBe(before);
  });
});
