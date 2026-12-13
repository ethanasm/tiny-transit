import { describe, expect, it } from "vitest";
import { BAY, BODY, SPINE, STRIP, spineExtent, wideExtent, wideManifest } from "../test/wide-map";
import { bandsOf, drawnDepth, narrowestWidth, parseExtent, xLimits } from "./extent";

const m = wideManifest;

describe("parseExtent", () => {
  it("reads the rectangles, clipped to the map", () => {
    expect(parseExtent(wideExtent, m)).toEqual([BODY, BAY, STRIP]);
    expect(parseExtent({ rects: [[-50, -50, 99999, 5000]] }, m)).toEqual([{ x0: 0, y0: 0, x1: m.width, y1: 5000 }]);
  });

  it("does not believe an extent that covers only a sliver of the map, which would pin the camera to it", () => {
    expect(parseExtent({ rects: [[0, 0, 10, 10]] }, m)).toBeNull();
    expect(parseExtent({ rects: [[0, 0, m.width, 100]] }, m)).toBeNull(); // a strip a few px tall
    expect(parseExtent({ rects: [[0, 0, 100, m.height]] }, m)).toBeNull(); // or a few px wide
    // Small parts are fine beside a part of real size.
    expect(parseExtent({ rects: [[0, 0, m.width, m.height / 2], [0, m.height / 2, 200, m.height / 2 + 50]] }, m)).toHaveLength(2);
  });

  it("is null for anything that is not an extent: a missing file answered with the page, a bad list", () => {
    expect(parseExtent(null, m)).toBeNull();
    expect(parseExtent("<!doctype html>", m)).toBeNull();
    expect(parseExtent({}, m)).toBeNull();
    expect(parseExtent({ rects: [] }, m)).toBeNull();
    expect(parseExtent({ rects: [[0, 0, 10]] }, m)).toBeNull();
    expect(parseExtent({ rects: [[0, 0, "10", 10]] }, m)).toBeNull();
    expect(parseExtent({ rects: [[5, 5, 5, 90]] }, m)).toBeNull(); // no area
  });
});

describe("bandsOf", () => {
  it("is the whole map when the art gives no extent", () => {
    expect(bandsOf(null, 1670, 23534)).toEqual([{ x0: 0, y0: 0, x1: 1670, y1: 23534 }]);
  });

  it("slices a T-shaped map top to bottom: the body, then the wider stretch where the strip joins, then the bay end", () => {
    const bands = bandsOf(parseExtent(wideExtent, m), m.width, m.height);
    expect(bands).toEqual([
      { x0: BODY.x0, y0: 0, x1: BODY.x1, y1: STRIP.y0 },
      { x0: STRIP.x0, y0: STRIP.y0, x1: BODY.x1, y1: STRIP.y1 },
      { x0: BAY.x0, y0: STRIP.y1, x1: BAY.x1, y1: BAY.y1 },
    ]);
    // The undrawn margin under the bay is not part of it.
    expect(bands.at(-1)!.y1).toBeLessThan(m.height);
  });

  it("spans a gap between rectangles side by side", () => {
    // Waterfront first: the strip does not reach the narrow spine, but the bay end joins them.
    const bands = bandsOf(parseExtent(spineExtent, m), m.width, m.height);
    expect(bands[0]).toEqual({ x0: SPINE.x0, y0: 0, x1: SPINE.x1, y1: STRIP.y0 });
    expect(bands[1]).toEqual({ x0: STRIP.x0, y0: STRIP.y0, x1: SPINE.x1, y1: BAY.y0 });
    expect(bands[2]).toEqual({ x0: STRIP.x0, y0: BAY.y0, x1: BAY.x1, y1: STRIP.y1 });
  });
});

describe("xLimits", () => {
  const bands = bandsOf(parseExtent(wideExtent, m), m.width, m.height);

  it("is the band's own width while the view is inside one band", () => {
    expect(xLimits(bands, 4000, 6000)).toEqual({ x0: BODY.x0, x1: BODY.x1 });
    expect(xLimits(bands, STRIP.y0 + 10, STRIP.y1 - 10)).toEqual({ x0: STRIP.x0, x1: BODY.x1 });
  });

  it("widens gradually as a wider band fills more of the view", () => {
    const h = 1000;
    let prev = BODY.x0;
    for (let share = 0.1; share <= 1.0001; share += 0.1) {
      const x = xLimits(bands, STRIP.y0 - h * (1 - share), STRIP.y0 + h * share);
      expect(x.x0).toBeLessThan(prev);
      expect(x.x0).toBeCloseTo(BODY.x0 + (STRIP.x0 - BODY.x0) * share, 3);
      expect(x.x1).toBeCloseTo(BODY.x1, 6);
      prev = x.x0;
    }
  });

  it("takes the nearest band when the view is past the drawn part", () => {
    expect(xLimits(bands, BAY.y1 + 50, BAY.y1 + 300)).toEqual({ x0: BAY.x0, x1: BAY.x1 });
    expect(xLimits(bands, -400, -100)).toEqual({ x0: BODY.x0, x1: BODY.x1 });
  });
});

describe("drawnDepth", () => {
  it("is the distance to the map's nearest edge when the art fills it", () => {
    const whole = bandsOf(null, m.width, m.height);
    expect(drawnDepth(whole, { x: 100, y: 5000 })).toBe(100);
    expect(drawnDepth(whole, { x: m.width / 2, y: m.height - 40 })).toBe(40);
    expect(drawnDepth(whole, { x: -5, y: 5000 })).toBeLessThanOrEqual(0);
    expect(drawnDepth(whole, { x: m.width / 2, y: m.height + 5 })).toBeLessThanOrEqual(0);
  });

  it("measures to the drawn outline on a T, not to the map's rectangle", () => {
    const bands = bandsOf(parseExtent(wideExtent, m), m.width, m.height);
    const midBody = (BODY.x0 + BODY.x1) / 2;
    // In the body, well above the strip: the body's own sides are the edge.
    expect(drawnDepth(bands, { x: BODY.x0 + 30, y: 5000 })).toBe(30);
    expect(drawnDepth(bands, { x: midBody, y: 5000 })).toBe((BODY.x1 - BODY.x0) / 2);
    // Beside the body, in the undrawn corner above the strip: off the art, though inside the map.
    expect(drawnDepth(bands, { x: STRIP.x0 + 200, y: 5000 })).toBeLessThanOrEqual(0);
    // In the strip, just below its top edge and left of the body: the strip's top is the edge.
    expect(drawnDepth(bands, { x: STRIP.x0 + 2000, y: STRIP.y0 + 25 })).toBe(25);
    // In the body's column where the strip joins it: no edge there, the art carries on down.
    expect(drawnDepth(bands, { x: midBody, y: STRIP.y0 + 25 })).toBeGreaterThan(200);
  });
});

describe("narrowestWidth", () => {
  it("is the body's width on the T, whichever body is drawn", () => {
    expect(narrowestWidth(bandsOf(parseExtent(wideExtent, m), m.width, m.height))).toBe(BODY.x1 - BODY.x0);
    expect(narrowestWidth(bandsOf(parseExtent(spineExtent, m), m.width, m.height))).toBe(SPINE.x1 - SPINE.x0);
  });

  it("leaves out a sliver of a band", () => {
    const bands = bandsOf(
      [
        { x0: 0, y0: 0, x1: 1000, y1: 5000 },
        { x0: 400, y0: 5000, x1: 600, y1: 5040 },
      ],
      1000,
      5040,
    );
    expect(narrowestWidth(bands)).toBe(1000);
  });
});
