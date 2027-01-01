import { describe, expect, it, vi } from "vitest";

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
const { homeMiddle, peekText } = await import("./new-home");

describe("the new home", () => {
  const near = (name: string, ...lines: [string, string][]) => ({ name, lines: lines.map(([badge, first]) => ({ badge, first })) });
  const stops = [near("Duboce Park", ["N", "12 min"], ["N", "~8 min"], ["J", "1 min"]), near("Hayes St & Steiner St", ["6", "11 min"])];

  it("says what is further down the list, soonest first", () => {
    expect(peekText(stops, false)).toEqual({ name: "More nearby: Duboce Park (N · ~8, 12 min) · Hayes St & Steiner St", times: "" });
    expect(peekText(stops.slice(1), true)).toEqual({ name: "Hayes St & Steiner St", times: "6 · 11 min" });
    expect(peekText([near("Church", ["J", "Now"])], true).times).toBe("J · Now");
    expect(peekText([], true)).toEqual({ name: "", times: "" });
  });

  it("leaves a phone's map low enough to show the city from side to side", () => {
    expect(homeMiddle(390, 664)).toBe(0.585);
    expect(homeMiddle(390, 844)).toBeCloseTo(0.636, 3);
    expect(homeMiddle(320, 1000)).toBe(0.7);
  });
});
