import { describe, expect, it, vi } from "vitest";
import { log, replay } from "../src/test-copy";

const NOW = 1_800_000_030;

describe("the test copy's trains", () => {
  it("are recent whenever they are asked for, and move on", async () => {
    let now = NOW;
    const data = replay(() => now);
    const at = async () => (await data.sfVehicles(true)).vehicles;
    const first = await at();
    expect(first.length).toBeGreaterThan(20);
    now += 120;
    expect(JSON.stringify((await at()).map((v) => [v.id, v.x, v.y]))).not.toBe(JSON.stringify(first.map((v) => [v.id, v.x, v.y])));
    for (now = NOW; now < NOW + 900; now += 45) {
      for (const v of await at()) expect(now - v.time).toBeLessThan(600);
      const { generatedAt, vehicles } = await data.snapshot();
      expect(generatedAt).toBe(now);
      for (const v of vehicles) expect(v.fixTime).toBeLessThanOrEqual(now);
      expect(Math.max(...vehicles.map((v) => v.fixTime))).toBeGreaterThan(now - 90);
    }
  });
  it("answer each kind of request like the live site", async () => {
    const data = replay(() => NOW);
    expect((await data.sfVehicles(false)).vehicles.some((v) => v.mode === "bus")).toBe(false);
    const regional = await data.sfVehicles("regional");
    expect(Object.keys(regional)).toEqual(["vehicles"]);
    expect(regional.vehicles.every((v) => v.lat != null)).toBe(true);
  });
});

describe("the test copy's logs", () => {
  it("print to the console, but never a sign-in", () => {
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    log(JSON.stringify({ event: "auth.signin", provider: "google", platform: "web" }));
    expect(out).not.toHaveBeenCalled();
    log(JSON.stringify({ event: "users.stats" }));
    expect(out).toHaveBeenCalledOnce();
    out.mockRestore();
  });
});
