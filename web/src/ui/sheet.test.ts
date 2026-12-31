import { describe, expect, it } from "vitest";
import { spread } from "./spread";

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
    // A 36 px bus token at 100 and a 22 px F token at 110: centres 33 apart (18 + 11 + 4).
    expect(spread([100, 110], 4, 0, 300, [36, 22])).toEqual([100, 133]);
    // Pushed against the right end, the wide one keeps its whole width inside.
    expect(spread([290, 300], 4, 0, 300, [36, 22])).toEqual([300 - 11 - 33, 289]);
    // And at the left end.
    expect(spread([0], 4, 0, 300, [36])).toEqual([18]);
  });
});
