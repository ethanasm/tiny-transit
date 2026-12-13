// The overlap check on the replays: it must see two vehicles drawn over each other at either end of
// a shared stretch, where one has come off it or not yet onto it. On the made-up map in
// spacing-map.ts the M and the L share the tunnel from their terminal at y 1900 to y 800.
import { describe, expect, it } from "vitest";
import type { Vehicle } from "@tms/shared";
import type { FleetItem } from "../motion/fleet";
import { SharedTracks } from "../motion/shared-track";
import { pageTracks } from "../vehicles/page-tracks";
import type { LineTrack, Placement } from "../vehicles/place";
import { OverlapCount } from "./overlaps";
import { modeOf, spacingManifest, spacingStatic, vehicle } from "./spacing-map";

const tracks = pageTracks(spacingStatic, spacingManifest).tracks;
const of = (lineId: string, direction: string): LineTrack => tracks.all.find((l) => l.line === lineId && l.direction === direction)!;
const shared = new SharedTracks(tracks.all);

/** A two-car train drawn whole `m` ground metres along a track. */
function item(id: string, lt: LineTrack, m: number): FleetItem {
  const s = lt.track.sAt(m);
  const p = lt.track.pointAt(s);
  const v: Vehicle = vehicle(id, lt.line, lt.direction as Vehicle["direction"], 0, 0, 0);
  return { vehicle: v, placement: { x: p.x, y: p.y } as Placement, alpha: 1, presence: 1, track: lt.track, s };
}

const count = (items: FleetItem[]) => {
  const c = new OverlapCount(shared, tracks.all, modeOf);
  c.add(items, 0);
  return c;
};

describe("OverlapCount at the ends of a shared stretch", () => {
  const mOut = of("M", "outbound");
  const lOut = of("L", "outbound");
  const run = shared.runs(mOut, lOut)[0]!;
  const end = run.a.at(-1)!;

  it("counts a train just off the end of the stretch over one still on it", () => {
    // The M's lead point 5 m onto its own branch, its cars still back on the shared track; the L 10 m behind it on the stretch.
    const c = count([item("1", mOut, end + 5), item("2", lOut, run.b.at(-1)! - 10)]);
    expect([...c.pairs]).toEqual(["muni:1 muni:2"]);
  });

  it("counts a train coming up to the start of the stretch over one just onto it", () => {
    // Southbound the L comes down its branch onto the stretch at y 800; the M has just gone onto it there.
    const mIn = of("M", "inbound");
    const lIn = of("L", "inbound");
    const r = shared.runs(mIn, lIn)[0]!;
    const c = count([item("1", mIn, r.a[0]! + 5), item("2", lIn, r.b[0]! - 10)]);
    expect([...c.pairs]).toEqual(["muni:1 muni:2"]);
  });

  it("leaves a train waiting a gap short of the stretch alone, and two that have both left it", () => {
    const mIn = of("M", "inbound");
    const lIn = of("L", "inbound");
    const r = shared.runs(mIn, lIn)[0]!;
    expect([...count([item("1", mIn, r.a[0]! + 5), item("2", lIn, r.b[0]! - 45)]).pairs]).toEqual([]);
    expect([...count([item("1", mOut, end + 60), item("2", lOut, run.b.at(-1)! + 50)]).pairs]).toEqual([]);
  });
});
