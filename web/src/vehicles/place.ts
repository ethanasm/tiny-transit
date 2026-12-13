import type { Direction, Level, MapManifest, Shape, StaticData, Vehicle } from "@tms/shared";
import { project } from "@tms/shared";
import { type EN, type OnLine, fromEN, leftOf, nearestOnLine, shapeLine, toEN } from "../map/geom";

export type View = "front" | "tail" | "side-left" | "side-right";

export interface Placement {
  /** Full-resolution image px. */
  x: number;
  y: number;
  /** Direction of travel on screen, degrees clockwise from up. */
  screenAngle: number;
  view: View;
  level: Level;
  /** Metres left of the street centreline, facing outbound. 0 for street vehicles, which keep their GPS lane. */
  lane: number;
}

/** A vehicle farther than this from every shape of its line is drawn from its raw position and bearing. */
export const SNAP_METRES = 40;

/** Tunnel lanes, metres left of the street centreline when facing outbound. */
export const LANES: Record<"metro" | "bart", Record<Direction, number>> = {
  metro: { inbound: 10.5, outbound: 7.5 },
  bart: { inbound: 4.5, outbound: 1.5 },
};

export interface ShapeMatch {
  shape: Shape;
  on: OnLine;
}

/**
 * The shape this vehicle is running on: the nearest of its line's shapes within SNAP_METRES,
 * preferring its reported direction, then the one whose travel matches its bearing.
 */
export function matchShape(v: Vehicle, staticData: StaticData, m: MapManifest): ShapeMatch | null {
  const p = toEN(m, v);
  let best: (ShapeMatch & { score: number }) | null = null;
  for (const shape of staticData.shapes) {
    if (shape.line !== v.line || shape.agency !== v.agency) continue;
    const on = nearestOnLine(shapeLine(m, shape), p);
    if (!on || on.dist > SNAP_METRES) continue;
    let score = on.dist;
    if (v.direction && shape.direction !== v.direction) score += 1000;
    if (v.bearing !== null) {
      const b = bearingVector(v.bearing);
      score += (1 - (b.e * on.t.e + b.n * on.t.n)) * 10; // up to 20 m penalty for running the wrong way
    }
    if (!best || score < best.score) best = { shape, on, score };
  }
  return best && { shape: best.shape, on: best.on };
}

function bearingVector(deg: number): EN {
  const r = (deg * Math.PI) / 180;
  return { e: Math.sin(r), n: Math.cos(r) };
}

/** Screen angle (clockwise from up) of a ground direction. */
export function screenAngleOf(m: MapManifest, t: EN): number {
  const g = m.georef;
  const dx = g[0] * t.e + g[1] * t.n;
  const dy = g[3] * t.e + g[4] * t.n;
  const a = (Math.atan2(dx, -dy) * 180) / Math.PI;
  return (a + 360) % 360;
}

export function viewFor(screenAngle: number): View {
  if (screenAngle >= 135 && screenAngle < 225) return "front"; // coming down the screen, toward the camera
  if (screenAngle >= 315 || screenAngle < 45) return "tail";
  return screenAngle < 135 ? "side-right" : "side-left";
}

export function placeVehicle(v: Vehicle, staticData: StaticData, m: MapManifest): Placement | null {
  const match = matchShape(v, staticData, m);
  let ground: EN = toEN(m, v);
  let dir: EN;
  let level: Level = "street";
  let lane = 0;
  if (match) {
    const { shape, on } = match;
    level = shape.level;
    dir = on.t;
    if (level !== "street") {
      lane = LANES[level][shape.direction];
      // Left of outbound: for an inbound shape that is the right of its own direction of travel.
      const l = leftOf(on.t);
      const k = shape.direction === "outbound" ? lane : -lane;
      ground = { e: on.e + l.e * k, n: on.n + l.n * k };
    }
  } else {
    dir = bearingVector(v.bearing ?? 0);
  }
  const px = project(m, fromEN(m, ground));
  if (!(px.x >= 0 && px.x <= m.width && px.y >= 0 && px.y <= m.height)) return null;
  const screenAngle = screenAngleOf(m, dir);
  return { x: px.x, y: px.y, screenAngle, view: viewFor(screenAngle), level, lane };
}
