import { afterEach, describe, expect, it, vi } from "vitest";
import rail from "../../public/sf/rail.json";
import type { Sprites } from "../vehicles/sprites";
import { busyCity } from "../test/busy-city";
import { type Fix, type Network, SfCamera, vehicleVisibility } from "./sf";
import { type Box, overlap } from "./sf-draw";
import { CityFleet } from "./sf-fleet";
import { type Marker, placeMarkers } from "./sf-markers";
import { marketPoint } from "./sf-tracks";
import { CityVehicles } from "./sf-vehicles";
import type { Pt } from "./view";

const view = { w: 390, h: 700 };
const open = () => true;
const around = ({ x, y }: Pt, side: number): Box => ({ x: x - side / 2, y: y - side / 2, w: side, h: side });
const marker = (x: number, y: number, bus = false, angle = 0): Marker =>
  ({ p: { x, y }, angle, bus, boxes: [around({ x, y }, 36), around({ x, y }, 22)] });
const apart = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

describe("placing every vehicle", () => {
  it("keeps the full badge where there is room, then the mini badge, then a dot", () => {
    const tiers = (gap: number) => placeMarkers([marker(100, 100), marker(100 + gap, 100)], view, [], open).map(m => m.tier);
    expect(tiers(60)).toEqual([0, 0]);
    expect(tiers(36)).toEqual([0, 1]);
    expect(tiers(18)).toEqual([1, 2]);
  });

  it("names one of two close trains and keeps the other's dot beside it", () => {
    const [named, dot] = placeMarkers([marker(100, 100), marker(104, 100)], view, [], open);
    expect(named!.tier).toBe(1);
    expect(dot!.tier).toBe(2);
    expect(apart(dot!.p, { x: 104, y: 100 })).toBeLessThanOrEqual(18);
    expect(dot!.box.y + dot!.box.h <= named!.box.y || dot!.box.y >= named!.box.y + named!.box.h ||
      dot!.box.x + dot!.box.w <= named!.box.x || dot!.box.x >= named!.box.x + named!.box.w).toBe(true);
    // A third train there would be pushed too far, so all three are dots.
    expect(placeMarkers([marker(100, 100), marker(104, 100), marker(108, 100)], view, [], open).map(m => m.tier)).toEqual([2, 2, 2]);
  });

  it("gives trains reported at one point a dot each, on their own side of the track", () => {
    const [east, west, third] = placeMarkers([
      marker(200, 200, false, Math.PI / 2), marker(200, 200, false, -Math.PI / 2), marker(200, 200, false, Math.PI / 2),
    ], view, [], open);
    expect(east).toMatchObject({ tier: 2, p: { x: 200, y: 200 } });
    expect(west!.p.y).toBeCloseTo(193);
    expect(third!.p.y).toBeCloseTo(207);
  });

  it("never covers another train with a badge, and never gives up a train's badge for a bus", () => {
    const [train, bus] = placeMarkers([marker(100, 100), marker(110, 100, true)], view, [], open);
    expect(train!.tier).toBe(0);
    expect(bus!.tier).toBe(2);
    expect(bus!.p.x).toBeGreaterThan(118);
  });

  it("uses a smaller marker at the edge and beside a label", () => {
    const [edge, corner, named, behind] = placeMarkers([marker(15, 300), marker(2, 2), marker(200, 300), marker(300, 300)], view,
      [{ x: 215, y: 290, w: 60, h: 20 }, { x: 290, y: 290, w: 40, h: 20 }], open);
    expect(edge!.tier).toBe(1);
    expect(corner).toMatchObject({ tier: 2 });
    expect(named!.tier).toBe(1);
    // Clear of the label, but still next to its real position.
    expect(behind!.tier).toBe(2);
    expect(apart(behind!.p, { x: 300, y: 300 })).toBeLessThanOrEqual(18);
    expect(overlap({ ...behind!.box, w: 5, h: 5 }, { x: 290, y: 294, w: 40, h: 12 })).toBe(false);
  });

  it("falls back to the true position instead of dropping a vehicle", () => {
    const crowd = Array.from({ length: 60 }, () => marker(200, 200));
    const placed = placeMarkers(crowd, view, [], open);
    expect(placed).toHaveLength(60);
    expect(placed.at(-1)).toMatchObject({ tier: 2, p: { x: 200, y: 200 } });
    expect(placeMarkers([marker(200, 200)], view, [around({ x: 200, y: 200 }, 80)], () => false)).toHaveLength(1);
  });
});

