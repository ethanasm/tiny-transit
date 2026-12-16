// No vehicle pops in or out of sight, or jumps while in sight: every case, frame by frame at 60 fps.
import { describe, expect, it } from "vitest";
import type { MapManifest, Shape, Snapshot, StaticData, TripPrediction, Vehicle } from "@tms/shared";
import { EDGE_RUN_MPS, cumulative, isTransbayTube, joinStretches, metresBetween, pointAlong, project, projectOnLine } from "@tms/shared";
import realStaticJson from "@tms/shared/data/static.json";
import realExtentJson from "../../public/lidar/extent.json";
import realManifestJson from "../../public/lidar/manifest.json";
import { TRANSBAY_TUBE, TUBE_JOIN_METRES } from "../../../tools/gtfs/corridor";
import { drawnArea, drawnDepth, parseExtent } from "../map/extent";
import { manifest, snapshot, staticData } from "../test/fixtures";
import metroLive from "../test/metro-live.json";
import { pageTracks } from "../vehicles/page-tracks";
import { TUBE_MOUTHS } from "../vehicles/portals";
import { SPRITE_SIZE, UNITS_PER_METRE, trainLook } from "../vehicles/sprites";
import { APPEAR_SEC, Fleet, type FleetItem, MAP_EDGE_FADE_METRES, tailMetres } from "./fleet";
import { carPositions } from "./track";
import { FADE_SEC, SPEED_CAP_KMH } from "./vehicle-motion";

const realStatic = realStaticJson as unknown as StaticData;
const realManifest = realManifestJson as unknown as MapManifest;
/**
 * The shipped map ends about 154 m seaward of the tube mouth, short of its 350 m fade. The same map
 * run on 600 m further into the bay lets the tests below see the whole fade; the last test in that
 * block runs the tube on the shipped map with the drawn extent, as the page does.
 */
const waterfront: MapManifest = { ...realManifest, height: 30_000 };
const lineMode = new Map(realStatic.lines.map((l) => [l.line, l.mode] as const));
const FPS = 60;
/** Shown below this is out of sight: a vehicle may appear, go or jump only there. */
const UNSEEN = 0.03;
/** The most `shown` may change in one frame: a fade over APPEAR_SEC, steepest in the middle. */
const MAX_STEP = (1.5 / APPEAR_SEC / FPS) * 1.15;
/**
 * The same for a BART train. The fade at the art's edge is over a distance, the last
 * MAP_EDGE_FADE_METRES, so that a train is whole until its last car is that near the edge. How
 * fast it goes is then the train's speed: at BART's 110 km/h cap the 20 m take 0.65 s, a fifth
 * quicker than APPEAR_SEC, and still 39 frames. No other mode's cap covers 20 m in under 0.8 s.
 * (fleet-cut.test.ts runs a train over an edge at that cap and measures it.) It goes by agency,
 * so a BART train's other fades are held to this looser bound as well. No run in this file
 * reaches it today (with BART held to MAX_STEP every test here passes): on the shipped map BART
 * meets the art's edges at an angle. It is here so that a map whose edge BART meets square on
 * does not fail for the wrong reason.
 */
const MAX_STEP_BART = Math.max(MAX_STEP, ((1.5 * SPEED_CAP_KMH.bart) / 3.6 / MAP_EDGE_FADE_METRES / FPS) * 1.15);
const maxStep = (v: Vehicle) => (v.agency === "bart" ? MAX_STEP_BART : MAX_STEP);
/**
 * A large correction fades a vehicle out over half of FADE_SEC, moves it, and fades it back in.
 * This is the most its last frame before the move shows. If the move takes it off the map, that
 * frame is the last it is drawn in, and that is not a pop.
 */
const LAST_FADE_FRAME = (1 / ((FADE_SEC / 2) * FPS)) * 1.01;

interface Seen {
  shown: number;
  alpha: number;
  presence: number;
  lat: number;
  lon: number;
  /** The most its presence may change in a frame. */
  maxStep: number;
}

