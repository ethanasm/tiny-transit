import type { Shape, StaticData } from "@tms/shared";
import { fromMetres } from "@tms/shared";
import { describe, expect, it } from "vitest";
import { nearestOnLine, shapeLine, toEN } from "../map/geom";
import { manifest, staticData } from "../test/fixtures";
import { BAND_METRES, layoutTunnels, shiftFor } from "./band";

const o = manifest.origin;
/** A shape from ground metres east and north of the map origin. */
function shape(id: string, level: Shape["level"], direction: Shape["direction"], pts: [number, number][]): Shape {
  const [agency, line] = id.split(":") as [Shape["agency"], string];
  return {
    id, agency, line, direction, level, seq: 0,
    points: pts.map(([e, n]) => {
      const p = fromMetres(o, e, n);
      return [p.lat, p.lon];
    }),
  };
}
const data = (shapes: Shape[]): StaticData => ({ ...staticData, shapes });

/** Signed metres to the right of a north-running line at x = e0: how far east a laid-out shape sits. */
const eastOf = (d: StaticData, id: string, n: number) => {
  const s = d.shapes.find((x) => x.id === id)!;
  const on = nearestOnLine(shapeLine(manifest, s), { e: 0, n })!;
  return on.e;
};

describe("shiftFor", () => {
  it("centres a shared pair on the street and a lone subway on itself", () => {
    expect(shiftFor("bart", true)).toBe(BAND_METRES);
    expect(shiftFor("metro", true)).toBe(BAND_METRES);
    expect(shiftFor("bart", false)).toBe(3);
    expect(shiftFor("metro", false)).toBe(9);
  });
});

describe("layoutTunnels", () => {
  // Outbound runs north; LANES are to the left (west) of outbound, so a move to the right is east.
  const bart = shape("bart:Red", "bart", "outbound", [[0, 0], [0, 1000]]);
  const bartIn = shape("bart:Red", "bart", "inbound", [[0, 1000], [0, 0]]);
  const metro = shape("muni:K", "metro", "outbound", [[0, 0], [0, 2000]]);
  const street = shape("muni:F", "street", "outbound", [[0, 0], [0, 2000]]);
  const laid = layoutTunnels(data([bart, bartIn, metro, street]), manifest);

  it("moves both subways 6 m right where they share the street, so the pair is centred", () => {
    expect(eastOf(laid, "bart:Red", 500)).toBeCloseTo(6, 6);
    expect(eastOf(laid, "muni:K", 500)).toBeCloseTo(6, 6);
  });

  it("moves an inbound shape the same way on the ground", () => {
    const s = laid.shapes[1]!;
    expect(s.direction).toBe("inbound");
    expect(nearestOnLine(shapeLine(manifest, s), { e: 0, n: 500 })!.e).toBeCloseTo(6, 6);
  });

  it("centres the Metro band on its shape where BART has left, easing across", () => {
    expect(eastOf(laid, "muni:K", 1500)).toBeCloseTo(9, 6);
    // Easing: the 3 m move is spread along the line, never sharper than 1 in 10.
    const pts = shapeLine(manifest, laid.shapes[2]!).pts;
    for (let i = 1; i < pts.length; i++) expect(Math.abs(pts[i]!.e - pts[i - 1]!.e) / Math.abs(pts[i]!.n - pts[i - 1]!.n)).toBeLessThan(0.1);
  });

  it("keeps street shapes as they are, and straight shapes light", () => {
    expect(laid.shapes[3]).toBe(street);
    expect(laid.shapes[0]!.points.length).toBe(2);
  });

  it("puts the sample data's tunnel band under the middle of Market", () => {
    const laidSample = layoutTunnels(staticData, manifest);
    for (const s of laidSample.shapes) {
      if (s.level === "street") continue;
      const line = shapeLine(manifest, s);
      const mid = line.pts[Math.floor(line.pts.length / 2)]!;
      // The original shape is the street's centreline: the laid one is moved off it by its shift.
      const orig = staticData.shapes.find((x) => x.id === s.id)!;
      const on = nearestOnLine(shapeLine(manifest, orig), mid)!;
      expect(on.dist).toBeGreaterThan(2.9);
      expect(on.dist).toBeLessThan(9.1);
      expect(toEN(manifest, { lat: s.points[0]![0], lon: s.points[0]![1] })).toBeTruthy();
    }
  });
});

describe("vehicle tracks on the laid-out tunnels (shipped data)", () => {
  it("cross from tunnel to street at every portal without doubling back", async () => {
    const built = (await import("../../../shared/data/static.json")).default as unknown as StaticData;
    const map = (await import("../../public/map/manifest.json")).default as unknown as typeof manifest;
    const { Tracks } = await import("./place");
    const tracks = new Tracks(layoutTunnels(built, map), map);
    let joins = 0;
    for (const lt of tracks.all) {
      const { pts, cum } = lt.ground;
      // Stretch boundaries between street and tunnel: the portals.
      const portals = lt.stretches.slice(1).filter((s, i) => (s.level === "street") !== (lt.stretches[i]!.level === "street")).map((s) => s.from);
      joins += portals.length;
      for (let i = 1; i + 1 < pts.length; i++) {
        if (!portals.some((at) => Math.abs(cum[i]! - at) < 50)) continue;
        const [a, b, c] = [pts[i - 1]!, pts[i]!, pts[i + 1]!];
        const cos = ((b.e - a.e) * (c.e - b.e) + (b.n - a.n) * (c.n - b.n)) / (Math.hypot(b.e - a.e, b.n - a.n) * Math.hypot(c.e - b.e, c.n - b.n));
        const turn = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
        expect(turn, `${lt.line} ${lt.direction} at ${cum[i]!.toFixed(0)} m`).toBeLessThan(45);
      }
    }
    expect(joins).toBeGreaterThanOrEqual(8);
  });
});
