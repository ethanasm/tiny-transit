import { describe, expect, it } from "vitest";
import { settle, spread } from "./sheet";

describe("spread", () => {
  it("pushes tokens apart that would overlap, keeping their order", () => {
    expect(spread([10, 12, 100], 20, 0, 300)).toEqual([10, 30, 100]);
    expect(spread([50, 40], 20, 0, 300)).toEqual([60, 40]);
  });
  it("keeps tokens inside the strip, pushing back from the far end", () => {
    expect(spread([295, 300], 20, 0, 300)).toEqual([280, 300]);
    expect(spread([-5], 20, 0, 300)).toEqual([0]);
  });
});

describe("settle", () => {
  const snaps = { peek: 150, half: 420, full: 720 };
  it("goes to the nearest snap after a slow drag", () => {
    expect(settle(200, 0, snaps)).toBe("peek");
    expect(settle(500, 0.1, snaps)).toBe("half");
    expect(settle(640, -0.2, snaps)).toBe("full");
  });
  it("goes one snap further in the direction of a flick", () => {
    expect(settle(440, 1.2, snaps)).toBe("full");
    expect(settle(400, -1.2, snaps)).toBe("peek");
    expect(settle(700, -0.9, snaps)).toBe("half");
  });
});