/**
 * Runs the fleet over `snaps` frame by frame and returns every pop and jump: a vehicle that comes
 * into sight or goes out of it in one frame, one whose presence steps faster than a fade, and one
 * that moves further in a frame than its fastest mode could while in sight. A vehicle drawn on two
 * tracks at once (crossfading onto another) is followed on each.
 */
function check(f: Fleet, snaps: Snapshot[], until: number, onFrame?: (t: number, items: FleetItem[]) => void): string[] {
  const faults: string[] = [];
  let last = new Map<string, Seen>();
  const tracks = new Map<unknown, number>();
  const keyOf = (i: FleetItem) => {
    if (!tracks.has(i.track)) tracks.set(i.track, tracks.size);
    return `${i.vehicle.id}#${tracks.get(i.track)}`;
  };
  snaps.forEach((snap, k) => {
    f.update(snap);
    const end = snaps[k + 1]?.generatedAt ?? until;
    for (let n = 0; snap.generatedAt + n / FPS < end; n++) {
      const t = snap.generatedAt + n / FPS;
      const items = f.frame(t);
      onFrame?.(t, items);
      const now = new Map<string, Seen>();
      for (const i of items) {
        now.set(keyOf(i), { shown: i.alpha * i.presence, alpha: i.alpha, presence: i.presence, lat: i.vehicle.lat, lon: i.vehicle.lon, maxStep: maxStep(i.vehicle) });
      }
      const at = `@${t.toFixed(2)}`;
      for (const [key, s] of now) {
        const p = last.get(key);
        if (!p) {
          if (s.shown > UNSEEN) faults.push(`${key} popped in at ${s.shown.toFixed(2)}${at}`);
          continue;
        }
        if (Math.abs(s.presence - p.presence) > s.maxStep) faults.push(`${key} presence stepped ${p.presence.toFixed(2)}->${s.presence.toFixed(2)}${at}`);
        // 110 km/h is BART's cap, the fastest of any mode; half a metre for rounding.
        const moved = metresBetween(p, s);
        if (Math.min(s.shown, p.shown) > UNSEEN && moved > (110 / 3.6) * (1 / FPS) + 0.5) faults.push(`${key} jumped ${moved.toFixed(1)} m${at}`);
      }
      for (const [key, p] of last) if (!now.has(key) && p.shown > UNSEEN && p.alpha > LAST_FADE_FRAME) faults.push(`${key} popped out at ${p.shown.toFixed(2)}${at}`);
      last = now;
    }
  });
  return faults;
}

