// Two things a new fix can say that the page used to answer with a 0.4 s fade:
//
// - the train is running the other way. It turned round at its terminal and the feed still gives
//   the direction it arrived in, so each fix is hundreds of metres back along that direction's
//   track. (Recorded: Muni 2078, a T "inbound to Chinatown" heading south out of Chinatown.)
// - the train is well behind where the page had run it to, and where the page had run it to is out
//   of sight past the art's edge. (Recorded: Muni 2088, a J whose predicted stop came 34 s early.)
//
// A made-up map, so the numbers read straight off it. Places are in metres, x east and y down from
// the art's top left corner; the art is 400 m wide and 2000 m tall, at 2 px to the metre:
//
//   y -300: the data's north edge, where the T is cut
//   y 0 ┌───────────────┐
//       │       T       │  the T (Metro, two cars) runs straight up x 200, both ways, from its
//       │       │       │  terminal at y 1800 to the cut. "Outbound" is northward.
//       │       │   U   │  the U (Metro), up x 300, runs outbound only.
//       │   V   │       │  the V (Metro), up x 100: a one-way loop, both directions' tracks run north.
//       │       ●       │  y 1800: the T's terminal
//  2000 └───────────────┘
//   y -200: North, a T stop past the art's top edge.
import { describe, expect, it } from "vitest";
import type { LineInfo, MapManifest, Mode, Shape, Snapshot, StaticData, Stop, TripPrediction, Vehicle } from "@tms/shared";
import { fromMetres } from "@tms/shared";
import { snapshot } from "../test/fixtures";
import { pageTracks } from "../vehicles/page-tracks";
import type { LineTrack } from "../vehicles/place";
import { APPEAR_SEC, Fleet, type FleetItem, TURNED_BACK_METRES } from "./fleet";
import { SPEED_CAP_KMH } from "./vehicle-motion";

const origin = { lat: 37.79, lon: -122.4 };
const PX = 2;
const W = 400;
const H = 2000;
const m: MapManifest = { width: W * PX, height: H * PX, tileSize: 512, levels: [{ scale: 1, cols: 2, rows: 8, path: "map/z0/{col}_{row}.jpg" }], origin, georef: [PX, 0, 0, 0, -PX, H * PX], pxPerMetre: PX };
const at = (x: number, y: number) => fromMetres(origin, x, H - y);
const shape = (line: string, direction: Shape["direction"], ends: [number, number][]): Shape => ({
  id: `muni:${line}:${direction}`,
  agency: "muni",
  line,
  direction,
  level: "metro",
  seq: 0,
  points: ends.map(([x, y]) => [at(x, y).lat, at(x, y).lon]),
});
const north: Stop = { id: "muni:north", agency: "muni", name: "North", level: "metro", lines: ["T"], ...at(200, -200) };
const line = (id: string): LineInfo => ({ agency: "muni", line: id, name: id, mode: "metro", color: "#000000", textColor: "#ffffff", cars: 2 });
const staticData: StaticData = {
  generatedFrom: { muni: "test", bart: "test" },
  bounds: { south: at(0, 2600).lat, north: at(0, -300).lat, west: at(-200, 0).lon, east: at(600, 0).lon },
  places: [{ id: "north", name: "North", station: true, stops: [north], ...at(200, -200) }],
  shapes: [
    shape("T", "outbound", [[200, 1800], [200, -300]]),
    shape("T", "inbound", [[200, -300], [200, 1800]]),
    shape("U", "outbound", [[300, 1800], [300, -300]]),
    shape("V", "outbound", [[100, 1800], [100, -300]]),
    shape("V", "inbound", [[100, 1800], [100, -300]]),
  ],
  lines: [line("T"), line("U"), line("V")],
};
const tracks = pageTracks(staticData, m).tracks;
const fleet = () => new Fleet(tracks, m, { modeOf: (): Mode => "metro" });
const trackOf = (lineId: string, direction: string): LineTrack => tracks.all.find((l) => l.line === lineId && l.direction === direction)!;
const tOut = trackOf("T", "outbound");
const tIn = trackOf("T", "inbound");
const uOut = trackOf("U", "outbound");

const T = 1_797_128_400;
const FPS = 60;
const CAP = SPEED_CAP_KMH.metro / 3.6;
/** The most a vehicle coming into sight may gain in a frame: APPEAR_SEC's smoothstep at its steepest, and a little. */
const MAX_STEP = (1.5 / (APPEAR_SEC * FPS)) * 1.15;

/** A train the feed puts at height y on a line, saying it runs `direction`. */
function train(lineId: string, direction: Vehicle["direction"], y: number, fixTime: number, tripId = "trip"): Vehicle {
  const x = { T: 200, U: 300, V: 100 }[lineId]!;
  return { id: "muni:1", agency: "muni", line: lineId, headsign: "", label: "", direction, bearing: null, cars: 2, source: "gps", fixTime, tripId, ...at(x, y) };
}
const snap = (t: number, vehicles: Vehicle[], trips: TripPrediction[] = []): Snapshot => ({ ...snapshot, generatedAt: t, vehicles, trips });

