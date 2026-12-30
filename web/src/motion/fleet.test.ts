import { describe, expect, it } from "vitest";
import type { MapManifest, Snapshot, StaticData } from "@tms/shared";
import realStaticJson from "@tms/shared/data/static.json";
import { project, unproject } from "@tms/shared";
import realExtentJson from "../../public/lidar/extent.json";
import realManifestJson from "../../public/lidar/manifest.json";
import { type Rect, parseExtent } from "../map/extent";
import { manifest, snapshot, staticData } from "../test/fixtures";
import metroLive from "../test/metro-live.json";
import { pageTracks } from "../vehicles/page-tracks";
import fixtureJson from "@tms/shared/fixtures/snapshot.recorded.json";
import { OverlapCount } from "../test/overlaps";
import { APPEAR_SEC, Fleet } from "./fleet";
import { SharedTracks } from "./shared-track";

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

  it("leaves out a Muni vehicle still on its way to the corridor until it is inside", () => {
    const f = fleet();
    const at = (v: (typeof snapshot.vehicles)[number], lat: number) => (v.id === "muni:2112" ? { ...v, lat } : v);
    f.update({ ...snapshot, vehicles: snapshot.vehicles.map((v) => at(v, staticData.bounds.south - 0.001)) });
    expect(f.frame(t0).some((i) => i.vehicle.id === "muni:2112")).toBe(false);
    f.update({ ...snapshot, generatedAt: t0 + 10 });
    expect(f.frame(t0 + 20).some((i) => i.vehicle.id === "muni:2112")).toBe(true);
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
  // Every Metro train in 12 live snapshots, 15 s apart (2026-12-12), on the real corridor.
  // Fixes arrive about every 90 s; predictions change in between. Replayed from the old fix, a
  // prediction change faded the J and the L on the map out mid-run at 1797143060, and the L came
  // back 30 s later further back along its track. Off the map, ten trains at a time faded at each fix.
  //
  // Two trains in it are not routine. 2078 is a T that has turned round at Chinatown and still says
  // "inbound": its two new fixes are 326 m and 635 m back along the inbound track. 2088 is a J whose
  // predicted stop came 34 s early: the page has run it 248 m past where its next fix has it.
  const snaps = metroLive as unknown as Snapshot[];
  const realStatic = realStaticJson as unknown as StaticData;
  const lineMode = new Map(realStatic.lines.map((l) => [l.line, l.mode] as const));
  const FPS = 60;
  /** The most a vehicle may gain or lose of its showing in a frame: APPEAR_SEC's smoothstep at its steepest, and a little. */
  const MAX_STEP = (1.5 / (APPEAR_SEC * FPS)) * 1.15;

  /** Plays the recording at 60 frames a second on a map. `drawn`: the part of it the art fills. */
  const run = (m: MapManifest, drawn?: Rect[] | null) => {
    const realTracks = pageTracks(realStatic, m).tracks;
    const f = new Fleet(realTracks, m, { modeOf: (v) => lineMode.get(v.line) ?? "bus", drawn });
    const fades = new Set<string>();
    const back: string[] = [];
    const pops: string[] = [];
    const ends = new Map<string, string>();
    /** Each vehicle's frame times, from the recording's start, where it is drawn. */
    const seen = new Map<string, number[]>();
    const last = new Map<string, { s: number; track: unknown; k: number }>();
    let k = 0;
    let shown = new Map<string, number>();
    const t0 = snaps[0]!.generatedAt;
    snaps.forEach((snap, i) => {
      f.update(snap);
      const end = snaps[i + 1]?.generatedAt ?? snap.generatedAt + 15;
      for (let n = 0; snap.generatedAt + n / FPS < end; n++, k++) {
        const t = snap.generatedAt + n / FPS;
        const now = new Map<string, number>();
        for (const item of f.frame(t)) {
          const id = item.vehicle.id;
          if (item.alpha < 1) fades.add(`${id}@${snap.generatedAt - t0}`);
          // A vehicle and its old self fading out are one vehicle to the eye.
          now.set(id, (now.get(id) ?? 0) + item.alpha * item.presence);
          if (item.ghost) continue;
          const prev = last.get(id);
          // Seen going back: drawn further back than in the frame before, where it was drawn too.
          if (prev && prev.k === k - 1 && prev.track === item.track && item.s! < prev.s - 1e-6) back.push(`${id}@${(t - t0).toFixed(2)}`);
          last.set(id, { s: item.s!, track: item.track, k });
          if (!seen.has(id)) seen.set(id, []);
          seen.get(id)!.push(t - t0);
          const lt = realTracks.all.find((l) => l.track === item.track)!;
          ends.set(id, `${lt.line} ${lt.direction}`);
        }
        // Not the opening frames, where every train fades in at once from nothing.
        if (i > 0 || n > 0) for (const id of new Set([...now.keys(), ...shown.keys()])) if (Math.abs((now.get(id) ?? 0) - (shown.get(id) ?? 0)) > MAX_STEP) pops.push(`${id}@${(t - t0).toFixed(2)}`);
        shown = now;
      }
    });
    return { fades, back, pops, ends, seen };
  };
  const shippedMap = realManifestJson as unknown as MapManifest;
  const shipped = () => run(shippedMap, parseExtent(realExtentJson, shippedMap));

  it("does not fade trains across the corrections of each new fix", () => {
    expect([...run(manifest).fades]).toEqual([]);
  });

  it("never draws a train further back along its track than the frame before", () => {
    expect(run(manifest).back).toEqual([]);
  });

  // About 1 s locally; a CI runner has gone past the 5 s default.
  it("on the shipped map and its drawn extent, fades none across a correction and pops none in or out", { timeout: 60_000 }, () => {
    // There 2078 stood half in sight at the art's edge and blinked out in a fifth of a second, and
    // 2088 ran off the art early and came back 68 m inside it in a fifth of a second.
    const r = shipped();
    expect([...r.fades]).toEqual([]);
    expect(r.pops).toEqual([]);
    // None seen going back. 2088 fixed 248 m behind where it is drawn at 46 s, with no trip: off
    // the shipped art then, it fades back in at its fix at once, not held out of sight; on art that
    // reaches it, it is held where it is drawn. Drawn either way within a second of that fix.
    expect(r.back).toEqual([]);
    expect(r.seen.get("muni:2088")!.some((t) => t >= 46 && t < 47)).toBe(true);
  });

  it("puts the train that turned round at Chinatown on the track of the way it is going", () => {
    expect(snaps.at(-1)!.vehicles.find((v) => v.id === "muni:2078")!.direction).toBe("inbound");
    expect(shipped().ends.get("muni:2078")).toBe("T outbound");
    expect(run(manifest).ends.get("muni:2078")).toBe("T outbound");
  });
});