describe("Fleet presence", () => {
  it("brings the live Metro snapshots in and out of sight without a pop or a jump", () => {
    // 12 live snapshots, 15 s apart: trains join and leave the feed, cross the placeholder map's
    // edges and pass the portals, and their fixes correct them every 90 s.
    const snaps = metroLive as unknown as Snapshot[];
    // A copy: shape lines are cached per shape object, and this map's origin differs from the corridor map's.
    const f = new Fleet(pageTracks(structuredClone(realStatic), manifest).tracks, manifest, { modeOf: (v) => lineMode.get(v.line) ?? "bus" });
    const seen = new Set<string>();
    expect(check(f, snaps, snaps.at(-1)!.generatedAt + 15, (_, items) => items.forEach((i) => i.presence === 1 && seen.add(i.vehicle.id)))).toEqual([]);
    expect(seen.size).toBeGreaterThan(2); // trains were fully in sight, not just never popping
  });

  it("does the same on the corridor map, where vehicles cross its side edges", () => {
    const snaps = metroLive as unknown as Snapshot[];
    const f = new Fleet(pageTracks(realStatic, realManifest).tracks, realManifest, { modeOf: (v) => lineMode.get(v.line) ?? "bus" });
    const seen = new Set<string>();
    expect(check(f, snaps, snaps.at(-1)!.generatedAt + 15, (_, items) => items.forEach((i) => i.presence === 1 && seen.add(i.vehicle.id)))).toEqual([]);
    expect(seen.size).toBeGreaterThan(5);
  });

  it("where the art fills only part of the map, shows vehicles on the drawn part alone, still without a pop", () => {
    // The corridor map with only a column down its middle drawn, as lidar/extent.json would say.
    const m = realManifest;
    const drawn = [{ x0: m.width * 0.35, y0: 0, x1: m.width * 0.65, y1: m.height }];
    const snaps = metroLive as unknown as Snapshot[];
    const f = new Fleet(pageTracks(realStatic, m).tracks, m, { modeOf: (v) => lineMode.get(v.line) ?? "bus", drawn });
    let inside = 0;
    const outside: string[] = [];
    const faults = check(f, snaps, snaps.at(-1)!.generatedAt + 15, (_, items) => {
      for (const i of items) {
        if (i.presence <= UNSEEN) continue;
        const p = project(m, i.vehicle);
        // A train shows by its deeper end, so its lead may be a train's length past the side.
        const slack = tailMetres(lineMode.get(i.vehicle.line) ?? "bus", i.vehicle.cars || 1) * m.pxPerMetre + 1;
        if (p.x < drawn[0]!.x0 - slack || p.x > drawn[0]!.x1 + slack) outside.push(i.vehicle.id);
        else inside++;
      }
    });
    expect(faults).toEqual([]);
    expect(outside).toEqual([]);
    expect(inside).toBeGreaterThan(100);
  });

  it("fades a vehicle in when it joins the feed, crossfades it onto another track, and fades it out when it goes", () => {
    const f = new Fleet(pageTracks(staticData, manifest).tracks, manifest, { modeOf: () => "metro" });
    const t0 = snapshot.generatedAt;
    const one = snapshot.vehicles.find((v) => v.id === "muni:2112")!;
    const rest = snapshot.vehicles.filter((v) => v !== one);
    const at = (dt: number, vehicles: Vehicle[]): Snapshot => ({ ...snapshot, generatedAt: t0 + dt, vehicles });
    const snaps = [
      at(0, rest),
      at(15, [...rest, one]), // joins
      at(30, [...rest, { ...one, line: "J", fixTime: one.fixTime + 30 }]), // on another line's track
      at(45, [...rest, { ...one, lat: one.lat + 0.01, fixTime: one.fixTime + 45 }]), // off every track
      at(60 + 601, rest), // gone, its last fix too old to keep
    ];
    let peak = 0;
    const faults = check(f, snaps, t0 + 680, (_, items) => {
      for (const i of items) if (i.vehicle.id === one.id) peak = Math.max(peak, i.presence);
    });
    expect(faults).toEqual([]);
    expect(peak).toBe(1);
  });

  it("marks a vehicle fading off its old track as a ghost, alongside it live on the new one", () => {
    const f = new Fleet(pageTracks(staticData, manifest).tracks, manifest, { modeOf: () => "metro" });
    const t0 = snapshot.generatedAt;
    const one = snapshot.vehicles.find((v) => v.id === "muni:2112")!;
    f.update({ ...snapshot, generatedAt: t0, vehicles: [one] });
    f.frame(t0);
    f.update({ ...snapshot, generatedAt: t0 + 15, vehicles: [{ ...one, line: "J", fixTime: one.fixTime + 15 }] });
    const items = f.frame(t0 + 15.2).filter((i) => i.vehicle.id === one.id);
    expect(items.map((i) => !!i.ghost).sort()).toEqual([false, true]);
    expect(items[0]!.ghost).toBeUndefined(); // the live one first
  });

  it("fades a vehicle back in from where its fade out had got to when a fix comes in mid-fade", () => {
    const f = new Fleet(pageTracks(staticData, manifest).tracks, manifest, { modeOf: () => "metro" });
    const t0 = snapshot.generatedAt;
    const one = { ...snapshot.vehicles.find((v) => v.id === "muni:2112")!, tripId: null }; // no plan: it stands at its fix
    // Its fix goes stale past HIDE_AFTER_SEC, so it starts to fade out; the same stale fix comes
    // again 0.1 s in, and a fresh one 0.35 s in.
    const snaps = [
      { ...snapshot, generatedAt: t0, vehicles: [one] },
      { ...snapshot, generatedAt: one.fixTime + 600.1, vehicles: [one] },
      { ...snapshot, generatedAt: one.fixTime + 600.35, vehicles: [{ ...one, fixTime: one.fixTime + 600.35 }] },
    ];
    let low = 1;
    const faults = check(f, snaps, one.fixTime + 610, (t, items) => {
      if (t > one.fixTime + 600.2) for (const i of items) if (i.vehicle.id === one.id) low = Math.min(low, i.presence);
    });
    expect(faults).toEqual([]);
    expect(low).toBeLessThan(1); // it had begun to fade
  });

  it("with reduced motion, shows a vehicle at once when it joins and drops it at once when it goes", () => {
    const f = new Fleet(pageTracks(staticData, manifest).tracks, manifest, { modeOf: () => "metro", reducedMotion: true });
    const t0 = snapshot.generatedAt;
    const one = snapshot.vehicles.find((v) => v.id === "muni:2112")!;
    f.update({ ...snapshot, generatedAt: t0, vehicles: [one] });
    expect(f.frame(t0).find((i) => i.vehicle.id === one.id)!.presence).toBe(1);
    f.update({ ...snapshot, generatedAt: t0 + 15, vehicles: [{ ...one, line: "J", fixTime: one.fixTime + 15 }] });
    const items = f.frame(t0 + 15).filter((i) => i.vehicle.id === one.id);
    expect(items).toHaveLength(1); // no ghost left behind on the old track
    expect(items[0]!.presence).toBe(1);
  });
});

