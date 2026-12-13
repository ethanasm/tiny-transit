// Where two line tracks are one physical track: the same lane, the same way, at the same level.
// On the made-up map in test/spacing-map.ts.
import { describe, expect, it } from "vitest";
import { pageTracks } from "../vehicles/page-tracks";
import type { LineTrack } from "../vehicles/place";
import { spacingManifest, spacingStatic } from "../test/spacing-map";
import { SharedTracks, mapAlong } from "./shared-track";

const tracks = pageTracks(spacingStatic, spacingManifest).tracks;
const of = (lineId: string, direction: string): LineTrack => tracks.all.find((l) => l.line === lineId && l.direction === direction)!;
const shared = () => new SharedTracks(tracks.all);
const span = (r: { a: number[] }): [number, number] => [r.a[0]!, r.a[r.a.length - 1]!];

describe("SharedTracks", () => {
  it("finds the tunnel the M and the L share from their terminal to where they part, and maps a place on one to the other", () => {
    const runs = shared().runs(of("M", "outbound"), of("L", "outbound"));
    expect(runs).toHaveLength(1);
    const [from, to] = span(runs[0]!);
    expect(from).toBeLessThan(5);
    // They part at y 800, 1100 m up from the terminal, and are more than a lane apart within 15 m or so.
    expect(to).toBeGreaterThan(1080);
    expect(to).toBeLessThan(1125);
    // The same place along both: a straight shared stretch is the same length on each.
    expect(mapAlong(runs[0]!.a, runs[0]!.b, 500)).toBeCloseTo(500, 0);
    expect(mapAlong(runs[0]!.b, runs[0]!.a, 500)).toBeCloseTo(500, 0);
    // Past either end of the run the map carries on a metre for a metre.
    expect(mapAlong(runs[0]!.a, runs[0]!.b, to + 30) - mapAlong(runs[0]!.a, runs[0]!.b, to)).toBeCloseTo(30, 6);
  });

  it("is the same run seen from either track", () => {
    const s = shared();
    const ml = s.runs(of("M", "outbound"), of("L", "outbound"))[0]!;
    const lm = s.runs(of("L", "outbound"), of("M", "outbound"))[0]!;
    expect(lm.a).toEqual(ml.b);
    expect(lm.b).toEqual(ml.a);
    // A fresh instance, asked the other way round first, finds exactly the same run.
    expect(shared().runs(of("L", "outbound"), of("M", "outbound"))[0]).toEqual(lm);
  });

  it("keeps both sides of a run strictly increasing, so it maps either way", () => {
    for (const r of shared().runs(of("M", "inbound"), of("L", "inbound"))) {
      for (let i = 1; i < r.a.length; i++) {
        expect(r.a[i]!).toBeGreaterThan(r.a[i - 1]!);
        expect(r.b[i]!).toBeGreaterThan(r.b[i - 1]!);
      }
    }
  });

  it("finds none between the two directions of one line, between agencies, or between levels", () => {
    const s = shared();
    expect(s.runs(of("M", "outbound"), of("M", "inbound"))).toEqual([]);
    expect(s.runs(of("M", "outbound"), of("L", "inbound"))).toEqual([]);
    expect(s.runs(of("M", "outbound"), of("Y", "outbound"))).toEqual([]); // BART beneath
    expect(s.runs(of("38", "outbound"), of("M", "outbound"))).toEqual([]); // a bus above the tunnel
    expect(s.runs(of("X", "outbound"), of("Z", "outbound"))).toEqual([]); // one place, run opposite ways
  });

  it("goes by the way the vehicles run, not what their feeds call it: the 9 outbound and the 19 inbound share the street", () => {
    const runs = shared().runs(of("9", "outbound"), of("19", "inbound"));
    expect(runs).toHaveLength(1);
    const [from, to] = span(runs[0]!);
    // The 19 runs up x 150 from y 1500 to y 500: 400 to 1400 m up the 9's track. It turns off at y 500.
    expect(from).toBeGreaterThan(395);
    expect(from).toBeLessThan(410);
    expect(to).toBeGreaterThan(1380);
    expect(to).toBeLessThan(1405);
    expect(shared().runs(of("9", "inbound"), of("19", "inbound"))).toEqual([]);
  });

  it("counts a streetcar's rails 1 m off a bus's road as its lane, and 4 m off as a lane of their own", () => {
    expect(shared().runs(of("9", "outbound"), of("F", "inbound"))).toHaveLength(1);
    expect(shared().runs(of("9", "outbound"), of("E", "outbound"))).toEqual([]);
  });
});