describe("a rush-hour All SF map", () => {
  afterEach(() => vi.unstubAllGlobals());
  const network = rail as unknown as Network;

  function draw(cam: SfCamera, fixes: Fix[], selected?: string) {
    vi.stubGlobal("Image", class { naturalWidth = 0; });
    const noop = () => {};
    const ctx = new Proxy({}, { get: (_, key) => key === "globalAlpha" ? 1 : noop, set: () => true }) as CanvasRenderingContext2D;
    const fleet = new CityFleet(network);
    fleet.update(fixes, 1000, 0, true);
    fleet.select(fixes.find(f => f.id === selected), 1000);
    const layer = new CityVehicles({} as Sprites, noop, () => undefined);
    layer.draw(ctx, cam, fleet, [], 1000, 0, true, selected);
    const seen = new Set<string>();
    // Zero padding finds only the ink, not a generous touch target.
    // Every other pixel is enough, the smallest target is 5 across.
    for (let y = 0; y < cam.height; y += 2) for (let x = 0; x < cam.width; x += 2) {
      const id = layer.hit(cam, { x, y }, 0)?.id;
      if (id) seen.add(id);
    }
    return seen;
  }

  const onScreen = (cam: SfCamera, fixes: Fix[]) => fixes.filter(fix => {
    const p = cam.screen(marketPoint(fix, network.routes.find(r => r.line === fix.line)!.mode, cam.scale));
    return p.x >= 0 && p.y >= 0 && p.x <= cam.width && p.y <= cam.height && vehicleVisibility(fix, cam.scale) > 0;
  }).map(f => f.id).sort();

  for (const [name, width, height, framing] of [
    ["phone", 390, 700, "initial"], ["phone fit", 390, 700, "fit"], ["desktop", 1280, 800, "initial"],
  ] as const) {
    it(`shows and can tap every train: ${name}`, () => {
      const cam = new SfCamera();
      cam.resize(width, height);
      cam.fit(framing);
      const fixes = busyCity(network, 1000);
      expect(fixes.length).toBeGreaterThan(110);
      const expected = onScreen(cam, fixes);
      expect(expected.length).toBeGreaterThan(60);
      expect([...draw(cam, fixes)].sort()).toEqual(expected);
    });
  }

  it("shows a crowded follower as a dot when there is no room for its badge", () => {
    const cam = new SfCamera();
    cam.resize(120, 120);
    const lead = busyCity(network, 1000).find(f => f.line === "N" && f.x > 700 && f.x < 800)!;
    cam.move(lead, cam.middle, 1);
    const route = network.routes.find(r => r.line === "N")!;
    const path = route.paths[route.directions!.indexOf(lead.direction!)]!;
    const at = path.findIndex(([x, y]) => Math.hypot(x - lead.x, y - lead.y) < 6);
    const fixes = [lead, ...path.slice(Math.max(0, at - 14), at).map(([x, y], i) => ({ ...lead, id: "f" + i, x, y }))];
    const fleet = new CityFleet(network);
    fleet.update(fixes, 1000, 0, true);
    const ids = fleet.select(lead, 1000)!.ids;
    expect(ids.length).toBeGreaterThan(5);
    const seen = draw(cam, fixes, lead.id);
    expect(seen.has(lead.id)).toBe(true);
    expect(seen.size).toBeGreaterThan(5);
  });
});
