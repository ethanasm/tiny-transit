// Vehicles that share a track keep their order along it and stay a vehicle's length apart: a train
// never passes or sits on another going the same way, and neither does a bus or a streetcar in one
// lane. Opposite directions, other levels and other agencies are free. On the made-up map in
// test/spacing-map.ts, where every track here runs north, up the screen: a smaller y is further on.
import { describe, expect, it } from "vitest";
import type { Mode, Snapshot, Vehicle } from "@tms/shared";
import { PX, modeOf, spacingManifest, spacingSnap, spacingStatic, vehicle } from "../test/spacing-map";
import { pageTracks } from "../vehicles/page-tracks";
import { Fleet, type FleetItem, noseMetres, tailMetres } from "./fleet";
import { SharedTracks, mapAlong } from "./shared-track";
import { GAP_MARGIN_METRES, SWAP_SEC } from "./spacing";
import { BRAKING, HOLD_AHEAD_SEC, SPEED_CAP_KMH } from "./vehicle-motion";

const tracks = pageTracks(spacingStatic, spacingManifest).tracks;
const sharedTracks = new SharedTracks(tracks.all);
const byTrack = new Map(tracks.all.map((lt) => [lt.track, lt] as const));
const fleet = (reducedMotion = false) => new Fleet(tracks, spacingManifest, { modeOf, reducedMotion });
const T = 1_797_128_400;
const FPS = 60;
/** Lead point to lead point, when the follower's nose is the margin behind the leader's tail. */
const gap = (lead: Mode, follow: Mode, leadCars: number, followCars = leadCars) => tailMetres(lead, leadCars) + noseMetres(follow, followCars) + GAP_MARGIN_METRES;
const METRO = gap("metro", "metro", 2);
const BUS = gap("bus", "bus", 1);

it("measures the gaps from the sprites: two-car Metro trains 40 m lead to lead, buses 17 m", () => {
  expect(METRO).toBeCloseTo(26.6 + 9.55 + 4, 1);
  expect(BUS).toBeCloseTo(6.25 + 6.25 + 4, 1);
});

interface Frame {
  t: number;
  /** Live items by vehicle id. */
  live: Map<string, FleetItem>;
  ghosts: FleetItem[];
}
/** Plays the fleet as the page does: a snapshot from `feed` every 15 s from T, 60 frames a second (or `fps`). */
function play(f: Fleet, until: number, feed: (dt: number) => Vehicle[], fps = FPS): Frame[] {
  const frames: Frame[] = [];
  for (let n = 0; n / fps < until; n++) {
    const dt = n / fps;
    if (n % (15 * fps) === 0) f.update(spacingSnap(T + dt, feed(dt)) as Snapshot);
    const items = f.frame(T + dt);
    frames.push({ t: dt, live: new Map(items.filter((i) => !i.ghost).map((i) => [i.vehicle.id, i])), ghosts: items.filter((i) => i.ghost) });
  }
  return frames;
}
/** Metres from the art's top, where an item is drawn. */
const yOf = (i: FleetItem) => i.placement.y / PX;
const ys = (frames: Frame[], id: string) => frames.map((f) => f.live.get(id)).map((i) => (i ? yOf(i) : NaN));
/** Every frame both are drawn: how far `follow` is behind `lead`, in metres (positive: behind). */
const behind = (frames: Frame[], lead: string, follow: string) =>
  frames.flatMap((f) => {
    const a = f.live.get(lead);
    const b = f.live.get(follow);
    return a && b ? [yOf(b) - yOf(a)] : [];
  });

/**
 * The same, along the track: metres from the terminal. The M's and the L's tracks start at the same
 * place and are one track up to where they part, so there the same metres are the same place.
 */
const alongBehind = (frames: Frame[], lead: string, follow: string) =>
  frames.flatMap((f) => {
    const a = f.live.get(lead);
    const b = f.live.get(follow);
    return a && b ? [a.track!.metresAt(a.s!) - b.track!.metresAt(b.s!)] : [];
  });

/**
 * The hardest it slows from one frame to the next over `frames`, in m/s²: speeds from where it is
 * drawn along its track, frame to frame. Frames where it is not drawn whole (fading) are left out,
 * and so are the frames either side of a snapshot: a vehicle with no trip eases into each new fix
 * from rest, which is its own motion, not a hold.
 */
