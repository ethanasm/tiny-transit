// What a vehicle does where its track is cut at the corridor's edge: the feed has nothing past it.
//
// A made-up map, so the numbers read straight off it. Places are in metres, x east and y down from
// the art's top left corner; the art is 400 m wide and 2000 m tall, at 2 px to the metre:
//
//           ┌───────────────┐ y 0
//           │            ╱ ─│─ x 390: the data's east edge, 10 m inside the art. The K (Metro, two
//           │          ╱    │         cars) is cut here, at y 110, heading up and right at 45°.
//           │ K ─ ─ ╱  y 400: the K turns
//           │ ●  Castro, y 600
//  x -200 ├─│─ ─ 5 ─ ─ ─ ┤  │  y 1000: the 5 bus, cut at the data's west edge, 200 m off the art
//           │       9       │  y 1500 to 1900, at x 200: the 9 bus, a terminal at each end
// Also: the X (Metro) straight up x 250 and out over the top of the art to the data's north edge,
// 300 m off it; the Y (Metro), cut at the data's east edge at y 1200 while running nearly
// alongside it; the 7 bus, in from a terminal 60 m off the art's west side at y 1300.
//           └───────────────┘ y 2000
//             y 2600: the data's south edge
import { describe, expect, it } from "vitest";
import type { LineInfo, MapManifest, Mode, Shape, Snapshot, StaticData, Stop, TripPrediction, Vehicle } from "@tms/shared";
import { fromMetres } from "@tms/shared";
import realStaticJson from "@tms/shared/data/static.json";
import realExtentJson from "../../public/lidar/extent.json";
import realManifestJson from "../../public/lidar/manifest.json";
import { drawnArea, drawnDepth, parseExtent } from "../map/extent";
import { snapshot } from "../test/fixtures";
import { pageTracks } from "../vehicles/page-tracks";
import type { LineTrack } from "../vehicles/place";
import { APPEAR_SEC, EDGE_REACH_METRES, FEED_GAP_SEC, Fleet, type FleetItem, GAP_SEC, MAP_EDGE_FADE_METRES, RUN_OUT_SHARE, tailMetres } from "./fleet";
import { HIDE_AFTER_SEC, SPEED_CAP_KMH } from "./vehicle-motion";

const origin = { lat: 37.79, lon: -122.4 };
const PX = 2;
const W = 400;
const H = 2000;
const m: MapManifest = { width: W * PX, height: H * PX, tileSize: 512, levels: [{ scale: 1, cols: 2, rows: 8, path: "lidar/z0/{col}_{row}.jpg" }], origin, georef: [PX, 0, 0, 0, -PX, H * PX], pxPerMetre: PX };
const at = (x: number, y: number) => fromMetres(origin, x, H - y);
const shape = (line: string, direction: Shape["direction"], level: Shape["level"], ends: [number, number][]): Shape => ({
  id: `muni:${line}:${direction}`,
  agency: "muni",
  line,
  direction,
  level,
  seq: 0,
  points: ends.map(([x, y]) => [at(x, y).lat, at(x, y).lon]),
});
const castro: Stop = { id: "muni:castro", agency: "muni", name: "Castro", level: "metro", lines: ["K"], ...at(100, 600) };
const line = (id: string, mode: Mode, cars: number): LineInfo => ({ agency: "muni", line: id, name: id, mode, color: "#000000", textColor: "#ffffff", cars });
const staticData: StaticData = {
  generatedFrom: { muni: "test", bart: "test" },
  bounds: { south: at(0, 2600).lat, north: at(0, -300).lat, west: at(-200, 0).lon, east: at(390, 0).lon },
  places: [{ id: "castro", name: "Castro", station: true, stops: [castro], ...at(100, 600) }],
  shapes: [
    shape("K", "outbound", "metro", [[100, 2600], [100, 400], [390, 110]]),
    shape("K", "inbound", "metro", [[390, 110], [100, 400], [100, 2600]]),
    shape("5", "outbound", "street", [[380, 1000], [-200, 1000]]),
    shape("5", "inbound", "street", [[-200, 1000], [380, 1000]]),
    shape("9", "outbound", "street", [[200, 1500], [200, 1900]]),
    shape("9", "inbound", "street", [[200, 1900], [200, 1500]]),
    shape("X", "outbound", "metro", [[250, 600], [250, -300]]),
    shape("Y", "outbound", "metro", [[300, 1700], [380, 1400], [390, 1200]]),
    shape("7", "inbound", "street", [[-60, 1300], [300, 1300]]),
  ],
  lines: [line("K", "metro", 2), line("5", "bus", 1), line("9", "bus", 1), line("X", "metro", 1), line("Y", "metro", 1), line("7", "bus", 1)],
};
const modes: Record<string, Mode> = { K: "metro", "5": "bus", "9": "bus", X: "metro", Y: "metro", "7": "bus" };
const tracks = pageTracks(staticData, m).tracks;
const fleet = (reducedMotion = false) => new Fleet(tracks, m, { modeOf: (v) => modes[v.line]!, reducedMotion });
const trackOf = (lineId: string, direction: string): LineTrack => tracks.all.find((l) => l.line === lineId && l.direction === direction)!;
const kOut = trackOf("K", "outbound");
const kIn = trackOf("K", "inbound");
/** Metres of track from the K's cut to Castro. */
const CASTRO = kOut.track.metres - kOut.track.metresAt(kOut.track.locate({ x: 100 * PX, y: 600 * PX }).s);

