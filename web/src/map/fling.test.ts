import { describe, expect, it } from "vitest";
import { FLING, Fling, releaseVelocity } from "./fling";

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