const hardestBraking = (frames: Frame[], id: string) => {
  let worst = 0;
  for (let k = 2; k < frames.length; k++) {
    const [a, b, c] = [frames[k - 2]!, frames[k - 1]!, frames[k]!].map((f) => f.live.get(id));
    if (!a || !b || !c || [a, b, c].some((i) => i.alpha < 1)) continue;
    if (Math.floor(frames[k - 2]!.t / 15 + 1e-9) !== Math.floor(frames[k]!.t / 15 + 1e-9)) continue;
    const m = (i: FleetItem) => i.track!.metresAt(i.s!);
    const v1 = (m(b) - m(a)) / (frames[k - 1]!.t - frames[k - 2]!.t);
    const v2 = (m(c) - m(b)) / (frames[k]!.t - frames[k - 1]!.t);
    // Coming to rest, the last step is whatever room is left, which a whole number of braking steps
    // need not fit: up to an eighth harder, at under 0.05 m/s.
    if (v1 < 0.05) continue;
    worst = Math.max(worst, (v1 - v2) / (frames[k]!.t - frames[k - 1]!.t));
  }
  return worst;
};

describe("Two trains on one line reported at the same place", () => {
  const feed = () => [vehicle("1", "M", "outbound", 200, 1200, T - 5), vehicle("2", "M", "outbound", 200, 1200, T - 5)];

  it("sit one behind the other, the follower's nose the margin behind the leader's tail, from the first frame", () => {
    const frames = play(fleet(), 30, feed);
    const sep = behind(frames, "muni:1", "muni:2");
    expect(sep).toHaveLength(frames.length);
    expect(Math.min(...sep)).toBeGreaterThan(METRO - 0.01);
    // The leader is at its fix, the follower a gap behind it: neither is pushed further than that.
    expect(Math.max(...sep)).toBeLessThan(METRO + 0.01);
    expect(ys(frames, "muni:1").every((y) => Math.abs(y - 1200) < 0.5)).toBe(true);
  });

  it("do so with reduced motion too, where vehicles step instead of gliding", () => {
    const frames = play(fleet(true), 30, feed);
    expect(Math.min(...behind(frames, "muni:1", "muni:2"))).toBeGreaterThan(METRO - 0.01);
  });
});

/**
 * How far an M is ahead of an L along the track, both southbound, where their two tracks join at
 * y 800: the L's place mapped onto the M's track over the stretch they share, and on a metre for a
 * metre short of it, so up the branches it is the difference of their distances to the join.
 */
const joined = (m: FleetItem, l: FleetItem) => {
  const run = sharedTracks.runs(byTrack.get(m.track!)!, byTrack.get(l.track!)!)[0]!;
  return m.track!.metresAt(m.s!) - mapAlong(run.b, run.a, l.track!.metresAt(l.s!));
};

