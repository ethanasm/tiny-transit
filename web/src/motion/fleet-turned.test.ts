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
//       │       │     W │  the W (Metro), at x 350: inbound from y 1600 south to y 1900; outbound comes in
//       │       │       │  from the east along y 1700 and turns north, so it is nowhere near y 1800.
//       │       ●       │  y 1800: the T's terminal
//  2000 └───────────────┘
//   y -200: North, a T stop past the art's top edge. South, a T stop at y 1750, is by the terminal.
import { describe, expect, it } from "vitest";
import type { LineInfo, MapManifest, Mode, Shape, Snapshot, StaticData, Stop, TripPrediction, Vehicle } from "@tms/shared";
import { fromMetres } from "@tms/shared";
import { snapshot } from "../test/fixtures";
import { pageTracks } from "../vehicles/page-tracks";
import type { LineTrack } from "../vehicles/place";
import { APPEAR_SEC, Fleet, type FleetItem, RUN_OUT_SHARE, TURNED_BACK_METRES } from "./fleet";
import { BRAKING, FADE_SEC, GLIDE_CATCH_UP, HOLD_AHEAD_SEC, SPEED_CAP_KMH } from "./vehicle-motion";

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
const south: Stop = { id: "muni:south", agency: "muni", name: "South", level: "metro", lines: ["T"], ...at(200, 1750) };
const line = (id: string): LineInfo => ({ agency: "muni", line: id, name: id, mode: "metro", color: "#000000", textColor: "#ffffff", cars: 2 });
const staticData: StaticData = {
  generatedFrom: { muni: "test", bart: "test" },
  bounds: { south: at(0, 2600).lat, north: at(0, -300).lat, west: at(-200, 0).lon, east: at(600, 0).lon },
  places: [
    { id: "north", name: "North", station: true, stops: [north], ...at(200, -200) },
    { id: "south", name: "South", station: true, stops: [south], ...at(200, 1750) },
  ],
  shapes: [
    shape("T", "outbound", [[200, 1800], [200, -300]]),
    shape("T", "inbound", [[200, -300], [200, 1800]]),
    shape("U", "outbound", [[300, 1800], [300, -300]]),
    shape("V", "outbound", [[100, 1800], [100, -300]]),
    shape("V", "inbound", [[100, 1800], [100, -300]]),
    shape("W", "inbound", [[350, 1600], [350, 1900]]),
    shape("W", "outbound", [[580, 1700], [350, 1700], [350, -300]]),
  ],
  lines: [line("T"), line("U"), line("V"), line("W")],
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
/** The most a vehicle may gain or lose of its showing in a frame: APPEAR_SEC's smoothstep at its steepest, and a little. */
const MAX_STEP = (1.5 / (APPEAR_SEC * FPS)) * 1.15;

/** A train the feed puts at height y on a line, saying it runs `direction`. */
function train(lineId: string, direction: Vehicle["direction"], y: number, fixTime: number, tripId: string | null = "trip"): Vehicle {
  const x = { T: 200, U: 300, V: 100, W: 350 }[lineId]!;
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
  // on at 1400, then at 800. Each fix is back along the inbound track. It has no stops ahead, so
  // from the turn on it glides on at its pace between fixes (Fleet glide()): 300 m in 80 s, 3.75 m/s,
  // from the fix at 1400; then 600 m in 90 s, 6.7 m/s, from the one at 800.
  const feed = (dt: number) => snap(T + dt, [dt < 30 ? train("T", "inbound", 1700, T - 60) : dt < 120 ? train("T", "inbound", 1400, T + 20) : train("T", "inbound", 800, T + 110)]);

  it("is put on the other direction's track at the first fix that goes back, and runs on from where it was", () => {
    const frames = play(fleet(), 200, feed);
    const yAt = (t: number) => yOf(frames.find((f) => f.t >= t)!.live!);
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
    // Moving on every frame from the turn, and never at its speed cap: from where it is drawn it
    // aims for where its glide ends, when it ends, as fast as that takes.
    expect(Math.min(...moves(frames.filter((f) => f.t > 30)))).toBeGreaterThan(0);
    expect(Math.max(...moves(frames.filter((f) => f.t > 31)))).toBeLessThan((CAP / FPS) * 0.8);
    expect(yAt(119)).toBeLessThan(1400 - 3.75 * (119 - 20) + 100);
    // With no fix after the one at 1400 it is at the end of that glide when that plan gets there:
    // 3.75 m/s for 80 + 50 s from that fix, 487.5 m on, at 150 s and the 3 s it takes to brake.
    const one = play(fleet(), 160, (dt) => (dt < 120 ? feed(dt) : feed(119)));
    expect(yOf(one.find((f) => f.t >= 150 + 3.75 / BRAKING)!.live!)).toBeCloseTo(1400 - 487.5, 0);
    expect(yOf(one.at(-1)!.live!)).toBeCloseTo(1400 - 487.5, 0);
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
      expect(Math.abs(shown(frames[k]!) - shown(frames[k - 1]!))).toBeLessThanOrEqual(MAX_STEP);
      expect(shown(frames[k]!)).toBeGreaterThan(0.95); // its old self goes as fast as it comes
    }
  });

  it("stays there when the feed catches up and gives the direction it is running in", () => {
    // Up to 220 s: by 230 s it has glided up to the art's top edge and is fading out there.
    const frames = play(fleet(), 220, (dt) => (dt < 200 ? feed(dt) : snap(T + dt, [train("T", "outbound", 800, T + 110, "next")])));
    const after = frames.filter((f) => f.t >= 200);
    expect(after.every((f) => !f.ghost && f.live!.alpha === 1 && f.live!.presence === 1 && trackUnder(f.live!) === tOut)).toBe(true);
    // The same fix: it carries on exactly as it would have without that snapshot, with no jump.
    const as = play(fleet(), 220, feed).filter((f) => f.t >= 200);
    for (const [k, f] of after.entries()) expect(yOf(f.live!)).toBeCloseTo(yOf(as[k]!.live!), 6);
  });

  it("stays there when the feed changes the direction alone, and goes back when it gives a new trip the old way", () => {
    // The same trip, now "outbound": it is on that track already.
    let frames = play(fleet(), 230, (dt) => (dt < 200 ? feed(dt) : snap(T + dt, [train("T", "outbound", 800, T + 110)])));
    expect(frames.filter((f) => f.t >= 200).every((f) => !f.ghost && trackUnder(f.live!) === tOut)).toBe(true);
    // A new trip, still "inbound": the feed has said so afresh, and is taken at its word.
    frames = play(fleet(), 230, (dt) => (dt < 200 ? feed(dt) : snap(T + dt, [train("T", "inbound", 800, T + 110, "next")])));
    expect(trackUnder(frames.at(-1)!.live!)).toBe(tIn);
    expect(frames.filter((f) => f.live && f.live.alpha < 1).map((f) => f.t)).toEqual([]);
  });

  it("stays there through a snapshot it is missing from, and through a fix off its line", () => {
    const missing = play(fleet(), 230, (dt) => (dt >= 150 && dt < 165 ? snap(T + dt, []) : feed(dt)));
    expect(missing.filter((f) => f.t >= 31).every((f) => f.live && trackUnder(f.live) === tOut)).toBe(true);
    expect(missing.filter((f) => f.t >= 31 + APPEAR_SEC).every((f) => !f.ghost)).toBe(true);
    // 60 m off the line for one snapshot (drawn where the feed puts it, on no track), then on up the line.
    const off: Vehicle = { ...train("T", "inbound", 800, T + 110), ...at(260, 800) };
    const frames = play(fleet(), 260, (dt) => (dt < 150 ? feed(dt) : dt < 165 ? snap(T + dt, [off]) : snap(T + dt, [train("T", "inbound", 600, T + 160)])));
    expect(frames.find((f) => f.t >= 151)!.live!.track).toBeUndefined();
    expect(trackUnder(frames.at(-1)!.live!)).toBe(tOut);
    expect(yOf(frames.at(-1)!.live!)).toBeCloseTo(600, 0);
  });

  it("sets off from where it is shown, which is not always its last fix", () => {
    // Inbound at y 1500 with South, 250 m on, predicted in 20 s: the page has run it down to y 1750
    // by the time a fix has it at y 1300, 200 m back. With no stops ahead it then glides on north at
    // its pace from the two fixes, 200 m in 35 s, for 35 + 50 s from that fix: to 486 m on, at 110 s.
    // It sets off for there from where it is drawn, as fast as getting there then takes, up to
    // twice that pace: 936 m in 80 s at no more than 11.4 m/s, about 12 s late.
    const toSouth: TripPrediction = { tripId: "trip", agency: "muni", line: "T", headsign: "", direction: "inbound", vehicleId: "muni:1", vehicleOnTrip: true, stops: [{ stopId: south.id, placeId: "south", arrive: T + 20, depart: T + 300 }] };
    const frames = play(fleet(), 140, (dt) => (dt < 30 ? snap(T + dt, [train("T", "inbound", 1500, T - 10)], [toSouth]) : snap(T + dt, [train("T", "inbound", 1300, T + 25)])));
    expect(yOf(frames.find((f) => f.t >= 29.9)!.live!)).toBeCloseTo(1750, 0);
    const turned = frames.find((f) => f.t >= 30)!;
    expect(trackUnder(turned.live!)).toBe(tOut);
    expect(yOf(turned.live!)).toBeCloseTo(1750, 0);
    expect(Math.max(...moves(frames))).toBeLessThan(10);
    expect(Math.max(...moves(frames.filter((f) => f.t > 30)))).toBeLessThan((GLIDE_CATCH_UP * (200 / 35)) / FPS + 1e-4);
    const end = 1300 - (200 / 35) * 85;
    const there = frames.find((f) => yOf(f.live!) < end + 0.01)!;
    expect(there.t).toBeGreaterThan(110);
    expect(there.t).toBeLessThan(110 + 15);
    expect(Math.min(...moves(frames.filter((f) => f.t > 30 && f.t < there.t - 0.5)))).toBeGreaterThan(0);
    expect(yOf(frames.at(-1)!.live!)).toBeCloseTo(end, 0);
  });

  it("goes by the bearing where the feed gives one: not turned while it still heads the old way", () => {
    // 300 m back along the inbound track, and heading south along it (180): a stray fix, not a turn.
    const heading = (bearing: number | null, until = 60) =>
      play(fleet(), until, (dt) => snap(T + dt, [{ ...(dt < 30 ? train("T", "inbound", 1700, T - 60) : train("T", "inbound", 1400, T + 20)), bearing }]));
    const south = heading(180, 30 + HOLD_AHEAD_SEC + 10);
    expect(south.every((f) => trackUnder(f.live!) === tIn && !f.ghost)).toBe(true);
    // Held where it is for HOLD_AHEAD_SEC, then faded to its fix.
    expect(south.some((f) => f.live!.alpha < 1)).toBe(true);
    expect(south.filter((f) => f.live!.alpha < 1).every((f) => f.t >= 30 + HOLD_AHEAD_SEC)).toBe(true);
    // Heading north, within a quarter turn of the other track: turned.
    for (const bearing of [340, 80, 275]) expect(trackUnder(heading(bearing).at(-1)!.live!), `${bearing}`).toBe(tOut);
    for (const bearing of [100, 260]) expect(trackUnder(heading(bearing).at(-1)!.live!), `${bearing}`).toBe(tIn);
    // None given: the fixes decide.
    expect(trackUnder(heading(null).at(-1)!.live!)).toBe(tOut);
    // So they do with the 0 the feed also sends for "none", here on a train that has turned south.
    const zero = play(fleet(), 60, (dt) => snap(T + dt, [{ ...(dt < 30 ? train("T", "outbound", 1000, T - 60) : train("T", "outbound", 1300, T + 20)), bearing: 0 }]));
    expect(trackUnder(zero.at(-1)!.live!)).toBe(tIn);
    const north = play(fleet(), 60, (dt) => snap(T + dt, [{ ...(dt < 30 ? train("T", "outbound", 1000, T - 60) : train("T", "outbound", 1300, T + 20)), bearing: 15 }]));
    expect(trackUnder(north.at(-1)!.live!)).toBe(tOut);
  });

  it("sets off from its fix where it was shown short of its last one, still catching that up", () => {
    // Inbound from y 1000, a fix 700 m on at y 1700 that it is run towards, then one 150 m back at
    // y 1550: on the other track that is behind where it is shown, and it does not run backwards.
    const fixes = (dt: number) => (dt < 15 ? train("T", "inbound", 1000, T - 10) : dt < 30 ? train("T", "inbound", 1700, T + 10) : train("T", "inbound", 1550, T + 25));
    const frames = play(fleet(), 60, (dt) => snap(T + dt, [fixes(dt)]));
    const before = yOf(frames.find((f) => f.t >= 29.9)!.live!);
    expect(before).toBeLessThan(1450);
    const turned = frames.find((f) => f.t >= 30)!;
    expect(trackUnder(turned.live!)).toBe(tOut);
    expect(yOf(turned.live!)).toBeCloseTo(1550, 0);
    expect(Math.abs(yOf(turned.ghost!) - before)).toBeLessThan(5); // its old self fades out where it had got to
    expect(frames.filter((f) => f.t >= 30 && f.live!.alpha < 1).map((f) => f.t)).toEqual([]);
  });

  it("is not turned on a position the worker estimated: a later arrival puts a BART train back, not round", () => {
    // 140 m back: the prediction it is worked out from slipped 8 s. Held where it is, as before.
    const est = (y: number, fixTime: number): Vehicle => ({ ...train("T", "inbound", y, fixTime), source: "estimated" });
    const frames = play(fleet(), 60, (dt) => snap(T + dt, [dt < 30 ? est(1700, T) : est(1700 - 140, T + 30)]));
    expect(frames.every((f) => trackUnder(f.live!) === tIn && !f.ghost && f.live!.alpha === 1)).toBe(true);
    expect(yOf(frames.at(-1)!.live!)).toBeCloseTo(1700, 0);
    // The same from GPS is a turn.
    const gps = play(fleet(), 60, (dt) => snap(T + dt, [dt < 30 ? train("T", "inbound", 1700, T) : train("T", "inbound", 1700 - 140, T + 30)]));
    expect(trackUnder(gps.at(-1)!.live!)).toBe(tOut);
  });

  it("is left where its last fix was on no track the other way: nothing says it ran on along one", () => {
    // The W inbound at y 1800, then 110 m back at y 1690, where the outbound track has come in.
    const frames = play(fleet(), 60, (dt) => snap(T + dt, [dt < 30 ? train("W", "inbound", 1800, T - 60) : train("W", "inbound", 1690, T + 20)]));
    expect(frames.every((f) => trackUnder(f.live!) === trackOf("W", "inbound") && !f.ghost && f.live!.alpha === 1)).toBe(true);
  });

  it("goes back to the track the feed names if it then runs back along the other", () => {
    // South again: 600 m back along the outbound track it was moved to, 15 s after the fix at 800.
    // (Its pace from those two, 40 m/s, is over its cap: none, so it stands at that fix.)
    const frames = play(fleet(), 200, (dt) => (dt < 135 ? feed(dt) : snap(T + dt, [train("T", "inbound", 1400, T + 125)])));
    expect(frames.filter((f) => f.live && f.live.alpha < 1).map((f) => f.t)).toEqual([]);
    expect(trackUnder(frames.at(-1)!.live!)).toBe(tIn);
    expect(yOf(frames.at(-1)!.live!)).toBeCloseTo(1400, 0);
  });

  it(`is left on its track by a fix less than ${TURNED_BACK_METRES} m back, and holds there`, () => {
    const frames = play(fleet(), 60, (dt) => snap(T + dt, [dt < 30 ? train("T", "inbound", 1700, T - 60) : train("T", "inbound", 1700 - (TURNED_BACK_METRES - 10), T + 20)]));
    expect(frames.every((f) => trackUnder(f.live!) === tIn && !f.ghost && f.live!.alpha === 1)).toBe(true);
    expect(yOf(frames.at(-1)!.live!)).toBeCloseTo(1700, 0);
  });

  it("is held for HOLD_AHEAD_SEC and then faded to its fix where the other direction's track runs the same way", () => {
    // Back along both tracks: the other one does not explain it.
    const frames = play(fleet(), 30 + HOLD_AHEAD_SEC + 10, (dt) => snap(T + dt, [dt < 30 ? train("V", "inbound", 1400, T - 60) : train("V", "inbound", 1700, T + 20)]));
    expect(frames.every((f) => trackUnder(f.live!) === trackOf("V", "inbound") && !f.ghost)).toBe(true);
    expect(frames.some((f) => f.live!.alpha < 1)).toBe(true);
    expect(frames.filter((f) => f.live!.alpha < 1).every((f) => f.t >= 30 + HOLD_AHEAD_SEC)).toBe(true);
    expect(yOf(frames.at(-1)!.live!)).toBeCloseTo(1700, 0);
  });

  it("is held for HOLD_AHEAD_SEC and then faded to its fix on a line with no track the other way", () => {
    const frames = play(fleet(), 30 + HOLD_AHEAD_SEC + 10, (dt) => snap(T + dt, [dt < 30 ? train("U", "outbound", 1400, T - 60) : train("U", "outbound", 1700, T + 20)]));
    expect(frames.every((f) => trackUnder(f.live!) === uOut)).toBe(true);
    expect(frames.some((f) => f.live!.alpha < 1)).toBe(true);
    expect(frames.filter((f) => f.live!.alpha < 1).every((f) => f.t >= 30 + HOLD_AHEAD_SEC)).toBe(true);
    expect(yOf(frames.at(-1)!.live!)).toBeCloseTo(1700, 0);
  });
});