describe("BART through the Transbay Tube", () => {
  // The line's whole track one way: the tube and the Market St subway are separate stretches in the data.
  const blue = joinStretches(realStatic.shapes.filter((s) => s.agency === "bart" && s.line === "Blue"));
  const shape = (direction: string): Shape => blue.find((s) => s.direction === direction)!;
  const embr = realStatic.places.flatMap((p) => p.stops).find((s) => s.id === "bart:EMBR")!;
  const mouth = TUBE_MOUTHS[0]!;

  /** Metres along a shape from Embarcadero (negative: before it), and the point there, or null off its ends. */
  function along(sh: Shape) {
    const cum = cumulative(sh.points);
    const at = projectOnLine(sh.points, embr, cum).along;
    return {
      metresOf: (p: { lat: number; lon: number }) => projectOnLine(sh.points, p, cum).along - at,
      pointAt: (metres: number) => {
        const m = at + metres;
        if (m < 0 || m > cum.at(-1)!) return null;
        const [lat, lon] = pointAlong(sh.points, m, cum);
        return { lat, lon };
      },
    };
  }

  /** Snapshots every 20 s, the way the worker places a train run through the tube (see shared/bart.ts). */
  function run(direction: "outbound" | "inbound", place: (t: number) => { metres: number; trip: TripPrediction | null } | null, t0: number, t1: number): Snapshot[] {
    const a = along(shape(direction));
    const snaps: Snapshot[] = [];
    for (let t = t0; t <= t1; t += 20) {
      const at = place(t);
      const p = at && a.pointAt(at.metres);
      const vehicles: Vehicle[] = p
        ? [{ id: "bart:trip", agency: "bart", line: "Blue", headsign: "", label: "", direction, bearing: null, cars: 9, source: "estimated", fixTime: t, tripId: "trip", ...p }]
        : [];
      snaps.push({ ...snapshot, generatedAt: t, vehicles, trips: at?.trip ? [at.trip] : [] });
    }
    return snaps;
  }

  const fleet = () => new Fleet(pageTracks(realStatic, waterfront).tracks, waterfront, { modeOf: (v) => lineMode.get(v.line) ?? "bart" });

  it("has the data's tube stretches start at the page's tube mouth", () => {
    // The pierhead is written down twice: TRANSBAY_TUBE in tools/gtfs/corridor.ts cuts the shapes
    // there, and TUBE_MOUTHS here fades the trains there. Move one and this says to move the other.
    expect(metresBetween(TRANSBAY_TUBE[0], mouth.mouth)).toBeLessThan(1);
    // The stretches themselves start where the smoothed subway ends, a few metres from that point.
    // The build allows TUBE_JOIN_METRES, and so does this: the trains fade over 350 m here.
    const tubes = realStatic.shapes.filter(isTransbayTube);
    expect(tubes.length).toBeGreaterThan(0);
    for (const tube of tubes) {
      const land = tube.direction === "outbound" ? tube.points.at(-1)! : tube.points[0]!;
      expect(metresBetween({ lat: land[0], lon: land[1] }, mouth.mouth), tube.id).toBeLessThanOrEqual(TUBE_JOIN_METRES);
    }
  });
  const trip = (stops: { arrive: number; depart: number }[], ids: string[]): TripPrediction => ({
    tripId: "trip", agency: "bart", line: "Blue", headsign: "", direction: "outbound", vehicleId: "bart:trip", vehicleOnTrip: true,
    stops: stops.map((s, i) => ({ stopId: `bart:${ids[i]}`, placeId: "", ...s })),
  });

  /** Runs a train in from the tube to Embarcadero, first reported at `firstAt`; returns where it was first in sight and how much of it showed at the mouth. */
  /** `watch`: called with the train at every frame it is drawn in. */
  function comeIn(firstAt: number, f: () => Fleet = fleet, watch?: (i: FleetItem) => void) {
    const T = 1_797_128_400;
    const arrive = T + 120; // at Embarcadero
    const snaps = run(
      "outbound",
      (t) => (t < firstAt ? null : { metres: t < arrive ? -(arrive - t) * EDGE_RUN_MPS : 0, trip: trip([{ arrive, depart: arrive + 30 }], ["EMBR"]) }),
      T,
      arrive + 20,
    );
    const a = along(shape("outbound"));
    const mouthM = a.metresOf(mouth.mouth);
    const firstFix = a.metresOf(snaps.find((s) => s.vehicles[0])!.vehicles[0]!);
    let firstSeen: number | null = null;
    let atMouth = 0;
    const faults = check(f(), snaps, arrive + 40, (_, items) => {
      const i = items.find((x) => x.vehicle.id === "bart:trip");
      if (!i) return;
      watch?.(i);
      const m = a.metresOf(i.vehicle);
      if (firstSeen === null && i.presence > UNSEEN) firstSeen = m;
      if (m >= mouthM) atMouth = Math.max(atMouth, i.presence);
    });
    return { faults, firstFix: firstFix - mouthM, firstSeen: firstSeen! - mouthM, atMouth };
  }

  it("comes up out of the bay into the tunnel, fading in under the water", () => {
    const r = comeIn(0);
    expect(r.faults).toEqual([]);
    expect(r.firstFix).toBeLessThan(-mouth.fadeMetres); // first reported beyond where it comes into sight
    expect(r.firstSeen).toBeLessThan(-mouth.fadeMetres * 0.7); // in sight out in the bay, faintly
    expect(r.atMouth).toBe(1);
  });

  it("first reported inland of the mouth, still comes out of the tube instead of appearing there", () => {
    const r = comeIn(1_797_128_400 + 100); // the feed has the trip only from here, 190 m inland
    expect(r.faults).toEqual([]);
    expect(r.firstFix).toBeGreaterThan(0);
    expect(r.firstSeen).toBeLessThan(-mouth.fadeMetres * 0.7);
    expect(r.atMouth).toBe(1);
  });

  it("goes down into the bay and out of sight past Embarcadero", () => {
    const T = 1_797_128_400;
    const depart = T + 20;
    const snaps = run(
      "inbound",
      (t) => ({ metres: Math.max(0, t - depart) * EDGE_RUN_MPS, trip: t <= depart ? trip([{ arrive: T, depart }], ["EMBR"]) : null }),
      T,
      T + 120,
    );
    const a = along(shape("inbound"));
    const mouthM = a.metresOf(mouth.mouth);
    let lastSeen = -Infinity;
    const faults = check(fleet(), snaps, T + 140, (_, items) => {
      const i = items.find((x) => x.vehicle.id === "bart:trip");
      if (i && i.presence > UNSEEN) lastSeen = Math.max(lastSeen, a.metresOf(i.vehicle));
    });
    expect(faults).toEqual([]);
    expect(lastSeen - mouthM).toBeGreaterThan(mouth.fadeMetres * 0.7); // in sight until well out under the bay
  });

  it("on the shipped map and its drawn extent, comes up from under the edge fog without a pop", () => {
    const drawn = parseExtent(realExtentJson, realManifest);
    expect(drawn).not.toBeNull();
    const shipped = () => new Fleet(pageTracks(realStatic, realManifest).tracks, realManifest, { modeOf: (v) => lineMode.get(v.line) ?? "bart", drawn });
    // The art's edge is the outline of what is drawn, which is short of the map's own edge here.
    // Coming in, a train's lead point is its deepest, so it never shows more than the edge's fade
    // allows at that point: nothing while it is off the drawn art, all of it MAP_EDGE_FADE_METRES in.
    const area = drawnArea(drawn, realManifest.width, realManifest.height);
    const smooth = (u: number) => Math.max(0, Math.min(1, u)) ** 2 * (3 - 2 * Math.max(0, Math.min(1, u)));
    let over = 0;
    let nearest = Infinity;
    const r = comeIn(0, shipped, (i) => {
      const depth = drawnDepth(area, i.placement) / realManifest.pxPerMetre;
      over = Math.max(over, i.presence - smooth(depth / MAP_EDGE_FADE_METRES));
      if (i.presence > UNSEEN) nearest = Math.min(nearest, depth);
    });
    expect(r.faults).toEqual([]);
    expect(r.firstSeen).toBeLessThan(0); // in sight before the mouth, still out over the bay
    expect(r.atMouth).toBe(1);
    expect(over).toBeLessThan(0.001);
    expect(nearest).toBeLessThan(MAP_EDGE_FADE_METRES); // and it is in sight by then: the edge is what hid it
  });
});