describe("The M and the L where they share the tunnel", () => {
  it("keep their order and their gap through it, and part freely where their tracks part", () => {
    // Both at y 1000, the L 10 m behind; then fixes up their own branches, side by side at y 300.
    const feed = (dt: number) =>
      dt < 15
        ? [vehicle("1", "M", "outbound", 200, 1000, T - 5), vehicle("2", "L", "outbound", 200, 1010, T - 5)]
        : [vehicle("1", "M", "outbound", 100, 300, T + 10), vehicle("2", "L", "outbound", 300, 300, T + 10)];
    const frames = play(fleet(), 120, feed);
    // Behind the M by the gap while both are on the shared stretch, up to where they part at y 800.
    const shared = frames.filter((f) => yOf(f.live.get("muni:2")!) > 820);
    expect(shared.length).toBeGreaterThan(100);
    expect(Math.min(...alongBehind(shared, "muni:1", "muni:2"))).toBeGreaterThan(METRO - 0.01);
    // Past the junction, both well onto their own branches, it closes up: nothing holds it there.
    const parted = frames.filter((f) => yOf(f.live.get("muni:1")!) < 700 && yOf(f.live.get("muni:2")!) < 700);
    expect(Math.min(...alongBehind(parted, "muni:1", "muni:2"))).toBeLessThan(METRO / 2);
    // Past the junction nothing holds it back: it is drawn at its fix, level with the M on its branch.
    const end = frames.at(-1)!;
    expect(yOf(end.live.get("muni:2")!)).toBeCloseTo(300, 0);
    expect(yOf(end.live.get("muni:1")!)).toBeCloseTo(300, 0);
  });

  it("hold the follower short of the junction while the leader's rear is still on the shared track", () => {
    // The M stands 20 m onto its own branch: its lead car has turned off, its rear 27 m back has not.
    // The L comes up behind, its fix out on its own branch.
    const feed = (dt: number) => [vehicle("1", "M", "outbound", 191.056, 782.111, T + dt - 5), dt < 15 ? vehicle("2", "L", "outbound", 200, 1100, T - 5) : vehicle("2", "L", "outbound", 300, 600, T + dt - 5)];
    const frames = play(fleet(), 40, feed).filter((f) => f.t < 15 + 29);
    const sep = alongBehind(frames, "muni:1", "muni:2");
    expect(Math.min(...sep)).toBeGreaterThan(METRO - 0.01);
    expect(sep.at(-1)!).toBeCloseTo(METRO, 1); // up to it, and waiting
  });

  it("hold a train coming onto the shared track short of the junction, behind one already past it, with no step back", () => {
    // Southbound ("inbound") the branches join at y 800. The M stands 15 m past the join. The L comes
    // down its branch from y 300, its fix past the M. Braking from its speed cap into the wait, it
    // takes until about 49 s to close up.
    const feed = (dt: number) => [vehicle("1", "M", "inbound", 200, 815, T + dt - 5), dt < 15 ? vehicle("2", "L", "inbound", 300, 300, T - 5) : vehicle("2", "L", "inbound", 200, 1000, T + dt - 5)];
    const frames = play(fleet(), 55, feed);
    const l = frames.map((f) => f.live.get("muni:2")!).map((i) => i.track!.metresAt(i.s!));
    for (let k = 1; k < l.length; k++) expect(l[k]!).toBeGreaterThanOrEqual(l[k - 1]! - 1e-6);
    expect(hardestBraking(frames, "muni:2")).toBeLessThan(BRAKING * 1.05);
    // How far behind: from the L's lead point down its straight branch to the join, then on to the M.
    // Measured on the shapes, not the laid-out lanes, which move the join a metre or two.
    const m = frames[0]!.live.get("muni:1")!;
    const mY = yOf(m);
    const last = frames.at(-1)!.live.get("muni:2")!;
    const toJoin = Math.hypot(last.placement.x / PX - 200, yOf(last) - 800);
    expect(toJoin + (mY - 800)).toBeGreaterThan(METRO - 2.5);
    expect(toJoin + (mY - 800)).toBeLessThan(METRO + 3);
  });

  it("let two trains arriving at the join together from both branches in one at a time, the second waiting with no step back", () => {
    // Southbound, the M and the L both 500 m up their branches, both reported 500 m past the join.
    const feed = (dt: number) =>
      dt < 15
        ? [vehicle("1", "M", "inbound", 100, 300, T - 5), vehicle("2", "L", "inbound", 300, 300, T - 5)]
        : [vehicle("1", "M", "inbound", 200, 1300, T + 10), vehicle("2", "L", "inbound", 200, 1300, T + 10)];
    const frames = play(fleet(), 90, feed);
    for (const id of ["muni:1", "muni:2"]) {
      const m = frames.map((f) => f.live.get(id)!).map((i) => i.track!.metresAt(i.s!));
      for (let k = 1; k < m.length; k++) expect(m[k]!, id).toBeGreaterThanOrEqual(m[k - 1]! - 1e-6);
    }
    // From where the two tracks come close, up the branches short of the join, one is a gap behind
    // the other along the track, at every frame: neither is drawn over the other at the join.
    const near = frames.filter((f) => yOf(f.live.get("muni:1")!) > 790 || yOf(f.live.get("muni:2")!) > 790);
    expect(near.length).toBeGreaterThan(10 * FPS);
    const gaps = near.map((f) => Math.abs(joined(f.live.get("muni:1")!, f.live.get("muni:2")!)));
    expect(Math.min(...gaps)).toBeGreaterThan(METRO - 0.01);
    // The M, first in, stays in front. Both are reported on one spot, so the L's plan has it past the
    // M for good, but the M never stops: the L is not let past it, it follows it down the track.
    for (const f of near) expect(joined(f.live.get("muni:1")!, f.live.get("muni:2")!), `at ${f.t.toFixed(2)} s`).toBeGreaterThan(0);
    expect(frames.every((f) => f.live.get("muni:2")!.alpha === 1)).toBe(true);
    // The second slows into its wait no harder than a train brakes.
    expect(hardestBraking(frames, "muni:2")).toBeLessThan(BRAKING * 1.05);
    // Both end up on the shared track, one behind the other.
    expect(frames.filter((f) => yOf(f.live.get("muni:1")!) > 850 && yOf(f.live.get("muni:2")!) > 850).length).toBeGreaterThan(FPS);
    // The L, the second in, runs on down its branch until it is near the join, a gap behind where the M
    // comes to be a train's length short of it: it is not stopped far up its branch when the two first pair.
    const wait = METRO + tailMetres("metro", 2) + noseMetres("metro", 2);
    const run = sharedTracks.runs(byTrack.get(frames[0]!.live.get("muni:1")!.track!)!, byTrack.get(frames[0]!.live.get("muni:2")!.track!)!)[0]!;
    const toJoin = (f: Frame) => run.b[0]! - f.live.get("muni:2")!.track!.metresAt(f.live.get("muni:2")!.s!);
    const coming = frames.filter((f) => f.t > 16 && toJoin(f) > wait + 1);
    expect(coming.length).toBeGreaterThan(5 * FPS);
    const at = frames.map(toJoin);
    for (const f of coming) expect(at[frames.indexOf(f) - 1]! - toJoin(f), `at ${f.t.toFixed(2)} s`).toBeGreaterThan(0);
  });

  it("slow a faster follower behind its leader, with no step back at any frame and no pass", () => {
    // The M stands at y 1000. The L runs up behind it, a fix 200 m on every 15 s, until its fix is on top of the M.
    const feed = (dt: number) => {
      const k = Math.min(3, Math.floor(dt / 15));
      return [vehicle("1", "M", "outbound", 200, 1000, T + dt - 5), vehicle("2", "L", "outbound", 200, 1600 - 200 * k, T + dt - 5)];
    };
    const frames = play(fleet(), 120, feed);
    const l = ys(frames, "muni:2");
    for (let k = 1; k < l.length; k++) expect(l[k]!).toBeLessThanOrEqual(l[k - 1]! + 1e-6); // never back down the screen
    const sep = behind(frames, "muni:1", "muni:2");
    expect(sep).toHaveLength(frames.length);
    expect(Math.min(...sep)).toBeGreaterThan(METRO - 0.01);
    expect(sep.at(-1)!).toBeCloseTo(METRO, 1); // it closes up and waits
    expect(ys(frames, "muni:1").every((y) => Math.abs(y - 1000) < 0.5)).toBe(true); // the M is not pushed
    // Not faster than a Metro train may go, at any frame.
    const cap = SPEED_CAP_KMH.metro / 3.6 / FPS;
    for (let k = 1; k < l.length; k++) expect(l[k - 1]! - l[k]!).toBeLessThanOrEqual(cap * 1.01);
    expect(frames.every((f) => [...f.live.values()].every((i) => i.alpha === 1))).toBe(true);
    // From its last fix on, it slows into the hold no harder than a train brakes, from 19 m/s down:
    // it does not run up at speed and stop dead. (Before that, with no trip, it catches up with each
    // new fix at the speed cap and stops dead there: its own motion, not the hold.)
    expect(hardestBraking(frames.filter((f) => f.t >= 45), "muni:2")).toBeLessThan(BRAKING * 1.05);
  });

  it("put a train new to the feed behind one already drawn that it is reported just ahead of, not the other way", () => {
    // The M stands at y 1200. The L appears 15 s later, reported 10 m ahead of it. Its id sorts first.
    const feed = (dt: number) => [vehicle("5", "M", "outbound", 200, 1200, T + dt - 5), ...(dt >= 15 ? [vehicle("1", "L", "outbound", 200, 1190, T + dt - 5)] : [])];
    const frames = play(fleet(), 40, feed);
    expect(ys(frames, "muni:5").every((y) => Math.abs(y - 1200) < 0.5)).toBe(true);
    const sep = behind(frames, "muni:5", "muni:1");
    expect(sep.length).toBeGreaterThan(20 * FPS);
    expect(Math.min(...sep)).toBeGreaterThan(METRO - 0.01);
  });
});