const T = 1_797_128_400;
const FPS = 60;
const cap = (mode: Mode) => SPEED_CAP_KMH[mode] / 3.6;
const runOutMps = RUN_OUT_SHARE * cap("metro");
const K_TAIL = tailMetres("metro", 2);

/** A vehicle the feed reports at `metres` along its track (for the K outbound, counted back from the cut). */
function vehicle(lt: LineTrack, metres: number, fixTime: number): Vehicle {
  const along = lt === kOut ? lt.track.metres - metres : metres;
  return {
    id: `muni:${lt.line}1`,
    agency: "muni",
    line: lt.line,
    headsign: "",
    label: "",
    direction: lt.direction,
    bearing: null,
    cars: lt.line === "K" ? 2 : 1,
    source: "gps",
    fixTime,
    tripId: "trip",
    ...tracks.groundAt(lt, lt.track.sAt(along)),
  };
}
/** A snapshot generated at t. `fetched` is when its Muni positions were fetched, where that matters. */
/** `fetched`: when Muni's positions were fetched (null: never yet); `bart`: when BART's were. Default: the recording's. */
const snap = (t: number, vehicles: Vehicle[], trips: TripPrediction[] = [], fetched?: number | null, bart?: number): Snapshot => ({
  ...snapshot,
  generatedAt: t,
  vehicles,
  trips,
  fetchedAt: {
    ...snapshot.fetchedAt,
    muniPositions: fetched === undefined ? snapshot.fetchedAt.muniPositions : fetched,
    bart: bart ?? snapshot.fetchedAt.bart,
  },
});
const toCastro = (arrive: number, depart: number): TripPrediction => ({
  tripId: "trip",
  agency: "muni",
  line: "K",
  headsign: "",
  direction: "outbound",
  vehicleId: "muni:K1",
  vehicleOnTrip: true,
  stops: [{ stopId: castro.id, placeId: "castro", arrive: T + arrive, depart: T + depart }],
});

/** Metres inside the art (negative: off it). */
const inside = (p: { x: number; y: number }) => Math.min(p.x, p.y, W * PX - p.x, H * PX - p.y) / PX;
/** Metres of track from where an item is drawn to its track's end (negative: past it). */
const toCut = (i: FleetItem) => i.track!.metres - i.track!.metresAt(i.s!);
/** Metres of track from its track's start. */
const fromCut = (i: FleetItem) => i.track!.metresAt(i.s!);
/** Metres inside the art of the rear of a K train's last car. */
const tailInside = (i: FleetItem) => inside(i.track!.pointAt(i.s! - K_TAIL * PX));

interface Frame {
  t: number;
  /** The live vehicle, if drawn, and its old self fading out, if any. */
  live: FleetItem | undefined;
  ghost: FleetItem | undefined;
}

/**
 * Plays the fleet as the page does: a snapshot from `feed` every 15 s from T, a frame 60 times a
 * second. Between `pause.from` and `pause.to` seconds nothing happens, as while the page is hidden.
 */
function play(f: Fleet, until: number, feed: (dt: number) => Snapshot, pause?: { from: number; to: number }): Frame[] {
  const frames: Frame[] = [];
  for (let n = 0; n / FPS < until; n++) {
    const dt = n / FPS;
    if (pause && dt > pause.from && dt < pause.to) continue;
    if (n % (15 * FPS) === 0) f.update(feed(dt));
    const items = f.frame(T + dt);
    frames.push({ t: dt, live: items.find((i) => !i.ghost), ghost: items.find((i) => i.ghost) });
  }
  return frames;
}

/** Metres along its track a drawn vehicle moved from each frame to the next. */
const steps = (frames: Frame[]) => frames.flatMap((f, k) => (f.live && frames[k - 1]?.live && f.t - frames[k - 1]!.t < 2 / FPS ? [fromCut(f.live) - fromCut(frames[k - 1]!.live!)] : []));
const drawnAt = (frames: Frame[], t: number) => frames.find((f) => f.t >= t)!.live;

