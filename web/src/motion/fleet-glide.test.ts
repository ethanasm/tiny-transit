// A vehicle with no stops ahead on its track (no trip, or none of its trip's stops on this track)
// glides on at its recent pace between fixes instead of standing at each fix and sliding to the next
// (Fleet glide(), VehicleMotion.pace). On the made-up map in test/spacing-map.ts, where every track
// here runs north, up the screen: a smaller y is further on. And on the live Metro recording.
import { describe, expect, it } from "vitest";
import type { MapManifest, Snapshot, StaticData, Vehicle } from "@tms/shared";
import realStaticJson from "@tms/shared/data/static.json";
import realManifestJson from "../../public/map/manifest.json";
import metroLive from "../test/metro-live.json";
import { PX, modeOf, spacingManifest, spacingSnap, spacingStatic, vehicle } from "../test/spacing-map";
import { pageTracks } from "../vehicles/page-tracks";
import { Fleet, type FleetItem, noseMetres, tailMetres } from "./fleet";
import { GAP_MARGIN_METRES } from "./spacing";
import { SPEED_CAP_KMH } from "./vehicle-motion";

const tracks = pageTracks(spacingStatic, spacingManifest).tracks;
const T = 1_797_128_400;
const FPS = 20;
/** A fix reaches the page this many seconds after its time, as Muni's typically do. */
const LATE = 20;
const CAP = SPEED_CAP_KMH.metro / 3.6;

interface Frame {
  t: number;
  live: Map<string, FleetItem>;
}
/** Plays the fleet as the page does: a snapshot from `feed` every 15 s from T, FPS frames a second. */
function play(until: number, feed: (dt: number) => Vehicle[]): Frame[] {
  const f = new Fleet(tracks, spacingManifest, { modeOf });
  const frames: Frame[] = [];
  for (let n = 0; n / FPS < until; n++) {
    const dt = n / FPS;
    if (n % (15 * FPS) === 0) f.update(spacingSnap(T + dt, feed(dt)) as Snapshot);
    frames.push({ t: dt, live: new Map(f.frame(T + dt).filter((i) => !i.ghost).map((i) => [i.vehicle.id, i])) });
  }
  return frames;
}
const yOf = (i: FleetItem) => i.placement.y / PX;
/**
 * The feed of one vehicle on line `lineId` with no trip whose fixes, every 90 s from T - LATE, are at
 * heights `ys`: the latest fix it has LATE seconds after the fix's time.
 */
const every90 = (id: string, lineId: string, x: number, ys: number[]) => (dt: number) => {
  const k = Math.min(ys.length - 1, Math.floor(dt / 90));
  return vehicle(id, lineId, "outbound", x, ys[k]!, T - LATE + 90 * k);
};
/** Frames from a to b seconds. */
const between = (frames: Frame[], a: number, b: number) => frames.filter((f) => f.t >= a && f.t < b);
/** Ground metres along its track where it is drawn. */
const along = (i: FleetItem) => i.track!.metresAt(i.s!);
/** Metres it moved along its track from each frame to the next, per second. */
const speeds = (frames: Frame[], id: string) => frames.slice(1).map((f, k) => (along(f.live.get(id)!) - along(frames[k]!.live.get(id)!)) * FPS);

