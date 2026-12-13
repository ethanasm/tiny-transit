import { describe, expect, it } from "vitest";
import type { LineInfo } from "@tms/shared";
import { Camera } from "../map/view";
import { manifest, vehicleAt } from "../test/fixtures";
import { type Placed, hitVehicle } from "./layer";
import type { Sprites } from "./sprites";

const sprites = {} as Sprites; // geometry only: no images are drawn
const cam = new Camera(manifest.width, manifest.height, 390, 844);
const view = { manifest, get scale() { return cam.scale; }, toScreen: (p: { x: number; y: number }) => cam.toScreen(p) };
const yellow: LineInfo = { agency: "bart", line: "Yellow", name: "Yellow Line", mode: "bart", color: "#ffd200", textColor: "#000000", cars: 5 };

/** A train heading straight up the screen with its lead car at image point (x, y). */
function train(id: string, x: number, y: number, cars: number, line: LineInfo | undefined = yellow): Placed {
  return {
    vehicle: vehicleAt(x, y, { id, agency: "bart", line: "Yellow", cars, source: "estimated" }),
    placement: { x, y, screenAngle: 0, view: "tail", level: "bart", lane: 0 },
    fresh: "estimated",
    line,
  };
}

describe("hitVehicle", () => {
  it("hits the last car of a five-car train, well behind the lead", () => {
    const t = train("bart:1", 700, 900, 5);
    const lead = cam.toScreen(t.placement);
    const tail = { x: lead.x, y: lead.y + 150 }; // trailing cars run down the screen behind a train heading up
    expect(Math.hypot(tail.x - lead.x, tail.y - lead.y)).toBeGreaterThan(36); // the old point test missed here
    expect(hitVehicle([t], view, sprites, tail)?.vehicle.id).toBe("bart:1");
  });

  it("misses beside the train", () => {
    const t = train("bart:1", 700, 900, 5);
    const lead = cam.toScreen(t.placement);
    expect(hitVehicle([t], view, sprites, { x: lead.x + 60, y: lead.y + 60 })).toBeNull();
  });

  it("gives a one-car vehicle at least a fingertip of slop", () => {
    const t = train("bart:1", 700, 900, 1);
    const lead = cam.toScreen(t.placement);
    expect(hitVehicle([t], view, sprites, { x: lead.x + 18, y: lead.y })?.vehicle.id).toBe("bart:1");
  });

  it("picks the nearer of two trains side by side", () => {
    const a = train("bart:a", 700, 900, 5);
    const b = train("bart:b", 740, 900, 5);
    const sb = cam.toScreen(b.placement);
    expect(hitVehicle([a, b], view, sprites, { x: sb.x - 2, y: sb.y + 40 })?.vehicle.id).toBe("bart:b");
  });
});

describe("hitVehicle on a vehicle fading in or out", () => {
  it("ignores one less than a third in sight, and takes one more", () => {
    const t = train("bart:1", 700, 900, 1);
    const lead = cam.toScreen(t.placement);
    expect(hitVehicle([{ ...t, presence: 0.2 }], view, sprites, lead)).toBeNull();
    expect(hitVehicle([{ ...t, presence: 0.5 }], view, sprites, lead)?.vehicle.id).toBe("bart:1");
  });

  it("ignores the ghost fading off a track and takes the vehicle where it is now", () => {
    const ghost = { ...train("bart:1", 700, 900, 1), ghost: true as const };
    const live = train("bart:1", 700, 960, 1);
    const at = cam.toScreen(ghost.placement);
    expect(hitVehicle([live, ghost], view, sprites, at)?.placement.y).toBe(960);
    expect(hitVehicle([ghost], view, sprites, at)).toBeNull();
  });
});