describe("A train going out where its track is cut on the map art", () => {
  // The K outbound: one fix, repeated until the feed drops the train, as the service does once it
  // is past the corridor's edge.
  const out = (dropAt: number, before = 236, until = 200) => play(fleet(), until, (dt) => snap(T + dt, dt < dropAt ? [vehicle(kOut, before, T)] : []));

  it("runs on out past the cut and over the art's edge, whole until its last car is under the fog", () => {
    const frames = out(90);
    const drawn = frames.filter((f) => f.live);
    // Standing at its fix until the feed drops it.
    for (const f of drawn.filter((f) => f.t < 90)) expect(toCut(f.live!)).toBeCloseTo(236, 2);
    // Then it goes, never backwards and never faster than it runs out.
    const moved = steps(frames);
    expect(Math.min(...moved)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...moved)).toBeLessThanOrEqual((runOutMps / FPS) * 1.01);
    // Whole while any of it is clear of the edge: past the cut, and with its lead car off the art.
    const dimmed = drawn.filter((f) => f.t > APPEAR_SEC + 0.1 && tailInside(f.live!) > MAP_EDGE_FADE_METRES && f.live!.presence < 1);
    expect(dimmed).toEqual([]);
    expect(drawn.some((f) => toCut(f.live!) < -5 && f.live!.presence === 1)).toBe(true);
    expect(drawn.some((f) => inside(f.live!.placement) < 0 && f.live!.presence > 0.9)).toBe(true);
    // It fades as its last car goes under the fog, and is not drawn once all of it is off the art.
    const last = drawn.at(-1)!;
    expect(last.live!.presence).toBeLessThan(0.03);
    expect(tailInside(last.live!)).toBeGreaterThan(0);
    // 236 m to the cut and 14 m on to the art's edge along the slant, then its own length.
    expect(last.t).toBeGreaterThan(90 + (236 + 14 + K_TAIL) / runOutMps);
    expect(last.t).toBeLessThan(90 + (236 + 14 + K_TAIL) / runOutMps + 8);
    expect(frames.at(-1)!.live).toBeUndefined();
  });

  it("is still at its running speed as its last car leaves the art", () => {
    const drawn = out(90).filter((f) => f.live);
    const a = drawn.at(-2)!;
    const b = drawn.at(-1)!;
    const mps = (fromCut(b.live!) - fromCut(a.live!)) / (b.t - a.t);
    expect(mps).toBeGreaterThan(0.98 * runOutMps);
    expect(mps).toBeLessThan(1.02 * runOutMps);
  });

  it("leaves its last stop when it is due to, then runs out", () => {
    // Reported 100 m short of Castro, due there at 20 s and out of it at 40 s; dropped at 15 s.
    const frames = play(fleet(), 150, (dt) => (dt < 15 ? snap(T + dt, [vehicle(kOut, CASTRO + 100, T)], [toCastro(20, 40)]) : snap(T + dt, [])));
    expect(toCut(drawnAt(frames, 30)!)).toBeCloseTo(CASTRO, 0);
    expect(toCut(drawnAt(frames, 39.9)!)).toBeCloseTo(CASTRO, 0);
    expect(toCut(drawnAt(frames, 50)!)).toBeLessThan(CASTRO - 10);
    expect(frames.at(-1)!.live).toBeUndefined();
  });

  it("runs out no faster when it got to its last stop late", () => {
    // 350 m short of Castro with 10 s to get there: it cannot, and arrives well after it was due out.
    const frames = play(fleet(), 200, (dt) => (dt < 15 ? snap(T + dt, [vehicle(kOut, CASTRO + 350, T)], [toCastro(10, 12)]) : snap(T + dt, [])));
    const past = frames.filter((f) => f.live && toCut(f.live) < CASTRO - 1);
    expect(past.length).toBeGreaterThan(100);
    expect(Math.max(...steps(past))).toBeLessThanOrEqual((runOutMps / FPS) * 1.01);
    expect(frames.at(-1)!.live).toBeUndefined();
  });

  it("stands where it was when it drops out further from the cut than a train gets between two fixes", () => {
    const before = EDGE_REACH_METRES.metro! + 100;
    const end = out(90, before).at(-1)!;
    expect(toCut(end.live!)).toBeCloseTo(before, 2);
    expect(end.live!.presence).toBe(1);
  });

  it("stands where it was when its last fix is too old for it to get out before it is hidden", () => {
    // The feed repeats one fix for 585 s, then drops it: 15 s of a 20 s run would be all it got.
    const frames = out(585, 236, HIDE_AFTER_SEC - 0.5);
    for (const f of frames.filter((f) => f.t > 586)) expect(toCut(f.live!)).toBeCloseTo(236, 2);
    // Dropped at 555 s it has time: 236 m, the 14 m on to the art's edge, its length and room to stop take under 40 s.
    expect(drawnAt(out(555, 236, HIDE_AFTER_SEC - 0.5), 590)).toBeUndefined();
  });

  it("stands where it was when it went while the page was hidden", () => {
    // In the feed at 0 s; no snapshots or frames from 1 to 300 s; gone from the feed at 300 s.
    const frames = play(fleet(), 330, (dt) => snap(T + dt, dt < 15 ? [vehicle(kOut, 236, T)] : []), { from: 1, to: 300 });
    expect(300 - 1).toBeGreaterThan(GAP_SEC);
    for (const f of frames.filter((f) => f.t >= 300)) expect(toCut(f.live!)).toBeCloseTo(236, 2);
  });

  it("shows whole while it stands at the cut, in the feed", () => {
    // 5 m before the cut, 14 m inside the art. It used to fade by how near its lead car was to the cut.
    const frames = play(fleet(), 20, (dt) => snap(T + dt, [vehicle(kOut, 5, T)]));
    expect(frames.at(-1)!.live!.presence).toBeGreaterThan(0.75);
    // Further back, clear of the art's edge, it is whole.
    expect(play(fleet(), 20, (dt) => snap(T + dt, [vehicle(kOut, 20, T)])).at(-1)!.live!.presence).toBe(1);
  });

  it("fades in where it is reported if the feed has it again after it ran on, while its old self fades out", () => {
    // Dropped at 90 s and running out; back at 105 s, still where it was.
    const frames = play(fleet(), 130, (dt) => snap(T + dt, dt < 90 || dt >= 105 ? [vehicle(kOut, 236, T + (dt >= 105 ? 105 : 0))] : []));
    const before = drawnAt(frames, 104.9)!;
    expect(toCut(before)).toBeLessThan(200); // on its way out
    const back = frames.filter((f) => f.t >= 105);
    expect(toCut(back[0]!.live!)).toBeCloseTo(236, 2);
    expect(back[0]!.live!.presence).toBeLessThan(0.03);
    expect(Math.abs(toCut(back[0]!.ghost!) - toCut(before))).toBeLessThan(3); // carrying on from where it was
    const shown = back.map((f) => f.ghost?.presence ?? 0);
    expect(shown.every((p, k) => k === 0 || p <= shown[k - 1]!)).toBe(true);
    expect(back.find((f) => f.t >= 105 + APPEAR_SEC + 0.1)!.ghost).toBeUndefined();
    expect(frames.at(-1)!.live!.presence).toBe(1);
    expect(toCut(frames.at(-1)!.live!)).toBeCloseTo(236, 2);
  });

  it("carries on as it was if the feed has it again before it got far", () => {
    // Standing at Castro, due out at 42 s; missing from the snapshot at 30 s only. It sets off at
    // 42 s and is a few metres on when the feed has it again at 45 s, still at Castro.
    const frames = play(fleet(), 100, (dt) => snap(T + dt, dt >= 30 && dt < 45 ? [] : [vehicle(kOut, CASTRO, T)], [toCastro(0, 42)]));
    const after = frames.filter((f) => f.t > APPEAR_SEC + 0.1);
    expect(after.every((f) => f.live!.presence === 1 && !f.ghost)).toBe(true);
    const gone = CASTRO - toCut(drawnAt(frames, 44.9)!);
    expect(gone).toBeGreaterThan(1);
    expect(gone).toBeLessThan(15);
    expect(Math.min(...steps(frames))).toBeGreaterThanOrEqual(0);
    for (const f of after) expect(Math.abs(toCut(f.live!) - CASTRO)).toBeLessThan(15);
  });

  it("stands where it was when it is gone from the list after the feed was down", () => {
    // The service sends the list it last fetched (at 0 s) for 300 s, then one fetched at 300 s without the train.
    const frames = play(fleet(), 330, (dt) => snap(T + dt, dt < 300 ? [vehicle(kOut, 236, T)] : [], [], T + (dt < 300 ? 0 : 300)));
    for (const f of frames.filter((f) => f.t >= 300)) expect(toCut(f.live!)).toBeCloseTo(236, 2);
    // Fetched 90 s apart, as usual, it runs out.
    const usual = play(fleet(), 130, (dt) => snap(T + dt, dt < 90 ? [vehicle(kOut, 236, T)] : [], [], T + (dt < 90 ? 0 : 90)));
    expect(usual.at(-1)!.live).toBeUndefined();
  });

  it("stands at a stop still ahead when it would be hidden before it could leave it and get out", () => {
    // 300 m short of Castro, due there 500 s after its fix and out of it at 580 s; dropped at 150 s,
    // within reach of the cut. Let go at 580 s it would be hidden at 600 s, part way out.
    const frames = play(fleet(), HIDE_AFTER_SEC - 0.5, (dt) => (dt < 150 ? snap(T + dt, [vehicle(kOut, CASTRO + 300, T)], [toCastro(500, 580)]) : snap(T + dt, [])));
    expect(toCut(drawnAt(frames, 151)!)).toBeLessThan(EDGE_REACH_METRES.metro!);
    for (const f of frames.filter((f) => f.live)) expect(toCut(f.live!)).toBeGreaterThan(CASTRO - 1);
    expect(toCut(frames.at(-1)!.live!)).toBeCloseTo(CASTRO, 0);
  });

  it("is left to its own plan when it is a BART train: to the cut and no further", () => {
    // BART is not run out here: the service estimates it right up to the corridor's edge.
    expect(EDGE_REACH_METRES.bart).toBeUndefined();
    const bart = new Fleet(tracks, m, { modeOf: () => "bart" });
    const frames = play(bart, 200, (dt) => snap(T + dt, dt < 90 ? [vehicle(kOut, 236, T)] : []));
    const drawn = frames.filter((f) => f.live);
    expect(Math.min(...drawn.map((f) => toCut(f.live!)))).toBeGreaterThan(-0.5);
    expect(toCut(drawn.at(-1)!.live!)).toBeLessThan(1); // it did run to the cut
  });

  it("with reduced motion, is whole until the feed drops it and is gone once it has run out", () => {
    const frames = play(fleet(true), 200, (dt) => snap(T + dt, dt < 90 ? [vehicle(kOut, 236, T)] : []));
    expect(drawnAt(frames, 89)!.presence).toBe(1);
    expect(frames.at(-1)!.live).toBeUndefined();
  });
});

