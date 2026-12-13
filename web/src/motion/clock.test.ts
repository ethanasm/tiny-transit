import { describe, expect, it } from "vitest";
import { MotionClock, stepped } from "./clock";

describe("MotionClock", () => {
  const setup = () => {
    const c = { server: 100, real: 0 };
    const clock = new MotionClock(() => c.server, 2, () => c.real);
    return { c, clock };
  };

  it("runs smoothly through a small step back of the server clock instead of freezing", () => {
    const { c, clock } = setup();
    expect(clock.now()).toBe(100);
    let last = 100;
    c.server -= 0.8; // a re-sync steps the server clock back
    for (let i = 1; i <= 600; i++) {
      c.real += 1 / 60;
      c.server += 1 / 60;
      const t = clock.now();
      const dt = t - last;
      expect(dt).toBeGreaterThanOrEqual((1 - MotionClock.SLEW) / 60 - 1e-9); // never frozen
      expect(dt).toBeLessThanOrEqual((1 + MotionClock.SLEW) / 60 + 1e-9); // never jumps
      last = t;
    }
    expect(last).toBeCloseTo(c.server, 6); // and has caught up
  });

  it("runs smoothly through a small step forward instead of skipping", () => {
    const { c, clock } = setup();
    let last = clock.now();
    c.server += 0.9;
    for (let i = 1; i <= 600; i++) {
      c.real += 1 / 60;
      c.server += 1 / 60;
      const t = clock.now();
      expect(t - last).toBeLessThanOrEqual((1 + MotionClock.SLEW) / 60 + 1e-9);
      last = t;
    }
    expect(last).toBeCloseTo(c.server, 6);
  });

  it("takes a large step at once", () => {
    const { c, clock } = setup();
    clock.now();
    c.server = 97;
    expect(clock.now()).toBe(97);
  });

  it("does not fast-forward after a hidden tab", () => {
    const { c, clock } = setup();
    clock.now();
    c.real += 300;
    c.server += 300;
    expect(clock.now()).toBeCloseTo(400, 9);
  });
});

describe("stepped", () => {
  it("rounds down to the start of the step", () => {
    expect(stepped(7.9, 3)).toBe(6);
    expect(stepped(9, 3)).toBe(9);
  });
});
