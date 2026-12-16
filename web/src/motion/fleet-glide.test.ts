// A vehicle with no stops ahead on its track (no trip, or none of its trip's stops on this track)
// glides on at its recent pace between fixes instead of standing at each fix and sliding to the next
// (Fleet glide(), VehicleMotion.pace). On the made-up map in test/spacing-map.ts, where every track
// here runs north, up the screen: a smaller y is further on. And on the live Metro recording.
import { describe, expect, it } from "vitest";
import type { MapManifest, Snapshot, StaticData, Vehicle } from "@tms/shared";
import realStaticJson from "@tms/shared/data/static.json";
import realManifestJson from "../../public/lidar/manifest.json";
import metroLive from "../test/metro-live.json";
import { PX, modeOf, spacingManifest, spacingSnap, spacingStatic, vehicle } from "../test/spacing-map";
import { pageTracks } from "../vehicles/page-tracks";
import { STOP_GROUP_METRES } from "../vehicles/place";
import { Fleet, type FleetItem, GLIDE_MAX_METRES, noseMetres, tailMetres } from "./fleet";
import { GAP_MARGIN_METRES } from "./spacing";
import { ABSORB_SEC, EASE_BACK_MPS, FADE_METRES, FADE_SEC, GLIDE_CATCH_UP, HOLD_AHEAD_SEC, SPEED_CAP_KMH } from "./vehicle-motion";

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
function play(until: number, feed: (dt: number) => Vehicle[], reducedMotion = false): Frame[] {
  const f = new Fleet(tracks, spacingManifest, { modeOf, reducedMotion });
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

  it("carries on gliding as it was when the feed sends its previous fix again", () => {
    // Fixes at y 1800 and 1200, 90 s apart; the snapshot at 150 s has the one at y 1800 again.
    const feed = (dt: number) => [dt >= 150 && dt < 165 ? every90("9", "9", 150, [1800])(0) : every90("9", "9", 150, [1800, 1200])(dt)];
    const frames = play(240, feed);
    const as = play(240, (dt) => [every90("9", "9", 150, [1800, 1200])(dt)]);
    for (const [k, f] of frames.entries()) expect(yOf(f.live.get("muni:9")!), `at ${f.t}`).toBeCloseTo(yOf(as[k]!.live.get("muni:9")!), 6);
  });

  it("stands at a stop where its GPS wanders a few metres between fixes 15 s apart: two fixes under GLIDE_MIN_METRES apart give no glide", () => {
    // 9 m on, then back, then on again, every 15 s: 0.6 m/s each way on, over GLIDE_MIN_MPS.
    const frames = play(240, (dt) => {
      const k = Math.floor(dt / 15);
      return [vehicle("9", "9", "outbound", 150, k % 2 === 0 ? 1200 : 1191, T - LATE + 15 * k)];
    });
    expect(Math.min(...frames.map((f) => yOf(f.live.get("muni:9")!)))).toBeGreaterThan(1191 - 1);
  });

  it("brakes to a stop where its pace runs out if no new fix comes, and no further than GLIDE_MAX_METRES past its fix", () => {
    // 450 m in 90 s: 5 m/s for 90 + 50 s would be 700 m on from the second fix; it stops 600 m on.
    const frames = play(330, (dt) => [every90("9", "9", 150, [1800, 1350])(dt)]);
    const end = frames.filter((f) => f.t > 90 - LATE + 140 + 10);
    expect(end.every((f) => Math.abs(yOf(f.live.get("muni:9")!) - (1350 - GLIDE_MAX_METRES)) < 1)).toBe(true);
    expect(Math.min(...frames.map((f) => yOf(f.live.get("muni:9")!)))).toBeGreaterThan(1350 - GLIDE_MAX_METRES - 1);
  });

  it("getting its first pace while drawn 800 m behind where that puts it, catches up at no more than twice that pace: no fade, nowhere near its speed cap, moving until it gets there", () => {
    // An M train standing at y 1800, its fix from 100 s before T: one fix, no pace. From 15 s the
    // feed has it 630 m on, at y 1170, 10 s before T: 7 m/s, so its plan has it 805 m ahead of where
    // it is drawn, and running on at 7 m/s. Chasing that at its speed cap, 19.4 m/s, takes 65 s.
    // Its glide aims for GLIDE_MAX_METRES on from that fix: 1230 m from where it is drawn. In time,
    // 76 s after the fix, that would take 20 m/s; at no more than 14 m/s it gets there 30 s later.
    const frames = play(150, (dt) => [dt < 15 ? vehicle("1", "M", "outbound", 200, 1800, T - 100) : vehicle("1", "M", "outbound", 200, 1170, T - 10)]);
    expect(frames.filter((f) => f.live.get("muni:1")!.alpha !== 1).map((f) => f.t)).toEqual([]);
    const v = speeds(between(frames, 15, 150), "muni:1");
    expect(Math.max(...v)).toBeLessThan(GLIDE_CATCH_UP * 7 + 0.01);
    const end = 630 + GLIDE_MAX_METRES;
    const there = frames.find((f) => along(f.live.get("muni:1")!) - along(frames[0]!.live.get("muni:1")!) > end - 0.01)!;
    expect(there.t).toBeGreaterThan(90);
    expect(there.t).toBeLessThan(-10 + GLIDE_MAX_METRES / 7 + ABSORB_SEC);
    // Moving every frame from the fix until it comes to a stop there.
    expect(Math.min(...speeds(between(frames, 15, there.t - 0.5), "muni:1"))).toBeGreaterThan(0);
    expect(along(frames.at(-1)!.live.get("muni:1")!) - along(frames[0]!.live.get("muni:1")!)).toBeCloseTo(end, 0);
  });

  it("is held where it is drawn, never drawn going back, when a fix comes in well behind it, and sets off again once its new plan passes it", () => {
    // A 9 bus that runs 600 m in 90 s, then stands most of the next 90 at a stop (200 m in all), then
    // runs on. Its fix from 160 s, in at 180 s, is behind where its old pace has run it.
    const frames = play(285, (dt) => [every90("9", "9", 150, [1800, 1200, 1000, 400])(dt)]);
    const ys = frames.map((f) => yOf(f.live.get("muni:9")!));
    for (let k = 1; k < ys.length; k++) expect(ys[k]!, `at ${frames[k]!.t}`).toBeLessThanOrEqual(ys[k - 1]! + 1e-6);
    // Where it is held: from the frame after the fix comes in (that frame still moves it on a little).
    const at180 = ys[frames.findIndex((f) => f.t >= 181 - 0.01)]!;
    // Ahead of where its new plan, 200 m in 90 s from the fix at 160 s, has it then.
    expect(1000 - (200 / 90) * 20 - at180).toBeGreaterThan(50);
    // Held: no fade back, and standing still...
    expect(between(frames, 180, 285).every((f) => f.live.get("muni:9")!.alpha === 1)).toBe(true);
    const off = frames.find((f) => f.t > 181 && yOf(f.live.get("muni:9")!) < at180 - 1e-6)!;
    const held = between(frames, 180.1, off.t - 0.1);
    expect(held.length / FPS).toBeGreaterThan(30);
    expect(held.every((f) => Math.abs(yOf(f.live.get("muni:9")!) - at180) < 1e-6)).toBe(true);
    // ...until that plan comes up to it, before the next fix.
    expect(off.t).toBeLessThan(270);
    expect(off.t).toBeCloseTo(160 + (1000 - at180) / (200 / 90), -1);
  });
});