describe("A train coming in where its track is cut on the map art", () => {
  // The K inbound, first reported 300 m past the cut.
  const come = (firstAt: number, past = 300) => play(fleet(), 60, (dt) => snap(T + dt, dt >= firstAt ? [vehicle(kIn, past, T + firstAt)] : []));

  it("runs in from the art's edge to where it was reported", () => {
    const frames = come(15);
    const drawn = frames.filter((f) => f.live);
    // First drawn at once, as its lead car comes onto the art, out of sight under the fog.
    expect(drawn[0]!.t).toBeLessThan(15.5);
    expect(inside(drawn[0]!.live!.placement)).toBeGreaterThanOrEqual(0);
    expect(inside(drawn[0]!.live!.placement)).toBeLessThan(1.5);
    expect(fromCut(drawn[0]!.live!)).toBeLessThan(-10); // back past the cut, on the straight run to the edge
    expect(drawn[0]!.live!.presence).toBeLessThan(0.03);
    // Whole by the time it is clear of the fog, and all the way from there.
    const dimmed = drawn.filter((f) => inside(f.live!.placement) > 2 * MAP_EDGE_FADE_METRES && f.live!.presence < 1);
    expect(dimmed).toEqual([]);
    const moved = steps(frames);
    expect(Math.min(...moved)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...moved)).toBeLessThanOrEqual((cap("metro") / FPS) * 1.01);
    expect(fromCut(frames.at(-1)!.live!)).toBeCloseTo(300, 2);
  });

  it("is where the feed puts it when the page opens with it there", () => {
    expect(fromCut(come(0)[0]!.live!)).toBeCloseTo(300, 2);
  });

  it("is where the feed puts it when it came in while the page was hidden", () => {
    // Nothing in the feed at 0 s; no snapshots or frames from 1 to 300 s; there at 300 s.
    const frames = play(fleet(), 320, (dt) => snap(T + dt, dt >= 300 ? [vehicle(kIn, 300, T + 290)] : []), { from: 1, to: 300 });
    const first = frames.find((f) => f.live)!;
    expect(first.t).toBe(300);
    expect(fromCut(first.live!)).toBeCloseTo(300, 2);
    expect(first.live!.presence).toBeLessThan(0.03);
  });

  it("fades in where it is reported when that is further from the cut than a train gets between two fixes", () => {
    const past = EDGE_REACH_METRES.metro! + 100;
    const drawn = come(15, past).filter((f) => f.live);
    expect(fromCut(drawn[0]!.live!)).toBeCloseTo(past, 2);
    expect(drawn[0]!.live!.presence).toBeLessThan(0.03);
  });

  it("is where the feed puts it when it is new to the list after the feed was down", () => {
    // Snapshots every 15 s throughout. The train is in the first list fetched after `step` seconds without one.
    const after = (step: number) => play(fleet(), step + 20, (dt) => snap(T + dt, dt >= step ? [vehicle(kIn, 300, T + step - 10)] : [], [], T + (dt < step ? 0 : step))).find((f) => f.live)!;
    expect(fromCut(after(300).live!)).toBeCloseTo(300, 2);
    expect(after(300).t).toBe(300);
    expect(fromCut(after(FEED_GAP_SEC + 15).live!)).toBeCloseTo(300, 2);
    // One missed fetch, 180 s between two lists, is an outage too.
    expect(fromCut(after(180).live!)).toBeCloseTo(300, 2);
    // Fetched 90 s apart, as usual, it runs in.
    expect(fromCut(after(90).live!)).toBeLessThan(0);
  });

  it("is where the feed puts it when it is in the first list the service ever has", () => {
    // Snapshots every 15 s with no Muni positions fetched yet, then at 90 s the first list.
    const first = play(fleet(), 110, (dt) => snap(T + dt, dt >= 90 ? [vehicle(kIn, 300, T + 80)] : [], [], dt >= 90 ? T + 90 : null)).find((f) => f.live)!;
    expect(first.t).toBe(90);
    expect(fromCut(first.live!)).toBeCloseTo(300, 2);
  });

  it("still runs in when it is the other agency's feed that was down", () => {
    // Muni fetched 90 s apart as usual; BART's positions in the same snapshot were fetched 300 s after its last.
    const first = play(fleet(), 110, (dt) => snap(T + dt, dt >= 90 ? [vehicle(kIn, 300, T + 80)] : [], [], T + (dt < 90 ? 0 : 90), T + (dt < 90 ? 0 : 300))).find((f) => f.live)!;
    expect(fromCut(first.live!)).toBeLessThan(0);
  });

  it("a train new inland of a tube mouth comes out of the tube, but not after a gap in the snapshots", () => {
    // A tube mouth 910 m along the K inbound, the sea toward its cut; the train is first reported 40 m inland of it.
    const mouth = { name: "test tube", agency: "muni" as const, mouth: at(100, 900), fadeMetres: 100 };
    const tube = () => new Fleet(tracks, m, { modeOf: () => "bart", tubes: [mouth] });
    const live = play(tube(), 40, (dt) => snap(T + dt, dt >= 15 ? [vehicle(kIn, 950, T + 15)] : []));
    const first = live.find((f) => f.live)!;
    expect(fromCut(first.live!)).toBeLessThan(910); // seaward of the mouth, coming into sight
    expect(fromCut(live.at(-1)!.live!)).toBeGreaterThan(950); // then on inland, as BART is run
    const back = play(tube(), 320, (dt) => snap(T + dt, dt >= 300 ? [vehicle(kIn, 950, T + 300)] : []), { from: 1, to: 300 });
    expect(fromCut(back.find((f) => f.live)!.live!)).toBeCloseTo(950, 0);
  });
});

