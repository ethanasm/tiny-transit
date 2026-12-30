import { beforeAll, describe, expect, it, vi } from "vitest";

let sheet: typeof import("./bottom-sheet");
beforeAll(async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
  sheet = await import("./bottom-sheet");
});

describe("heights", () => {
  it("gives a long list three heights, the tallest short of the top of the screen", () => {
    expect(sheet.heights(5000, 844)).toEqual({ low: 150, middle: 456, tall: 784 });
  });
  it("is never taller than its contents", () => {
    expect(sheet.heights(300, 844)).toEqual({ low: 150, middle: 300, tall: 300 });
    expect(sheet.heights(120, 844)).toEqual({ low: 120, middle: 120, tall: 120 });
  });
  it("keeps its low height on a very short screen", () => {
    expect(sheet.heights(900, 180)).toEqual({ low: 150, middle: 150, tall: 150 });
  });
});

describe("settle", () => {
  const at = { low: 150, middle: 420, tall: 720 };
  it("goes to the nearest height after a slow drag", () => {
    expect(sheet.settle(200, 0, at)).toBe("low");
    expect(sheet.settle(500, 0.1, at)).toBe("middle");
    expect(sheet.settle(640, -0.2, at)).toBe("tall");
  });
  it("goes one height further the way of a flick", () => {
    expect(sheet.settle(440, 1.2, at)).toBe("tall");
    expect(sheet.settle(400, -1.2, at)).toBe("low");
    expect(sheet.settle(700, -0.9, at)).toBe("middle");
  });
});
