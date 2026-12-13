// What a vehicle does where its track is cut at the corridor's edge: the feed has nothing past it.
//
// A made-up map, so the numbers read straight off it. One px is one metre, x is metres east, y runs
// down from the art's top edge. The art is 400 wide and 2000 tall:
//
//   y 14 ─ ─ ─ ─ ─ ─ ─ ─ ─ ─   the data's north edge, 14 m inside the art: the K is cut here
//        ┌──────────────┐ y 0
//        │ K            │      K (Metro, two cars, x 100) runs up the screen outbound
//        │ ●  Castro, y 600
//        │ │     5 ─ ─ ─│─ ─ ┤ x 600: the data's east edge, 200 m off the art: the 5 bus is cut here
//        └──────────────┘ y 2000
//          y 2600: the data's south edge
import { describe, expect, it } from "vitest";
import type { LineInfo, MapManifest, Mode, Shape, Snapshot, StaticData, Stop, TripPrediction, Vehicle } from "@tms/shared";
import { fromMetres } from "@tms/shared";
import { snapshot } from "../test/fixtures";
import { Tracks } from "../vehicles/place";
import { APPEAR_SEC, EDGE_REACH_METRES, Fleet, type FleetItem, MAP_EDGE_FADE_METRES, RUN_OUT_SHARE, tailMetres } from "./fleet";
import { HIDE_AFTER_SEC, SPEED_CAP_KMH } from "./vehicle-motion";

const origin = { lat: 37.79, lon: -122.4 };
const W = 400;
const H = 2000;
const m: MapManifest = { width: W, height: H, tileSize: 512, levels: [{ scale: 1, cols: 1, rows: 4, path: "map/z0/{col}_{row}.jpg" }], origin, georef: [1, 0, 0, 0, -1, H], pxPerMetre: 1 };
const at = (x: number, y: number) => fromMetres(origin, x, H - y);
const CUT = 14; // y of the K's cut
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
  bounds: { south: at(0, 2600).lat, north: at(0, CUT).lat, west: at(-500, 0).lon, east: at(600, 0).lon },
  places: [{ id: "castro", name: "Castro", station: true, stops: [castro], ...at(100, 600) }],
  shapes: [
    shape("K", "outbound", "metro", [[100, 2600], [100, CUT]]),
    shape("K", "inbound", "metro", [[100, CUT], [100, 2600]]),
    shape("5", "outbound", "street", [[-500, 1000], [600, 1000]]),
  ],
  lines: [line("K", "metro", 2), line("5", "bus", 1)],
};
const modes: Record<string, Mode> = { K: "metro", "5": "bus" };
const tracks = new Tracks(staticData, m);
const fleet = (reducedMotion = false) => new Fleet(tracks, m, { modeOf: (v) => modes[v.line]!, reducedMotion });

const T = 1_797_128_400;
const FPS = 60;
const cap = (mode: Mode) => SPEED_CAP_KMH[mode] / 3.6;
const K_TAIL = tailMetres("metro", 2);

const vehicle = (lineId: string, direction: Vehicle["direction"], x: number, y: number, fixTime: number): Vehicle => ({
  id: `muni:${lineId}1`,
  agency: "muni",
  line: lineId,
  headsign: "",
  label: "",
  direction,
  bearing: null,
  cars: lineId === "K" ? 2 : 1,
  source: "gps",
  fixTime,
  tripId: "trip",
  ...at(x, y),
});
const snap = (t: number, vehicles: Vehicle[], trips: TripPrediction[] = []): Snapshot => ({ ...snapshot, generatedAt: t, vehicles, trips });