describe("A bus whose track is cut off the map art", () => {
  const out5 = trackOf("5", "outbound");
  const in5 = trackOf("5", "inbound");

  it("runs on out over the art's edge when it drops out of the feed near the cut", () => {
    // 250 m before its cut, 50 m inside the art's west edge.
    const frames = play(fleet(), 120, (dt) => snap(T + dt, dt < 30 ? [vehicle(out5, out5.track.metres - 250, T)] : []));
    const drawn = frames.filter((f) => f.live);
    expect(toCut(drawnAt(frames, 29)!)).toBeCloseTo(250, 2);
    const moved = steps(frames);
    expect(Math.min(...moved)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...moved)).toBeLessThanOrEqual(((RUN_OUT_SHARE * cap("bus")) / FPS) * 1.01);
    const last = drawn.at(-1)!;
    expect(inside(last.live!.placement)).toBeLessThan(0);
    expect(last.live!.presence).toBeLessThan(0.03);
    expect(last.t).toBeLessThan(30 + 30);
    expect(frames.at(-1)!.live).toBeUndefined();
  });

  it("is not drawn again once it has run out", () => {
    const f = fleet();
    f.update(snap(T, [vehicle(out5, out5.track.metres - 250, T)]));
    f.frame(T);
    f.update(snap(T + 15, []));
    for (let dt = 15; dt < 120; dt += 0.5) f.frame(T + dt);
    expect(f.frame(T + 120)).toEqual([]);
    f.update(snap(T + HIDE_AFTER_SEC + 15, []));
    expect(f.frame(T + HIDE_AFTER_SEC + 15)).toEqual([]);
  });

  it("runs in from where its track comes onto the art, not from the cut 200 m further back", () => {
    // First reported 260 m past its cut, 60 m inside the art.
    const frames = play(fleet(), 40, (dt) => snap(T + dt, dt >= 15 ? [vehicle(in5, 260, T + 15)] : []));
    const drawn = frames.filter((f) => f.live);
    expect(drawn[0]!.t).toBeLessThan(15.5);
    expect(inside(drawn[0]!.live!.placement)).toBeGreaterThanOrEqual(0);
    expect(inside(drawn[0]!.live!.placement)).toBeLessThan(1.5);
    expect(drawn[0]!.live!.presence).toBeLessThan(0.03);
    expect(fromCut(frames.at(-1)!.live!)).toBeCloseTo(260, 2);
  });

  it("is not drawn when it is first reported off the art", () => {
    // 100 m past its cut, 100 m short of the art: nothing to run in from.
    const frames = play(fleet(), 20, (dt) => snap(T + dt, dt >= 15 ? [vehicle(in5, 100, T + 15)] : []));
    expect(frames.some((f) => f.live)).toBe(false);
  });
});