describe("A train whose trip's only stop on its track is behind it", () => {
  it("glides on at its pace, as one with no trip does, instead of standing at each fix", () => {
    // Outbound (north) at y 1500, then 500 m on at y 1000 90 s later, its trip still predicting
    // South, at y 1750: behind it. Gliding, it is drawn well on from y 1000 by 160 s.
    const behind: TripPrediction = { tripId: "trip", agency: "muni", line: "T", headsign: "", direction: "outbound", vehicleId: "muni:1", vehicleOnTrip: true, stops: [{ stopId: south.id, placeId: "south", arrive: T - 60, depart: T - 50 }] };
    const frames = play(fleet(), 200, (dt) => snap(T + dt, [dt < 90 ? train("T", "outbound", 1500, T - 20) : train("T", "outbound", 1000, T + 70)], [behind]));
    expect(yOf(frames.find((f) => f.t >= 160)!.live!)).toBeLessThan(1000 - 100);
    const still = moves(frames.filter((f) => f.t >= 100 && f.t < 190)).filter((d) => d < 1e-6).length / FPS;
    expect(still).toBeLessThan(3);
  });
});

describe("A train with no trip gliding near the cut its track goes out at, missing from one snapshot", () => {
  // The U, outbound (north) with no trip: at y 1700, then 600 m on at y 1100 90 s later, so it
  // glides on north GLIDE_MAX_METRES, to y 500, and stands there from about 177 s. At 195 s, within
  // EDGE_REACH_METRES of the cut at y -300, it is missing from a snapshot and runs on out. From
  // 210 s the feed has it again, with the fix it had before it went: that says nothing new about
  // where it is.
  const feed = (dt: number) =>
    snap(T + dt, dt >= 195 && dt < 210 ? [] : [dt < 70 ? train("U", "outbound", 1700, T - 20, null) : train("U", "outbound", 1100, T + 70, null)]);
  /** Metres along the U to where the live vehicle is drawn: up from y 1800. */
  const along = (i: FleetItem) => 1800 - yOf(i);

  it("is never drawn going back, and is not started afresh behind where it ran to", () => {
    const frames = play(fleet(), 270, feed);
    const drawn = frames.filter((f) => f.live);
    expect(drawn.filter((f, k) => k > 0 && along(f.live!) < along(drawn[k - 1]!.live!) - 1e-6).map((f) => f.t)).toEqual([]);
    expect(frames.filter((f) => f.ghost).map((f) => f.t)).toEqual([]);
    // It carries on running out as it was, rather than standing where it got to.
    expect(frames.filter((f) => f.t >= 210 && f.live).every((f, k, all) => k === 0 || along(f.live!) > along(all[k - 1]!.live!))).toBe(true);
    expect(frames.at(-1)!.live).toBeUndefined();
  });

  it("runs on out from where it is drawn at the speed it is going, when it goes while still gliding: it never brakes to a stop on the way", () => {
    // Fixes at y 1700, 1100 and 500, 90 s apart: from the last, at 160 s, it glides on at 6.7 m/s and
    // is still on its way (catching up with that glide), within EDGE_REACH_METRES of the cut, when it
    // is missing at 195 s. Back at 210 s with the fix it had, it carries on out as it was.
    const gliding = (dt: number) => {
      const k = Math.min(2, Math.floor(dt / 90));
      return snap(T + dt, dt >= 195 && dt < 210 ? [] : [train("U", "outbound", [1700, 1100, 500][k]!, T - 20 + 90 * k, null)]);
    };
    const frames = play(fleet(), 270, gliding);
    const out = frames.filter((f) => f.t >= 190 && f.live);
    expect(out.length).toBeGreaterThan(5 * FPS);
    expect(frames.at(-1)!.live).toBeUndefined();
    const v = out.slice(1).map((f, k) => (along(f.live!) - along(out[k]!.live!)) * FPS);
    expect(Math.min(...v)).toBeGreaterThan(5);
    // Nor speeds up past its run-out speed in a burst to catch up with a plan.
    expect(Math.max(...v)).toBeLessThan(RUN_OUT_SHARE * CAP + 0.1);
  });
});