describe("A vehicle with no trip", () => {
  it("given two fixes 90 s and 600 m apart, is drawn moving on through the 90 s after the second, not standing", () => {
    // An M train: at y 1800, then 600 m on at y 1200 90 s later, which comes in at 90 s.
    const frames = play(180, (dt) => [every90("1", "M", 200, [1800, 1200])(dt)]);
    const after = between(frames, 90, 180);
    expect(Math.min(...speeds(after, "muni:1"))).toBeGreaterThan(0); // advancing every frame
    // From where it stands it sets off for where its pace, 6.7 m/s, runs out, 933 m on from its fix,
    // and when, 140 s after it: up to a steady speed below its cap, not a run at the cap and a crawl.
    const settled = speeds(between(frames, 120, 180), "muni:1");
    for (const x of settled) expect(x).toBeCloseTo(settled[0]!, 3);
    expect(settled[0]!).toBeGreaterThan(600 / 90);
    expect(settled[0]!).toBeLessThan(CAP - 2);
    expect(along(after.at(-1)!.live.get("muni:1")!) - along(after[0]!.live.get("muni:1")!)).toBeGreaterThan(600);
  });

  it("stands at its first fix: one fix says nothing about its pace", () => {
    const frames = play(60, (dt) => [every90("9", "9", 150, [1800])(dt)]);
    expect(frames.every((f) => Math.abs(yOf(f.live.get("muni:9")!) - 1800) < 0.5)).toBe(true);
  });

  it("stands at a fix that has not moved from the one before", () => {
    const frames = play(180, (dt) => [every90("9", "9", 150, [1800, 1800])(dt)]);
    expect(frames.every((f) => Math.abs(yOf(f.live.get("muni:9")!) - 1800) < 0.5)).toBe(true);
  });

  it("brakes to a stop where its pace runs out if no new fix comes", () => {
    // 450 m in 90 s: 5 m/s for 90 + 50 s, 700 m on from the second fix, and no further.
    const frames = play(330, (dt) => [every90("9", "9", 150, [1800, 1350])(dt)]);
    const end = frames.filter((f) => f.t > 90 - LATE + 140 + 10);
    expect(end.every((f) => Math.abs(yOf(f.live.get("muni:9")!) - (1350 - 700)) < 1)).toBe(true);
  });

  it("getting its first pace while drawn 800 m behind where that puts it, speeds up just enough to get there: no fade, nowhere near its speed cap, moving all the while", () => {
    // An M train standing at y 1800, its fix from 100 s before T: one fix, no pace. From 15 s the
    // feed has it 630 m on, at y 1170, 10 s before T: 7 m/s, so its plan has it 805 m ahead of where
    // it is drawn, and running on at 7 m/s. Chasing that at its speed cap, 19.4 m/s, takes 65 s.
    // Its glide aims for 980 m on from that fix, 140 s after it: 1610 m from where it is drawn, in 115 s.
    const frames = play(150, (dt) => [dt < 15 ? vehicle("1", "M", "outbound", 200, 1800, T - 100) : vehicle("1", "M", "outbound", 200, 1170, T - 10)]);
    expect(frames.filter((f) => f.live.get("muni:1")!.alpha !== 1).map((f) => f.t)).toEqual([]);
    const v = speeds(between(frames, 15, 150), "muni:1");
    expect(Math.max(...v)).toBeLessThan(CAP - 2);
    // Moving every frame from the fix until it comes to a stop at the end of its glide, at 130 s.
    expect(Math.min(...speeds(between(frames, 15, 129.5), "muni:1"))).toBeGreaterThan(0);
    expect(along(frames.at(-1)!.live.get("muni:1")!) - along(frames[0]!.live.get("muni:1")!)).toBeCloseTo(630 + 980, 0);
  });

  it("is held where it is drawn, never drawn going back, when a fix comes in well behind it, and sets off again once its new plan passes it", () => {
    // A 9 bus that runs 600 m in 90 s, then stands 40 s of the next 90 at a stop (333 m in all), then
    // runs on. Its fix at 180 s, in at 200 s, is far behind where its old pace has run it.
    const frames = play(285, (dt) => [every90("9", "9", 150, [1800, 1200, 1200 - 333, 1200 - 333 - 600])(dt)]);
    const ys = frames.map((f) => yOf(f.live.get("muni:9")!));
    for (let k = 1; k < ys.length; k++) expect(ys[k]!, `at ${frames[k]!.t}`).toBeLessThanOrEqual(ys[k - 1]! + 1e-6);
    const at200 = ys[frames.findIndex((f) => f.t >= 180 - 0.01 + LATE)]!;
    expect(1200 - 333 - (600 / 90 - 0) * 0 - at200).toBeGreaterThan(150); // more than a slide's worth ahead of the fix
    // Held: no fade back, and standing still...
    expect(between(frames, 180 + LATE, 285).every((f) => f.live.get("muni:9")!.alpha === 1)).toBe(true);
    const held = between(frames, 180 + LATE + 1, 230);
    expect(held.every((f) => Math.abs(yOf(f.live.get("muni:9")!) - at200) < 1e-6)).toBe(true);
    // ...until its new plan, at 333 m in 90 s from the fix at 160 s, comes up to it, before the next fix.
    const off = frames.find((f) => f.t > 200 && yOf(f.live.get("muni:9")!) < at200 - 1)!;
    expect(off.t).toBeLessThan(270);
    expect(off.t).toBeCloseTo(160 + (1200 - 333 - at200) / (333 / 90) + 0, -1);
  });
});