interface Frame {
  t: number;
  live: FleetItem | undefined;
  ghost: FleetItem | undefined;
}
/** Plays the fleet as the page does: a snapshot from `feed` every 15 s from T, a frame 60 times a second. */
function play(f: Fleet, until: number, feed: (dt: number) => Snapshot): Frame[] {
  const frames: Frame[] = [];
  for (let n = 0; n / FPS < until; n++) {
    const dt = n / FPS;
    if (n % (15 * FPS) === 0) f.update(feed(dt));
    const items = f.frame(T + dt);
    frames.push({ t: dt, live: items.find((i) => !i.ghost), ghost: items.find((i) => i.ghost) });
  }
  return frames;
}
/** Height on the art, in metres from its top, where an item is drawn. */
const yOf = (i: FleetItem) => i.placement.y / PX;
const trackUnder = (i: FleetItem) => tracks.all.find((l) => l.track === i.track)!;
/** How much of the vehicle shows in a frame, its old self included. */
const shown = (f: Frame) => (f.live ? f.live.alpha * f.live.presence : 0) + (f.ghost ? f.ghost.alpha * f.ghost.presence : 0);
/** Metres the live vehicle moved on the art from each frame to the next. */
const moves = (frames: Frame[]) => frames.flatMap((f, k) => (f.live && frames[k - 1]?.live ? [Math.hypot(f.live.placement.x - frames[k - 1]!.live!.placement.x, f.live.placement.y - frames[k - 1]!.live!.placement.y) / PX] : []));

describe("A train that has turned round at its terminal and still reports the direction it came in", () => {
  // "Inbound" to the terminal at y 1800, and in fact on its way back north: at y 1700, then 300 m
  // on at 1400, then at 800. Each fix is back along the inbound track.
  const feed = (dt: number) => snap(T + dt, [dt < 30 ? train("T", "inbound", 1700, T - 60) : dt < 120 ? train("T", "inbound", 1400, T + 20) : train("T", "inbound", 800, T + 110)]);

  it("is put on the other direction's track at the first fix that goes back, and runs on from where it was", () => {
    const frames = play(fleet(), 200, feed);
    // No fade across a correction, at any frame.
    expect(frames.filter((f) => (f.live && f.live.alpha < 1) || (f.ghost && f.ghost.alpha < 1)).map((f) => f.t)).toEqual([]);
    // On the track the feed names until the fix at 30 s, then on the other.
    expect(new Set(frames.filter((f) => f.t < 30).map((f) => trackUnder(f.live!)))).toEqual(new Set([tIn]));
    expect(new Set(frames.filter((f) => f.t >= 31).map((f) => trackUnder(f.live!)))).toEqual(new Set([tOut]));
    // It sets off from where it stood, and runs north to each fix: never a jump, never faster than its cap.
    expect(yOf(frames.find((f) => f.t >= 30)!.live!)).toBeCloseTo(1700, 0);
    const hop = Math.max(...moves(frames));
    expect(hop).toBeLessThan(10); // the two tunnel lanes are a few metres apart
    expect(Math.max(...moves(frames.filter((f) => f.t > 31)))).toBeLessThanOrEqual((CAP / FPS) * 1.01);
    for (let k = 1; k < frames.length; k++) expect(yOf(frames[k]!.live!)).toBeLessThanOrEqual(yOf(frames[k - 1]!.live!) + 10);
    expect(yOf(frames.find((f) => f.t >= 119)!.live!)).toBeCloseTo(1400, 0);
    expect(yOf(frames.at(-1)!.live!)).toBeCloseTo(800, 0);
  });

  it("changes track by a crossfade in place, with no pop", () => {
    const frames = play(fleet(), 60, feed);
    const change = frames.filter((f) => f.t >= 30 && f.t < 30 + APPEAR_SEC);
    expect(change.every((f) => f.ghost && f.live)).toBe(true);
    expect(trackUnder(change[0]!.ghost!)).toBe(tIn);
    for (const f of change) expect(Math.abs(yOf(f.ghost!) - 1700)).toBeLessThan(1);
    expect(frames.find((f) => f.t >= 30 + APPEAR_SEC + 0.1)!.ghost).toBeUndefined();
    for (let k = 1; k < frames.length; k++) {
      if (frames[k]!.t < APPEAR_SEC + 0.1) continue;
      expect(Math.abs(shown(frames[k]!) - shown(frames[k - 1]!))).toBeLessThanOrEqual(2 * MAX_STEP);
      expect(shown(frames[k]!)).toBeGreaterThan(0.45);
    }
  });

  it("stays there when the feed catches up and gives the direction it is running in", () => {
    const frames = play(fleet(), 230, (dt) => (dt < 200 ? feed(dt) : snap(T + dt, [train("T", "outbound", 800, T + 110, "next")])));
    const after = frames.filter((f) => f.t >= 200);
    expect(after.every((f) => !f.ghost && f.live!.alpha === 1 && f.live!.presence === 1 && trackUnder(f.live!) === tOut)).toBe(true);
    expect(Math.max(...moves(after))).toBeLessThan(0.01);
  });

  it("goes back to the track the feed names if it then runs back along the other", () => {
    // South again: 600 m back along the outbound track it was moved to.
    const frames = play(fleet(), 260, (dt) => (dt < 210 ? feed(dt) : snap(T + dt, [train("T", "inbound", 1400, T + 200)])));
    expect(frames.filter((f) => f.live && f.live.alpha < 1).map((f) => f.t)).toEqual([]);
    expect(trackUnder(frames.at(-1)!.live!)).toBe(tIn);
    expect(yOf(frames.at(-1)!.live!)).toBeCloseTo(1400, 0);
  });

  it(`is left on its track by a fix less than ${TURNED_BACK_METRES} m back, and holds there`, () => {
    const frames = play(fleet(), 60, (dt) => snap(T + dt, [dt < 30 ? train("T", "inbound", 1700, T - 60) : train("T", "inbound", 1700 - (TURNED_BACK_METRES - 10), T + 20)]));
    expect(frames.every((f) => trackUnder(f.live!) === tIn && !f.ghost && f.live!.alpha === 1)).toBe(true);
    expect(yOf(frames.at(-1)!.live!)).toBeCloseTo(1700, 0);
  });

  it("is faded to its fix, as before, where the other direction's track runs the same way", () => {
    // Back along both tracks: the other one does not explain it.
    const frames = play(fleet(), 60, (dt) => snap(T + dt, [dt < 30 ? train("V", "inbound", 1400, T - 60) : train("V", "inbound", 1700, T + 20)]));
    expect(frames.every((f) => trackUnder(f.live!) === trackOf("V", "inbound") && !f.ghost)).toBe(true);
    expect(frames.some((f) => f.t >= 30 && f.live!.alpha < 1)).toBe(true);
    expect(yOf(frames.at(-1)!.live!)).toBeCloseTo(1700, 0);
  });

  it("is faded to its fix, as before, on a line with no track the other way", () => {
    const frames = play(fleet(), 60, (dt) => snap(T + dt, [dt < 30 ? train("U", "outbound", 1400, T - 60) : train("U", "outbound", 1700, T + 20)]));
    expect(frames.every((f) => trackUnder(f.live!) === uOut)).toBe(true);
    expect(frames.some((f) => f.t >= 30 && f.live!.alpha < 1)).toBe(true);
    expect(yOf(frames.at(-1)!.live!)).toBeCloseTo(1700, 0);
  });
});

