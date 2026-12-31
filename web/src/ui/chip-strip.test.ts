import { describe, expect, it } from "vitest";
import { nextScrollLeft, scrollEdges } from "./chip-strip";

describe("scrollEdges", () => {
  it("reports no overflow when chips fit or the strip is not laid out yet", () => {
    expect(scrollEdges(0, 0, 0)).toEqual({ prev: false, next: false });
    expect(scrollEdges(0, 390, 390)).toEqual({ prev: false, next: false });
    expect(scrollEdges(0, 390, 391)).toEqual({ prev: false, next: false });
  });

  it("reports right, both, and left overflow as the strip scrolls", () => {
    expect(scrollEdges(0, 390, 455)).toEqual({ prev: false, next: true });
    expect(scrollEdges(30, 390, 455)).toEqual({ prev: true, next: true });
    expect(scrollEdges(65, 390, 455)).toEqual({ prev: true, next: false });
    // Subpixel rounding near either end still counts as settled.
    expect(scrollEdges(0.5, 390, 455)).toEqual({ prev: false, next: true });
    expect(scrollEdges(64.4, 390, 455)).toEqual({ prev: true, next: false });
  });

  it("ignores the empty padding at each end, so a chip that shows whole gets no cue", () => {
    expect(scrollEdges(0, 390, 394, 16)).toEqual({ prev: false, next: false });
    expect(scrollEdges(4, 390, 394, 16)).toEqual({ prev: false, next: false });
    expect(scrollEdges(0, 390, 408, 16)).toEqual({ prev: false, next: true });
    expect(scrollEdges(18, 390, 408, 16)).toEqual({ prev: true, next: false });
  });
});

describe("nextScrollLeft", () => {
  it("snaps directly to the end when a single step reaches or nearly reaches it", () => {
    expect(nextScrollLeft(0, 390, 455, 1)).toBe(65);
    expect(nextScrollLeft(65, 390, 455, -1)).toBe(0);
    // Remaining 56 px after a 254 px step snaps cleanly to the end (310).
    expect(nextScrollLeft(0, 390, 700, 1)).toBe(310);
  });

  it("advances in overlapping steps across longer strips without leaving tiny stubs", () => {
    // 5 chips: scrollWidth = 760, max = 370.
    const first = nextScrollLeft(0, 390, 760, 1);
    expect(first).toBe(254);
    expect(nextScrollLeft(first, 390, 760, 1)).toBe(370);
    const back = nextScrollLeft(370, 390, 760, -1);
    expect(back).toBe(116);
    expect(nextScrollLeft(back, 390, 760, -1)).toBe(0);
  });

  it("returns 0 when nothing overflows", () => {
    expect(nextScrollLeft(0, 390, 390, 1)).toBe(0);
    expect(nextScrollLeft(0, 0, 0, 1)).toBe(0);
  });
});
