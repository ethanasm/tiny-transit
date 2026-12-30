import { expect, it } from "vitest";
import { SfCamera } from "./sf";
import { drawTrip, fitTrip } from "./sf-trip-draw";

it("frames a southern station and approaching train above the trip sheet", () => {
  const cam = new SfCamera();
  cam.resize(390, 700);
  const church = { x: 780, y: 553 }, balboa = { x: 633, y: 897 };
  const train = { id: "K1", line: "K", x: 1045, y: 359, angle: 234, time: 0 };
  const map = { left: 0, top: 0, width: 390, height: 700 };
  const panel = { left: 8, top: 350, width: 374, right: 382 };
  const path = [church, { x: 489, y: 740 }, balboa];
  for (const vehicles of [[], [train]]) {
    fitTrip(cam, map, panel, [{ path, vehicleId: train.id }], vehicles);
    for (const p of [...path, ...vehicles]) {
      const { x, y } = cam.screen(p);
      expect(x).toBeGreaterThan(25);
      expect(x).toBeLessThan(365);
      expect(y).toBeGreaterThan(25);
      expect(y).toBeLessThan(325);
    }
    cam.clearInsets();
    expect(cam.middle).toEqual({ x: 195, y: 350 });
  }
});

it("draws the way the train comes in its line's color, with the start of the trip still at the rider", () => {
  const cam = new SfCamera();
  cam.resize(390, 700);
  const strokes: string[] = [], dots: { x: number; y: number; fill: string }[] = [], names: string[] = [];
  let arc = { x: 0, y: 0 };
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (o, k) => k === "stroke" ? () => strokes.push(String(o.strokeStyle)) : k === "arc" ? (x: number, y: number) => { arc = { x, y }; } :
      k === "fill" ? () => dots.push({ ...arc, fill: String(o.fillStyle) }) : k === "fillText" ? (t: string) => names.push(t) :
      k === "measureText" ? () => ({ width: 40 }) : k in o ? o[k as string] : () => {},
    set: (o, k, v) => { o[k as string] = v; return true; },
  }) as unknown as CanvasRenderingContext2D;
  const leg = { minutes: 1, metres: 1, line: "", mode: "", destination: "", stops: 0, wait: 0, vehicleId: "" };
  const home = { x: 700, y: 500 }, church = { x: 780, y: 553 }, castro = { x: 740, y: 600 };
  drawTrip(ctx, cam, [
    { ...leg, kind: "ride", line: "M", from: "Church", to: "Church", path: [castro, church], approach: true },
    { ...leg, kind: "walk", from: "Home", to: "Church", path: [home, church] },
  ], () => "#008547");
  expect(strokes).toContain("#008547");
  expect(names).toEqual(["Church"]);
  expect(dots).toContainEqual({ ...cam.screen(home), fill: "#217aff" });
  expect(dots).not.toContainEqual({ ...cam.screen(castro), fill: "#217aff" });
});
