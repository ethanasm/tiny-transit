// Golden outputs of the page's vehicle motion engine, for the iPhone app's Swift port: the tracks
// (web/src/vehicles/place.ts, web/src/motion/track.ts), one vehicle along its track through time
// (vehicle-motion.ts), the whole fleet snapshot by snapshot and frame by frame (fleet.ts), and the
// animation clock (clock.ts). Part of `npm run golden`; see golden.ts.
//
// The fleet and a vehicle's motion keep state from one call to the next, so each run here is the
// exact list of calls made, in order, with what each returned. The Swift test makes the same calls.
// Numbers are rounded as the file's `about` says. Places along a track and times that are fed back
// in are rounded before the TypeScript uses them, so both sides start from the same numbers.
//
// Tracks are built from the static data as served, with no layoutTunnels: the app draws its tunnel
// band from the raw shapes, so its tracks are the raw ones too.

// fleet.ts brings in the sprite loader, which names browser types: tools/golden/tsconfig.json has them.
import { readFileSync } from "node:fs";
import type { LineInfo, MapManifest, Mode, Shape, Snapshot, StaticData, Stop, TripPrediction, Vehicle } from "../../shared/src/contract";
import { fromMetres } from "../../shared/src/project";
import type { Rect } from "../../web/src/map/extent";
import { MotionClock } from "../../web/src/motion/clock";
import { Fleet, type FleetItem } from "../../web/src/motion/fleet";
import { type Track, carPositions } from "../../web/src/motion/track";
import { type PlanStop, VehicleMotion } from "../../web/src/motion/vehicle-motion";
import { modeOf } from "../../web/src/vehicles/layer";
import { type LineTrack, Tracks } from "../../web/src/vehicles/place";
import { TUBE_MOUTHS } from "../../web/src/vehicles/portals";
import type { Fixture } from "./golden";
import { type OneLine, line, round } from "./rows";

const root = new URL("../../", import.meta.url);
const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, root), "utf8")) as T;

const METRO_LIVE = "web/src/test/metro-live.json";
const RECORDED = "shared/fixtures/snapshot.recorded.json";

const px = (v: number) => round(v, 3);
const deg = (v: number) => round(v, 3);
const share = (v: number) => round(v, 4);
const VIEWS = ["front", "tail", "side-left", "side-right"];
const LEVELS = ["street", "metro", "bart"];

const ABOUT = [
  "Written by tools/golden/motion-golden.ts from the page's motion engine. Do not edit: run npm run golden.",
  "Map px, places along a track (s) and metres to 3 places; angles in degrees to 3; alpha, presence and speeds to 4; lat and lon to 7 in `tracks`, 6 in fleet rows.",
  "Times in `motion` and `fleet` are seconds after the run's t0.",
  "tracks[].at rows: [s, x, y, angleAt(s), angleAt(s, 19), metresAt(s), level, lat, lon]. stretches rows: [place in staticData.shapes, level, from, to].",
  "locate rows: [vehicle id, place of its track in tracks or -1, s or null]. plans[].stops rows: [s, arrive, depart] after the snapshot's generatedAt.",
  "motion calls: [fix, s, t] [plan, [[s, arrive, depart, cruise or null, and true if a guess]]] [start, s] [runOn, to, mps, now] [at, t, s, speed, alpha, hidden] [shownAt, s or null] [planEnd, t or null] [pace, mps or null, sec or null].",
  "fleet calls: a number is update(snapshots[n]); a list is frame(t): [t, items, sum of x, sum of y, sum of alpha x presence], then the items' rows when the frame is written out in full.",
  "fleet rows: [place in vehicles, place of its track in the world's tracks or -1, view + 4 x level + 16 if a ghost, x, y, screenAngle, s or null, alpha, presence, lat, lon, lane]. Views: front, tail, side-left, side-right. Levels: street, metro, bart.",
];

// ---------- the two worlds ----------

/**
 * The part of the corridor manifest taken as drawn, a T on its side: Market's body, an arm west
 * along the T's street, and a wider bay end. Most of the map is left out, so vehicles cross the
 * art's edge, and the cuts at the corridor's edge fall both on the art and off it.
 */
const CORRIDOR_DRAWN: Rect[] = [
  { x0: 3200, y0: 150, x1: 4650, y1: 4950 },
  { x0: 900, y0: 2250, x1: 3200, y1: 3700 },
  { x0: 3000, y0: 4300, x1: 5000, y1: 4950 },
];

// A made-up map, as in web/src/motion/fleet-turned.test.ts: metres x east and y down from the
// art's top left corner, the art 400 m wide and 2000 m tall at 2 px to the metre. The T (Metro,
// two cars) runs straight up x 200 both ways from its terminal at y 1800 to where the data cuts it,
// 300 m past the art's top edge; "outbound" is northward. The U, up x 300, runs outbound only.
// Three street lines cross it to where the data cuts them, 100 m past the art's right edge, near
// enough for a vehicle of their kind on the art to run out or in: the B (bus) and the C (cable car)
// run outbound to the cut, the S (streetcar) inbound from it. Each stops 8 m short of the data's
// east edge, which is near enough to count as cut there, and 16 m short of its west edge, which is not.
const TURNED_ORIGIN = { lat: 37.79, lon: -122.4 };
const PX = 2;
const W = 400;
const H = 2000;
const STREET_Y: Record<string, number> = { B: 600, C: 1000, S: 1400 };
const STREET_CUT = W + 100;
const STREET_WEST = -200 + 16;
const STREET_EAST = STREET_CUT - 8;
const TURNED_MANIFEST: MapManifest = { width: W * PX, height: H * PX, tileSize: 512, levels: [{ scale: 1, cols: 2, rows: 8, path: "lidar/z0/{col}_{row}.jpg" }], origin: TURNED_ORIGIN, georef: [PX, 0, 0, 0, -PX, H * PX], pxPerMetre: PX };
/** Written to 7 places, so the Swift side reads the same static data the tracks here are built from. */
const at = (x: number, y: number) => {
  const p = fromMetres(TURNED_ORIGIN, x, H - y);
  return { lat: round(p.lat, 7), lon: round(p.lon, 7) };
};

function turnedStatic(): StaticData {
  const shape = (id: string, direction: Shape["direction"], ends: [number, number][], level: Shape["level"] = "metro"): Shape => ({
    id: `muni:${id}:${direction}`,
    agency: "muni",
    line: id,
    direction,
    level,
    seq: 0,
    points: ends.map(([x, y]) => [at(x, y).lat, at(x, y).lon]),
  });
  const street = (id: string, direction: Shape["direction"]): Shape => {
    const y = STREET_Y[id]!;
    return shape(id, direction, direction === "outbound" ? [[STREET_WEST, y], [STREET_EAST, y]] : [[STREET_EAST, y], [STREET_WEST, y]], "street");
  };
  const north: Stop = { id: "muni:north", agency: "muni", name: "North", level: "metro", lines: ["T"], ...at(200, -200) };
  const south: Stop = { id: "muni:south", agency: "muni", name: "South", level: "metro", lines: ["T"], ...at(200, 1750) };
  // Two stops off the T's line: one near enough to be a stop on it, one too far.
  const near: Stop = { id: "muni:near", agency: "muni", name: "Near", level: "metro", lines: ["T"], ...at(300, 600) };
  const far: Stop = { id: "muni:far", agency: "muni", name: "Far", level: "metro", lines: ["T"], ...at(60, 800) };
  const info = (id: string, mode: Mode = "metro"): LineInfo => ({ agency: "muni", line: id, name: id, mode, color: "#000000", textColor: "#ffffff", cars: mode === "metro" ? 2 : 1 });
  return {
    generatedFrom: { muni: "test", bart: "test" },
    bounds: { south: at(0, 2600).lat, north: at(0, -300).lat, west: at(-200, 0).lon, east: at(STREET_CUT, 0).lon },
    places: [
      { id: "north", name: "North", station: true, stops: [north], ...at(200, -200) },
      { id: "south", name: "South", station: true, stops: [south], ...at(200, 1750) },
      { id: "near", name: "Near", station: true, stops: [near], ...at(300, 600) },
      { id: "far", name: "Far", station: true, stops: [far], ...at(60, 800) },
    ],
    shapes: [
      shape("T", "outbound", [[200, 1800], [200, -300]]),
      shape("T", "inbound", [[200, -300], [200, 1800]]),
      shape("U", "outbound", [[300, 1800], [300, -300]]),
      street("B", "outbound"),
      street("S", "inbound"),
      street("C", "outbound"),
    ],
    lines: [info("T"), info("U"), info("B", "bus"), info("S", "streetcar"), info("C", "cablecar")],
  };
}

