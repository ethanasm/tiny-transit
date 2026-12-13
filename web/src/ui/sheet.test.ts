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
  it("keeps clear space between the edges of things of different widths", () => {
    // A 36 px BART token at 100 and a 22 px F token at 110: centres 33 apart (18 + 11 + 4).
    expect(spread([100, 110], 4, 0, 300, [36, 22])).toEqual([100, 133]);
    // Pushed against the right end, the wide one keeps its whole width inside.
    expect(spread([290, 300], 4, 0, 300, [36, 22])).toEqual([300 - 11 - 33, 289]);
    // And at the left end.
    expect(spread([0], 4, 0, 300, [36])).toEqual([18]);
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
