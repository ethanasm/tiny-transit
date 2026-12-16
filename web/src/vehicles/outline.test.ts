import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { MapManifest, StaticData } from "@tms/shared";
import realStatic from "@tms/shared/data/static.json";
import type { Pt } from "../map/view";
import { Track, carPositions } from "../motion/track";
import { OUTLINE_CORNER_TURN, type OutlineCar, type OutlineRing, convexHull, outlineCorners, traceOutline } from "./outline";
import { pageTracks } from "./page-tracks";
import { SPRITE_SIZE, UNITS_PER_METRE, trainLook } from "./sprites";

const MAP = new URL("../../public/lidar/", import.meta.url);
const realManifest = JSON.parse(readFileSync(new URL("manifest.json", MAP), "utf8")) as MapManifest;

/**
 * A train of `n` cars laid out on a track as trainGeom does: each car one length behind the one
 * ahead, then drawn at `zoom` screen px per image px.
 */
function train(track: Track, s: number, n: number, kind: "lrv" | "bart_mid", pxPerMetre: number, zoom = 1): { cars: OutlineCar[]; width: number } {
  const unit = pxPerMetre / UNITS_PER_METRE;
  const [w, h] = SPRITE_SIZE[kind];
  const overlap = trainLook(kind === "lrv" ? "metro" : "bart", n, "tail", 0).overlap; // as the sprites have it
  const poses = carPositions(track, s, n, Array(n).fill(h * unit - overlap * unit));
  return { cars: poses.map((p) => ({ x: p.x * zoom, y: p.y * zoom, angle: p.angle, len: h * unit * zoom })), width: w * unit * zoom };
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
    expect(ring.corners).toHaveLength(4); // the joins on a straight are dropped: they don't step out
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

  /** The first two edges of a ring that cross, if any: a stroke round it would draw a bow tie. */
  function selfCrossing(ring: Pt[]): [number, number] | null {
    const side = (o: Pt, p: Pt, q: Pt) => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        const [a, b, c, d] = [ring[i]!, ring[(i + 1) % n]!, ring[j]!, ring[(j + 1) % n]!];
        if (side(c, d, a) * side(c, d, b) < -1e-9 && side(a, b, c) * side(a, b, d) < -1e-9) return [i, j];
      }
    }
    return null;
  }

  /**
   * The first car edge (each car's box a hair inside) that a ring edge runs through, if any: a car
   * can have all its corners inside while the outline cuts across it.
   */
  function cutThrough(ring: Pt[], cars: OutlineCar[], width: number): [number, number] | null {
    const side = (o: Pt, p: Pt, q: Pt) => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
    const corners = carCorners(cars, width);
    for (let c = 0; c < cars.length; c++) {
      // carCorners gives front-left, front-right, back-left, back-right: go round the box.
      const [fl, fr, bl, br] = corners.slice(c * 4, c * 4 + 4) as [Pt, Pt, Pt, Pt];
      const box = [fl, fr, br, bl];
      for (let e = 0; e < 4; e++) {
        const [a, b] = [box[e]!, box[(e + 1) % 4]!];
        for (let k = 0; k < ring.length; k++) {
          const [p, q] = [ring[k]!, ring[(k + 1) % ring.length]!];
          if (side(p, q, a) * side(p, q, b) < -1e-9 && side(a, b, p) * side(a, b, q) < -1e-9) return [c, e];
        }
      }
    }
    return null;
  }

  // At the pads drawn (3, 6 and 8 px) and three zooms, every 40 px (13 px on the J, N and T, where
  // a car's corner can land inside the next car), and every 3 px where the N and the J have kinks
  // that once put two cars side by side and the outline across them. Car edges as well as corners.
  it("holds every car and never crosses itself along every Muni Metro and BART track on the map", () => {
    const { tracks } = pageTracks(realStatic as StaticData, realManifest);
    const kinks = [[2200, 2400], [4900, 5100], [8600, 8850], [20150, 20400], [28550, 28700], [35250, 35450]] as const;
    let checked = 0;
    for (const lt of tracks.all.filter((t) => t.agency === "bart" || ["J", "K", "L", "M", "N", "T"].includes(t.line))) {
      const bart = lt.agency === "bart";
      const places: number[] = [];
      const step = ["J", "N", "T"].includes(lt.line) ? 13 : 40;
      for (let s = lt.track.length; s > 0; s -= step) places.push(s);
      if (lt.line === "J" || lt.line === "N") for (const [a, b] of kinks) for (let s = a; s <= b; s += 3) places.push(s);
      for (const zoom of [0.4, 1, 2.5]) {
        for (const s of places.filter((s) => s > 0 && s < lt.track.length)) {
          const t = train(lt.track, s, bart ? 8 : 2, bart ? "bart_mid" : "lrv", realManifest.pxPerMetre, zoom);
          for (const pad of [3, 6, 8]) {
            const ring = outlineCorners(t.cars, t.width, pad);
            expect(selfCrossing(ring.corners), `${lt.line} ${lt.direction} at s ${s}, zoom ${zoom}, pad ${pad}`).toBeNull();
            const out = carCorners(t.cars, t.width).find((p) => !inside(ring.corners, p));
            expect(out, `${lt.line} ${lt.direction} at s ${s}, zoom ${zoom}, pad ${pad}`).toBeUndefined();
            expect(cutThrough(ring.corners, t.cars, t.width), `${lt.line} ${lt.direction} at s ${s}, zoom ${zoom}, pad ${pad}: an edge through a car`).toBeNull();
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(5000);
  }, 60_000); // about 2 s here, 9 s on a CI runner: well over vitest's default 5 s

  it("stays simple at the peer review's kink on the N, where two cars stand side by side", () => {
    // At 2.5 points per image px the chord between the two cars disagrees with both their headings.
    const unit = (realManifest.pxPerMetre / UNITS_PER_METRE) * 2.5;
    const [w, h] = SPRITE_SIZE.lrv;
    const cars = [
      { x: 3406.83, y: 4137.36, angle: 342.41, len: h * unit },
      { x: 3392.28, y: 4385.96, angle: 352.67, len: h * unit },
    ];
    for (const pad of [3, 6, 8]) {
      const ring = outlineCorners(cars, w * unit, pad);
      expect(selfCrossing(ring.corners), `pad ${pad}`).toBeNull();
      for (const p of carCorners(cars, w * unit)) expect(inside(ring.corners, p)).toBe(true);
      expect(cutThrough(ring.corners, cars, w * unit), `pad ${pad}`).toBeNull();
    }
  });

  it("doesn't run through the next car at the round-2 review's join on the J", () => {
    // The J outbound at s 28836, zoom 1: cars turned 11 degrees apart, and the car ahead's rear
    // corner inside the car behind, so an edge from it cut the car behind with every corner inside.
    const cars = [
      { x: 1231.5441423025945, y: 1525.8131019152588, angle: 303.1941562101356, len: 116.75639 },
      { x: 1318.761677133224, y: 1582.8739534539582, angle: 314.67041471125094, len: 116.75639 },
    ];
    const width = 18.3387;
    for (const pad of [3, 6, 8]) {
      const ring = outlineCorners(cars, width, pad);
      expect(selfCrossing(ring.corners), `pad ${pad}`).toBeNull();
      for (const p of carCorners(cars, width)) expect(inside(ring.corners, p)).toBe(true);
      expect(cutThrough(ring.corners, cars, width), `pad ${pad}`).toBeNull();
    }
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