describe("Other ways off the map art", () => {
  const xOut = trackOf("X", "outbound");
  const yOut = trackOf("Y", "outbound");
  const in7 = trackOf("7", "inbound");

  it("a train runs out over the top of the art, to a cut far off it", () => {
    // Dropped 400 m before its cut, 100 m inside the art's top edge.
    const frames = play(fleet(), 120, (dt) => snap(T + dt, dt < 30 ? [vehicle(xOut, xOut.track.metres - 400, T)] : []));
    const drawn = frames.filter((f) => f.live);
    expect(inside(drawnAt(frames, 29)!.placement)).toBeCloseTo(100, 1);
    expect(drawn.at(-1)!.live!.placement.y).toBeLessThan(0);
    expect(drawn.at(-1)!.live!.presence).toBeLessThan(0.03);
    expect(frames.at(-1)!.live).toBeUndefined();
  });

  it("a train at BART's speed cap fades over the edge as fast as it covers the last 20 m, and no faster", () => {
    // The X as a BART train, fixes 30 m/s apart up the track: it runs at its 110 km/h cap to keep
    // up and meets the art's top edge square on, 600 m along.
    const bart = new Fleet(tracks, m, { modeOf: () => "bart" });
    const drawn = play(bart, 45, (dt) => snap(T + dt, [vehicle(xOut, 30 * dt, T + dt)])).filter((f) => f.live);
    const fading = drawn.slice(1).map((f, k) => ({ step: drawn[k]!.live!.presence - f.live!.presence, mps: (fromCut(f.live!) - fromCut(drawn[k]!.live!)) * FPS })).filter((x) => x.step > 0);
    const steepest = fading.reduce((a, b) => (b.step > a.step ? b : a));
    expect(steepest.mps).toBeCloseTo(SPEED_CAP_KMH.bart / 3.6, 0);
    // Quicker than a fade over APPEAR_SEC (0.031 a frame at its steepest): the edge fade is over a
    // distance, so its rate is the train's speed. fleet-presence.test.ts allows BART this much.
    expect(steepest.step).toBeGreaterThan(1.5 / APPEAR_SEC / FPS);
    expect(steepest.step).toBeLessThanOrEqual((1.5 * steepest.mps) / MAP_EDGE_FADE_METRES / FPS + 1e-6);
    expect(drawn.at(-1)!.live!.presence).toBeLessThan(0.03);
  });

  it("a train stands at its last report when its track is cut on the art with no way off it straight ahead", () => {
    // The Y is cut 10 m inside the art, heading nearly alongside the art's edge: 200 m more to reach it.
    expect(yOut.open.end).toBe(true);
    const frames = play(fleet(), 100, (dt) => snap(T + dt, dt < 30 ? [vehicle(yOut, yOut.track.metres - 100, T)] : []));
    // As shown as before the drop. Not fully: the tunnel layout moves the Y a few metres toward the art's edge.
    const before = drawnAt(frames, 29)!.presence;
    expect(before).toBeGreaterThan(0.5);
    for (const f of frames.filter((f) => f.t > APPEAR_SEC + 0.1)) {
      expect(toCut(f.live!)).toBeCloseTo(100, 2);
      expect(f.live!.presence).toBeCloseTo(before, 5);
    }
  });

  it("where the art fills only part of the map, a train runs in from the edge of the part that is drawn", () => {
    // Drawn from the west side to x 350 only: the K comes onto it 50 m short of the map's east edge.
    const part = new Fleet(tracks, m, { modeOf: (v) => modes[v.line]!, drawn: [{ x0: 0, y0: 0, x1: 350 * PX, y1: H * PX }] });
    const drawn = play(part, 60, (dt) => snap(T + dt, dt >= 15 ? [vehicle(kIn, 300, T + 15)] : [])).filter((f) => f.live);
    expect(drawn[0]!.t).toBeLessThan(15.5);
    expect(350 - drawn[0]!.live!.placement.x / PX).toBeGreaterThanOrEqual(0);
    expect(350 - drawn[0]!.live!.placement.x / PX).toBeLessThan(1.5);
    expect(fromCut(drawn.at(-1)!.live!)).toBeCloseTo(300, 2);
  });

  it("a bus first reported near a terminal off the art fades in where it is: its track is not cut there", () => {
    // 110 m from the terminal, 50 m inside the art.
    expect(in7.open.start).toBe(false);
    const drawn = play(fleet(), 30, (dt) => snap(T + dt, dt >= 15 ? [vehicle(in7, 110, T + 15)] : [])).filter((f) => f.live);
    expect(fromCut(drawn[0]!.live!)).toBeCloseTo(110, 2);
    expect(drawn[0]!.live!.presence).toBeLessThan(0.03);
  });
});

