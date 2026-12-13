import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { MapManifest, StaticData } from "@tms/shared";
import realStatic from "@tms/shared/data/static.json";
import type { Pt } from "../map/view";
import { Track, carPositions } from "../motion/track";
import { OUTLINE_CORNER_TURN, type OutlineCar, type OutlineRing, convexHull, outlineCorners, traceOutline } from "./outline";
import { pageTracks } from "./page-tracks";
import { SPRITE_SIZE, UNITS_PER_METRE } from "./sprites";

const MAP = new URL("../../public/map/", import.meta.url);
const realManifest = JSON.parse(readFileSync(new URL("manifest.json", MAP), "utf8")) as MapManifest;

/** A train of `n` cars laid out on a track as trainGeom does: each car one length behind the one ahead. */
function train(track: Track, s: number, n: number, kind: "lrv" | "bart_mid", pxPerMetre: number): { cars: OutlineCar[]; width: number } {
  const unit = pxPerMetre / UNITS_PER_METRE;
  const [w, h] = SPRITE_SIZE[kind];
  const overlap = kind === "lrv" ? 41 : 3;
  const poses = carPositions(track, s, n, Array(n).fill(h * unit - overlap * unit));
  return { cars: poses.map((p) => ({ x: p.x, y: p.y, angle: p.angle, len: h * unit })), width: w * unit };
}

/** Each car's corners, `inset` px inside it: where two cars meet a car's end may lie on the outline. */
function carCorners(cars: OutlineCar[], width: number, inset = 0.05): Pt[] {
  return cars.flatMap((c) => {
    const a = (c.angle * Math.PI) / 180;
    const d = { x: Math.sin(a), y: -Math.cos(a) };
    const l = c.len / 2 - inset;
    const w = width / 2 - inset;
    return [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([u, v]) => ({ x: c.x + d.x * l * u! + d.y * w * v!, y: c.y + d.y * l * u! - d.x * w * v! }));
  });
}

/** Even-odd point in polygon. */
function inside(poly: Pt[], p: Pt): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

/** A quarter circle of `radius` px, the way a track bends into a portal. */
const arc = (radius: number) =>
  new Track(Array.from({ length: 91 }, (_, i) => ({ x: 1000 + radius * Math.sin((i * Math.PI) / 180), y: 1000 - radius * Math.cos((i * Math.PI) / 180) })));

/** The straight box drawn before: the train's length by its width along the lead's direction, round its middle. */
function oldBox(cars: OutlineCar[], width: number, pad: number): Pt[] {
  const first = cars[0]!;
  const last = cars[cars.length - 1]!;
  const a = (first.angle * Math.PI) / 180;
  const f = { x: Math.sin(a), y: -Math.cos(a) };
  const b = (last.angle * Math.PI) / 180;
  const nose = { x: first.x + f.x * (first.len / 2), y: first.y + f.y * (first.len / 2) };
  const tail = { x: last.x - Math.sin(b) * (last.len / 2), y: last.y + Math.cos(b) * (last.len / 2) };
  const m = { x: (nose.x + tail.x) / 2, y: (nose.y + tail.y) / 2 };
  const len = first.len / 2 + Math.hypot(first.x - last.x, first.y - last.y) + last.len / 2 + pad;
  const w = width + pad;
  return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([u, v]) => ({ x: m.x + f.x * (len / 2) * u! + f.y * (w / 2) * v!, y: m.y + f.y * (len / 2) * u! - f.x * (w / 2) * v! }));
}