describe("Vehicles that share a track, on the shipped map", () => {
  const realStatic = realStaticJson as unknown as StaticData;
  const lineMode = new Map(realStatic.lines.map((l) => [l.line, l.mode] as const));
  const modeOf = (v: { line: string }) => lineMode.get(v.line) ?? "bus";
  const shippedMap = realManifestJson as unknown as MapManifest;
  const realTracks = pageTracks(realStatic, shippedMap).tracks;
  /** Plays snapshots at `fps`, counting vehicles drawn over one another or passing one another on shared track. */
  const count = (snaps: Snapshot[], fps: number, seconds: number) => {
    const f = new Fleet(realTracks, shippedMap, { modeOf, drawn: parseExtent(realExtentJson, shippedMap) });
    const c = new OverlapCount(new SharedTracks(realTracks.all), realTracks.all, modeOf);
    const t0 = snaps[0]!.generatedAt;
    snaps.forEach((snap, i) => {
      f.update(snap);
      const end = snaps[i + 1]?.generatedAt ?? snap.generatedAt + 15;
      for (let n = 0; snap.generatedAt + n / fps < end && snap.generatedAt + n / fps < t0 + seconds; n++) c.add(f.frame(snap.generatedAt + n / fps), snap.generatedAt + n / fps - t0);
    });
    return c;
  };

  it("draws no two Metro trains on one track over each other, and none passes another, in three minutes of live snapshots", () => {
    const c = count(metroLive as unknown as Snapshot[], 60, 180);
    if (process.env.SPACING_STATS) console.log("metro", { sharing: c.sharing.size, pairs: [...c.pairs], frames: c.frames, pairFrames: c.pairFrames, passes: c.passes });
    expect(c.sharing.size).toBeGreaterThan(5); // the check sees trains sharing track
    expect([...c.pairs]).toEqual([]);
    expect(c.passes).toEqual([]);
  });

  // About 1 s locally; a CI runner has gone past the 5 s default.
  it("draws no two buses, streetcars or trains in one lane over each other, and none passes another, in two minutes of the recorded snapshot", { timeout: 60_000 }, () => {
    // The recorded snapshot (?fixture=1) replayed as the page does: the same fixes every 15 s, the
    // vehicles running on along their trips' predictions.
    const raw = fixtureJson as unknown as Snapshot;
    const snaps = Array.from({ length: 8 }, (_, k) => ({ ...raw, generatedAt: raw.generatedAt + 15 * k }));
    const c = count(snaps, 20, 120);
    if (process.env.SPACING_STATS) console.log("recorded", { sharing: c.sharing.size, pairs: [...c.pairs], frames: c.frames, pairFrames: c.pairFrames, passes: c.passes });
    expect(c.sharing.size).toBeGreaterThan(20);
    expect([...c.pairs]).toEqual([]);
    expect(c.passes).toEqual([]);
  });
});