describe("A vehicle with no trip that glides on and then stands for 10 minutes", () => {
  // A 9 bus: fixes at y 1800 and then y 1200, 90 s apart (6.7 m/s), so it glides 600 m on to y 600.
  // Then it stands at y 1150, reporting every 90 s, as at a layover. Its fix at 160 s, in at 180 s,
  // is about 290 m behind where it is drawn, with a pace of 0.6 m/s that will never get it there; at
  // the next it has no pace at all.
  const ys = [1800, 1200, ...Array.from({ length: 8 }, () => 1150)];
  // At the latest, held HOLD_AHEAD_SEC from 180 s and then eased back across FADE_METRES.
  const settled = 180 + HOLD_AHEAD_SEC + (1.5 * FADE_METRES) / EASE_BACK_MPS;
  /** Its latest fix's height when dt seconds in. */
  const fixAt = (dt: number) => ys[Math.min(ys.length - 1, Math.floor(dt / 90))]!;

  for (const reduced of [false, true]) {
    it(`is drawn back where its fixes have it, not held where its glide took it${reduced ? ", with reduced motion too" : ""}`, () => {
      const frames = play(720, (dt) => [every90("9", "9", 150, ys)(dt)], reduced);
      const at = frames.map((f) => ({ t: f.t, y: yOf(f.live.get("muni:9")!), alpha: f.live.get("muni:9")!.alpha }));
      // Never more than GLIDE_MAX_METRES ahead of its latest fix (a smaller y is further on).
      for (const a of at) expect(fixAt(a.t) - a.y, `at ${a.t}`).toBeLessThan(GLIDE_MAX_METRES + 1);
      // Back where its fixes have it in time, and there to the end.
      for (const a of at.filter((x) => x.t >= settled)) expect(Math.abs(a.y - 1150), `at ${a.t}`).toBeLessThan(1);
      // Its plan will never get to where it is drawn: held there all the same, with no fade, until
      // HOLD_AHEAD_SEC is up (a new fix might yet have shown it moving on)...
      const held = at.filter((x) => x.t >= 181 && x.t < 180 + HOLD_AHEAD_SEC - 0.05);
      expect(1150 - held[0]!.y).toBeGreaterThan(FADE_METRES);
      expect(held.every((x) => x.y === held[0]!.y && x.alpha === 1)).toBe(true);
      // ...and no longer.
      for (const a of at.filter((x) => x.t >= 180 + HOLD_AHEAD_SEC + 4)) expect(Math.abs(a.y - 1150), `at ${a.t}`).toBeLessThan(1);
      if (reduced) return;
      // Faded across, not slid back at speed: further than FADE_METRES. Nor drawn going back
      // faster than EASE_BACK_MPS at any frame it is not fading.
      expect(at.some((a) => a.alpha < 1)).toBe(true);
      expect(at.filter((a) => a.alpha < 1).every((a) => a.t >= 180 + HOLD_AHEAD_SEC)).toBe(true);
      expect(at.filter((a) => a.alpha < 1).length / FPS).toBeLessThan(1);
      for (let k = 1; k < at.length; k++) {
        if (at[k]!.alpha < 1 || at[k - 1]!.alpha < 1) continue;
        expect((at[k]!.y - at[k - 1]!.y) * FPS, `at ${at[k]!.t}`).toBeLessThanOrEqual(EASE_BACK_MPS + 1e-3);
      }
    });
  }
});