interface Frame {
  t: number;
  /** The live vehicle, if drawn, and its old self fading out, if any. */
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

/** Metres a drawn vehicle moved from each frame to the next. */
const steps = (frames: Frame[], pick: (i: FleetItem) => number) =>
  frames.flatMap((f, k) => (f.live && frames[k - 1]?.live ? [pick(f.live) - pick(frames[k - 1]!.live!)] : []));

describe("A train going out where its track is cut on the map art", () => {
  // The K outbound: a fix 236 m before the cut, repeated until the feed drops the train at 90 s,
  // as the service does once it is past the corridor's edge.
  const out = (dropAt: number, y = 250) => play(fleet(), 200, (dt) => snap(T + dt, dt < dropAt ? [vehicle("K", "outbound", 100, y, T)] : []));

  it("runs on out past the cut and over the art's edge, whole until its last car is under the fog", () => {
    const frames = out(90);
    const drawn = frames.filter((f) => f.live);
    // Standing at its fix until the feed drops it.
    for (const f of drawn.filter((f) => f.t < 90)) expect(f.live!.placement.y).toBeCloseTo(250, 3);
    // Then it goes, never backwards and never faster than a train can.
    const moved = steps(frames, (i) => -i.placement.y);
    expect(Math.min(...moved)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...moved)).toBeLessThanOrEqual(cap("metro") / FPS + 1e-3);
    // Whole while any of it is clear of the edge: past the cut, and with its lead car off the art.
    const dimmed = drawn.filter((f) => f.t > APPEAR_SEC + 0.1 && f.live!.placement.y + K_TAIL > MAP_EDGE_FADE_METRES && f.live!.presence < 1);
    expect(dimmed).toEqual([]);
    expect(drawn.some((f) => f.live!.placement.y < CUT - 5 && f.live!.presence === 1)).toBe(true);
    expect(drawn.some((f) => f.live!.placement.y < 0 && f.live!.presence === 1)).toBe(true);
    // It fades as its last car goes under the fog, and is not drawn once all of it is off the art.
    const last = drawn.at(-1)!;
    expect(last.live!.presence).toBeLessThan(0.03);
    expect(last.live!.placement.y + K_TAIL).toBeGreaterThan(0);
    expect(last.t).toBeLessThan(90 + 45);
    expect(frames.at(-1)!.live).toBeUndefined();
  });

  it("is still at speed as its last car leaves the art", () => {
    const drawn = out(90).filter((f) => f.live);
    const a = drawn.at(-2)!;
    const b = drawn.at(-1)!;
    const mps = (a.live!.placement.y - b.live!.placement.y) / (b.t - a.t);
    expect(mps).toBeGreaterThan(0.95 * RUN_OUT_SHARE * cap("metro"));
  });

  it("leaves its last stop when it is due to, then runs out", () => {
    // Reported at y 700, due at Castro (y 600) at 20 s and out of it at 40 s; dropped at 15 s.
    const trip: TripPrediction = { tripId: "trip", agency: "muni", line: "K", headsign: "", direction: "outbound", vehicleId: "muni:K1", vehicleOnTrip: true, stops: [{ stopId: castro.id, placeId: "castro", arrive: T + 20, depart: T + 40 }] };
    const frames = play(fleet(), 120, (dt) => (dt < 15 ? snap(T + dt, [vehicle("K", "outbound", 100, 700, T)], [trip]) : snap(T + dt, [])));
    const yAt = (t: number) => frames.find((f) => f.t >= t)!.live?.placement.y;
    expect(yAt(30)).toBeCloseTo(600, 0);
    expect(yAt(39.9)).toBeCloseTo(600, 0);
    expect(yAt(50)!).toBeLessThan(590);
    expect(frames.at(-1)!.live).toBeUndefined();
  });

  it("stands where it was when it drops out further from the cut than a train gets between two fixes", () => {
    const y = CUT + EDGE_REACH_METRES.metro! + 100;
    const frames = out(90, y);
    const end = frames.at(-1)!;
    expect(end.live!.placement.y).toBeCloseTo(y, 3);
    expect(end.live!.presence).toBe(1);
  });

  it("shows whole while it stands at the cut, in the feed", () => {
    // 5 m before the cut, 19 m inside the art. It used to fade by how near its lead car was to the cut.
    const frames = play(fleet(), 20, (dt) => snap(T + dt, [vehicle("K", "outbound", 100, CUT + 5, T)]));
    expect(frames.at(-1)!.live!.presence).toBeCloseTo(1, 1);
  });

  it("fades in where it is reported if the feed has it again, while its old self fades out", () => {
    // Dropped at 90 s and running out; back at 105 s, still where it was.
    const frames = play(fleet(), 130, (dt) => snap(T + dt, dt < 90 || dt >= 105 ? [vehicle("K", "outbound", 100, 250, T + (dt >= 105 ? 105 : 0))] : []));
    const before = frames.find((f) => f.t >= 104.9)!;
    expect(before.live!.placement.y).toBeLessThan(200); // on its way out
    const back = frames.filter((f) => f.t >= 105);
    expect(back[0]!.live!.placement.y).toBeCloseTo(250, 3);
    expect(back[0]!.live!.presence).toBeLessThan(0.03);
    expect(Math.abs(back[0]!.ghost!.placement.y - before.live!.placement.y)).toBeLessThan(3); // carrying on from where it was
    const shown = back.map((f) => f.ghost?.presence ?? 0);
    expect(shown.every((p, k) => k === 0 || p <= shown[k - 1]!)).toBe(true);
    expect(back.find((f) => f.t >= 105 + APPEAR_SEC + 0.1)!.ghost).toBeUndefined();
    expect(frames.at(-1)!.live!.presence).toBe(1);
    expect(frames.at(-1)!.live!.placement.y).toBeCloseTo(250, 3);
  });

  it("with reduced motion, goes out in steps and is gone", () => {
    const frames = play(fleet(true), 200, (dt) => snap(T + dt, dt < 90 ? [vehicle("K", "outbound", 100, 250, T)] : []));
    expect(frames.find((f) => f.t >= 89)!.live!.presence).toBe(1);
    expect(frames.at(-1)!.live).toBeUndefined();
  });
});