describe("A bus that turns round, or ends its run, inside the corridor", () => {
  const out5 = trackOf("5", "outbound");
  const in5 = trackOf("5", "inbound");
  const out9 = trackOf("9", "outbound");
  const in9 = trackOf("9", "inbound");

  it("crossfades where it is when the feed has it going the other way, near the cut it now comes from", () => {
    // 250 m before the 5's cut going out; from 15 s the feed has it inbound at the same place,
    // 250 m past the cut the inbound track comes in at. It was here already: it is not run in.
    const frames = play(fleet(), 30, (dt) => snap(T + dt, [dt < 15 ? vehicle(out5, out5.track.metres - 250, T) : vehicle(in5, 250, T + 15)]));
    const turned = frames.filter((f) => f.t >= 15);
    expect(turned[0]!.live!.track).toBe(in5.track);
    for (const f of turned) expect(fromCut(f.live!)).toBeCloseTo(250, 1);
    expect(turned[0]!.ghost!.track).toBe(out5.track);
    expect(frames.at(-1)!.live!.presence).toBe(1);
  });

  it("stands at its last report when it drops out near a terminal: the track is not cut there", () => {
    const frames = play(fleet(), 100, (dt) => snap(T + dt, dt < 30 ? [vehicle(out9, out9.track.metres - 100, T)] : []));
    expect(out9.open.end).toBe(false);
    for (const f of frames.filter((f) => f.t > APPEAR_SEC + 0.1)) {
      expect(toCut(f.live!)).toBeCloseTo(100, 2);
      expect(f.live!.presence).toBe(1);
    }
  });

  it("fades in where it is first reported near a terminal", () => {
    const frames = play(fleet(), 30, (dt) => snap(T + dt, dt >= 15 ? [vehicle(in9, 100, T + 15)] : []));
    expect(in9.open.start).toBe(false);
    const drawn = frames.filter((f) => f.live);
    expect(fromCut(drawn[0]!.live!)).toBeCloseTo(100, 2);
    expect(drawn[0]!.live!.presence).toBeLessThan(0.03);
  });
});