describe("A train that a correction fades back to just behind another", () => {
  it("lands the gap behind it, not on it, and never steps back", () => {
    // The L stands at y 900, ahead of the M at y 1200. A fix at 15 s puts it 310 m back, 10 m behind
    // the M: held where it is for HOLD_AHEAD_SEC, and then too far back to slide, so it fades there.
    // The M moves off 30 s later.
    const fades = 15 + HOLD_AHEAD_SEC;
    const feed = (dt: number) => [
      dt < fades + 30 ? vehicle("1", "M", "outbound", 200, 1200, T + dt - 5) : vehicle("1", "M", "outbound", 200, 900, T + dt - 5),
      // Heading north (the feed's bearing), so the page does not take it to have turned round.
      dt < 15 ? vehicle("2", "L", "outbound", 200, 900, T - 5, { bearing: 10 }) : vehicle("2", "L", "outbound", 200, 1210, T + 10, { bearing: 10 }),
    ];
    const frames = play(fleet(), fades + 75, feed);
    const landed = frames.filter((f) => f.t > fades + 1);
    expect(frames.filter((f) => f.t < fades).every((f) => f.live.get("muni:2")!.alpha === 1)).toBe(true);
    expect(landed.every((f) => f.live.get("muni:2")!.alpha === 1)).toBe(true);
    expect(frames.some((f) => f.t >= fades && f.t < fades + 1 && f.live.get("muni:2")!.alpha < 1)).toBe(true); // it did fade
    const l = ys(landed, "muni:2");
    for (let k = 1; k < l.length; k++) expect(l[k]!).toBeLessThanOrEqual(l[k - 1]! + 1e-6);
    expect(Math.min(...behind(landed, "muni:1", "muni:2"))).toBeGreaterThan(METRO - 0.01);
    expect(l[0]!).toBeCloseTo(1200 + METRO, 0);
  });
});

