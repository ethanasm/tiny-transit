import { expect, it } from "vitest";
import { SfCamera } from "./sf";
import { fitTrip } from "./sf-trip-draw";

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
