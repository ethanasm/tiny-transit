import { describe, expect, it } from "vitest";
import { vehicleAt } from "../test/fixtures";
import { freshness } from "./freshness";

describe("freshness", () => {
  const fix = 10_000;
  it("is live while the GPS fix is under 180 s old", () => {
    expect(freshness(vehicleAt(500, 500, { fixTime: fix }), fix + 179.9)).toBe("live");
  });
  it("turns faded at exactly 180 s", () => {
    expect(freshness(vehicleAt(500, 500, { fixTime: fix }), fix + 180)).toBe("faded");
  });
  it("never calls an estimated position live, however new", () => {
    expect(freshness(vehicleAt(500, 500, { source: "estimated", fixTime: fix }), fix)).toBe("estimated");
    expect(freshness(vehicleAt(500, 500, { source: "estimated", fixTime: fix }), fix + 600)).toBe("estimated");
  });
});
