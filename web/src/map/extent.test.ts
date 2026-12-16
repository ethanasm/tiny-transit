import { describe, expect, it } from "vitest";
import { BAY, BODY, SPINE, STRIP, spineExtent, wideExtent, wideManifest } from "../test/wide-map";
import { bandsOf, drawnArea, drawnDepth, extentFrom, narrowestWidth, nearestDrawn, parseExtent, xLimits } from "./extent";

const m = wideManifest;

describe("extentFrom", () => {
  it("reads the extent from the file's text", () => {
    expect(extentFrom(JSON.stringify(wideExtent), m)).toEqual([BODY, BAY, STRIP]);
  });

  it("is no extent when the art ships no file, or the text is not an extent", () => {
    expect(extentFrom(null, m)).toBeNull();
    expect(extentFrom("<!doctype html>", m)).toBeNull();
    expect(extentFrom("{}", m)).toBeNull();
  });
});

describe("parseExtent", () => {
  it("reads the rectangles, clipped to the map", () => {
    expect(parseExtent(wideExtent, m)).toEqual([BODY, BAY, STRIP]);
    expect(parseExtent({ rects: [[-50, -50, 99999, 5000]] }, m)).toEqual([{ x0: 0, y0: 0, x1: m.width, y1: 5000 }]);
  });

  it("clips every rectangle to the optional right edge, omitting any beyond it", () => {
    const rects = [[0, 0, m.width, m.height], [6000, 0, 7000, 500]];
    expect(parseExtent({ rects, maxVisibleX: 5000 }, m)).toEqual([{ x0: 0, y0: 0, x1: 5000, y1: m.height }]);
    for (const maxVisibleX of [null, 0, true, "5000", Infinity]) {
      expect(parseExtent({ rects, maxVisibleX }, m)).toBeNull();
    }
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

describe("nearestDrawn", () => {
  const area = drawnArea(parseExtent(wideExtent, m), m.width, m.height);

  it("is the point itself when the art covers it", () => {
    const p = { x: BODY.x0 + 30, y: 5000 };
    expect(nearestDrawn(area, p)).toBe(p);
    const onTheEdge = { x: STRIP.x0, y: STRIP.y0 };
    expect(nearestDrawn(area, onTheEdge)).toBe(onTheEdge);
  });

  it("is the nearest point of the nearest rectangle for a point beside the T", () => {
    // Above the strip and left of the body: the strip's top edge is 300 px away, the body 4000.
    expect(nearestDrawn(area, { x: 1390, y: STRIP.y0 - 300 })).toEqual({ x: 1390, y: STRIP.y0 });
    // The same height, close to the body: the body's side is nearer than the strip.
    expect(nearestDrawn(area, { x: BODY.x0 - 100, y: STRIP.y0 - 300 })).toEqual({ x: BODY.x0, y: STRIP.y0 - 300 });
    // Past the strip's far corner: the corner.
    expect(nearestDrawn(area, { x: STRIP.x0 - 40, y: STRIP.y1 + 30 })).toEqual({ x: STRIP.x0, y: STRIP.y1 });
    // Past the bottom of the map.
    expect(nearestDrawn(area, { x: 8000, y: m.height + 500 })).toEqual({ x: 8000, y: BAY.y1 });
  });

  it("with no extent it is the nearest point of the map's rectangle", () => {
    const whole = drawnArea(null, m.width, m.height);
    expect(nearestDrawn(whole, { x: -50, y: 700 })).toEqual({ x: 0, y: 700 });
    expect(nearestDrawn(whole, { x: m.width + 9, y: m.height + 9 })).toEqual({ x: m.width, y: m.height });
  });
});

describe("drawnDepth", () => {
  it("is the distance to the map's nearest edge when the art fills it", () => {
    const whole = drawnArea(null, m.width, m.height);
    expect(drawnDepth(whole, { x: 100, y: 5000 })).toBe(100);
    expect(drawnDepth(whole, { x: m.width / 2, y: m.height - 40 })).toBe(40);
    expect(drawnDepth(whole, { x: -5, y: 5000 })).toBe(-5);
    expect(drawnDepth(whole, { x: m.width / 2, y: m.height + 5 })).toBe(-5);
    for (const p of [{ x: 3, y: 9 }, { x: 800, y: 20 }, { x: m.width - 7, y: 12000 }, { x: 4000, y: m.height - 2 }]) {
      expect(drawnDepth(whole, p)).toBe(Math.min(p.x, p.y, m.width - p.x, m.height - p.y));
    }
  });

  it("measures to the drawn outline on a T, not to the map's rectangle", () => {
    const area = drawnArea(parseExtent(wideExtent, m), m.width, m.height);
    const midBody = (BODY.x0 + BODY.x1) / 2;
    // In the body, well above the strip: the body's own sides are the edge.
    expect(drawnDepth(area, { x: BODY.x0 + 30, y: 5000 })).toBe(30);
    expect(drawnDepth(area, { x: midBody, y: 5000 })).toBe((BODY.x1 - BODY.x0) / 2);
    // Beside the body, in the undrawn corner above the strip: off the art, though inside the map.
    expect(drawnDepth(area, { x: STRIP.x0 + 200, y: 5000 })).toBeLessThan(0);
    // In the strip, just below its top edge and left of the body: the strip's top is the edge.
    expect(drawnDepth(area, { x: STRIP.x0 + 2000, y: STRIP.y0 + 25 })).toBe(25);
    // In the body's column where the strip joins it: no edge there, the art carries on down.
    expect(drawnDepth(area, { x: midBody, y: STRIP.y0 + 25 })).toBeGreaterThan(200);
  });

  // The waterfront art's own rectangles: Market's column, the Embarcadero arm to its left, and two
  // blocks at the bay end. Between the arm and the column, above the left block, nothing is drawn.
  const art = { width: 10166, height: 25123 };
  const artRects = parseExtent({ rects: [[6752, 60, 8360, 25080], [108, 22472, 5164, 24164], [8360, 23360, 10056, 25072], [5164, 23376, 6752, 25080]] }, art);
  const artArea = drawnArea(artRects, art.width, art.height);

  it("does not take a gap between two rectangles in one row of the map for drawn", () => {
    expect(drawnDepth(artArea, { x: 6000, y: 22900 })).toBeLessThan(0); // the undrawn block
    expect(drawnDepth(artArea, { x: 6000, y: 23500 })).toBeGreaterThan(0); // the block below it
    // Where rectangles meet side to side there is no edge: the middle of the join is deep inside.
    expect(drawnDepth(artArea, { x: 6752, y: 24200 })).toBeGreaterThan(800);
    expect(drawnDepth(artArea, { x: 5164, y: 23800 })).toBeGreaterThan(300);
  });

  it("never changes by more than the point moves, inside corners included", () => {
    // Walks across the column's left side and the arm's top where they meet the bay-end blocks.
    for (const [from, to] of [
      [{ x: 6782, y: 22000 }, { x: 6782, y: 24000 }],
      [{ x: 4000, y: 22400 }, { x: 7500, y: 23500 }],
      [{ x: 8300, y: 23000 }, { x: 9000, y: 23800 }],
    ] as const) {
      const steps = 4000;
      const stride = Math.hypot(to.x - from.x, to.y - from.y) / steps;
      let last = drawnDepth(artArea, from);
      for (let i = 1; i <= steps; i++) {
        const p = { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps };
        const d = drawnDepth(artArea, p);
        expect(Math.abs(d - last)).toBeLessThanOrEqual(stride + 1e-6);
        last = d;
      }
    }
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