describe("At the Castro end of the shipped map, on the tracks as the page builds them", () => {
  // The page lays the tunnels out sideways before it builds the tracks (layoutTunnels), and takes
  // the art's edge from lidar/extent.json: the art fills only part of the map's rectangle. The K, L
  // and M are underground here and leave the drawn art over its edge. Measured from where each
  // track crosses that edge, not from its cut: the cut is past the map's top edge today, and
  // moves with the data's box.
  const realStatic = realStaticJson as unknown as StaticData;
  const realManifest = realManifestJson as unknown as MapManifest;
  const real = pageTracks(realStatic, realManifest).tracks;
  const rects = parseExtent(realExtentJson, realManifest);
  const realFleet = () => new Fleet(real, realManifest, { modeOf: (v) => realStatic.lines.find((l) => l.agency === v.agency && l.line === v.line)!.mode, drawn: rects });
  const lOut = real.all.find((l) => l.line === "L" && l.direction === "outbound")!;
  const kIn = real.all.find((l) => l.line === "K" && l.direction === "inbound")!;
  const ppm = realManifest.pxPerMetre;
  const area = drawnArea(rects, realManifest.width, realManifest.height);
  /** Metres inside the drawn art, as the page measures it; negative off it. */
  const onArt = (p: { x: number; y: number }) => drawnDepth(area, p) / ppm;
  /** Metres along a track (past its ends too) of the point nearest the given end where it is on the art. */
  const crossing = (lt: LineTrack, end: "start" | "end") => {
    const from = end === "end" ? lt.track.metres + 500 : -500;
    for (let d = 0; d < 3000; d += 0.5) {
      const metres = end === "end" ? from - d : from + d;
      if (onArt(lt.track.pointAt(lt.track.sAt(metres))) > 0) return metres;
    }
    throw new Error("never on the art");
  };
  const lLeaves = crossing(lOut, "end");
  const kComes = crossing(kIn, "start");
  /** Metres along its track where an item is drawn. */
  const along = (i: FleetItem) => i.track!.metresAt(i.s!);
  const train = (lt: LineTrack, metres: number, fixTime: number): Vehicle => ({
    id: "muni:9001",
    agency: "muni",
    line: lt.line,
    headsign: "",
    label: "",
    direction: lt.direction,
    bearing: null,
    cars: 2,
    source: "gps",
    fixTime,
    tripId: null,
    ...real.groundAt(lt, lt.track.sAt(metres)),
  });

  it("the tracks are cut there, within a Metro train's reach of where they cross the art's edge", () => {
    expect(lOut.open.end).toBe(true);
    expect(kIn.open.start).toBe(true);
    expect(lOut.track.metres - (lLeaves - 250)).toBeLessThan(EDGE_REACH_METRES.metro!);
    expect(kComes + 300).toBeLessThan(EDGE_REACH_METRES.metro!);
  });

  it("an L train dropped 250 m before the art's edge runs out over it", () => {
    const frames = play(realFleet(), 80, (dt) => snap(T + dt, dt < 30 ? [train(lOut, lLeaves - 250, T)] : []));
    const drawn = frames.filter((f) => f.live);
    expect(along(drawnAt(frames, 29)!)).toBeCloseTo(lLeaves - 250, 1);
    expect(Math.min(...steps(frames))).toBeGreaterThanOrEqual(0);
    // Whole with its lead car over the edge, while its last car is clear of it; out of sight when it has gone.
    expect(drawn.some((f) => onArt(f.live!.placement) < 0 && f.live!.presence > 0.9)).toBe(true);
    expect(onArt(drawn.at(-1)!.live!.placement)).toBeLessThan(0);
    expect(drawn.at(-1)!.live!.presence).toBeLessThan(0.03);
    expect(drawn.at(-1)!.t).toBeLessThan(30 + 35);
    expect(frames.at(-1)!.live).toBeUndefined();
  });

  it("a K train first reported 300 m past the art's edge runs in from it", () => {
    const frames = play(realFleet(), 60, (dt) => snap(T + dt, dt >= 15 ? [train(kIn, kComes + 300, T + 15)] : []));
    const drawn = frames.filter((f) => f.live);
    expect(drawn[0]!.t).toBeLessThan(15.5);
    expect(along(drawn[0]!.live!) - kComes).toBeLessThan(5); // at the art's edge, not at its report
    expect(onArt(drawn[0]!.live!.placement)).toBeLessThan(1.5);
    expect(drawn[0]!.live!.presence).toBeLessThan(0.03);
    expect(Math.min(...steps(frames))).toBeGreaterThanOrEqual(0);
    expect(along(frames.at(-1)!.live!)).toBeCloseTo(kComes + 300, 1);
    expect(frames.at(-1)!.live!.presence).toBe(1);
  });
});