describe("outlineCorners", () => {
  it("is the box round the train on a straight", () => {
    const t = train(new Track([{ x: 100, y: 2000 }, { x: 100, y: 0 }]), 1500, 3, "lrv", 4);
    const ring = outlineCorners(t.cars, t.width, 6);
    expect(ring.corners).toHaveLength(8);
    const xs = ring.corners.map((p) => p.x);
    const ys = ring.corners.map((p) => p.y);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(t.width + 6, 6);
    const length = t.cars[0]!.len / 2 + (t.cars[0]!.y - t.cars[2]!.y) * -1 + t.cars[2]!.len / 2;
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(length + 6, 6);
  });

  it("holds every car on a curve, where the old straight box cut across them", () => {
    const track = arc(150);
    const t = train(track, track.length * 0.8, 2, "lrv", 4);
    expect(Math.abs(t.cars[1]!.angle - t.cars[0]!.angle)).toBeGreaterThan(10);
    const ring = outlineCorners(t.cars, t.width, 0.5);
    const corners = carCorners(t.cars, t.width);
    for (const p of corners) expect(inside(ring.corners, p)).toBe(true);
    const box = oldBox(t.cars, t.width, 0.5);
    expect(corners.some((p) => !inside(box, p))).toBe(true);
  });

  it("hugs the cars", () => {
    const track = arc(150);
    const t = train(track, track.length * 0.8, 2, "lrv", 4);
    const cars = carCorners(t.cars, t.width);
    for (const p of outlineCorners(t.cars, t.width, 6).corners) {
      const near = Math.min(...cars.map((q) => Math.hypot(q.x - p.x, q.y - p.y)));
      expect(near).toBeLessThan(6 * 1.5 + 4);
    }
  });

  it("is the hull round every car at a street corner", () => {
    const corner = new Track([{ x: 1000, y: 2000 }, { x: 1000, y: 1000 }, { x: 2000, y: 1000 }]);
    const t = train(corner, 1040, 2, "lrv", 4);
    expect(Math.abs(t.cars[1]!.angle - t.cars[0]!.angle)).toBeGreaterThan(OUTLINE_CORNER_TURN);
    const ring = outlineCorners(t.cars, t.width, 0.5);
    expect(ring.ends).toHaveLength(ring.corners.length);
    for (const p of carCorners(t.cars, t.width)) expect(inside(ring.corners, p)).toBe(true);
  });

  it("holds every car along every Muni Metro and BART track on the map", () => {
    const { tracks } = pageTracks(realStatic as StaticData, realManifest);
    let checked = 0;
    for (const lt of tracks.all.filter((t) => t.agency === "bart" || ["J", "K", "L", "M", "N", "T"].includes(t.line))) {
      const bart = lt.agency === "bart";
      for (let s = lt.track.length; s > 0; s -= 40) {
        const t = train(lt.track, s, bart ? 8 : 2, bart ? "bart_mid" : "lrv", realManifest.pxPerMetre);
        const ring = outlineCorners(t.cars, t.width, 0.5);
        const out = carCorners(t.cars, t.width).find((p) => !inside(ring.corners, p));
        expect(out, `${lt.line} at s ${s}`).toBeUndefined();
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(500);
  });
});

describe("traceOutline", () => {
  /** The points a path passes through, from a context that records them. */
  function trace(ring: OutlineRing, radius: number) {
    const ops: string[] = [];
    traceOutline(
      {
        moveTo: () => ops.push("move"),
        lineTo: () => ops.push("line"),
        arcTo: () => ops.push("arc"),
        closePath: () => ops.push("close"),
      },
      ring,
      radius,
    );
    return ops;
  }

  it("rounds the four ends and leaves the joins sharp", () => {
    const t = train(arc(150), 200, 3, "lrv", 4);
    const ring = outlineCorners(t.cars, t.width, 6);
    const ops = trace(ring, 5);
    expect(ops[0]).toBe("move");
    expect(ops.at(-1)).toBe("close");
    expect(ops.filter((o) => o === "arc")).toHaveLength(4);
    expect(ops.filter((o) => o === "line")).toHaveLength(ring.corners.length - 4);
  });
});

describe("convexHull", () => {
  it("drops the points inside", () => {
    const hull = convexHull([{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }, { x: 0, y: 2 }]);
    expect(hull).toHaveLength(4);
    expect(hull).not.toContainEqual({ x: 1, y: 1 });
  });
});
