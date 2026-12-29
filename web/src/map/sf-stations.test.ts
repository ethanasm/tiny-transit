import { afterEach, expect, it, vi } from "vitest";
import { CityStations, EXITS, HALLS } from "./sf-stations";
import { SfCamera } from "./sf";
import stations from "../../../shared/data/city-stations.json";

afterEach(() => vi.unstubAllGlobals());

function setup() {
  vi.stubGlobal("Path2D", class { moveTo() {} lineTo() {} closePath() {} });
  const noop = () => {};
  const fill = vi.fn();
  const text = vi.fn();
  const ctx = {
    save: noop, restore: noop, translate: noop, scale: noop, beginPath: noop, arc: noop, roundRect: noop,
    stroke: noop, fill, fillText: text,
  } as unknown as CanvasRenderingContext2D;
  const cam = new SfCamera();
  cam.resize(390, 640);
  return { ctx, cam, fill, text, layer: new CityStations() };
}
const glen = stations.find((s) => s.placeIds.includes("glen-park"))!;
const powell = stations.find((s) => s.placeIds.includes("powell"))!;

it("shows halls, then exits, then their references as All SF zooms in", () => {
  const { ctx, cam, fill, text, layer } = setup();
  const at = powell.exits.find((e) => "ref" in e && e.ref === "B3")!;
  cam.move(at, cam.middle, HALLS - 0.1);
  layer.drawHalls(ctx, cam);
  expect(fill).not.toHaveBeenCalled();
  cam.move(at, cam.middle, HALLS);
  layer.drawHalls(ctx, cam);
  expect(fill).toHaveBeenCalledTimes(1);
  expect(layer.drawExits(ctx, cam)).toEqual([]);
  cam.move(at, cam.middle, EXITS);
  expect(layer.drawExits(ctx, cam).length).toBeGreaterThan(5);
  expect(text).not.toHaveBeenCalled();
  cam.move(at, cam.middle, 20);
  layer.drawExits(ctx, cam);
  expect(text.mock.calls.map(([ref]) => ref)).toContain("B3");
});

it("returns a box around each sign on screen for names and badges to avoid", () => {
  const { ctx, cam, layer } = setup();
  const exit = glen.exits[0]!;
  cam.move(exit, cam.middle, 20);
  const boxes = layer.drawExits(ctx, cam);
  expect(boxes).toHaveLength(1);
  const [box] = boxes;
  expect(box!.x + box!.w / 2).toBeCloseTo(cam.middle.x);
  expect(box!.y + box!.h / 2).toBeCloseTo(cam.middle.y);
});