describe("A follower whose leader is stuck behind where the feed has the follower", () => {
  it.each([300, 70])(`goes past it by fading out and in after ${SWAP_SEC} s, never gliding through it, to a fix %i m past it`, (past) => {
    // The M's fix never changes: it stands at y 1200 with an older and older fix. The L, behind it,
    // is reported past it from 15 s on, with a fresh fix every snapshot.
    const feed = (dt: number) => [vehicle("1", "M", "outbound", 200, 1200, T - 10), dt < 15 ? vehicle("2", "L", "outbound", 200, 1300, T - 10) : vehicle("2", "L", "outbound", 200, 1200 - past, T + dt - 5)];
    const frames = play(fleet(), 120, feed);
    const ahead = frames.filter((f) => yOf(f.live.get("muni:2")!) < yOf(f.live.get("muni:1")!));
    expect(ahead.length).toBeGreaterThan(0);
    // Held behind it until the swap is due.
    expect(ahead[0]!.t).toBeGreaterThanOrEqual(15 + SWAP_SEC);
    expect(ahead[0]!.t).toBeLessThan(15 + SWAP_SEC + 1);
    expect(Math.min(...behind(frames.filter((f) => f.t < 15 + SWAP_SEC), "muni:1", "muni:2"))).toBeGreaterThan(METRO - 0.01);
    // It changes sides only while faded: no frame shows it at full strength on one side and then the other.
    for (let k = 1; k < frames.length; k++) {
      const [a, b] = [frames[k - 1]!, frames[k]!];
      const side = (f: Frame) => Math.sign(yOf(f.live.get("muni:2")!) - yOf(f.live.get("muni:1")!));
      if (side(a) !== side(b)) expect(Math.min(a.live.get("muni:2")!.alpha, b.live.get("muni:2")!.alpha)).toBeLessThan(0.05);
    }
    expect(yOf(frames.at(-1)!.live.get("muni:2")!)).toBeCloseTo(1200 - past, 0);
    expect(yOf(frames.at(-1)!.live.get("muni:1")!)).toBeCloseTo(1200, 0);
  });

  it("goes past it all the same when frames come too far apart to show the fade, as when a tab comes back from the background", () => {
    // Two frames a second: the fade is over before the frame after the swap, so no frame shows it.
    const feed = (dt: number) => [vehicle("1", "M", "outbound", 200, 1200, T - 10), dt < 15 ? vehicle("2", "L", "outbound", 200, 1300, T - 10) : vehicle("2", "L", "outbound", 200, 900, T + dt - 5)];
    const frames = play(fleet(), 60, feed, 2);
    const sep = behind(frames, "muni:1", "muni:2");
    // Never on top of it: the gap behind it, then 300 m ahead of it, nothing in between.
    expect(sep.every((d) => d > METRO - 0.01 || d < -METRO)).toBe(true);
    expect(yOf(frames.at(-1)!.live.get("muni:2")!)).toBeCloseTo(900, 0);
  });
});