describe("A vehicle with no trip that glides off the art and is then fixed back on it", () => {
  // The 9 bus of the runs above, on art that ends at y 1000: its glide takes it off the top, to
  // about y 860 by 180 s. Its fix at 160 s, in at 180 s, has it at y 1150, about 290 m behind where
  // it is drawn and on the art, gliding on at 50 m in 90 s.
  const ys = [1800, 1200, 1150, 1150];
  for (const reduced of [false, true]) {
    it(`comes back into sight at its fix at once, not held out of sight, and is never drawn going back${reduced ? ", with reduced motion too" : ""}`, () => {
      const f = new Fleet(tracks, spacingManifest, { modeOf, reducedMotion: reduced, drawn: [{ x0: 0, y0: 1000 * PX, x1: 1e6, y1: 1e6 }] });
      const frames: { t: number; item: FleetItem | undefined }[] = [];
      for (let n = 0; n / FPS < 240; n++) {
        const dt = n / FPS;
        if (n % (15 * FPS) === 0) f.update(spacingSnap(T + dt, [every90("9", "9", 150, ys)(dt)]) as Snapshot);
        frames.push({ t: dt, item: f.frame(T + dt).find((i) => !i.ghost) });
      }
      expect(frames.filter((x) => x.t >= 176 && x.t < 180).every((x) => !x.item)).toBe(true);
      const back = frames.filter((x) => x.t >= 180 && x.item);
      expect(back[0]!.t).toBeLessThan(180 + FADE_SEC);
      expect(Math.abs(yOf(back[0]!.item!) - (1150 - (50 / 90) * 20))).toBeLessThan(5);
      if (!reduced) expect(back[0]!.item!.presence).toBeLessThan(0.2); // fading in from nothing, as a new vehicle does
      for (let k = 1; k < back.length; k++) expect(yOf(back[k]!.item!), `at ${back[k]!.t}`).toBeLessThanOrEqual(yOf(back[k - 1]!.item!) + 1e-6);
    });
  }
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

describe("A T train with no trip on the real tracks", () => {
  const realStatic = realStaticJson as unknown as StaticData;
  const shipped = realManifestJson as unknown as MapManifest;
  const real = pageTracks(realStatic, shipped).tracks;
  const lineOf = (line: string, direction: string) => real.all.find((l) => l.line === line && l.direction === direction)!;
  const tOut = lineOf("T", "outbound");
  const tIn = lineOf("T", "inbound");
  const T0 = 1_797_128_400;
  /** A T train with no trip at `m` ground metres along `lt`, its fix from `fixTime`. */
  const trainAt = (lt: typeof tOut, m: number, fixTime: number, id = "muni:1"): Vehicle => {
    const g = real.groundAt(lt, lt.track.sAt(m));
    return { id, agency: "muni", line: "T", headsign: "", label: "", direction: lt.direction, bearing: null, cars: 2, source: "gps", fixTime, tripId: null, lat: +g.lat.toFixed(6), lon: +g.lon.toFixed(6) } as Vehicle;
  };
  const snapAt = (t: number, vs: Vehicle[]): Snapshot => ({ generatedAt: t, vehicles: vs, trips: [], stale: { muni: false, bart: false }, fetchedAt: { muniPositions: t, muniTrips: t, bart: t } }) as unknown as Snapshot;
  /** Plays a fleet on the real tracks, a snapshot every 15 s, and gives where muni:1 is drawn along `lt` each frame. */
  const playReal = (until: number, lt: typeof tOut, feed: (dt: number) => Vehicle[]) => {
    const lineMode = new Map(realStatic.lines.map((l) => [l.line, l.mode] as const));
    const f = new Fleet(real, shipped, { modeOf: (v) => lineMode.get(v.line) ?? "bus", drawn: [{ x0: -1e7, y0: -1e7, x1: 1e7, y1: 1e7 }] });
    const out: { t: number; m: number; alpha: number }[] = [];
    for (let n = 0; n / FPS < until; n++) {
      const dt = n / FPS;
      if (n % (15 * FPS) === 0) f.update(snapAt(T0 + dt, feed(dt)));
      const i = f.frame(T0 + dt).find((x) => x.vehicle.id === "muni:1" && !x.ghost)!;
      expect(i.track, `at ${dt}`).toBe(lt.track);
      out.push({ t: dt, m: lt.track.metresAt(i.s!), alpha: i.alpha });
    }
    return out;
  };

  it("knows the stations on its track: one place for the two platforms of each, at the far one", () => {
    const stops = real.lineStops(tOut);
    // Union Square / Market Street and Yerba Buena / Moscone on T outbound, each two platforms 2 to 13 m apart.
    expect(stops.some((m) => Math.abs(m - 875) < 5)).toBe(true);
    expect(stops.some((m) => Math.abs(m - 1579) < 5)).toBe(true);
    for (let k = 1; k < stops.length; k++) expect(stops[k]! - stops[k - 1]!).toBeGreaterThanOrEqual(STOP_GROUP_METRES);
  });

  it("never glides past the next stop on its track: it brakes there and waits for its next fix", () => {
    // Fixes at 1000 and 1300 m, 90 s apart: 3.3 m/s, a glide 470 m on to 1770 m, past Yerba Buena at 1579 m.
    const ms = playReal(250, tOut, (dt) => [dt < 90 ? trainAt(tOut, 1000, T0 - LATE) : trainAt(tOut, 1300, T0 - LATE + 90)]);
    const yb = real.lineStops(tOut).find((m) => m > 1300 + 15)!;
    expect(yb).toBeCloseTo(1579, -1);
    expect(Math.max(...ms.map((x) => x.m))).toBeLessThan(yb + 0.5);
    // It gets there and stands, not short of it.
    expect(ms.at(-1)!.m).toBeCloseTo(yb, 0);
  });

  it("is drawn no more than 200 m ahead of where it is through a 70 s dwell its fixes say nothing of", () => {
    // 7 m/s from 300 m on T inbound, 70 s at a stop from 100 s, then on at 7 m/s; a fix every 90 s, in
    // 20 s late. Its stretch of T inbound has no known stop, so the cap alone bounds it (GLIDE_MAX_METRES).
    const trueAt = (t: number) => (t < 100 ? 7 * t : t < 170 ? 700 : 700 + 7 * (t - 170));
    const START = 300;
    const ms = playReal(330, tIn, (dt) => {
      const ft = Math.max(0, Math.floor((dt - 20) / 90) * 90);
      return [trainAt(tIn, START + trueAt(ft), T0 + ft)];
    });
    const fix0 = ms[0]!.m; // drawn at its first fix to begin with
    const lead = ms.filter((x) => x.t >= 20).map((x) => x.m - (fix0 + trueAt(x.t)));
    expect(Math.max(...lead)).toBeLessThan(200);
    // Never drawn going back, nor faded. Its fix from 180 s, the first after the dwell (in with the
    // snapshot at 210 s), has it well behind where it is drawn, with a pace too slow ever to get
    // there: held there, not faded back...
    for (let k = 1; k < ms.length; k++) expect(ms[k]!.m, `at ${ms[k]!.t}`).toBeGreaterThanOrEqual(ms[k - 1]!.m - 1e-6);
    expect(ms.every((x) => x.alpha === 1)).toBe(true);
    const inAt = (ft: number) => Math.ceil((ft + 20) / 15) * 15;
    const held = ms.filter((x) => x.t >= inAt(180) + 1 && x.t < inAt(270));
    expect(held.length / FPS).toBeGreaterThan(80);
    expect(held.every((x) => x.m === held[0]!.m)).toBe(true);
    // ...until its fix from 270 s (in at 300 s, as HOLD_AHEAD_SEC runs out) shows it moving on, and
    // it sets off with that.
    expect(ms.find((x) => x.t >= inAt(270) + 10)!.m).toBeGreaterThan(held[0]!.m + 10);
  });
});