describe("A train crossing the edge of the map art", () => {
  // BART's Blue line leaves the drawn art over its side edge between Civic Center and 16th St
  // Mission, mid-track: nine cars, 134 m of train behind its lead point, most of it in clear view
  // when the lead car reaches the edge. The edge is the outline of the rectangles lidar/extent.json
  // lists (the map's own rectangle when it lists none), as the page passes them to the fleet.
  const CARS = 9;
  const T = 1_797_128_400;
  const tracks = pageTracks(realStatic, realManifest).tracks;
  const drawnRects = parseExtent(realExtentJson, realManifest);
  const drawn = drawnArea(drawnRects, realManifest.width, realManifest.height);
  const trackOf = (direction: string) => tracks.all.find((l) => l.agency === "bart" && l.line === "Blue" && l.direction === direction)!;
  /** Metres inside the art (negative: off it). */
  const inside = (p: { x: number; y: number }) => drawnDepth(drawn, p) / realManifest.pxPerMetre;

  /** Metres along the track where it crosses the art's side edge, going out of it or coming into it. */
  function crossing(direction: string, out: boolean): number {
    const { track } = trackOf(direction);
    const side = (metres: number) => inside(track.pointAt(track.sAt(metres))) >= 0;
    for (let metres = 1; metres < track.metres; metres++) if (side(metres - 1) === out && side(metres) !== out) return metres;
    throw new Error("the track does not cross the art's side edge");
  }

  interface Frame {
    t: number;
    /** Metres inside the art, of the lead point and of the end of the last car. */
    lead: number;
    tail: number;
    presence: number;
  }

  /** Runs a train along the track from `from` to `to` metres at the speed the worker places BART, a fix every 20 s. */
  function ride(direction: "outbound" | "inbound", from: number, to: number): { faults: string[]; frames: Frame[]; end: number } {
    const lt = trackOf(direction);
    const end = T + (to - from) / EDGE_RUN_MPS;
    const snaps: Snapshot[] = [];
    for (let t = T; t < end; t += 20) {
      const at = tracks.groundAt(lt, lt.track.sAt(from + (t - T) * EDGE_RUN_MPS));
      const train: Vehicle = { id: "bart:trip", agency: "bart", line: "Blue", headsign: "", label: "", direction, bearing: null, cars: CARS, source: "estimated", fixTime: t, tripId: null, ...at };
      snaps.push({ ...snapshot, generatedAt: t, vehicles: [train], trips: [] });
    }
    const f = new Fleet(tracks, realManifest, { modeOf: () => "bart", drawn: drawnRects });
    const frames: Frame[] = [];
    const length = tailMetres("bart", CARS) * realManifest.pxPerMetre;
    const faults = check(f, snaps, end, (t, items) => {
      for (const i of items) frames.push({ t, lead: inside(i.placement), tail: inside(i.track!.pointAt(i.s! - length)), presence: i.presence });
    });
    return { faults, frames, end };
  }

  it("going out, stays at full strength until its last car reaches the edge, then goes", () => {
    const edge = crossing("outbound", true);
    const { faults, frames, end } = ride("outbound", edge - 250, edge + 350);
    expect(faults).toEqual([]);
    // Once it has faded in, it is whole for as long as any of it is clear of the edge.
    const dimmed = frames.filter((f) => f.t > T + APPEAR_SEC + 0.1 && f.tail > MAP_EDGE_FADE_METRES && f.presence < 1);
    expect(dimmed).toEqual([]);
    // Its lead car is well past the edge, under the fog, while the cars behind are still in sight.
    expect(frames.some((f) => f.lead < -80 && f.tail > MAP_EDGE_FADE_METRES && f.presence === 1)).toBe(true);
    // It fades as its last car goes, and is not drawn once all of it is off the art.
    expect(frames.every((f) => Math.max(f.lead, f.tail) > 0)).toBe(true);
    expect(frames.at(-1)!.presence).toBeLessThan(0.03);
    expect(frames.at(-1)!.t).toBeLessThan(end - 1);
  });

  it("measures a vehicle's tail where its last car is drawn to", () => {
    // The cars as vehicles/layer.ts lays them out on a straight stretch of track under Market St.
    const { track } = trackOf("outbound");
    const s = track.sAt(2500);
    const px = realManifest.pxPerMetre / UNITS_PER_METRE; // map px per sprite unit
    for (const [mode, cars, view, angle] of [["bart", 9, "front", 180], ["bart", 10, "tail", 0], ["metro", 2, "front", 180], ["streetcar", 1, "tail", 0], ["bus", 1, "side-left", 270]] as const) {
      const look = trainLook(mode, cars, view, angle);
      const along = (name: (typeof look.cars)[number]) => SPRITE_SIZE[name][look.side ? 0 : 1];
      const poses = carPositions(track, s, look.cars.length, look.cars.map((name) => (along(name) - look.overlap) * px));
      const rear = Math.hypot(poses[0]!.x - poses.at(-1)!.x, poses[0]!.y - poses.at(-1)!.y) / realManifest.pxPerMetre + along(look.cars.at(-1)!) / 2 / UNITS_PER_METRE;
      expect(tailMetres(mode, cars), `${mode} x${cars}`).toBeGreaterThanOrEqual(rear - 0.05);
      expect(tailMetres(mode, cars), `${mode} x${cars}`).toBeLessThan(rear + 4); // a bus is measured by its longest look, the side view
    }
    expect(tailMetres("bart", 9)).toBeCloseTo(134.3, 1);
  });

  it("fades a bus out as its rear crosses the edge, not as its middle does", () => {
    const onArt = (p: { x: number; y: number }) => inside(p) >= 0;
    /** Metres along a track where it first runs off the art with track to spare, or null. */
    const leaves = (lt: (typeof tracks.all)[number]): number | null => {
      const at = (metres: number) => onArt(lt.track.pointAt(lt.track.sAt(metres)));
      for (let metres = 40; metres < lt.track.metres - 40; metres++) if (at(metres - 1) && !at(metres)) return metres;
      return null;
    };
    const lt = tracks.all.find((l) => lineMode.get(l.line) === "bus" && leaves(l) !== null)!;
    const edge = leaves(lt)!;
    /** How much of a bus standing `metres` along the track shows, once it has faded in. */
    const shown = (metres: number): number => {
      const bus: Vehicle = { id: "muni:bus", agency: "muni", line: lt.line, headsign: "", label: "", direction: lt.direction, bearing: null, cars: 1, source: "gps", fixTime: T, tripId: null, ...tracks.groundAt(lt, lt.track.sAt(metres)) };
      const f = new Fleet(tracks, realManifest, { modeOf: () => "bus", drawn: drawnRects });
      f.update({ ...snapshot, generatedAt: T, vehicles: [bus], trips: [] });
      f.frame(T);
      return f.frame(T + APPEAR_SEC + 1).find((i) => i.vehicle.id === bus.id)?.presence ?? 0;
    };
    expect(shown(edge - 30)).toBe(1);
    // Its middle is a metre past the edge and its rear half is still on the art: it shows, faintly.
    const straddling = shown(edge + 1);
    expect(straddling).toBeGreaterThan(0);
    expect(straddling).toBeLessThan(0.5);
    expect(shown(edge + tailMetres("bus", 1) + 2)).toBe(0); // all of it past the edge
  });

  it("coming in, shows from its lead car on", () => {
    const edge = crossing("inbound", false);
    const { faults, frames } = ride("inbound", edge - 300, edge + 300);
    expect(faults).toEqual([]);
    const first = frames[0]!;
    expect(first.lead).toBeGreaterThan(0);
    expect(first.lead).toBeLessThan(1); // drawn from the moment its lead car is on the art
    expect(first.tail).toBeLessThan(0);
    expect(frames.filter((f) => f.lead > 2 * MAP_EDGE_FADE_METRES && f.presence < 1)).toEqual([]);
  });
});