describe("A follower whose plan has it past a stuck leader and up to another train", () => {
  it("does not go past the stuck one when there is no room to land between it and the next", () => {
    // The M "1" is stuck at y 1200 (its fix never changes). The M "3" stands at y 1150 with a fresh
    // fix every snapshot. The M "2" comes up behind "1" from y 1300, its fix put at y 1130 from 15 s
    // on: past both. Where its plan has it there is no room ahead of "1", only 10 m.
    const feed = (dt: number) => [
      vehicle("1", "M", "outbound", 200, 1200, T - 10),
      vehicle("3", "M", "outbound", 200, 1150, T + dt - 5),
      dt < 15 ? vehicle("2", "M", "outbound", 200, 1300, T - 10) : vehicle("2", "M", "outbound", 200, 1130, T + dt - 5),
    ];
    const frames = play(fleet(), 120, feed);
    const ids = ["muni:1", "muni:2", "muni:3"];
    // No two are ever drawn whole within a gap of each other.
    for (const f of frames)
      for (let a = 0; a < ids.length; a++)
        for (let b = a + 1; b < ids.length; b++) {
          const [p, q] = [f.live.get(ids[a]!)!, f.live.get(ids[b]!)!];
          if (p.alpha === 1 && q.alpha === 1 && p.presence === 1 && q.presence === 1) expect(Math.abs(yOf(p) - yOf(q)), `${ids[a]} and ${ids[b]} at ${f.t.toFixed(2)} s`).toBeGreaterThan(METRO - 0.01);
        }
    // So "2" waits the gap behind "1" to the end, and never fades.
    expect(frames.every((f) => f.live.get("muni:2")!.alpha === 1)).toBe(true);
    expect(yOf(frames.at(-1)!.live.get("muni:2")!)).toBeCloseTo(1200 + METRO, 1);
  });
});

describe("Two buses at the first stop of their route", () => {
  it("never draw the second before the start of its track, nor on the first: it waits there unseen until the first makes room", () => {
    // Both 19s reported at its first stop, at y 1500; from 15 s on the first is reported 50 m on.
    const feed = (dt: number) => [dt < 15 ? vehicle("1", "19", "inbound", 150, 1500, T - 5) : vehicle("1", "19", "inbound", 150, 1450, T + dt - 5), vehicle("2", "19", "inbound", 150, 1500, T - 5)];
    const frames = play(fleet(), 40, feed);
    for (const f of frames) for (const i of f.live.values()) expect(i.track!.metresAt(i.s!), `${i.vehicle.id} at ${f.t.toFixed(2)} s`).toBeGreaterThanOrEqual(-1e-6);
    // Wherever both show, the second is clear of the first: its nose behind the first's rear.
    const clear = tailMetres("bus", 1) + noseMetres("bus", 1);
    for (const f of frames) {
      const [a, b] = [f.live.get("muni:1")!, f.live.get("muni:2")!];
      if (a.presence > 0 && b.presence > 0) expect(yOf(b) - yOf(a), `at ${f.t.toFixed(2)} s`).toBeGreaterThan(clear);
    }
    // Unseen while the first stands on the stop; whole, at the stop, once the first has gone on.
    expect(frames.filter((f) => f.t < 15).every((f) => f.live.get("muni:2")!.presence === 0)).toBe(true);
    expect(frames.at(-1)!.live.get("muni:2")!.presence).toBe(1);
    expect(yOf(frames.at(-1)!.live.get("muni:2")!)).toBeCloseTo(1500, 0);
    // It fades in, not pops: no frame shows much more of it than the one before.
    const shown = frames.map((f) => f.live.get("muni:2")!.presence);
    for (let k = 1; k < shown.length; k++) expect(shown[k]! - shown[k - 1]!).toBeLessThan(0.2);
  });
});