// A second made-up map, as in web/src/test/spacing-map.ts, for vehicles that share a track
// (web/src/motion/spacing.ts): the same frame as the turned map, 400 m by 2000 m at 2 px to the
// metre, and every line running north, up the screen, the way its feed calls "outbound" unless it
// says otherwise. The M and the L (Muni Metro, two cars) share the tunnel under x 200 from their
// terminal at y 1900 to y 800, where the M bears left to x 100 and the L right to x 300 by y 600;
// both run back south too ("inbound"). Along the M's track there as well: the Y (BART) beneath and
// the 38 bus on the street above. On x 150 the 9 bus runs both ways; the 19 bus runs up it from y 1500 to y 500,
// where it turns east, its feed calling that "inbound". The F streetcar runs up x 151, in the 9's
// lane, its feed calling it "inbound"; the E streetcar up x 154, a lane of its own. The X bus runs
// up x 346 and the Z bus down x 350, both called "outbound": each keeps 2 m right, so both run
// along x 348, opposite ways.
const SPACING_MODES: Record<string, Mode> = { M: "metro", L: "metro", Y: "bart", F: "streetcar", E: "streetcar", "9": "bus", "19": "bus", "38": "bus", X: "bus", Z: "bus" };
const SPACING_CARS: Record<Mode, number> = { metro: 2, bart: 5, streetcar: 1, cablecar: 1, bus: 1 };
const spacingAgency = (id: string) => (id === "Y" ? "bart" : "muni");
// The tracks here are the raw ones, with no layoutTunnels: the M's northbound track lies 7.5 m west
// of its shape, a BART track 1.5 m west of its own and a bus's 2 m east. So the Y and the 38 are
// drawn where their tracks lie exactly on the M's, and only the level and the agency keep them apart.
const BART_X = 194;
const BUS_38_X = 190.5;

function spacingStatic(): StaticData {
  type Pts = [number, number][];
  const shape = (id: string, direction: Shape["direction"], level: Shape["level"], pts: Pts): Shape => ({
    id: `${spacingAgency(id)}:${id}:${direction}`,
    agency: spacingAgency(id),
    line: id,
    direction,
    level,
    seq: 0,
    points: pts.map(([x, y]) => [at(x, y).lat, at(x, y).lon]),
  });
  const both = (id: string, level: Shape["level"], north: Pts): Shape[] => [shape(id, "outbound", level, north), shape(id, "inbound", level, [...north].reverse())];
  const info = (id: string): LineInfo => ({ agency: spacingAgency(id), line: id, name: id, mode: SPACING_MODES[id]!, color: "#000000", textColor: "#ffffff", cars: SPACING_CARS[SPACING_MODES[id]!] });
  return {
    generatedFrom: { muni: "test", bart: "test" },
    // Wider than the art all round: no track is cut where a run here goes.
    bounds: { south: at(0, 2600).lat, north: at(0, -600).lat, west: at(-200, 0).lon, east: at(600, 0).lon },
    places: [],
    shapes: [
      ...both("M", "metro", [[200, 1900], [200, 800], [100, 600], [100, 100]]),
      ...both("L", "metro", [[200, 1900], [200, 800], [300, 600], [300, 100]]),
      ...both("Y", "bart", [[BART_X, 1900], [BART_X, 100]]),
      ...both("9", "street", [[150, 1900], [150, 100]]),
      shape("19", "inbound", "street", [[150, 1500], [150, 500], [400, 500]]),
      shape("F", "inbound", "street", [[151, 1900], [151, 100]]),
      shape("E", "outbound", "street", [[154, 1900], [154, 100]]),
      shape("38", "outbound", "street", [[BUS_38_X, 1900], [BUS_38_X, 100]]),
      shape("X", "outbound", "street", [[346, 1900], [346, 100]]),
      shape("Z", "outbound", "street", [[350, 100], [350, 1900]]),
    ],
    lines: ["M", "L", "Y", "9", "19", "F", "E", "38", "X", "Z"].map(info),
  };
}

interface World {
  staticData: StaticData;
  manifest: MapManifest;
  drawn: Rect[] | null;
  tracks: Tracks;
  modeOf: (v: Vehicle) => Mode;
}

function world(staticData: StaticData, manifest: MapManifest, drawn: Rect[] | null): World {
  const lines = new Map<string, LineInfo>(staticData.lines.map((l) => [`${l.agency}:${l.line}`, l]));
  return { staticData, manifest, drawn, tracks: new Tracks(staticData, manifest), modeOf: (v) => modeOf(v, lines.get(`${v.agency}:${v.line}`)) };
}

const trackOf = (w: World, agency: string, id: string, direction: string): LineTrack => {
  const lt = w.tracks.all.find((l) => l.agency === agency && l.line === id && l.direction === direction);
  if (!lt) throw new Error(`no ${agency} ${id} ${direction} track`);
  return lt;
};

// ---------- tracks ----------

function trackCases(w: World) {
  return w.tracks.all.map((lt) => {
    const t = lt.track;
    // Before the start, a place along it, and past the end, where it carries on straight.
    const places = [-30, t.length * 0.42, t.length + 30].map(px);
    const m = round(t.metres * 0.37, 3);
    return {
      key: `${lt.agency}:${lt.line}:${lt.direction}`,
      metres: round(lt.ground.length, 3),
      length: px(t.length),
      open: line([lt.open.start, lt.open.end]),
      stretches: line(lt.stretches.map((x) => [w.staticData.shapes.indexOf(x.shape), x.level, round(x.from, 3), round(x.to, 3)])),
      sAt: line([m, px(t.sAt(m))]),
      at: places.map((s) => {
        const p = t.pointAt(s);
        const g = w.tracks.groundAt(lt, s);
        return line([s, px(p.x), px(p.y), deg(t.angleAt(s)), deg(t.angleAt(s, 19)), round(t.metresAt(s), 3), w.tracks.levelAt(lt, s), round(g.lat, 7), round(g.lon, 7)]);
      }),
    };
  });
}

/** Track.locate and carPositions on one long track with bends. */
function trackGeometry(w: World, lt: LineTrack) {
  const t = lt.track;
  const mid = t.pointAt(t.length * 0.4);
  const points = [
    { x: px(mid.x + 40), y: px(mid.y - 25) },
    { x: px(mid.x - 300), y: px(mid.y + 120) },
    { x: px(t.pointAt(0).x - 80), y: px(t.pointAt(0).y) },
  ];
  const ranges: [number, number][] = [
    [0, px(t.length)],
    [px(t.length * 0.5), px(t.length * 0.9)],
  ];
  const locate = points.flatMap((p) =>
    ranges.map(([from, to]) => {
      const on = t.locate(p, from, to);
      return line([p.x, p.y, from, to, px(on.s), px(on.offset)]);
    }),
  );
  const cars = [
    { leadS: px(t.length * 0.3), cars: 3, lengths: [19, 19, 19] },
    { leadS: px(t.length * 0.62), cars: 4, lengths: [18, 15.65] },
    { leadS: 20, cars: 2, lengths: [30] },
  ].map((c) => ({ leadS: c.leadS, cars: c.cars, lengths: line(c.lengths), at: line(carPositions(t, c.leadS, c.cars, c.lengths).map((p) => [px(p.x), px(p.y), deg(p.angle)])) }));
  return { track: w.tracks.all.indexOf(lt), locate, cars };
}

function locateCases(w: World, snap: Snapshot) {
  return snap.vehicles.map((v) => {
    const at = w.tracks.locateVehicle(v);
    return line([v.id, at ? w.tracks.all.indexOf(at.lineTrack) : -1, at ? px(at.s) : null]);
  });
}

function planCases(w: World, snap: Snapshot) {
  const out: unknown[] = [];
  for (const trip of snap.trips) {
    const v = snap.vehicles.find((x) => x.tripId === trip.tripId);
    const at = v && w.tracks.locateVehicle(v);
    if (!at) continue;
    const stops = w.tracks.planStops(at.lineTrack, trip.stops);
    out.push({ tripId: trip.tripId, track: w.tracks.all.indexOf(at.lineTrack), stops: line(stops.map((x) => [px(x.s), x.arrive - snap.generatedAt, x.depart - snap.generatedAt])) });
  }
  return out;
}

