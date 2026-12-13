// No vehicle pops in or out of sight, or jumps while in sight: every case, frame by frame at 60 fps.
import { describe, expect, it } from "vitest";
import type { MapManifest, Shape, Snapshot, StaticData, TripPrediction, Vehicle } from "@tms/shared";
import { EDGE_RUN_MPS, cumulative, isTransbayTube, joinStretches, metresBetween, pointAlong, projectOnLine } from "@tms/shared";
import realStaticJson from "@tms/shared/data/static.json";
import realManifestJson from "../../public/map/manifest.json";
import { manifest, snapshot, staticData } from "../test/fixtures";
import metroLive from "../test/metro-live.json";
import { Tracks } from "../vehicles/place";
import { TUBE_MOUTHS } from "../vehicles/portals";
import { APPEAR_SEC, Fleet, type FleetItem } from "./fleet";

const realStatic = realStaticJson as unknown as StaticData;
const realManifest = realManifestJson as unknown as MapManifest;
/**
 * The corridor map ends at Embarcadero station. Until the waterfront block lands, the same map run
 * on past the Ferry Building and 600 m into the bay stands in for it, so the tube mouth is on it.
 */
const waterfront: MapManifest = { ...realManifest, height: 30_000 };
const lineMode = new Map(realStatic.lines.map((l) => [l.line, l.mode] as const));
const FPS = 60;
/** Shown below this is out of sight: a vehicle may appear, go or jump only there. */
const UNSEEN = 0.03;
/** The most `shown` may change in one frame: a fade over APPEAR_SEC, steepest in the middle. */
const MAX_STEP = (1.5 / APPEAR_SEC / FPS) * 1.15;

interface Seen {
  shown: number;
  presence: number;
  lat: number;
  lon: number;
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
        now.set(keyOf(i), { shown: i.alpha * i.presence, presence: i.presence, lat: i.vehicle.lat, lon: i.vehicle.lon });
      }
      const at = `@${t.toFixed(2)}`;
      for (const [key, s] of now) {
        const p = last.get(key);
        if (!p) {
          if (s.shown > UNSEEN) faults.push(`${key} popped in at ${s.shown.toFixed(2)}${at}`);
          continue;
        }
        if (Math.abs(s.presence - p.presence) > MAX_STEP) faults.push(`${key} presence stepped ${p.presence.toFixed(2)}->${s.presence.toFixed(2)}${at}`);
        // 110 km/h is BART's cap, the fastest of any mode; half a metre for rounding.
        const moved = metresBetween(p, s);
        if (Math.min(s.shown, p.shown) > UNSEEN && moved > (110 / 3.6) * (1 / FPS) + 0.5) faults.push(`${key} jumped ${moved.toFixed(1)} m${at}`);
      }
      for (const [key, p] of last) if (!now.has(key) && p.shown > UNSEEN) faults.push(`${key} popped out at ${p.shown.toFixed(2)}${at}`);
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
    const f = new Fleet(new Tracks(structuredClone(realStatic), manifest), manifest, { modeOf: (v) => lineMode.get(v.line) ?? "bus" });
    const seen = new Set<string>();
    expect(check(f, snaps, snaps.at(-1)!.generatedAt + 15, (_, items) => items.forEach((i) => i.presence === 1 && seen.add(i.vehicle.id)))).toEqual([]);
    expect(seen.size).toBeGreaterThan(2); // trains were fully in sight, not just never popping
  });

  it("does the same on the corridor map, where vehicles cross its side edges", () => {
    const snaps = metroLive as unknown as Snapshot[];
    const f = new Fleet(new Tracks(realStatic, realManifest), realManifest, { modeOf: (v) => lineMode.get(v.line) ?? "bus" });
    const seen = new Set<string>();
    expect(check(f, snaps, snaps.at(-1)!.generatedAt + 15, (_, items) => items.forEach((i) => i.presence === 1 && seen.add(i.vehicle.id)))).toEqual([]);
    expect(seen.size).toBeGreaterThan(5);
  });

  it("fades a vehicle in when it joins the feed, crossfades it onto another track, and fades it out when it goes", () => {
    const f = new Fleet(new Tracks(staticData, manifest), manifest, { modeOf: () => "metro" });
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
    const f = new Fleet(new Tracks(staticData, manifest), manifest, { modeOf: () => "metro" });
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
    const f = new Fleet(new Tracks(staticData, manifest), manifest, { modeOf: () => "metro" });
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
    const f = new Fleet(new Tracks(staticData, manifest), manifest, { modeOf: () => "metro", reducedMotion: true });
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

  const fleet = () => new Fleet(new Tracks(realStatic, waterfront), waterfront, { modeOf: (v) => lineMode.get(v.line) ?? "bart" });

  it("has the data's tube stretches start at the page's tube mouth", () => {
    // The pierhead is written down twice: TRANSBAY_TUBE in tools/gtfs/corridor.ts cuts the shapes
    // there, and TUBE_MOUTHS here fades the trains there. Move one and this says to move the other.
    const tubes = realStatic.shapes.filter(isTransbayTube);
    expect(tubes.length).toBeGreaterThan(0);
    for (const tube of tubes) {
      const land = tube.direction === "outbound" ? tube.points.at(-1)! : tube.points[0]!;
      expect(metresBetween({ lat: land[0], lon: land[1] }, mouth.mouth), tube.id).toBeLessThan(5);
    }
  });
  const trip = (stops: { arrive: number; depart: number }[], ids: string[]): TripPrediction => ({
    tripId: "trip", agency: "bart", line: "Blue", headsign: "", direction: "outbound", vehicleId: "bart:trip", vehicleOnTrip: true,
    stops: stops.map((s, i) => ({ stopId: `bart:${ids[i]}`, placeId: "", ...s })),
  });

  /** Runs a train in from the tube to Embarcadero, first reported at `firstAt`; returns where it was first in sight and how much of it showed at the mouth. */
  function comeIn(firstAt: number) {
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
    const faults = check(fleet(), snaps, arrive + 40, (_, items) => {
      const i = items.find((x) => x.vehicle.id === "bart:trip");
      if (!i) return;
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
});