describe("a BART train's place in the Transbay Tube", () => {
  it("is where the train is, from the first metres past the pierhead, both ways", () => {
    const tracks = pageTracks(realStatic, waterfront).tracks;
    for (const direction of ["inbound", "outbound"] as const) {
      const tube = realStatic.shapes.find((s) => isTransbayTube(s) && s.line === "Yellow" && s.direction === direction)!;
      const cum = cumulative(tube.points);
      const total = cum.at(-1)!;
      for (const into of [5, 100, 300, 500, 800]) {
        // Metres into the tube from its land end: the stretch's start inbound, its end outbound.
        const along = direction === "inbound" ? into : total - into;
        const [lat, lon] = pointAlong(tube.points, along, cum);
        const v: Vehicle = { id: "bart:t", agency: "bart", line: "Yellow", direction, headsign: "", lat, lon, bearing: null, cars: 10, source: "estimated", tripId: null, updatedAt: 0 } as unknown as Vehicle;
        const at = tracks.locateVehicle(v)!;
        const px = at.lineTrack.track.pointAt(at.s);
        const here = project(waterfront, { lat, lon });
        const metres = Math.hypot(px.x - here.x, px.y - here.y) / waterfront.pxPerMetre;
        expect(metres, `${direction} ${into} m into the tube`).toBeLessThan(12);
      }
    }
  });
});
