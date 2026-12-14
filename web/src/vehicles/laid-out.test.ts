// The page builds its tracks from the laid-out data (pageTracks), not from static.json as it is.
// What the tracks say about the corridor's edge has to survive that. `raw` here is the one
// deliberate use of the tracks as the page does not build them: to compare the two.
import { describe, expect, it } from "vitest";
import type { MapManifest, Snapshot, StaticData, Vehicle } from "@tms/shared";
import realStaticJson from "@tms/shared/data/static.json";
import realManifestJson from "../../public/map/manifest.json";
import { toEN } from "../map/geom";
import { Fleet } from "../motion/fleet";
import { snapshot } from "../test/fixtures";
import { shiftFor } from "./band";
import { modeOf } from "./layer";
import { pageTracks } from "./page-tracks";
import { EDGE_METRES, Tracks } from "./place";

const realStatic = realStaticJson as unknown as StaticData;
const realManifest = realManifestJson as unknown as MapManifest;
const { data: laid, tracks: app } = pageTracks(realStatic, realManifest);
const raw = new Tracks(realStatic, realManifest);
const name = (l: { agency: string; line: string; direction: string }) => `${l.agency} ${l.line} ${l.direction}`;
/** The furthest the layout moves a shape, in metres. */
const MOST_MOVED = Math.max(shiftFor("bart", true), shiftFor("bart", false), shiftFor("metro", true), shiftFor("metro", false));

describe("tracks on the laid-out tunnels (shipped data)", () => {
  it("are cut at the corridor's edge at the same ends as before the layout", () => {
    const flags = (t: Tracks) => t.all.map((l) => `${name(l)}: ${l.open.start ? "start" : "-"} ${l.open.end ? "end" : "-"}`).sort();
    expect(flags(app)).toEqual(flags(raw));
    // The underground ones among them, which the layout moves: each Metro line that leaves the
    // corridor in a tunnel, and BART at both ends.
    const under = app.all.filter((l) => (l.open.start && l.stretches[0]!.level !== "street") || (l.open.end && l.stretches.at(-1)!.level !== "street"));
    expect(under.filter((l) => l.agency === "bart").every((l) => l.open.start && l.open.end)).toBe(true);
    expect(new Set(under.map((l) => l.line))).toEqual(new Set(["K", "L", "M", "N", "Blue", "Green", "Red", "Yellow"]));
  });

  it("keep every cut end within reach of the edge, and every other end out of it", () => {
    // A cut end is on the edge as built, and the layout moves it at most MOST_MOVED from there.
    expect(MOST_MOVED).toBeLessThan(EDGE_METRES);
    const b = realStatic.bounds;
    const fromEdge = ([lat, lon]: [number, number]) => {
      const p = toEN(realManifest, { lat, lon });
      const edges = [toEN(realManifest, { lat: b.south, lon }), toEN(realManifest, { lat: b.north, lon }), toEN(realManifest, { lat, lon: b.west }), toEN(realManifest, { lat, lon: b.east })];
      return Math.min(...edges.map((q) => Math.hypot(p.e - q.e, p.n - q.n)));
    };
    let cuts = 0;
    realStatic.shapes.forEach((shape, k) => {
      if (shape.points.length < 2) return;
      for (const at of [0, -1]) {
        const built = fromEdge(shape.points.at(at)!);
        const laidOut = fromEdge(laid.shapes[k]!.points.at(at)!);
        if (built < 0.5) {
          cuts++;
          expect(laidOut, `${shape.id} cut end, laid out`).toBeLessThan(EDGE_METRES);
        } else {
          // Not a cut: far enough in that the layout cannot bring it within reach of the edge. The layout
          // moves only underground shapes; a street end (the 22's Marina terminal, 21 m in) stays put.
          const moved = shape.level === "street" ? 0 : MOST_MOVED;
          expect(built, `${shape.id} end, as built`).toBeGreaterThan(EDGE_METRES + moved);
          expect(laidOut, `${shape.id} end, laid out`).toBeGreaterThan(EDGE_METRES);
        }
      }
    });
    expect(cuts).toBeGreaterThan(0);
  });
});

describe("BART on the laid-out tunnels (shipped data)", () => {
  // One train on each BART track, at Civic Center's platform: under Market, well inland of the
  // Transbay Tube mouth. Made up here, so that re-recording the fixture changes nothing.
  const civic = realStatic.places.find((p) => p.id === "civic-center")!.stops.find((s) => s.agency === "bart")!;
  const bartTracks = app.all.filter((l) => l.agency === "bart");
  const trains: Vehicle[] = bartTracks.map((l) => ({
    id: `bart:${l.line}:${l.direction}`,
    agency: "bart",
    line: l.line,
    headsign: "",
    label: "",
    direction: l.direction,
    bearing: null,
    cars: 9,
    source: "gps",
    fixTime: snapshot.generatedAt,
    tripId: null,
    lat: civic.lat,
    lon: civic.lon,
  }));
  const snap: Snapshot = { ...snapshot, vehicles: trains, trips: [] };
  /** How much of each train shows a few seconds after the snapshot arrives; 0 for one not drawn. */
  const shown = (tracks: Tracks) => {
    const f = new Fleet(tracks, realManifest, { modeOf: (v) => modeOf(v, realStatic.lines.find((l) => l.agency === v.agency && l.line === v.line)) });
    f.update(snap);
    let items = f.frame(snap.generatedAt);
    for (let t = 0.1; t <= 5; t += 0.1) items = f.frame(snap.generatedAt + t);
    return trains.map((v) => items.find((i) => i.vehicle.id === v.id && !i.ghost)?.presence ?? 0);
  };

  it("draws the trains inland of the tube mouth whole", () => {
    expect(trains.length).toBe(8); // four lines, both ways
    expect(shown(app)).toEqual(trains.map(() => 1));
    expect(shown(raw)).toEqual(trains.map(() => 1));
  });
});
