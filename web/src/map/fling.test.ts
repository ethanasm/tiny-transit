import { describe, expect, it } from "vitest";
import { FLING, Fling, type Sample, glideFrame, releaseVelocity, trimSamples } from "./fling";

/** A finger moving at a steady speed (px a second), sampled every 16 ms until `until`. */
function drag(vx: number, vy: number, until: number) {
  const out = [];
  for (let t = 0; t <= until; t += 16) out.push({ x: (vx * t) / 1000, y: (vy * t) / 1000, t });
  return out;
}

describe("releaseVelocity", () => {
  it("is the finger's speed over the last stretch of the drag", () => {
    const v = releaseVelocity(drag(0, -900, 320), 322);
    expect(v.vx).toBeCloseTo(0, 6);
    expect(v.vy).toBeCloseTo(-900, 0);
  });

  it("is zero when the finger came to rest before lifting, or barely moved", () => {
    expect(releaseVelocity(drag(0, -900, 320), 320 + FLING.restMs + 20)).toEqual({ vx: 0, vy: 0 });
    expect(releaseVelocity(drag(0, 60, 320), 322)).toEqual({ vx: 0, vy: 0 });
    expect(releaseVelocity([], 10)).toEqual({ vx: 0, vy: 0 });
    expect(releaseVelocity([{ x: 0, y: 0, t: 0 }], 5)).toEqual({ vx: 0, vy: 0 });
  });

  it("counts only the end of the drag, so a throw after a slow start still throws", () => {
    const slow = drag(0, 80, 400);
    const last = slow.at(-1)!;
    const fast = [1, 2, 3, 4, 5, 6].map((i) => ({ x: 0, y: last.y + i * 24, t: last.t + i * 16 }));
    const v = releaseVelocity([...slow, ...fast], fast.at(-1)!.t + 2);
    expect(v.vy).toBeGreaterThan(1000);
  });

  it("caps a wild throw", () => {
    const v = releaseVelocity(drag(9000, 9000, 200), 201);
    expect(Math.hypot(v.vx, v.vy)).toBeCloseTo(FLING.maxSpeed, 6);
  });
});

describe("trimSamples", () => {
  it("keeps enough time to read a speed from, however fast the moves arrive", () => {
    // A mouse reporting 2000 moves a second, 1 px each, for 400 ms.
    const samples: Sample[] = [];
    for (let i = 0; i <= 800; i++) {
      samples.push({ x: 0, y: -i, t: i * 0.5 });
      trimSamples(samples);
    }
    const last = samples[samples.length - 1]!;
    expect(last.t - samples[0]!.t).toBeGreaterThanOrEqual(FLING.windowMs);
    expect(samples.length).toBeLessThan(800); // and the list does not grow for the whole drag
    expect(releaseVelocity(samples, last.t).vy).toBeCloseTo(-2000, 0);
  });

  it("leaves an empty list alone, and keeps the newest sample", () => {
    const none: Sample[] = [];
    trimSamples(none);
    expect(none).toEqual([]);
    const two = [{ x: 0, y: 0, t: 0 }, { x: 0, y: 0, t: 5000 }];
    trimSamples(two);
    expect(two).toEqual([{ x: 0, y: 0, t: 5000 }]);
  });
});

describe("Fling", () => {
  const run = (f: Fling, dt: number) => {
    let dist = 0;
    let ms = 0;
    for (;;) {
      const s = f.step(dt);
      if (!s) break;
      dist += s.dy;
      ms += dt;
    }
    return { dist, ms };
  };

  it("slows to a stop, having covered about speed times the time constant", () => {
    const { dist, ms } = run(new Fling(0, 1200), 16);
    expect(dist).toBeGreaterThan(1200 * (FLING.tauMs / 1000) * 0.95);
    expect(dist).toBeLessThanOrEqual(1200 * (FLING.tauMs / 1000));
    expect(ms).toBeGreaterThan(900);
    expect(ms).toBeLessThan(2000);
  });

  it("covers the same ground whatever the frame rate", () => {
    const a = run(new Fling(0, 1500), 8).dist;
    const b = run(new Fling(0, 1500), 33).dist;
    expect(Math.abs(a - b)).toBeLessThan(12);
  });

  it("keeps its direction", () => {
    const s = new Fling(-300, 400).step(16)!;
    expect(s.dx / s.dy).toBeCloseTo(-0.75, 9);
  });
});

describe("glideFrame", () => {
  /** A camera that pans freely, or one stopped at the map's edge. */
  const camera = (held = false) => ({
    ox: 10,
    oy: -500,
    panBy(dx: number, dy: number) {
      if (held) return;
      this.ox += dx;
      this.oy += dy;
    },
  });
  const released = (cam: { ox: number; oy: number }, at: number) => ({ glide: new Fling(0, -1600), last: at, ox: cam.ox, oy: cam.oy });

  it("leaves a frame in the same instant as the release for the next one, and keeps the glide", () => {
    const cam = camera();
    const f = released(cam, 1000);
    expect(glideFrame(f, cam, 1000)).toBe(true);
    expect(cam.oy).toBe(-500);
    expect(f.glide.speed).toBe(1600);
    // The next frame moves the map on, the way it was thrown.
    expect(glideFrame(f, cam, 1016)).toBe(true);
    expect(cam.oy).toBeLessThan(-520);
    expect(f.last).toBe(1016);
    expect(f.oy).toBe(cam.oy);
  });

  it("ends when the map's edge holds the camera", () => {
    const cam = camera(true);
    expect(glideFrame(released(cam, 1000), cam, 1016)).toBe(false);
  });

  it("ends when something else has moved the map since the last frame", () => {
    const cam = camera();
    const f = released(cam, 1000);
    cam.ox += 3;
    expect(glideFrame(f, cam, 1016)).toBe(false);
    expect(cam.ox).toBe(13); // and leaves the map where that put it
  });

  it("ends once it has slowed to a stop", () => {
    const cam = camera();
    const f = { glide: new Fling(0, -(FLING.stopSpeed - 1)), last: 1000, ox: cam.ox, oy: cam.oy };
    expect(glideFrame(f, cam, 1016)).toBe(false);
    expect(cam.oy).toBe(-500);
  });
});
