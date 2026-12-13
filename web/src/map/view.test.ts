import { describe, expect, it } from "vitest";
import { Camera } from "./view";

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

  it("measures the margin from the open part of the screen when UI covers it", () => {
    const c = cam();
    c.zoomAt(2, 0, 0);
    c.insets = { top: 70, bottom: 260 };
    c.panBy(0, 99999);
    expect(c.toScreen({ x: 0, y: 0 }).y).toBeCloseTo(70 + margin, 6);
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