describe("A follower with no trip gliding on behind a leader on its track", () => {
  it("is held the gap behind the leader by the existing limit, and never passes it", () => {
    // The M stands at y 1000. The L comes up behind it at 4.4 m/s, 400 m in 90 s, its glide aimed 620 m on, past the M.
    const gap = tailMetres("metro", 2) + noseMetres("metro", 2) + GAP_MARGIN_METRES;
    const frames = play(240, (dt) => [vehicle("1", "M", "outbound", 200, 1000, T + dt - 5), every90("2", "L", 200, [1700, 1300])(dt)]);
    const sep = frames.map((f) => yOf(f.live.get("muni:2")!) - yOf(f.live.get("muni:1")!));
    expect(Math.min(...sep)).toBeGreaterThan(gap - 0.01);
    expect(sep.at(-1)!).toBeCloseTo(gap, 1); // it closes up and waits
    expect(frames.every((f) => Math.abs(yOf(f.live.get("muni:1")!) - 1000) < 0.5)).toBe(true);
  });
});

describe("The T trains with no trip on three minutes of live Muni Metro snapshots", () => {
  // 2078 (turned round at Chinatown) and 2133 have no trip for all 167 s, with a fix every 91 to 92 s:
  // at -66, 25 and 117 s, each in at 46 and 137 s. Before, each stood at a fix, slid to the next, and
  // stood again. Played on the real tracks, with all of the map counted as drawn so that trains off
  // the art are in the frames too.
  const snaps = metroLive as unknown as Snapshot[];
  const realStatic = realStaticJson as unknown as StaticData;
  const lineMode = new Map(realStatic.lines.map((l) => [l.line, l.mode] as const));
  const shipped = realManifestJson as unknown as MapManifest;
  const realTracks = pageTracks(realStatic, shipped).tracks;

  it("never stand still for more than a few seconds once they have two fixes, while their fixes say they are moving", () => {
    const f = new Fleet(realTracks, shipped, { modeOf: (v) => lineMode.get(v.line) ?? "bus", drawn: [{ x0: -1e7, y0: -1e7, x1: 1e7, y1: 1e7 }] });
    const t0 = snaps[0]!.generatedAt;
    const ids = ["muni:2078", "muni:2133"];
    const last = new Map<string, { m: number; track: unknown }>();
    const still = new Map(ids.map((id) => [id, 0]));
    const longest = new Map(ids.map((id) => [id, 0]));
    let k = 0;
    for (let n = 0; n / FPS < 182; n++) {
      const t = t0 + n / FPS;
      while (k < snaps.length && snaps[k]!.generatedAt <= t) f.update(snaps[k++]!);
      const items = f.frame(t);
      for (const id of ids) {
        const item = items.find((i) => i.vehicle.id === id && !i.ghost)!;
        const m = item.track!.metresAt(item.s!);
        const p = last.get(id);
        last.set(id, { m, track: item.track });
        // From its second fix, in at 46 s, on.
        if (t - t0 < 46 || !p || p.track !== item.track) continue;
        still.set(id, (m - p.m) * FPS < 0.1 ? still.get(id)! + 1 / FPS : 0);
        longest.set(id, Math.max(longest.get(id)!, still.get(id)!));
      }
    }
    for (const id of ids) expect(longest.get(id)!, id).toBeLessThan(3);
  });

  it("are not run at their speed cap for more than a few seconds after a fix to catch up with it", () => {
    const f = new Fleet(realTracks, shipped, { modeOf: (v) => lineMode.get(v.line) ?? "bus", drawn: [{ x0: -1e7, y0: -1e7, x1: 1e7, y1: 1e7 }] });
    const t0 = snaps[0]!.generatedAt;
    const ids = ["muni:2078", "muni:2133"];
    const last = new Map<string, { m: number; track: unknown }>();
    const capped = new Map(ids.map((id) => [id, 0]));
    const longest = new Map(ids.map((id) => [id, 0]));
    let k = 0;
    for (let n = 0; n / FPS < 182; n++) {
      const t = t0 + n / FPS;
      while (k < snaps.length && snaps[k]!.generatedAt <= t) f.update(snaps[k++]!);
      for (const id of ids) {
        const item = f.frame(t).find((i) => i.vehicle.id === id && !i.ghost)!;
        const m = item.track!.metresAt(item.s!);
        const p = last.get(id);
        last.set(id, { m, track: item.track });
        if (t - t0 < 46 || !p || p.track !== item.track) continue;
        capped.set(id, (m - p.m) * FPS > CAP - 0.5 ? capped.get(id)! + 1 / FPS : 0);
        longest.set(id, Math.max(longest.get(id)!, capped.get(id)!));
      }
    }
    for (const id of ids) expect(longest.get(id)!, id).toBeLessThan(3);
  });
});