describe("A train run on out of sight past the art's edge that a new fix puts back on the art", () => {
  // Outbound at y 300 with North, 500 m on and past the top edge, predicted in 10 s: the page runs
  // it up and off the art. The next fix has it at y 250, only 50 m on, and no prediction.
  const toNorth: TripPrediction = { tripId: "trip", agency: "muni", line: "T", headsign: "", direction: "outbound", vehicleId: "muni:1", vehicleOnTrip: true, stops: [{ stopId: north.id, placeId: "north", arrive: T + 10, depart: T + 300 }] };
  const feed = (dt: number) => (dt < 30 ? snap(T + dt, [train("T", "outbound", 300, T - 30)], [toNorth]) : snap(T + dt, [train("T", "outbound", 250, T + 20)]));

  it("was out of sight, well past where the new fix has it", () => {
    const frames = play(fleet(), 60, feed);
    expect(frames.filter((f) => f.t > 20 && f.t < 30).every((f) => !f.live && !f.ghost)).toBe(true);
  });

  it("comes into sight at its fix over APPEAR_SEC, as a new vehicle does, not in a fifth of a second", () => {
    const frames = play(fleet(), 60, feed);
    const back = frames.filter((f) => f.t >= 30 && f.live);
    expect(back[0]!.t).toBeLessThan(30.5);
    expect(yOf(back[0]!.live!)).toBeCloseTo(250, 0);
    expect(back.filter((f) => f.live!.alpha < 1).map((f) => f.t)).toEqual([]);
    expect(back[0]!.live!.presence).toBeLessThan(MAX_STEP);
    for (let k = 1; k < back.length; k++) expect(back[k]!.live!.presence - back[k - 1]!.live!.presence).toBeLessThanOrEqual(MAX_STEP);
    const whole = back.find((f) => f.live!.presence === 1)!;
    expect(whole.t - back[0]!.t).toBeGreaterThan(APPEAR_SEC * 0.9);
    expect(whole.t - back[0]!.t).toBeLessThan(APPEAR_SEC * 1.1);
  });

  it("still crossfades when both where it was shown and its fix are in sight", () => {
    // The same, with the stop 150 m short of the edge... there is none: hold it in sight instead by
    // a prediction that has it standing at y 300, then a fix 400 m back down the line.
    const frames = play(fleet(), 60, (dt) => snap(T + dt, [dt < 30 ? train("U", "outbound", 300, T - 30) : train("U", "outbound", 700, T + 20)]));
    const fading = frames.filter((f) => f.live && f.live.alpha < 1);
    expect(fading.length).toBeGreaterThan(10);
    expect(fading.every((f) => f.t >= 30 && f.t < 30.5)).toBe(true);
  });
});
