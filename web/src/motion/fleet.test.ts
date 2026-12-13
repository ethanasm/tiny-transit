import { describe, expect, it } from "vitest";
import type { Snapshot, StaticData } from "@tms/shared";
import realStaticJson from "@tms/shared/data/static.json";
import { project, unproject } from "@tms/shared";
import { manifest, snapshot, staticData } from "../test/fixtures";
import metroLive from "../test/metro-live.json";
import { pageTracks } from "../vehicles/page-tracks";
import { Fleet } from "./fleet";

const tracks = pageTracks(staticData, manifest).tracks;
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

describe("Fleet on three minutes of live Muni Metro snapshots", () => {
  // Every Metro train in 12 live snapshots, 15 s apart (2026-12-12), on the real map and corridor.
  // Fixes arrive about every 90 s; predictions change in between. Replayed from the old fix, a
  // prediction change faded the J and the L on the map out mid-run at 1797143060, and the L came
  // back 30 s later further back along its track. Off the map, ten trains at a time faded at each fix.
  const snaps = metroLive as unknown as Snapshot[];
  const realStatic = realStaticJson as unknown as StaticData;
  const lineMode = new Map(realStatic.lines.map((l) => [l.line, l.mode] as const));
  const realTracks = pageTracks(realStatic, manifest).tracks;
  /**
   * The fixes that go backwards along the track they are on, as `id@snapshot`: a train that has
   * turned round at its terminal and still says where it was going (2078, a T reported inbound to
   * Chinatown while heading south). Being sent 300 m back is not a routine correction, and the
   * fade it brings is left out for that snapshot alone.
   */
  const sentBack = new Set<string>();
  const fixAt = new Map<string, number>();
  for (const snap of snaps) {
    for (const v of snap.vehicles) {
      const at = realTracks.locateVehicle(v);
      if (!at) continue;
      const metres = at.lineTrack.track.metresAt(at.s);
      const key = `${v.id} ${realTracks.all.indexOf(at.lineTrack)}`;
      if (metres < (fixAt.get(key) ?? -Infinity) - 100) sentBack.add(`${v.id}@${snap.generatedAt}`);
      fixAt.set(key, metres);
    }
  }
  const run = () => {
    const f = new Fleet(realTracks, manifest, { modeOf: (v) => lineMode.get(v.line) ?? "bus" });
    const fades = new Set<string>();
    const back: string[] = [];
    const last = new Map<string, { s: number; track: unknown }>();
    snaps.forEach((snap, i) => {
      f.update(snap);
      const end = snaps[i + 1]?.generatedAt ?? snap.generatedAt + 15;
      for (let t = snap.generatedAt; t < end; t += 0.05) {
        for (const item of f.frame(t)) {
          if (item.alpha < 1 && !sentBack.has(`${item.vehicle.id}@${snap.generatedAt}`)) fades.add(`${item.vehicle.id}@${snap.generatedAt}`);
          const prev = last.get(item.vehicle.id);
          if (prev && prev.track === item.track && item.s! < prev.s - 1e-6) back.push(`${item.vehicle.id}@${t.toFixed(2)}`);
          last.set(item.vehicle.id, { s: item.s!, track: item.track });
        }
      }
    });
    return { fades, back };
  };

  it("does not fade trains across the routine corrections of each new fix", () => {
    expect([...sentBack].map((x) => x.split("@")[0])).toEqual(["muni:2078", "muni:2078"]);
    expect([...run().fades]).toEqual([]);
  });

  it("never draws a train further back along its track than the frame before", () => {
    expect(run().back).toEqual([]);
  });
});