// ---------- one vehicle through time ----------

const T0 = 1_797_128_400;

type Step =
  | { fix: [metres: number, t: number] }
  | { plan: [metres: number, arrive: number, depart: number, cruise?: number, guess?: true][] }
  | { start: number }
  | { runOn: [pastEndPx: number, mps: number, now: number] }
  | { at: number[] }
  | { check: "shownAt" | "planEnd" | "pace" };

/** Times from a to b, inclusive, every `step` seconds. Steps are sixteenths of a second or whole multiples of them. */
function times(a: number, b: number, step = 1): number[] {
  const out: number[] = [];
  for (let k = 0; a + k * step <= b; k++) out.push(a + k * step);
  return out;
}

function motionCase(name: string, track: Track, trackIndex: number, mode: Mode, reducedMotion: boolean, steps: Step[]) {
  const motion = new VehicleMotion(track, mode, { reducedMotion });
  const s = (metres: number) => px(track.sAt(metres));
  const calls: OneLine[] = [];
  for (const step of steps) {
    if ("fix" in step) {
      const [m, t] = step.fix;
      motion.setFix(s(m), T0 + t);
      calls.push(line(["fix", s(m), t]));
    } else if ("plan" in step) {
      const stops: PlanStop[] = step.plan.map(([m, arrive, depart, cruise, guess]) => ({ s: s(m), arrive: T0 + arrive, depart: T0 + depart, ...(cruise === undefined ? {} : { cruise }), ...(guess ? { guess } : {}) }));
      motion.setPlan(stops);
      calls.push(line(["plan", step.plan.map(([m, arrive, depart, cruise, guess]) => [s(m), arrive, depart, cruise ?? null, ...(guess ? [true] : [])])]));
    } else if ("start" in step) {
      motion.startFrom(s(step.start));
      calls.push(line(["start", s(step.start)]));
    } else if ("runOn" in step) {
      const [past, mps, now] = step.runOn;
      const to = px(track.length + past);
      motion.runOn(to, mps, T0 + now);
      calls.push(line(["runOn", to, mps, now]));
    } else if ("at" in step) {
      for (const t of step.at) {
        const r = motion.at(T0 + t);
        calls.push(line(["at", t, px(r.s), share(r.speed), share(r.alpha), r.hidden]));
      }
    } else if (step.check === "pace") {
      const pace = motion.pace;
      calls.push(line(["pace", pace === null ? null : share(pace.mps), pace === null ? null : pace.sec]));
    } else if (step.check === "shownAt") {
      calls.push(line(["shownAt", motion.shownAt === null ? null : px(motion.shownAt)]));
    } else {
      calls.push(line(["planEnd", motion.planEnd === null ? null : motion.planEnd - T0]));
    }
  }
  return { name, track: trackIndex, mode, reducedMotion, t0: T0, calls };
}

// No call here asks for the same instant twice with a new fix or plan in between. The engine then
// compares where the vehicle is with where it just was, two numbers that differ only by rounding,
// to decide whether the speed cap held it back, and the speed it reports goes either way. Frames
// come at rising times, so the page never does this.
function motionCases(w: World) {
  const n = trackOf(w, "muni", "N", "outbound");
  const yellow = trackOf(w, "bart", "Yellow", "outbound");
  const f = trackOf(w, "muni", "F", "outbound");
  const run = (name: string, lt: LineTrack, mode: Mode, steps: Step[], reducedMotion = false) => motionCase(name, lt.track, w.tracks.all.indexOf(lt), mode, reducedMotion, steps);
  const end = n.track.metres;
  return [
    run("a first fix: it stands at it", n, "metro", [{ at: [0] }, { fix: [2000, 0] }, { at: [0, 1, 5, 30] }, { check: "shownAt" }, { check: "planEnd" }]),
    run("a fix ahead is chased: eased, and no faster than the speed cap", n, "metro", [
      { fix: [2000, 0] },
      { at: times(0, 5) },
      { fix: [2120, 15] },
      { at: times(15, 25, 0.5) },
      // 680 m on: over the fade's limit, but caught up within a minute at the cap, so it slides.
      { fix: [2800, 30] },
      { at: times(30, 70, 2) },
    ]),
    run("a small step back is held: never backwards", n, "metro", [{ fix: [2000, 0] }, { at: times(0, 2) }, { fix: [1960, 15] }, { at: times(15, 21) }, { fix: [2010, 30] }, { at: times(30, 36) }]),
    run("a large correction crossfades, back and then forward", n, "metro", [
      { fix: [2000, 0] },
      { at: [0, 1] },
      { fix: [1000, 15] },
      { at: [...times(15, 15.5, 1 / 16), 16, 17] },
      { fix: [3500, 30] },
      { at: [...times(30, 30.5, 1 / 16), 31, 40] },
    ]),
    // Frames half a second apart, as when a tab comes back from the background: none comes during the
    // fade, so the frame after it puts the train where it lands, not a speed cap's step on from where it was.
    run("a large correction forward with no frame during its fade lands where the fix puts it", n, "metro", [{ fix: [1000, 0] }, { at: [0, 0.5, 1] }, { fix: [3500, 15] }, { at: [15, 15.5, 16, 16.5] }]),
    run("a plan with stops and dwell, the last one too far to reach on time", n, "metro", [
      { fix: [1000, 0] },
      { plan: [[1400, 40, 60], [2000, 100, 120], [5000, 150, 150]] },
      { at: times(0, 300, 2) },
      { check: "planEnd" },
    ]),
    run("a new plan with no new fix never sends it back", n, "metro", [
      { fix: [1000, 0] },
      { plan: [[1400, 40, 60], [2000, 100, 120]] },
      { at: times(0, 30, 2) },
      // The first stop drops out of the predictions and the next comes later.
      { plan: [[2000, 130, 150]] },
      { at: times(31, 60, 1) },
      // And then it comes sooner than the vehicle can make.
      { plan: [[2000, 70, 80], [2600, 100, 100]] },
      { at: times(61, 111, 2) },
    ]),
    run("a stop it stands at, and one just ahead it was due at already", n, "metro", [
      { fix: [1000, 10] },
      { plan: [[990, 0, 30], [1500, 60, 60]] },
      { at: times(10, 40, 2) },
      { fix: [1492, 60] },
      { plan: [[1500, 55, 80], [2000, 120, 120]] },
      { at: times(60, 100, 2) },
    ]),
    run("a stale fix hides it", n, "metro", [{ fix: [2000, 0] }, { at: [590, 599.5, 600, 600.5, 601] }]),
    run("startFrom: it runs up to its first fix", f, "streetcar", [{ start: 1500 }, { fix: [2000, 0] }, { start: 100 }, { at: times(0, 50) }, { start: 100 }, { at: [51] }]),
    run(
      "reduced motion: a step every three seconds, and a jump with no fade",
      n,
      "metro",
      [{ fix: [2000, 0] }, { plan: [[2600, 60, 80]] }, { at: times(0, 12, 0.5) }, { fix: [1000, 15] }, { at: times(15, 21, 0.5) }, { fix: [1100, 30] }, { at: times(30, 36, 0.5) }],
      true,
    ),
    run("runOn: past its last stop and off the end of the track", n, "metro", [
      { fix: [end - 400, 0] },
      { plan: [[end - 200, 20, 30]] },
      { at: times(0, 10) },
      { runOn: [150, 12.6, 10] },
      { check: "planEnd" },
      { at: times(11, 81, 2) },
      { check: "shownAt" },
      { runOn: [-500, 12.6, 81] },
      { check: "planEnd" },
    ]),
    // Gliding at 6.7 m/s, its pace from two fixes, on a guess (as Fleet's glide() makes it) to 933 m
    // on at 140 s. Its next fix, come in 20 s late, has it 300 m on: it stood 40 s of the 90. Held,
    // never back and with no fade, until its new plan, at 3.3 m/s, comes up to it.
    run("a vehicle with no trip run on by a guess, then fixed far behind it: held, and on again once its plan passes it", n, "metro", [
      { fix: [1000, -90] },
      { check: "pace" },
      { fix: [1600, 0] },
      { check: "pace" },
      { plan: [[1600 + (600 / 90) * 140, 140, 140, 600 / 90, true]] },
      { at: times(0, 110, 2) },
      { fix: [1900, 90] },
      { check: "pace" },
      { plan: [[1900 + (300 / 90) * 140, 230, 230, 300 / 90, true]] },
      { at: times(110.5, 240, 1.5) },
      // Back along the track: 0. Too soon after the one before, and faster than the cap: none.
      { fix: [1880, 180] },
      { check: "pace" },
      { fix: [1890, 183] },
      { check: "pace" },
      { fix: [3890, 273] },
      { check: "pace" },
    ]),
    // As 2088 was: standing at its trip's stop from 36 s; at 46 s its trip drops out and a fix from
    // 25 s glides it on at 3.11 m/s, about 190 m behind where it is drawn. Held, with no fade and never
    // back, until its plan comes up to it after 62 s (more than ABSORB_SEC), then on to its glide's end.
    run("a vehicle its trip ran on, then fixed 190 m behind it with no trip: held, not faded, and on again once its plan passes it", n, "metro", [
      { fix: [1700, 0] },
      { plan: [[2060, 36, 400]] },
      { at: times(0, 46, 2) },
      { fix: [1801.5, 25] },
      { plan: [[2080, 25 + (2080 - 1801.5) / 3.11, 25 + (2080 - 1801.5) / 3.11, 3.11, true]] },
      { at: times(46, 150, 1.5) },
    ]),
    // Standing at a station, its plan having it leave 75 s after its fix: by its next fix, at the
    // station again and now leaving at 400 s, its plan has run it 99 m on. Held there from 90 s and
    // eased back from 180 s. At 230 s, during the ease: a fix 20 m short of the station, which it
    // eases back to from where it is drawn; or a plan that leaves at 240 s, which it waits for where
    // it is drawn and goes on with once it comes up to it.
    ...(
      [
        ["a fix behind where it is drawn lands while it eases back after a hold: it eases back to that", [{ fix: [980, 230] }, { plan: [[980, 230, 600]] }]],
        ["its plan sets off while it eases back after a hold: it waits where it is drawn, and goes on with its plan once that comes up to it", [{ fix: [1000, 230] }, { plan: [[1000, 230, 240], [1800, 310, 340]] }]],
      ] as [string, Step[]][]
    ).map(([name, mid]) =>
      run(name, n, "metro", [
        { fix: [1000, 0] },
        { plan: [[1000, 0, 75], [1800, 145, 175]] },
        { at: times(0, 90, 3) },
        { fix: [1000, 90] },
        { plan: [[1000, 90, 400]] },
        { at: times(90, 230, 2) },
        ...mid,
        { at: times(230, 400, 1.5) },
      ]),
    ),
    // Standing at its one fix until a second, 630 m on from 10 s before, gives it a pace of 7 m/s and
    // a glide to 980 m on from that fix at 130 s: 805 m behind where that plan has it now. It glides
    // from where it is drawn to that stop, no faster than twice its pace and with no fade, getting
    // there about 10 s late. Then a fix that runs on to its stop sooner than even its cap could get
    // it there within ABSORB_SEC: that one fades.
    run("a vehicle with no trip drawn behind its glide plan glides from where it is drawn at no more than twice its pace, late if it must be; one even its speed cap would get there over ABSORB_SEC late fades", n, "metro", [
      { fix: [1000, -100] },
      { at: times(0, 15, 5) },
      { fix: [1630, -10] },
      { plan: [[1630 + 980, 130, 130, 7, true]] },
      { at: times(15, 140, 2.5) },
      { fix: [4400, 140] },
      { plan: [[4400 + 7 * 30, 170, 170, 7, true]] },
      { at: times(145, 146, 0.05) },
      { at: times(146.5, 160, 0.5) },
    ]),
    // A bus at 6.7 m/s, 0.6 of its 11.1 m/s cap, 1000 m behind its glide plan: twice its pace is over
    // its cap, which gets it there about 20 s late, within ABSORB_SEC. It slides there at its cap.
    run("a bus at 0.6 of its speed cap drawn behind its glide plan slides there at its cap, with no fade", n, "bus", [
      { fix: [1000, -100] },
      { at: times(0, 15, 5) },
      { fix: [1500, 5] },
      { plan: [[2500, 130, 130, 6.7, true]] },
      { at: times(15, 170, 2.5) },
    ]),
    run("a new fix while it is moving keeps it moving, speeding up or slowing down", yellow, "bart", [
      { fix: [1000, 0] },
      { plan: [[4000, 200, 200]] },
      { at: times(0, 20) },
      { fix: [1300, 20] },
      { at: times(20.5, 40, 0.5) },
      { fix: [1900, 40] },
      { plan: [[2000, 60, 90], [4000, 200, 200]] },
      { at: times(41, 100, 1) },
      // A stop so near that it cannot brake in time from this speed: it starts again from rest.
      { fix: [2300, 100] },
      { plan: [[2330, 104, 110], [4000, 200, 200]] },
      { at: times(101, 130, 1) },
    ]),
  ];
}

