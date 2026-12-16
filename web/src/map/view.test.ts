import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { BAY, BODY, MARKET_X, SPINE, STRIP, spineExtent, wideExtent, wideManifest } from "../test/wide-map";
import { bandsOf, drawnArea, drawnDepth, nearestDrawn, parseExtent } from "./extent";
import { Camera, wheelAction } from "./view";

// The placeholder map is 1536 x 2176 image px; the phone screen is 390 x 844 CSS px.
const cam = () => new Camera(1536, 2176, 390, 844);

describe("Camera", () => {
  it("keeps the image point under the finger fixed when zooming", () => {
    const c = cam();
    c.zoomAt(1.6, 1, 1); // start from somewhere legal
    c.panBy(-300, -400);
    const finger = { x: 200, y: 300 };
    const before = c.toImage(finger);
    c.zoomAt(1.5, finger.x, finger.y);
    const after = c.toScreen(before);
    expect(after.x).toBeCloseTo(finger.x, 6);
    expect(after.y).toBeCloseTo(finger.y, 6);
  });

  it("does not let a pan pull the image edge inside the screen", () => {
    const c = cam();
    c.zoomAt(2, 0, 0);
    c.panBy(5000, 5000); // drag far right and down: the image's top-left corner wants to come in
    expect(c.toScreen({ x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
    c.panBy(-99999, -99999); // and far the other way
    const br = c.toScreen({ x: 1536, y: 2176 });
    expect(br.x).toBeCloseTo(390, 6);
    expect(br.y).toBeCloseTo(844, 6);
  });

  it("never zooms out past the point where the image is smaller than the screen", () => {
    const c = cam();
    c.zoomAt(0.001, 100, 100);
    expect(c.scale).toBeCloseTo(844 / 2176, 9); // height is the binding side here
    expect(1536 * c.scale).toBeGreaterThanOrEqual(390);
  });

  it("never zooms in past 2 CSS px per image px", () => {
    const c = cam();
    c.zoomAt(1000, 100, 100);
    expect(c.scale).toBe(2);
  });

  it("centres an image point in the part of the screen the sheet leaves open", () => {
    const c = cam();
    c.zoomAt(2, 0, 0);
    c.insets = { top: 0, bottom: 300 };
    c.centreOn({ x: 700, y: 1000 });
    const s = c.toScreen({ x: 700, y: 1000 });
    expect(s.x).toBeCloseTo(195, 6);
    expect(s.y).toBeCloseTo((844 - 300) / 2, 6);
  });
});

describe("Camera with an edge margin", () => {
  const margin = 44;
  const cam = () => new Camera(1536, 2176, 390, 844, margin);

  it("lets a pan show at most the margin past each edge", () => {
    const c = cam();
    c.zoomAt(2, 0, 0);
    c.panBy(5000, 5000);
    expect(c.toScreen({ x: 0, y: 0 })).toEqual({ x: margin, y: margin });
    c.panBy(-99999, -99999);
    const br = c.toScreen({ x: 1536, y: 2176 });
    expect(br.x).toBeCloseTo(390 - margin, 6);
    expect(br.y).toBeCloseTo(844 - margin, 6);
  });

  it("zooms out only until the image and its margins fill the screen", () => {
    const c = cam();
    c.zoomAt(0.001, 100, 100);
    expect(c.scale).toBeCloseTo((844 - 2 * margin) / 2176, 9);
    const tl = c.toScreen({ x: 0, y: 0 });
    const br = c.toScreen({ x: 1536, y: 2176 });
    expect(tl.y).toBeCloseTo(margin, 6);
    expect(844 - br.y).toBeCloseTo(margin, 6);
    expect(tl.x).toBeLessThanOrEqual(margin);
    expect(br.x).toBeGreaterThanOrEqual(390 - margin);
  });

  it("runs the map under the top bar but stops its bottom edge at the sheet", () => {
    const c = cam();
    c.zoomAt(2, 0, 0);
    c.insets = { top: 70, bottom: 260 };
    c.panBy(0, 99999);
    expect(c.toScreen({ x: 0, y: 0 }).y).toBeCloseTo(margin, 6);
    c.panBy(0, -99999);
    expect(c.toScreen({ x: 0, y: 2176 }).y).toBeCloseTo(844 - 260 - margin, 6);
  });

  it("keeps a wide map's long side within the margin on a desktop window", () => {
    const c = new Camera(12000, 3000, 1440, 900, margin);
    c.zoomAt(0.001, 0, 0);
    expect(c.toScreen({ x: 0, y: 0 }).y).toBeGreaterThanOrEqual(margin - 1e-6);
    expect(c.toScreen({ x: 0, y: 3000 }).y).toBeLessThanOrEqual(900 - margin + 1e-6);
    expect(c.toScreen({ x: 0, y: 0 }).x).toBeLessThanOrEqual(margin);
  });
});

describe("Camera on a T-shaped map", () => {
  const m = wideManifest;
  const margin = 36;
  const bandsFor = (extent: { rects: number[][] }) => bandsOf(parseExtent(extent, m), m.width, m.height);
  const drawnFor = (extent: { rects: number[][] }) => drawnArea(parseExtent(extent, m), m.width, m.height);
  const phone = (extent = wideExtent) => new Camera(m.width, m.height, 390, 844, margin, bandsFor(extent), drawnFor(extent));

  it("zooms out until Market's drawn width fills the screen, not until the whole rectangle does", () => {
    const c = phone();
    c.zoomAt(0.0001, 195, 400);
    expect(c.scale).toBeCloseTo((390 - 2 * margin) / (BODY.x1 - BODY.x0), 9);
    // The rectangle alone would have let the whole 5 km onto one phone screen.
    expect(c.scale).toBeGreaterThan(1.8 * new Camera(m.width, m.height, 390, 844, margin).minScale);
    // Waterfront first: the narrow spine sets it, as today's art does.
    const s = phone(spineExtent);
    s.zoomAt(0.0001, 195, 400);
    expect(s.scale).toBeCloseTo((390 - 2 * margin) / (SPINE.x1 - SPINE.x0), 9);
  });

  it("up on Market, a pan sideways stops at the body's edge, with the undrawn corner off screen", () => {
    const c = phone();
    c.zoomAt(0.5 / c.scale, 0, 0);
    c.centreOn({ x: MARKET_X, y: 9000 });
    c.panBy(99999, 0); // drag right: the view goes left, towards the undrawn corner
    expect(c.toScreen({ x: BODY.x0, y: 0 }).x).toBeCloseTo(margin, 6);
    c.panBy(-99999, 0);
    expect(c.toScreen({ x: BODY.x1, y: 0 }).x).toBeCloseTo(390 - margin, 6);
  });

  it("at the bay end, the same pan carries on along the Embarcadero strip", () => {
    const c = phone();
    c.zoomAt(0.5 / c.scale, 0, 0);
    c.centreOn({ x: MARKET_X, y: (STRIP.y0 + STRIP.y1) / 2 });
    c.panBy(99999, 0);
    const left = c.toImage({ x: 0, y: 0 }).x;
    expect(left).toBeLessThan(BODY.x0 - 3000);
    expect(left).toBeGreaterThanOrEqual(STRIP.x0 - margin / c.scale - 1e-6);
  });

  it("from the strip's far end, a climb stops at the strip; along the strip and up Market it goes smoothly", () => {
    const c = phone();
    c.zoomAt(0.5 / c.scale, 0, 0);
    c.centreOn({ x: STRIP.x0 + 400, y: (STRIP.y0 + STRIP.y1) / 2 });
    const step = (dx: number, dy: number, n: number) => {
      for (let i = 0; i < n; i++) {
        const prev = { ox: c.ox, oy: c.oy };
        c.panBy(dx, dy);
        expect(Math.hypot(c.ox - prev.ox, c.oy - prev.oy)).toBeLessThan(80);
      }
    };
    // Straight up from the strip's end is undrawn ground: the map stops, as at its edge, rather
    // than sliding the view across a screen of fog to the body.
    step(0, 12, 400);
    const stuck = c.toImage(c.openMiddle());
    expect(stuck.x).toBeLessThan(BODY.x0 - 1000); // still out on the strip, short of the body
    expect(stuck.y).toBeGreaterThan(STRIP.y0 - 600);
    // Along the strip to the body (the map slides left), then up Market.
    step(-12, 0, 600);
    step(0, 12, 400);
    expect(c.toImage({ x: 0, y: 0 }).x).toBeGreaterThanOrEqual(BODY.x0 - margin / c.scale - 1e-6);
    expect(c.toImage(c.openMiddle()).y).toBeLessThan(STRIP.y0 - 2000);
  });

  it("stops at the drawn bay's end, not at the rectangle's undrawn bottom margin", () => {
    const c = phone();
    c.zoomAt(0.5 / c.scale, 0, 0);
    c.insets = { top: 100, bottom: 300 };
    c.centreOn({ x: MARKET_X, y: 99999 });
    expect(c.toScreen({ x: 0, y: BAY.y1 }).y).toBeCloseTo(844 - 300 - margin, 6);
  });

  describe("going to a stop beside the T (centreNear)", () => {
    const off = (c: Camera, p: { x: number; y: number }) => {
      const s = c.toScreen(p);
      const mid = c.openMiddle();
      return Math.hypot(s.x - mid.x, s.y - mid.y);
    };
    const usual = (extent = wideExtent) => {
      const c = phone(extent);
      c.zoomAt(0.8 / c.scale, 0, 0);
      c.insets = { top: 110, bottom: 420 };
      return c;
    };
    // A stop on the Embarcadero past the strip's drawn part: above the strip, far left of the body.
    const stop = { x: STRIP.x0 + 160, y: STRIP.y0 - 670 };

    it("centreOn leaves it a long way off: level with the stop only the body is on screen", () => {
      const c = usual();
      c.centreOn(stop);
      expect(off(c, stop) / 0.8 / m.pxPerMetre).toBeGreaterThan(700); // metres
    });

    it("aimed at the nearest drawn point, the view comes down onto the strip and across to it", () => {
      const area = drawnArea(parseExtent(wideExtent, m), m.width, m.height);
      const aim = nearestDrawn(area, stop);
      expect(aim).toEqual({ x: stop.x, y: STRIP.y0 });
      const c = usual();
      c.centreNear(aim);
      // The strip's end is within 100 m of the open map's middle, and what is in that middle is
      // drawn: the strip fills the open map. The aim itself is on the strip's top edge, which the
      // view keeps at the top of the screen (under the top bar), because any of the map above the
      // strip on screen would pull the view back towards the body.
      const at = c.toScreen(aim);
      expect(at.x).toBeGreaterThan(0);
      expect(at.x).toBeLessThan(390);
      expect(at.y).toBeGreaterThan(-0.01);
      expect(at.y).toBeLessThan(2);
      expect(at.y).toBeLessThan(844 - 420);
      expect(off(c, aim) / 0.8 / m.pxPerMetre).toBeLessThan(100);
      const middle = c.toImage(c.openMiddle());
      expect(middle.y).toBeGreaterThan(STRIP.y0);
      expect(middle.y).toBeLessThan(STRIP.y1);
      expect(middle.x).toBeLessThan(STRIP.x0 + 600);
      // centreOn(aim) is not close.
      const plain = usual();
      plain.centreOn(aim);
      expect(off(plain, aim)).toBeGreaterThan(4 * off(c, aim));
      // Nothing it could have picked is nearer: try every view a few px apart, up and down.
      const best = off(c, aim);
      for (let dy = -900; dy <= 900; dy += 3) {
        const t = usual();
        t.centreOn({ x: aim.x, y: aim.y + dy });
        expect(off(t, aim)).toBeGreaterThan(best - 2);
      }
    });

    it("moves smoothly as the sheet changes height, a pixel at a time", () => {
      // The page aims again on every change of the sheet's height. The best view sits where the top
      // of the screen meets the strip's top edge; a search in steps alone made the map saw sideways
      // by up to 16 px per pixel of sheet.
      const aim = nearestDrawn(drawnArea(parseExtent(wideExtent, m), m.width, m.height), stop);
      for (const zoom of [0.8, 2]) {
        const c = phone();
        c.zoomAt(zoom / c.scale, 0, 0);
        let last: { x: number; y: number } | null = null;
        let most = 0;
        for (let bottom = 300; bottom <= 440; bottom++) {
          c.insets = { top: 110, bottom };
          c.centreNear(aim);
          const at = c.toScreen(aim);
          if (last) most = Math.max(most, Math.abs(at.x - last.x), Math.abs(at.y - last.y));
          last = at;
        }
        expect(most).toBeLessThan(1);
      }
    });

    it("is centreOn for a point the camera can centre", () => {
      for (const p of [{ x: MARKET_X, y: 9000 }, { x: STRIP.x0 + 2000, y: (STRIP.y0 + STRIP.y1) / 2 }, { x: MARKET_X, y: BAY.y0 + 400 }]) {
        const a = usual();
        const b = usual();
        a.centreOn(p);
        b.centreNear(p);
        expect(off(a, p)).toBeCloseTo(0, 6);
        expect(b.toScreen(p)).toEqual(a.toScreen(p));
      }
    });

    it("on a plain rectangle it is centreOn everywhere, edges and corners included", () => {
      for (const p of [{ x: 0, y: 0 }, { x: m.width, y: 12000 }, { x: 5000, y: m.height }, { x: -400, y: -400 }, { x: 5000, y: 12000 }]) {
        const a = new Camera(m.width, m.height, 390, 844, margin);
        const b = new Camera(m.width, m.height, 390, 844, margin);
        for (const c of [a, b]) {
          c.zoomAt(0.8 / c.scale, 0, 0);
          c.insets = { top: 110, bottom: 420 };
        }
        a.centreOn(p);
        b.centreNear(p);
        expect(b.toScreen(p)).toEqual(a.toScreen(p));
      }
    });
  });

  it("with no extent it is the plain rectangle", () => {
    const a = new Camera(1670, 23534, 390, 844, margin);
    const b = new Camera(1670, 23534, 390, 844, margin, bandsOf(null, 1670, 23534));
    for (const c of [a, b]) {
      c.zoomAt(0.7 / c.scale, 10, 10);
      c.panBy(-333, -4444);
    }
    expect([a.scale, a.ox, a.oy]).toEqual([b.scale, b.ox, b.oy]);
  });
});

describe("Camera kept over the drawn part", () => {
  const m = wideManifest;
  const margin = 36;
  const rects = parseExtent(wideExtent, m);
  const area = drawnArea(rects, m.width, m.height);
  const camera = (w: number, h: number) => new Camera(m.width, m.height, w, h, margin, bandsOf(rects, m.width, m.height), area);
  /** How far the open middle is off the art, in CSS px (0 on the art). */
  const offArt = (c: Camera) => Math.max(0, -drawnDepth(area, c.toImage(c.openMiddle())) * c.scale);
  // Above the strip and left of the body: inside the image's box, but undrawn.
  const corner = { x: (STRIP.x0 + BODY.x0) / 2, y: STRIP.y0 - 1500 };

  it("won't sit on the undrawn corner: the open middle comes back onto the art", () => {
    for (const [w, h] of [[390, 844], [2000, 1080]] as const) {
      const c = camera(w, h);
      c.zoomAt(0.8 / c.scale, 0, 0);
      c.centreOn(corner);
      expect(offArt(c)).toBeLessThan(1e-6);
    }
  });

  it("holds that through any pan and zoom, on a phone and a wide desktop", () => {
    let seed = 1;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (const [w, h] of [[390, 844], [2000, 1080]] as const) {
      const c = camera(w, h);
      c.insets = { top: 0, bottom: w < 800 ? 300 : 0 };
      for (let i = 0; i < 2000; i++) {
        if (rand() < 0.2) c.zoomAt(Math.exp((rand() - 0.5) * 2), rand() * w, rand() * h);
        else c.panBy((rand() - 0.5) * 3000, (rand() - 0.5) * 3000);
        expect(offArt(c)).toBeLessThan(1e-6);
      }
    }
  });

  it("still reaches both ends of the strip and the top of Market", () => {
    for (const p of [{ x: STRIP.x0 + 50, y: (STRIP.y0 + STRIP.y1) / 2 }, { x: STRIP.x1 - 50, y: (STRIP.y0 + STRIP.y1) / 2 }, { x: MARKET_X, y: BODY.y0 + 50 }]) {
      const c = camera(390, 844);
      c.zoomAt(0.8 / c.scale, 0, 0);
      c.centreNear(p);
      const at = c.toScreen(p);
      expect(at.x).toBeGreaterThan(0);
      expect(at.x).toBeLessThan(390);
      expect(at.y).toBeGreaterThan(0);
      expect(at.y).toBeLessThan(844);
    }
  });

  it("moves without a jump wherever the limit takes hold", () => {
    const c = camera(390, 844);
    c.zoomAt(0.5 / c.scale, 0, 0);
    c.centreOn({ x: STRIP.x0 + 400, y: (STRIP.y0 + STRIP.y1) / 2 });
    for (const [dx, dy] of [[0, 12], [12, 0], [-12, 0], [0, -12], [9, 9], [-9, 9]] as const)
      for (let i = 0; i < 300; i++) {
        const before = c.toImage(c.openMiddle());
        c.panBy(dx, dy);
        const after = c.toImage(c.openMiddle());
        expect(Math.hypot(after.x - before.x, after.y - before.y) * c.scale).toBeLessThan(80);
      }
  });
});

describe("wheelAction", () => {
  it("scrolls the map like a page: wheel down travels down the screen, towards the bay", () => {
    expect(wheelAction(0, 120, false)).toEqual({ dx: -0, dy: -120 });
    expect(wheelAction(30, -8, false)).toEqual({ dx: -30, dy: 8 });
  });

  it("zooms with Ctrl or Cmd held, which is how a trackpad pinch arrives: fingers apart zooms in", () => {
    const pinchOut = wheelAction(0, -6, true);
    const pinchIn = wheelAction(0, 6, true);
    expect("zoom" in pinchOut && pinchOut.zoom).toBeGreaterThan(1);
    expect("zoom" in pinchIn && pinchIn.zoom).toBeLessThan(1);
  });

  it("holds one notch of a mouse wheel to a step of about a quarter, and leaves a pinch's small deltas alone", () => {
    const notch = wheelAction(0, -120, true);
    expect("zoom" in notch && notch.zoom).toBeLessThan(1.35);
    expect("zoom" in notch && notch.zoom).toBeGreaterThan(1.2);
    const pinch = wheelAction(0, -6, true);
    expect("zoom" in pinch && pinch.zoom).toBeCloseTo(Math.exp(0.06), 9);
  });
});

describe("Camera on the real map's extent", () => {
  const m = JSON.parse(readFileSync(new URL("../../public/lidar/manifest.json", import.meta.url), "utf8")) as { width: number; height: number };
  const rects = parseExtent(JSON.parse(readFileSync(new URL("../../public/lidar/extent.json", import.meta.url), "utf8")), m);
  const area = drawnArea(rects, m.width, m.height);
  const camera = (w: number, h: number) => new Camera(m.width, m.height, w, h, 36, bandsOf(rects, m.width, m.height), area);
  const offArt = (c: Camera) => Math.max(0, -drawnDepth(area, c.toImage(c.openMiddle())) * c.scale);

  it("preserves a drag when pinching beyond minimum zoom", () => {
    const c = camera(390, 844);
    c.insets = { top: 80, bottom: 422 };
    c.centreOn({ x: 8500, y: 15000 });
    for (let i = 0; i < 8; i++) c.panBy(0, 8);
    const at = [c.ox, c.oy];
    c.zoomAt(0.7, 195, 300);
    expect([c.ox, c.oy]).toEqual(at);
  });

  it("keeps 4th & King in reach through diagonal drags at minimum zoom", () => {
    for (const [w, h] of [[390, 844], [1328, 890]] as const) {
      const c = camera(w, h);
      if (w === 390) c.insets = { top: 80, bottom: 422 };
      c.centreOn({ x: 10300, y: 23500 });
      for (let i = 0; i < 260; i++) {
        const x = c.ox;
        c.panBy(16, 8);
        expect(c.ox).toBeGreaterThanOrEqual(x - 1e-6);
        expect(offArt(c)).toBeLessThan(1e-6);
      }
      const king = c.toScreen({ x: 1313, y: 17551 });
      expect(Math.abs(king.x - c.openMiddle().x)).toBeLessThan(w * 0.12);
      expect(Math.abs(king.y - c.openMiddle().y)).toBeLessThan(h * 0.15);
    }
  });

  it("drags along the detached piece toward 2nd & King without leaving the art or jumping", () => {
    const c = camera(390, 844);
    c.insets = { top: 60, bottom: 300 };
    c.zoomAt(0.8 / c.scale, 0, 0);
    c.centreOn({ x: 1000, y: 20500 });
    for (const [dx, dy] of [[0, 6], [0, -6], [6, 0], [-6, 0], [6, 6], [-6, -6]] as const)
      for (let i = 0; i < 300; i++) {
        const before = { x: c.ox, y: c.oy };
        c.panBy(dx, dy);
        expect(offArt(c)).toBeLessThan(1e-6);
        // The band limit may slide the view sideways as the column comes on screen (as on main, up to
        // 55 px a step here), but never jumps it to another piece of art.
        expect(Math.hypot(c.ox - before.x, c.oy - before.y)).toBeLessThan(80);
      }
  });

  it("holds the middle on the art through random drags and zooms, on a phone and a wide desktop", () => {
    let seed = 7;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (const [w, h] of [[390, 844], [2000, 1080]] as const) {
      const c = camera(w, h);
      c.insets = { top: 0, bottom: w < 800 ? 300 : 0 };
      for (let i = 0; i < 3000; i++) {
        if (rand() < 0.1) c.zoomAt(Math.exp((rand() - 0.5) * 1.5), rand() * w, rand() * h);
        else {
          const dx = (rand() - 0.5) * 24;
          const dy = (rand() - 0.5) * 24;
          const before = { x: c.ox, y: c.oy };
          c.panBy(dx, dy);
          expect(Math.hypot(c.ox - before.x, c.oy - before.y)).toBeLessThan(80);
        }
        expect(offArt(c)).toBeLessThan(1e-6);
      }
    }
  });
});