describe("A train run on out of sight past the art's edge that a new fix puts back on the art", () => {
  // Outbound at y 300 with North, 500 m on and past the top edge, predicted in 10 s: the page runs
  // it up and off the art. The next fix has it at y 250, only 50 m on, and no prediction: it glides
  // on from there at its pace from the two fixes, 50 m in 50 s. Drawn out of sight, it is not held
  // there (HOLD_AHEAD_SEC) though its fix is behind it: it comes back into sight at its fix at once.
  const toNorth: TripPrediction = { tripId: "trip", agency: "muni", line: "T", headsign: "", direction: "outbound", vehicleId: "muni:1", vehicleOnTrip: true, stops: [{ stopId: north.id, placeId: "north", arrive: T + 10, depart: T + 300 }] };
  const feed = (dt: number) => (dt < 30 ? snap(T + dt, [train("T", "outbound", 300, T - 30)], [toNorth]) : snap(T + dt, [train("T", "outbound", 250, T + 20)]));

  it("was out of sight when the fix came", () => {
    const frames = play(fleet(), 60, feed);
    expect(frames.filter((f) => f.t > 20 && f.t < 30).every((f) => !f.live && !f.ghost)).toBe(true);
  });

  it("comes into sight at its fix over APPEAR_SEC, as a new vehicle does, not in a fifth of a second", () => {
    const frames = play(fleet(), 60, feed);
    const back = frames.filter((f) => f.t >= 30 && f.live);
    expect(back[0]!.t).toBeLessThan(30 + FADE_SEC);
    expect(yOf(back[0]!.live!)).toBeCloseTo(250 - 10, 0); // its fix and 10 s at 1 m/s
    // Never drawn going back once in sight (a smaller y is further on).
    for (let k = 1; k < back.length; k++) expect(yOf(back[k]!.live!)).toBeLessThanOrEqual(yOf(back[k - 1]!.live!) + 1e-6);
    expect(back.filter((f) => f.live!.alpha < 1).map((f) => f.t)).toEqual([]);
    expect(back[0]!.live!.presence).toBeLessThan(MAX_STEP);
    for (let k = 1; k < back.length; k++) expect(back[k]!.live!.presence - back[k - 1]!.live!.presence).toBeLessThanOrEqual(MAX_STEP);
    const whole = back.find((f) => f.live!.presence === 1)!;
    expect(whole.t - back[0]!.t).toBeGreaterThan(APPEAR_SEC * 0.9);
    expect(whole.t - back[0]!.t).toBeLessThan(APPEAR_SEC * 1.1);
  });

  it("with reduced motion, is in sight at its fix at once, and never drawn going back", () => {
    const frames = play(new Fleet(tracks, m, { modeOf: (): Mode => "metro", reducedMotion: true }), 60, feed);
    expect(frames.filter((f) => f.t > 20 && f.t < 30).every((f) => !f.live)).toBe(true);
    const back = frames.filter((f) => f.t >= 30 && f.live);
    expect(back[0]!.t).toBeLessThan(30 + FADE_SEC);
    expect(yOf(back[0]!.live!)).toBeCloseTo(250 - 10, 0);
    for (let k = 1; k < back.length; k++) expect(yOf(back[k]!.live!)).toBeLessThanOrEqual(yOf(back[k - 1]!.live!) + 1e-6);
  });

  it("comes in from nothing though it was hidden for a stale fix a moment before, not from what was left of it", () => {
    // Its first fix is repeated until it is HIDE_AFTER_SEC old, at 599.9 s, the train long out of
    // sight at North. The fix that puts it back on the art comes at 600 s.
    const stale = (dt: number) => (dt < 600 ? snap(T + dt, [train("T", "outbound", 300, T - 0.1)], [toNorth]) : snap(T + dt, [train("T", "outbound", 250, T + 590)]));
    const frames = play(fleet(), 610, stale);
    expect(frames[0]!.live).toBeDefined();
    expect(frames.filter((f) => f.t > 40 && f.t < 600).every((f) => !f.live && !f.ghost)).toBe(true);
    const back = frames.filter((f) => f.t >= 600 && f.live);
    expect(back[0]!.t).toBeLessThan(600.5);
    expect(back[0]!.live!.presence).toBeLessThan(MAX_STEP);
    for (let k = 1; k < back.length; k++) expect(back[k]!.live!.presence - back[k - 1]!.live!.presence).toBeLessThanOrEqual(MAX_STEP);
  });

  it("still crossfades when both where it was shown and its fix are in sight", () => {
    // The U, standing in sight at y 300, then a fix 400 m back down the line: held HOLD_AHEAD_SEC first.
    const at = 30 + HOLD_AHEAD_SEC;
    const frames = play(fleet(), at + 30, (dt) => snap(T + dt, [dt < 30 ? train("U", "outbound", 300, T - 30) : train("U", "outbound", 700, T + 20)]));
    const fading = frames.filter((f) => f.live && f.live.alpha < 1);
    expect(fading.length).toBeGreaterThan(10);
    expect(fading.every((f) => f.t >= at && f.t < at + 0.5)).toBe(true);
  });

  it("goes on fading in when the same snapshot comes again part of the way through", () => {
    const f = fleet();
    const frames: Frame[] = [];
    for (let n = 0; n / FPS < 60; n++) {
      const dt = n / FPS;
      if (n % (15 * FPS) === 0) f.update(feed(dt));
      if (n === Math.round(30.3 * FPS)) f.update(feed(30)); // 0.1 s into fading in, inside the crossfade
      const items = f.frame(T + dt);
      frames.push({ t: dt, live: items.find((i) => !i.ghost), ghost: items.find((i) => i.ghost) });
    }
    expect(frames.filter((x) => x.live && x.live.alpha < 1).map((x) => x.t)).toEqual([]);
  });
});