// ---------- the animation clock ----------

function clockCases() {
  const run = (rebaseSec: number | undefined, ticks: [target: number, real: number][]) => {
    let k = 0;
    const clock = new MotionClock(
      () => ticks[k]![0],
      rebaseSec,
      () => ticks[k]![1],
    );
    const calls = ticks.map(([target, real], i) => {
      k = i;
      return line([target, real, round(clock.now(), 6)]);
    });
    return { rebaseSec: rebaseSec ?? null, calls };
  };
  return [
    // Ahead and behind by less than the slew allows, by more, a jump over the rebase limit, and a real clock that stands still.
    run(undefined, [[1000, 5], [1000.26, 5.25], [1000.75, 5.75], [1001.5, 6.25], [1001.5, 6.75], [999, 7.25], [999.5, 7.25], [1003.5, 9.25], [1003.75, 9.5]]),
    run(0.5, [[50, 1], [51.75, 2], [52.5, 3], [52.5, 2.5], [55, 5]]),
  ];
}

// ---------- the fleet ----------

type Source = Snapshot | { file: string; index?: number };

interface FleetRun {
  name: string;
  world: "corridor" | "turned" | "spacing";
  reducedMotion?: boolean;
  snapshots: Source[];
  /** [seconds after the first snapshot's generatedAt, place in snapshots], in time order. */
  updates: [number, number][];
  until: number;
  /** A frame every this many sixteenths of a second, and at each sixteenth of the first half second after an update. */
  every: number;
  /** Whether a frame, this many sixteenths after the last update (made `at` seconds in), is written out in full. */
  full: (since: number, at: number) => boolean;
}

function fleetCase(w: World, run: FleetRun) {
  const loaded = new Map<string, unknown>();
  const load = (s: Source): Snapshot => {
    if (!("file" in s)) return s;
    if (!loaded.has(s.file)) loaded.set(s.file, read(s.file));
    const data = loaded.get(s.file);
    return (s.index === undefined ? data : (data as Snapshot[])[s.index]) as Snapshot;
  };
  const snaps = run.snapshots.map(load);
  const t0 = snaps[run.updates[0]![1]]!.generatedAt;
  const fleet = new Fleet(w.tracks, w.manifest, { modeOf: w.modeOf, reducedMotion: run.reducedMotion, drawn: w.drawn });
  const vehicles: string[] = [];
  const idOf = (id: string) => {
    if (!vehicles.includes(id)) vehicles.push(id);
    return vehicles.indexOf(id);
  };
  const row = (i: FleetItem) => {
    const p = i.placement;
    const track = i.track ? w.tracks.all.findIndex((l) => l.track === i.track) : -1;
    const code = VIEWS.indexOf(p.view) + 4 * LEVELS.indexOf(p.level) + (i.ghost ? 16 : 0);
    return [idOf(i.vehicle.id), track, code, px(p.x), px(p.y), deg(p.screenAngle), i.s === undefined ? null : px(i.s), share(i.alpha), share(i.presence), round(i.vehicle.lat, 6), round(i.vehicle.lon, 6), p.lane];
  };
  const calls: unknown[] = [];
  run.updates.forEach(([at, index], u) => {
    fleet.update(snaps[index]!);
    calls.push(index);
    // In sixteenths of a second, so every time is exact.
    const from = at * 16;
    const end = (run.updates[u + 1]?.[0] ?? run.until) * 16;
    const ticks = new Set<number>([0, 1, 2, 3, 4, 5, 6, 7].map((k) => from + k).filter((k) => k < end));
    for (let k = Math.ceil(from / run.every) * run.every; k < end; k += run.every) ticks.add(k);
    for (const k of [...ticks].sort((a, b) => a - b)) {
      const items = fleet.frame(t0 + k / 16);
      const sum = (of: (i: FleetItem) => number) => items.reduce((a, i) => a + of(i), 0);
      const digest = [k / 16, items.length, px(sum((i) => i.placement.x)), px(sum((i) => i.placement.y)), share(sum((i) => i.alpha * i.presence))];
      calls.push(line(run.full(k - from, at) ? [...digest, items.map(row)] : digest));
    }
  });
  return { name: run.name, world: run.world, reducedMotion: run.reducedMotion ?? false, t0, snapshots: run.snapshots.map((s) => ("file" in s ? line(s) : { ...s, vehicles: s.vehicles.map(line), trips: s.trips.map(line) })), vehicles, calls };
}

