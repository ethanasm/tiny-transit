import { describe, expect, it } from "vitest";
import { ZOOM_STEP, steppedScale } from "./zoom";

describe("steppedScale", () => {
  it("steps in and out by the same ratio", () => {
    expect(steppedScale(0.5, 1, 0.1, 2)).toBeCloseTo(0.5 * ZOOM_STEP, 9);
    expect(steppedScale(0.5 * ZOOM_STEP, -1, 0.1, 2)).toBeCloseTo(0.5, 9);
  });

  it("stops at the camera's limits", () => {
    expect(steppedScale(1.8, 1, 0.1, 2)).toBe(2);
    expect(steppedScale(0.12, -1, 0.1, 2)).toBe(0.1);
  });
});