describe("A vehicle fading out where it was", () => {
  it("stands still while it fades, where it was last drawn, instead of gliding on into others", () => {
    // The M runs up the tunnel at its speed cap, after a fix 500 m on at 15 s; at 30 s the feed puts
    // it off its line, so it fades out on its track (a ghost) and in where the feed has it.
    const feed = (dt: number) => [dt < 15 ? vehicle("1", "M", "outbound", 200, 1500, T - 5) : dt < 30 ? vehicle("1", "M", "outbound", 200, 1000, T + dt - 5) : vehicle("1", "M", "outbound", 380, 1000, T + dt - 5)];
    const frames = play(fleet(), 32, feed);
    const before = frames.filter((f) => f.t < 30).at(-1)!.live.get("muni:1")!;
    expect(before.track).toBeDefined();
    expect(yOf(before)).toBeLessThan(1300); // running, not yet at its fix
    const ghosts = frames.filter((f) => f.t >= 30).flatMap((f) => f.ghosts);
    expect(ghosts.length).toBeGreaterThan(30);
    for (const g of ghosts) {
      expect(g.placement.y).toBe(before.placement.y);
      expect(g.placement.x).toBe(before.placement.x);
    }
    // It fades all the same, and is gone once it has.
    expect(ghosts.at(-1)!.presence).toBeLessThan(0.05);
    expect(frames.at(-1)!.ghosts).toEqual([]);
  });
});

describe("Vehicles that only look as if they share a track", () => {
  /** Where each of two vehicles reported at one place is drawn over 20 s. */
  const pair = (a: Vehicle, b: Vehicle) => {
    const frames = play(fleet(), 20, () => [a, b]);
    return [ys(frames, a.id), ys(frames, b.id)];
  };
  const still = (y: number[], at: number) => y.every((v) => Math.abs(v - at) < 0.5);

  // Halfway up, where each of an opposite pair is about as far along its own track as the other is
  // along its: were the two tracks taken for one, one of them would be held.
  it("leaves trains running opposite ways alone", () => {
    const [a, b] = pair(vehicle("1", "M", "outbound", 200, 1000, T - 5), vehicle("2", "M", "inbound", 200, 1000, T - 5));
    expect(still(a!, 1000) && still(b!, 1000)).toBe(true);
  });

  it("leaves buses running opposite ways along one line alone, whatever their feeds call their directions", () => {
    const [a, b] = pair(vehicle("1", "X", "outbound", 346, 1000, T - 5), vehicle("2", "Z", "outbound", 350, 1000, T - 5));
    expect(still(a!, 1000) && still(b!, 1000)).toBe(true);
  });

  it("leaves a BART train and a Muni train over each other alone", () => {
    const [a, b] = pair(vehicle("1", "Y", "outbound", 200, 1200, T - 5), vehicle("2", "M", "outbound", 200, 1200, T - 5));
    expect(still(a!, 1200) && still(b!, 1200)).toBe(true);
  });

  it("leaves a bus on the street over a Metro train in the tunnel alone", () => {
    const [a, b] = pair(vehicle("1", "38", "outbound", 200, 1200, T - 5), vehicle("2", "M", "outbound", 200, 1200, T - 5));
    expect(still(a!, 1200) && still(b!, 1200)).toBe(true);
  });

  it("leaves a bus and a streetcar in lanes of their own alone", () => {
    const [a, b] = pair(vehicle("1", "9", "outbound", 150, 1200, T - 5), vehicle("2", "E", "outbound", 154, 1200, T - 5));
    expect(still(a!, 1200) && still(b!, 1200)).toBe(true);
  });
});

describe("Buses and streetcars in one lane", () => {
  it("keep two bus routes apart where they share a street, whatever their feeds call their directions", () => {
    const frames = play(fleet(), 20, () => [vehicle("1", "9", "outbound", 150, 1000, T - 5), vehicle("2", "19", "inbound", 150, 1000, T - 5)]);
    const sep = behind(frames, "muni:1", "muni:2");
    expect(sep).toHaveLength(frames.length);
    expect(Math.min(...sep)).toBeGreaterThan(BUS - 0.01);
    expect(Math.max(...sep)).toBeLessThan(BUS + 0.01);
  });

  it("keep a bus and the streetcar in its lane apart, the streetcar behind by the bus's length", () => {
    const frames = play(fleet(), 20, () => [vehicle("1", "9", "outbound", 150, 1000, T - 5), vehicle("2", "F", "inbound", 151, 1000, T - 5)]);
    expect(Math.min(...behind(frames, "muni:1", "muni:2"))).toBeGreaterThan(gap("bus", "streetcar", 1) - 0.01);
  });
});