const SEC = 16;
/** Full frames at these many seconds after each update. */
const fullAt = (...seconds: number[]) => {
  const ticks = new Set(seconds.map((s) => s * SEC));
  return (since: number) => ticks.has(since);
};

function fleetRuns(corridor: World, turned: World, spacing: World): unknown[] {
  const live = read<Snapshot[]>(METRO_LIVE);
  const liveT0 = live[0]!.generatedAt;
  const liveRefs: Source[] = live.map((_, index) => ({ file: METRO_LIVE, index }));
  const liveUpdates = live.map((s, i): [number, number] => [s.generatedAt - liveT0, i]);

  // ----- made-up feeds on the turned map -----
  const T = T0;
  const snap = (dt: number, vehicles: Vehicle[], trips: TripPrediction[] = []): Snapshot => ({
    generatedAt: T + dt,
    vehicles,
    trips,
    stale: { muni: false, bart: false },
    fetchedAt: { muniPositions: T, muniTrips: T, bart: T },
  });
  /** A train the feed puts at height y on a line, saying it runs `direction`. */
  const train = (id: string, direction: Vehicle["direction"], y: number, fixTime: number, o: Partial<Vehicle> = {}): Vehicle => ({
    id: "muni:1",
    agency: "muni",
    line: id,
    headsign: "",
    label: "",
    direction,
    bearing: null,
    cars: 2,
    source: "gps",
    fixTime: T + fixTime,
    tripId: "trip",
    ...at(id === "T" ? 200 : 300, y),
    ...o,
  });
  /** A one-car street vehicle with no trip, x metres along its street. */
  const car = (id: string, direction: Vehicle["direction"], x: number, fixTime: number): Vehicle => ({ ...train(id, direction, 0, fixTime), id: `muni:${id}`, cars: 1, tripId: null, ...at(x, STREET_Y[id]!) });
  const trip = (direction: TripPrediction["direction"], ...stops: [stopId: string, arrive: number, depart: number][]): TripPrediction => ({
    tripId: "trip",
    agency: "muni",
    line: "T",
    headsign: "",
    direction,
    vehicleId: "muni:1",
    vehicleOnTrip: true,
    stops: stops.map(([stopId, arrive, depart]) => ({ stopId: `muni:${stopId}`, placeId: stopId, arrive: T + arrive, depart: T + depart })),
  });
  /** A feed as a function of time, sampled every 15 s as the page polls it. */
  const feed = (until: number, of: (dt: number) => Snapshot): { snapshots: Snapshot[]; updates: [number, number][] } => {
    const snapshots: Snapshot[] = [];
    for (let dt = 0; dt < until; dt += 15) snapshots.push(of(dt));
    return { snapshots, updates: snapshots.map((_, i): [number, number] => [i * 15, i]) };
  };
  const madeUp = (name: string, until: number, of: (dt: number) => Snapshot, o: Partial<FleetRun> = {}): FleetRun => ({
    name,
    world: "turned",
    ...feed(until, of),
    until,
    every: 8,
    full: fullAt(0, 0.125, 0.3125, 1, 8, 12),
    ...o,
  });
  // "Inbound" to the terminal at y 1800, and in fact on its way back north: each fix is back along the inbound track.
  const turnedFeed = (dt: number) => snap(dt, [dt < 30 ? train("T", "inbound", 1700, -60) : dt < 120 ? train("T", "inbound", 1400, 20) : train("T", "inbound", 800, 110)]);
  const toNorth = trip("outbound", ["north", 10, 300]);

  // ----- made-up feeds on the corridor -----
  const tubeIn = trackOf(corridor, "bart", "Yellow", "outbound"); // runs in from the bay
  const mouth = TUBE_MOUTHS[0]!.mouth;
  const inland = corridor.tracks.locateVehicle({ ...bartTrain(mouth, liveT0), line: "Yellow", direction: "outbound" });
  if (!inland || inland.lineTrack !== tubeIn) throw new Error("the tube mouth is not on the Yellow line's track in from the bay");
  // 250 m inland of the mouth, to 6 places as a feed gives it.
  const here = corridor.tracks.groundAt(tubeIn, tubeIn.track.sAt(tubeIn.track.metresAt(inland.s) + 250));
  const bart = (dt: number, vehicles: Vehicle[]): Snapshot => ({
    generatedAt: liveT0 + dt,
    vehicles,
    trips: [],
    stale: { muni: false, bart: false },
    fetchedAt: { muniPositions: liveT0, muniTrips: liveT0, bart: liveT0 + dt },
  });
  const tubeTrain = { ...bartTrain({ lat: round(here.lat, 6), lon: round(here.lon, 6) }, liveT0 + 15), line: "Yellow", direction: "outbound" as const };
  /** A vehicle the feed puts `metres` along a line's track, to 6 places as a feed gives it. */
  const onTrack = (id: string, lt: LineTrack, metres: number, fixTime: number): Vehicle => {
    const p = corridor.tracks.groundAt(lt, lt.track.sAt(metres));
    return { id, agency: "muni", line: lt.line, headsign: "", label: "", direction: lt.direction, bearing: null, cars: 2, source: "gps", fixTime: liveT0 + fixTime, tripId: null, lat: round(p.lat, 6), lon: round(p.lon, 6) };
  };
  const cuts = (dt: number, vehicles: Vehicle[]): Snapshot => ({ ...bart(dt, vehicles), fetchedAt: { muniPositions: liveT0, muniTrips: liveT0, bart: null } });
  const ends = (id: string, direction: string) => {
    const lt = trackOf(corridor, "muni", id, direction);
    return { lt, metres: lt.track.metres };
  };
  // The L's cut is on the art, 46 px inside its top edge; the N's is off it; the F's is 165 px inside the bay end.
  const lOut = onTrack("muni:l-out", ends("L", "outbound").lt, ends("L", "outbound").metres - 400, -20);
  const nOut = onTrack("muni:n-out", ends("N", "outbound").lt, ends("N", "outbound").metres - 500, -20);
  const fIn = onTrack("muni:f-in", ends("F", "inbound").lt, ends("F", "inbound").metres - 200, -20);
  const kIn = onTrack("muni:k-in", ends("K", "inbound").lt, 300, 10);
  const fOut = onTrack("muni:f-out", ends("F", "outbound").lt, 150, 10);


  // ----- made-up feeds on the spacing map -----
  /** A vehicle the feed puts at (x, y) on the spacing map, on line `id`, saying it runs `direction`. */
  const spot = (n: string, id: string, direction: Vehicle["direction"], x: number, y: number, fixTime: number, o: Partial<Vehicle> = {}): Vehicle => {
    const agency = spacingAgency(id);
    return { id: `${agency}:${n}`, agency, line: id, headsign: "", label: n, direction, bearing: null, cars: SPACING_CARS[SPACING_MODES[id]!], source: "gps", fixTime: T + fixTime, tripId: null, ...at(x, y), ...o };
  };
  const spaced = (name: string, until: number, of: (dt: number) => Vehicle[], o: Partial<FleetRun> = {}): FleetRun => ({ ...madeUp(name, until, (dt) => snap(dt, of(dt))), world: "spacing", ...o });
  /** Two vehicles reported on one spot, the same fixes every snapshot for 30 s. */
  const pair = (name: string, a: Vehicle, b: Vehicle) => spaced(name, 30, () => [a, b]);

  // ----- vehicles that share a track on the corridor, where the shapes are real -----
  const mOut = trackOf(corridor, "muni", "M", "outbound");
  const nineOut = trackOf(corridor, "muni", "9", "outbound");
  const nineteenIn = trackOf(corridor, "muni", "19", "inbound");
  const bus = (id: string, lt: LineTrack, metres: number, fixTime: number): Vehicle => ({ ...onTrack(id, lt, metres, fixTime), cars: 1 });
  /** Another vehicle the feed puts on the very spot `v` is at, on line `id` and saying it runs `direction`. */
  const sameSpot = (v: Vehicle, vid: string, id: string, direction: Vehicle["direction"], cars = v.cars): Vehicle => ({ ...v, id: vid, line: id, direction, cars });
  /** Metres along its own track of where the feed puts `v`. */
  const metresOf = (v: Vehicle): number => {
    const loc = corridor.tracks.locateVehicle(v);
    if (!loc) throw new Error(`${v.id} is on no track`);
    return loc.lineTrack.track.metresAt(loc.s);
  };
  // The 9 and the 19 share 464 m of Market St, 2181 to 2645 m along the 9, where the 19 turns off.
  const nineOn = bus("muni:9-mkt", nineOut, 2300, -5);
  const nineteenOn = sameSpot(nineOn, "muni:19-mkt", "19", "inbound");
  const corridorSnap = (dt: number, vehicles: Vehicle[]): Snapshot => ({ ...bart(dt, vehicles), fetchedAt: { muniPositions: liveT0 + dt, muniTrips: liveT0, bart: liveT0 } });

  // ----- vehicles with no trip, gliding on at their pace between fixes 90 s apart -----
  /** A U train with no trip whose fixes, every 90 s from -20 s, are at heights `ys`, each reaching the feed 20 s after its time. */
  const glider = (ys: number[]) => (dt: number) => {
    const k = Math.max(0, Math.min(ys.length - 1, Math.floor(dt / 90)));
    return snap(dt, [train("U", "outbound", ys[k]!, -20 + 90 * k, { tripId: null })]);
  };
  // The two T trains in the live recording with no trip, alone.
  const tTrains = ["muni:2078", "muni:2133"];
  const tLive: Source[] = live.map((s) => ({ ...s, vehicles: s.vehicles.filter((v) => tTrains.includes(v.id)), trips: s.trips.filter((t) => tTrains.includes(t.vehicleId ?? "")) }));

  const runs: [World, FleetRun][] = [
    [
      corridor,
      {
        name: "twelve live Muni Metro snapshots, 15 s apart, as the page plays them",
        world: "corridor",
        snapshots: liveRefs,
        updates: liveUpdates,
        until: liveUpdates[liveUpdates.length - 1]![0] + 15,
        every: 4,
        full: fullAt(0, 0.3125, 1, 10),
      },
    ],
    [
      corridor,
      {
        name: "the recorded snapshot of every agency, held for 75 s",
        world: "corridor",
        snapshots: [{ file: RECORDED }],
        updates: [0, 15, 30, 45, 60].map((dt): [number, number] => [dt, 0]),
        until: 75,
        every: 8,
        // Half a second in, as everything fades in, and twice later on.
        full: (since, at) => (at === 0 && since === 8) || ((at === 15 || at === 60) && since === 14 * SEC),
      },
    ],
    [
      corridor,
      {
        name: "reduced motion: the first four live Metro snapshots",
        world: "corridor",
        reducedMotion: true,
        snapshots: liveRefs.slice(0, 4),
        updates: liveUpdates.slice(0, 4),
        until: liveUpdates[3]![0] + 15,
        every: 8,
        full: fullAt(0, 3, 9),
      },
    ],
    [
      corridor,
      {
        name: "vehicles come in and go out at the cuts on the corridor's edge: on the art, off it, and too far inside it to run over",
        world: "corridor",
        snapshots: [cuts(0, [lOut, fIn, nOut]), cuts(15, [lOut, fIn, nOut, kIn, fOut]), cuts(30, [kIn, fOut]), cuts(45, [kIn, fOut]), cuts(60, [kIn, fOut, { ...lOut, fixTime: liveT0 + 55 }])],
        updates: [[0, 0], [15, 1], [30, 2], [45, 3], [60, 4]],
        until: 75,
        every: 8,
        full: fullAt(0, 0.125, 0.3125, 1, 4, 8, 12),
      },
    ],
    [
      corridor,
      {
        name: "a BART train new to the feed just inland of the tube mouth comes up out of the bay",
        world: "corridor",
        snapshots: [bart(0, []), bart(15, [tubeTrain]), bart(30, [tubeTrain]), bart(45, [])],
        updates: [[0, 0], [15, 1], [30, 2], [45, 3]],
        until: 60,
        every: 8,
        full: fullAt(0, 0.125, 0.5, 1, 4, 8, 12),
      },
    ],
    [turned, madeUp("a train that turned round at its terminal is put on the other direction's track, and crossfades onto it", 150, turnedFeed)],
    [
      turned,
      madeUp("a train with no trip glides on at its pace between fixes 90 s apart: speeding up, steady, then stopped, and brought back to where its fixes have it", 420, glider([1700, 1600, 1300, 1000, 1000]), {
        full: fullAt(0, 5, 10),
      }),
    ],
    // Glides 600 m on from its second fix, then stands behind that for ten minutes: held where it is
    // drawn for HOLD_AHEAD_SEC (its plan will never get there), then faded back to its fix, or with
    // reduced motion jumped there.
    [turned, madeUp("a train with no trip that glides on and then stands for ten minutes is faded back to where its fixes have it", 720, glider([1700, 1100, 1050, 1050, 1050, 1050, 1050, 1050, 1050]), { every: 16, full: fullAt(0, 5, 10) })],
    [turned, madeUp("reduced motion: a train with no trip that glides on and then stands for ten minutes jumps back to where its fixes have it", 720, glider([1700, 1100, 1050, 1050, 1050, 1050, 1050, 1050, 1050]), { every: 16, reducedMotion: true, full: fullAt(0, 6, 12) })],
    [
      turned,
      madeUp("a train with no trip that stands 40 s of 90 at a stop is held where its glide took it, never sent back, and sets off again once its new plan passes it", 300, glider([1700, 1100, 767, 167]), {
        full: fullAt(0, 5, 10),
      }),
    ],
    [
      turned,
      madeUp(
        "a train with no trip gliding near the cut its track goes out at, missing from one snapshot and back with the fix it had: it runs on out as it was, never started afresh behind",
        270,
        (dt) => (dt >= 195 && dt < 210 ? snap(dt, []) : glider([1700, 1100])(dt)),
        { full: fullAt(0, 5, 10) },
      ),
    ],
    [
      turned,
      madeUp("a train whose trip's only stop on its track is behind it glides on at its pace, as one with no trip does", 200, (dt) =>
        snap(dt, [dt < 90 ? train("T", "outbound", 1500, -20) : train("T", "outbound", 1000, 70)], [trip("outbound", ["south", -60, -50])]),
      ),
    ],
    [
      turned,
      madeUp(
        "a train with no trip that drops out of the feed near the cut while still gliding runs on out from where it is drawn at the speed it is going, never braking to a stop",
        270,
        (dt) => (dt >= 195 && dt < 210 ? snap(dt, []) : glider([1700, 1100, 500])(dt)),
        { full: fullAt(0, 5, 10) },
      ),
    ],
    [
      corridor,
      {
        name: "the two T trains with no trip in the live Muni Metro snapshots, alone, glide on between their fixes",
        world: "corridor",
        snapshots: tLive,
        updates: liveUpdates,
        until: liveUpdates[liveUpdates.length - 1]![0] + 15,
        every: 4,
        full: fullAt(0, 1, 5, 10),
      },
    ],
    [turned, madeUp("reduced motion: the train that turned round", 60, turnedFeed, { reducedMotion: true, full: fullAt(0, 3, 6, 9, 12) })],
    [
      turned,
      madeUp("a train missing from one snapshot stands, and is eased on when it is back", 60, (dt) =>
        snap(dt, dt >= 15 && dt < 30 ? [] : [dt < 15 ? train("T", "outbound", 1000, -10) : train("T", "outbound", 900, 25)]),
      ),
    ],
    [
      turned,
      madeUp("a train that drops out of the feed near the cut runs on out over the art's edge, and starts afresh when it is back", 105, (dt) =>
        snap(dt, dt >= 30 && dt < 75 ? [] : [dt < 30 ? train("T", "outbound", 300, -5) : train("T", "outbound", 250, 70)]),
      ),
    ],
    [turned, madeUp("a train new to the feed near the cut it comes in at runs in from the art's edge", 60, (dt) => snap(dt, dt < 15 ? [] : [train("T", "inbound", 200, 10)]))],
    [
      turned,
      madeUp("a fix off its line: drawn where the feed puts it, its old self fading out, then back on the line", 60, (dt) =>
        snap(dt, [dt < 15 ? train("U", "outbound", 1000, -10) : dt < 30 ? { ...train("U", "outbound", 950, 10), ...at(360, 950), bearing: 300 } : train("U", "outbound", 900, 25)]),
      ),
    ],
    [
      turned,
      // 586 s old at the start: hidden for its age from 14 s, and out of the feed at 15 s.
      madeUp("a train with a stale fix leaves the feed and fades out as a ghost, then comes back", 45, (dt) => snap(dt, dt < 15 ? [train("U", "outbound", 1000, -586)] : dt < 30 ? [] : [train("U", "outbound", 900, 28)]), {
        full: fullAt(0, 0.0625, 0.125, 0.1875, 0.3125, 0.5, 1, 4, 8, 12, 14),
      }),
    ],
    [
      turned,
      // The U's fix is 600 s old at 14.25 s: it is hidden at the 14.5 s frame and has a new fix at 15 s, while it
      // is still fading out. The T's is hidden from 10 s, comes again unchanged twice, and is new at 45 s.
      madeUp("a train hidden for a stale fix fades back in from what still showed of it; the same stale fix again changes nothing", 60, (dt) =>
        snap(dt, [dt < 15 ? train("U", "outbound", 1000, -585.75) : train("U", "outbound", 950, 10), { ...(dt < 45 ? train("T", "outbound", 1200, -590) : train("T", "outbound", 1150, 40)), id: "muni:2" }]),
      ),
    ],
    [
      turned,
      madeUp("a train run on out of sight that a new fix puts back on the art arrives as a new one does", 60, (dt) =>
        dt < 30 ? snap(dt, [train("T", "outbound", 300, -30)], [toNorth]) : snap(dt, [train("T", "outbound", 250, 20)]),
      ),
    ],
    [
      turned,
      madeUp("a large correction in sight crossfades, and a bearing against the other track keeps it on its own", 60, (dt) =>
        snap(dt, [dt < 30 ? train("U", "outbound", 300, -30) : train("U", "outbound", 700, 20), { ...(dt < 30 ? train("T", "inbound", 1700, -60) : train("T", "inbound", 1400, 20)), id: "muni:2", bearing: 180 }]),
      ),
    ],
    [
      turned,
      // The bus drops out 232 m short of its cut and the cable car 112 m, each as near as its kind must be;
      // the streetcar is new 242 m in from its cut, and drops out 244 m short of the end the data does not cut,
      // where it stands. The cable car's second fix is further on than it can go in 15 s at its speed cap.
      madeUp(
        "street vehicles at a cut: a bus and a cable car drop out of the feed and run out over the art's edge, and a streetcar new to the feed runs in from it",
        75,
        (dt) =>
          snap(dt, [
            ...(dt < 30 ? [car("B", "outbound", dt < 15 ? 200 : 260, dt < 15 ? -5 : 10)] : []),
            ...(dt < 45 ? [car("C", "outbound", dt < 15 ? 300 : 380, dt < 15 ? -5 : 10)] : []),
            ...(dt < 15 || dt >= 60 ? [] : [car("S", "inbound", dt < 45 ? 250 : 60, dt < 45 ? 10 : 40)]),
          ]),
        { full: fullAt(0, 0.125, 0.3125, 1, 8, 12) },
      ),
    ],
    [
      turned,
      // Bearing 0 is north, against the inbound track it turns onto: the feed also sends 0 for no bearing, so it turns.
      madeUp("a train saying it runs outbound whose fixes run back south turns round, though its bearing is 0", 60, (dt) =>
        snap(dt, [dt < 30 ? train("T", "outbound", 1200, -10, { bearing: 0 }) : train("T", "outbound", 1500, 20, { bearing: 0 })]),
      ),
    ],
    [
      turned,
      // Nothing came for 75 s, more than GAP_SEC: the train gone from the feed near its cut stands and fades where it was.
      {
        ...madeUp("after a gap in the snapshots, a train gone from the feed near its cut stands where it was instead of running out", 120, () => snap(0, [])),
        snapshots: [snap(0, [train("T", "outbound", 300, -5)]), snap(75, [])],
        updates: [[0, 0], [75, 1]],
        full: fullAt(0, 1, 8, 12, 20, 30),
      },
    ],
    [
      turned,
      // Drawn at first, it runs out of sight over the top edge toward North; a fix back on the art crossfades it in, as new.
      madeUp(
        "a train drawn, run out of sight, and put back on the art by a new fix arrives as a new one does",
        75,
        (dt) => (dt < 45 ? snap(dt, [train("T", "outbound", 500, -1)], [toNorth]) : snap(dt, [train("T", "outbound", 250, 44)])),
        { full: fullAt(0, 0.125, 0.3125, 1, 8, 12) },
      ),
    ],
    [
      turned,
      // Far is 140 m from the line and Near 100 m. Were Far a stop, the train would be held for it at y 800.
      madeUp(
        "a train's plan takes in a stop 100 m off its line and leaves out one 140 m off it",
        45,
        (dt) => snap(dt, [train("T", "outbound", dt < 30 ? 1000 : 820, dt < 30 ? -10 : 25)], [trip("outbound", ["far", 25, 200], ["near", 70, 90], ["north", 300, 320])]),
        { full: fullAt(0, 1, 4, 8, 12) },
      ),
    ],
    // ----- vehicles that share a track: spacing.ts -----
    [spacing, pair("two Metro trains reported on one spot sit one behind the other, the follower's nose a margin behind the leader's tail", spot("1", "M", "outbound", 200, 1200, -5), spot("2", "M", "outbound", 200, 1200, -5))],
    [
      spacing,
      { ...pair("reduced motion: two Metro trains reported on one spot", spot("1", "M", "outbound", 200, 1200, -5), spot("2", "M", "outbound", 200, 1200, -5)), reducedMotion: true, full: fullAt(0, 3, 6, 9, 12) },
    ],
    [
      spacing,
      spaced("the M and the L keep their order and their gap through the tunnel they share, and part freely past the junction", 120, (dt) =>
        dt < 15 ? [spot("1", "M", "outbound", 200, 1000, -5), spot("2", "L", "outbound", 200, 1010, -5)] : [spot("1", "M", "outbound", 100, 300, 10), spot("2", "L", "outbound", 300, 300, 10)],
      ),
    ],
    [
      spacing,
      // Southbound the branches join at y 800. The M stands 15 m past the join; the L comes down its branch, its fix past the M.
      spaced("a train coming onto the shared track from its branch is held short of the junction behind one already past it", 45, (dt) => [
        spot("1", "M", "inbound", 200, 815, dt - 5),
        dt < 15 ? spot("2", "L", "inbound", 300, 300, -5) : spot("2", "L", "inbound", 200, 1000, dt - 5),
      ]),
    ],
    [
      spacing,
      // Southbound, the M and the L both 500 m up their branches, then both reported 500 m past the join at y 800.
      spaced("two trains reaching the join together from both branches go onto the shared track one at a time, the second waiting short of it", 90, (dt) =>
        dt < 15 ? [spot("1", "M", "inbound", 100, 300, -5), spot("2", "L", "inbound", 300, 300, -5)] : [spot("1", "M", "inbound", 200, 1300, 10), spot("2", "L", "inbound", 200, 1300, 10)],
      ),
    ],
    [
      spacing,
      // The M stands at y 1000. The L runs up behind it, a fix 200 m on every 15 s, until its fix is on top of the M.
      spaced("a faster train behind another is slowed and held the gap behind it", 90, (dt) => [spot("1", "M", "outbound", 200, 1000, dt - 5), spot("2", "L", "outbound", 200, 1600 - 200 * Math.min(3, Math.floor(dt / 15)), dt - 5)]),
    ],
    [spacing, pair("a bus and the streetcar in its lane reported on one spot: the streetcar the bus's length behind", spot("1", "9", "outbound", 150, 1000, -5), spot("2", "F", "inbound", 151, 1000, -5))],
    [spacing, pair("two bus routes on one street reported on one spot, their feeds calling opposite directions", spot("1", "9", "outbound", 150, 1000, -5), spot("2", "19", "inbound", 150, 1000, -5))],
    [
      spacing,
      spaced("a train new to the feed reported just ahead of one already drawn goes in behind it", 45, (dt) => [spot("5", "M", "outbound", 200, 1200, dt - 5), ...(dt >= 15 ? [spot("1", "L", "outbound", 200, 1190, dt - 5)] : [])]),
    ],
    [
      spacing,
      // The L is 300 m ahead, then a correction puts it 10 m behind the M, far enough to crossfade; its bearing keeps it northbound.
      spaced("a train that a correction crossfades back to just behind another lands the gap behind it", 90, (dt) => [
        dt < 45 ? spot("1", "M", "outbound", 200, 1200, dt - 5) : spot("1", "M", "outbound", 200, 900, dt - 5),
        dt < 15 ? spot("2", "L", "outbound", 200, 900, -5, { bearing: 10 }) : spot("2", "L", "outbound", 200, 1210, 10, { bearing: 10 }),
      ]),
    ],
    ...[300, 70].map((past): [World, FleetRun] => [
      spacing,
      // The M's fix never changes; the L behind it is reported `past` metres past it from 15 s on, a fresh fix every snapshot.
      // A frame every eighth of a second, so that frames come during the fade past it (FADE_SEC).
      spaced(
        `a train held 30 s behind a stuck one that the feed has ${past} m past it fades out and in past it, never gliding through`,
        105,
        (dt) => [spot("1", "M", "outbound", 200, 1200, -10), dt < 15 ? spot("2", "L", "outbound", 200, 1300, -10) : spot("2", "L", "outbound", 200, 1200 - past, dt - 5)],
        { every: 2 },
      ),
    ]),
    [
      spacing,
      // The M "1" is stuck at y 1200; the M "3" stands at y 1150 with fresh fixes; the M "2" comes up behind "1", its fix
      // put at y 1130 from 15 s on. Where it would land, held back by "3", is only 10 m past "1": it waits behind "1".
      spaced(
        "a train held behind a stuck one is not let past it when another train up ahead leaves no room to land between them",
        75,
        (dt) => [
          spot("1", "M", "outbound", 200, 1200, -10),
          spot("3", "M", "outbound", 200, 1150, dt - 5),
          dt < 15 ? spot("2", "M", "outbound", 200, 1300, -10) : spot("2", "M", "outbound", 200, 1130, dt - 5),
        ],
        { full: fullAt(0, 0.125, 1, 8, 12) },
      ),
    ],
    [
      spacing,
      // Both 19s reported at its first stop, at y 1500, where its track starts; from 15 s on the first is reported 50 m on.
      spaced("two buses at the first stop of their route: the second waits unseen at the start of its track, then fades in as the first pulls away", 45, (dt) => [
        dt < 15 ? spot("1", "19", "inbound", 150, 1500, -5) : spot("1", "19", "inbound", 150, 1450, dt - 5),
        spot("2", "19", "inbound", 150, 1500, -5),
      ]),
    ],
    [
      spacing,
      // The M runs up the tunnel at its speed cap after a fix 500 m on; at 30 s the feed puts it off its line, 180 m east.
      spaced(
        "a train the feed puts off its line while it runs fades out where it was last drawn, standing, and in where the feed has it",
        45,
        (dt) => [dt < 15 ? spot("1", "M", "outbound", 200, 1500, -5) : dt < 30 ? spot("1", "M", "outbound", 200, 1000, dt - 5) : spot("1", "M", "outbound", 380, 1000, dt - 5)],
        { every: 2 },
      ),
    ],
    // Ids that order one way as text and the other as numbers: "muni:10" comes first, as the page compares them.
    [spacing, pair("two Metro trains reported on one spot whose ids order differently as text and as numbers: the lower as text leads", spot("10", "M", "outbound", 200, 1200, -5), spot("9", "M", "outbound", 200, 1200, -5))],
    [spacing, pair("not held: a bus and a streetcar on rails 4 m over, in a lane of their own", spot("1", "9", "outbound", 150, 1000, -5), spot("2", "E", "outbound", 154, 1000, -5))],
    [
      spacing,
      // Halfway up, where each is about as far along its own track as the other: taken for one track, one would be held.
      spaced("not held: trains on a tunnel's two tracks, and two buses running opposite ways along one street whose feeds both say outbound", 30, () => [
        spot("1", "M", "outbound", 200, 1000, -5),
        spot("2", "M", "inbound", 200, 1000, -5),
        spot("3", "X", "outbound", 346, 1000, -5),
        spot("4", "Z", "outbound", 350, 1000, -5),
      ]),
    ],
    [spacing, pair("not held: a BART train and a Muni Metro train over each other", spot("1", "Y", "outbound", BART_X, 1200, -5), spot("2", "M", "outbound", 200, 1200, -5))],
    [spacing, pair("not held: a bus on the street over a Metro train in the tunnel", spot("1", "38", "outbound", BUS_38_X, 1200, -5), spot("2", "M", "outbound", 200, 1200, -5))],
    [
      corridor,
      {
        name: "an M and an L reported on one spot in the Market St subway, where their tracks are one, keep one behind the other as they run on",
        world: "corridor",
        snapshots: [0, 15, 30].map((dt, k) => {
          const m = onTrack("muni:m-sub", mOut, 2000 + 200 * k, dt - 5);
          return corridorSnap(dt, [m, sameSpot(m, "muni:l-sub", "L", "outbound")]);
        }),
        updates: [[0, 0], [15, 1], [30, 2]],
        until: 45,
        every: 8,
        full: fullAt(0, 0.125, 0.3125, 1, 8, 12),
      },
    ],
    [
      corridor,
      {
        name: "the 9 and the 19 reported on one spot on Market St keep one behind the other, then part where the 19 turns off",
        world: "corridor",
        // Then 450 m on along each one's own track: the 9 still on Market, the 19 turned off it.
        snapshots: [0, 15, 30].map((dt, k) =>
          corridorSnap(dt, k < 2 ? [nineOn, nineteenOn] : [bus("muni:9-mkt", nineOut, metresOf(nineOn) + 450, 25), bus("muni:19-mkt", nineteenIn, metresOf(nineteenOn) + 450, 25)]),
        ),
        updates: [[0, 0], [15, 1], [30, 2]],
        until: 60,
        every: 8,
        full: fullAt(0, 0.125, 0.3125, 1, 8, 12),
      },
    ],
    [
      corridor,
      {
        name: "a 9 bus and an F streetcar reported on one spot on Market St, where the bus runs on the streetcar's rails",
        world: "corridor",
        snapshots: [corridorSnap(0, [bus("muni:9-f", nineOut, 1500, -5), sameSpot(bus("muni:9-f", nineOut, 1500, -5), "muni:f-9", "F", "outbound")])],
        updates: [[0, 0], [15, 0]],
        until: 30,
        every: 8,
        full: fullAt(0, 0.125, 0.3125, 1, 8, 12),
      },
    ],
  ];
  return runs.map(([w, run]) => fleetCase(w, run));
}

