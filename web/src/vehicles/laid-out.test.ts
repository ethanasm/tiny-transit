// The page builds its tracks from the laid-out data (layoutTunnels), not from static.json as it
// is. What the tracks say about the corridor's edge has to survive that.
import { describe, expect, it } from "vitest";
import type { MapManifest, Snapshot, StaticData } from "@tms/shared";
import realStaticJson from "@tms/shared/data/static.json";
import recordedJson from "@tms/shared/fixtures/snapshot.recorded.json";
import realManifestJson from "../../public/map/manifest.json";
import { toEN } from "../map/geom";
import { Fleet } from "../motion/fleet";
import { BAND_METRES, layoutTunnels, shiftFor } from "./band";
import { modeOf } from "./layer";
import { Tracks } from "./place";

const realStatic = realStaticJson as unknown as StaticData;
const realManifest = realManifestJson as unknown as MapManifest;
const recorded = recordedJson as unknown as Snapshot;
const laid = layoutTunnels(realStatic, realManifest);
const raw = new Tracks(realStatic, realManifest);
const app = new Tracks(laid, realManifest);
const name = (l: { agency: string; line: string; direction: string }) => `${l.agency} ${l.line} ${l.direction}`;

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

  it("have no shape end near enough the edge to be taken for a cut, apart from the cuts", () => {
    // The layout moves a shape 9 m at most; a cut end is then up to that far from the edge.
    expect(Math.max(shiftFor("bart", true), shiftFor("bart", false), shiftFor("metro", true), shiftFor("metro", false))).toBe(1.5 * BAND_METRES);
    const b = realStatic.bounds;
    const fromEdge = ([lat, lon]: [number, number]) => {
      const p = toEN(realManifest, { lat, lon });
      const edges = [toEN(realManifest, { lat: b.south, lon }), toEN(realManifest, { lat: b.north, lon }), toEN(realManifest, { lat, lon: b.west }), toEN(realManifest, { lat, lon: b.east })];
      return Math.min(...edges.map((q) => Math.hypot(p.e - q.e, p.n - q.n)));
    };
    const ends = (d: StaticData) => d.shapes.filter((s) => s.points.length >= 2).flatMap((s) => [fromEdge(s.points[0]!), fromEdge(s.points.at(-1)!)]);
    // As built: on the edge (under 2 m) or well inside it.
    expect(ends(realStatic).filter((d) => d >= 2 && d < 40)).toEqual([]);
    // Laid out: the cut ends have moved, by less than the 12 m the tracks allow.
    const moved = ends(laid).filter((d) => d >= 2 && d < 40);
    expect(moved.length).toBeGreaterThan(0);
    expect(Math.max(...moved)).toBeLessThan(1.5 * BAND_METRES + 0.5);
  });
});

describe("BART on the laid-out tunnels (shipped data, recorded snapshot)", () => {
  /** The BART trains drawn a few seconds after the snapshot arrives, and how much of each shows. */
  const drawn = (tracks: Tracks) => {
    const f = new Fleet(tracks, realManifest, { modeOf: (v) => modeOf(v, realStatic.lines.find((l) => l.agency === v.agency && l.line === v.line)) });
    f.update(recorded);
    let items = f.frame(recorded.generatedAt);
    for (let t = 0.1; t <= 5; t += 0.1) items = f.frame(recorded.generatedAt + t);
    return items.filter((i) => i.vehicle.agency === "bart" && !i.ghost).map((i) => ({ id: i.vehicle.id, presence: i.presence }));
  };

  it("draws the trains on land whole: seaward of the tube mouth is toward the bay", () => {
    const trains = drawn(app);
    // Four in the snapshot: three under Market, one off the map art, down Mission Street.
    expect(recorded.vehicles.filter((v) => v.agency === "bart").length).toBe(4);
    expect(trains.length).toBe(3);
    for (const t of trains) expect(t.presence).toBe(1);
    expect(trains).toEqual(drawn(raw));
  });
});
