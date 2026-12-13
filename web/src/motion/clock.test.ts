import { describe, expect, it } from "vitest";
import { MotionClock, stepped } from "./clock";

describe("MotionClock", () => {
  it("holds still across a small step back of the server clock", () => {
    let t = 100;
    const c = new MotionClock(() => t);
    expect(c.now()).toBe(100);
    t = 99.7;
    expect(c.now()).toBe(100);
    t = 100.2;
    expect(c.now()).toBe(100.2);
  });

  it("takes a large step back as it is", () => {
    let t = 1000;
    const c = new MotionClock(() => t);
    c.now();
    t = 997;
    expect(c.now()).toBe(997);
  });
});

describe("stepped", () => {
  it("rounds down to the start of the step", () => {
    expect(stepped(7.9, 3)).toBe(6);
    expect(stepped(9, 3)).toBe(9);
  });
});