/** A BART train as the worker estimates one, at a place. */
function bartTrain(p: { lat: number; lon: number }, fixTime: number): Vehicle {
  return { id: "bart:made-up", agency: "bart", line: "Yellow", headsign: "", label: "", direction: "outbound", bearing: null, cars: 9, source: "estimated", fixTime, tripId: null, ...p };
}

/** motion.json, by file name. */
export function motionGolden(fx: Fixture[], ms: Record<string, MapManifest>): Record<string, unknown> {
  const recorded = fx[0]!;
  const corridor = world(recorded.staticData, ms.corridor!, CORRIDOR_DRAWN);
  const turned = world(turnedStatic(), TURNED_MANIFEST, null);
  const spacing = world(spacingStatic(), TURNED_MANIFEST, null);
  const rects = (drawn: Rect[] | null) => drawn && drawn.map((r) => line([r.x0, r.y0, r.x1, r.y1]));
  return {
    "motion.json": {
      about: ABOUT,
      worlds: {
        corridor: { staticFile: "shared/data/static.json", manifest: corridor.manifest, drawn: rects(corridor.drawn) },
        turned: { staticData: turned.staticData, manifest: turned.manifest, drawn: rects(turned.drawn) },
        spacing: { staticData: spacing.staticData, manifest: spacing.manifest, drawn: rects(spacing.drawn) },
      },
      tracks: trackCases(corridor),
      geometry: trackGeometry(corridor, trackOf(corridor, "muni", "N", "outbound")),
      locate: { snapshot: RECORDED, vehicles: locateCases(corridor, recorded.snapshot) },
      plans: { snapshot: RECORDED, trips: planCases(corridor, recorded.snapshot) },
      motion: motionCases(corridor),
      clock: clockCases(),
      fleet: fleetRuns(corridor, turned, spacing),
    },
  };
}
