import { describe, expect, it } from "vitest";
import type { Snapshot } from "@tms/shared";
import { project, unproject } from "@tms/shared";
import { manifest, snapshot, staticData } from "../test/fixtures";
import { Tracks } from "../vehicles/place";
import { Fleet } from "./fleet";

const tracks = new Tracks(staticData, manifest);
const modes: Record<string, "metro" | "bart" | "streetcar" | "bus"> = { N: "metro", J: "metro", Yellow: "bart", F: "streetcar" };
const fleet = () => new Fleet(tracks, manifest, { modeOf: (v) => modes[v.line] ?? "bus" });
const t0 = snapshot.generatedAt;

/** The snapshot with every vehicle's fix moved `dy` image px and `dt` seconds later. */
function moved(s: Snapshot, dy: number, dt: number): Snapshot {
  return {
    ...s,
    generatedAt: s.generatedAt + dt,
    vehicles: s.vehicles.map((v) => {
      const p = project(manifest, v);
      return { ...v, ...unproject(manifest, { x: p.x, y: p.y + dy }), fixTime: v.fixTime + dt };
    }),
  };
}

describe("Fleet", () => {
  it("places the sample's vehicles, tracked ones on their track, and brings in those still above the map", () => {
    const f = fleet();
    f.update(snapshot);
    const ids = (t: number) => f.frame(t).map((i) => i.vehicle.id).sort();
    // The BART train and the inbound F start above the top of the placeholder map.
    expect(ids(t0)).toEqual(["muni:1815", "muni:2051", "muni:2112", "muni:8633", "muni:8815"]);
    const n = f.frame(t0).find((i) => i.vehicle.id === "muni:2112")!;
    expect(n.track).toBeDefined();
    expect(n.placement.level).toBe("metro");
    expect(ids(t0 + 200)).toContain("bart:1561830");
  });

  it("moves a vehicle toward its next stop between snapshots", () => {
    const f = fleet();
    f.update(snapshot);
    const y0 = f.frame(t0).find((i) => i.vehicle.id === "muni:2112")!.placement.y;
    const y1 = f.frame(t0 + 30).find((i) => i.vehicle.id === "muni:2112")!.placement.y;
    expect(y1).toBeGreaterThan(y0 + 5); // inbound runs down the screen
  });

  it("never moves a vehicle backwards across a snapshot whose fixes put it behind", () => {
    const f = fleet();
    f.update(snapshot);
    const last = new Map<string, number>();
    const check = (t: number) => {
      for (const i of f.frame(t)) {
        if (i.s === undefined) continue;
        const prev = last.get(i.vehicle.id);
        if (prev !== undefined) expect(i.s).toBeGreaterThanOrEqual(prev - 1e-9);
        last.set(i.vehicle.id, i.s);
      }
    };
    for (let t = t0; t < t0 + 15; t += 0.1) check(t);
    // 20 px back up the screen: behind the inbound vehicles. Outbound ones are pushed ahead instead.
    f.update(moved(snapshot, -20, 15));
    for (let t = t0 + 15; t < t0 + 30; t += 0.1) check(t);
    expect(last.size).toBeGreaterThan(3);
  });

  it("keeps a vehicle that misses one snapshot, so it never jumps back when it returns", () => {
    const f = fleet();
    f.update(snapshot);
    const at = (t: number) => f.frame(t).find((i) => i.vehicle.id === "muni:2112");
    const before = at(t0 + 20)!.placement.y;
    f.update({ ...snapshot, generatedAt: t0 + 15, vehicles: snapshot.vehicles.filter((v) => v.id !== "muni:2112") });
    expect(at(t0 + 25)).toBeDefined(); // still drawn while missing
    f.update(moved(snapshot, -20, 30)); // back, reported 20 px behind
    let last = before;
    for (let t = t0 + 30; t <= t0 + 40; t += 0.1) {
      const item = at(t)!;
      expect(item.placement.y).toBeGreaterThanOrEqual(last - 1e-6); // inbound runs down the screen
      last = item.placement.y;
    }
  });

  it("forgets vehicles that leave the snapshot once their last fix is over 600 s old", () => {
    const f = fleet();
    f.update(snapshot);
    const kept = snapshot.vehicles.slice(0, 2).map((v) => ({ ...v, fixTime: v.fixTime + 700 }));
    const latest = Math.max(...snapshot.vehicles.map((v) => v.fixTime));
    f.update({ ...snapshot, generatedAt: latest + 601, vehicles: kept });
    const ids = new Set(kept.map((v) => v.id));
    for (const item of f.frame(latest + 601)) expect(ids.has(item.vehicle.id)).toBe(true);
  });
});