describe("A train coming in where its track is cut on the map art", () => {
  // The K inbound, first reported 300 m past the cut, one snapshot after the page opened.
  const come = (firstAt: number) => play(fleet(), 60, (dt) => snap(T + dt, dt >= firstAt ? [vehicle("K", "inbound", 100, CUT + 300, T + firstAt)] : []));

  it("runs in from the art's edge to where it was reported", () => {
    const frames = come(15);
    const drawn = frames.filter((f) => f.live);
    // First drawn as its lead car comes onto the art, out of sight under the fog.
    expect(drawn[0]!.live!.placement.y).toBeLessThan(1);
    expect(drawn[0]!.live!.presence).toBeLessThan(0.03);
    // Whole by the time it is clear of the fog, and all the way from there.
    const dimmed = drawn.filter((f) => f.live!.placement.y > 2 * MAP_EDGE_FADE_METRES && f.live!.presence < 1);
    expect(dimmed).toEqual([]);
    const moved = steps(frames, (i) => i.placement.y);
    expect(Math.min(...moved)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...moved)).toBeLessThanOrEqual(cap("metro") / FPS + 1e-3);
    expect(frames.at(-1)!.live!.placement.y).toBeCloseTo(CUT + 300, 3);
  });

  it("is where the feed puts it when the page opens with it there", () => {
    const frames = come(0);
    expect(frames[0]!.live!.placement.y).toBeCloseTo(CUT + 300, 3);
  });

  it("fades in where it is reported when that is further from the cut than a train gets between two fixes", () => {
    const y = CUT + EDGE_REACH_METRES.metro! + 100;
    const frames = play(fleet(), 30, (dt) => snap(T + dt, dt >= 15 ? [vehicle("K", "inbound", 100, y, T + 15)] : []));
    const drawn = frames.filter((f) => f.live);
    expect(drawn[0]!.live!.placement.y).toBeCloseTo(y, 3);
    expect(drawn[0]!.live!.presence).toBeLessThan(0.03);
  });
});

describe("A bus whose track is cut off the map art", () => {
  it("runs on out over the art's edge when it drops out of the feed near the cut", () => {
    // The 5, 250 m before its cut and 50 m inside the art's east edge.
    const frames = play(fleet(), 120, (dt) => snap(T + dt, dt < 30 ? [vehicle("5", "outbound", 350, 1000, T)] : []));
    const drawn = frames.filter((f) => f.live);
    expect(drawn.find((f) => f.t >= 29)!.live!.placement.x).toBeCloseTo(350, 3);
    const moved = steps(frames, (i) => i.placement.x);
    expect(Math.min(...moved)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...moved)).toBeLessThanOrEqual(cap("bus") / FPS + 1e-3);
    const last = drawn.at(-1)!;
    expect(last.live!.placement.x).toBeGreaterThan(W);
    expect(last.live!.presence).toBeLessThan(0.03);
    expect(last.t).toBeLessThan(30 + 30);
    expect(frames.at(-1)!.live).toBeUndefined();
  });

  it("is kept, out of sight, for as long as any vehicle the feed has dropped", () => {
    const f = fleet();
    f.update(snap(T, [vehicle("5", "outbound", 350, 1000, T)]));
    f.frame(T);
    f.update(snap(T + 15, []));
    for (let dt = 15; dt < 120; dt += 0.5) f.frame(T + dt);
    expect(f.frame(T + 120)).toEqual([]);
    f.update(snap(T + HIDE_AFTER_SEC + 15, []));
    expect(f.frame(T + HIDE_AFTER_SEC + 15)).toEqual([]);
  });
});
