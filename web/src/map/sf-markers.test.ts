import { afterEach, describe, expect, it, vi } from "vitest";
import rail from "../../public/sf/rail.json";
import type { Sprites } from "../vehicles/sprites";
import { busyCity } from "../test/busy-city";
import { type Fix, type Network, SfCamera, vehicleVisibility } from "./sf";
import { type Box, overlap } from "./sf-draw";
import { CityFleet } from "./sf-fleet";
import { type Hold, type Marker, MarkerMotion, placeMarkers } from "./sf-markers";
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

describe("keeping markers calm", () => {
  const hold = (tier: Hold["tier"], dx = 0, dy = 0, ready = false): Hold => ({ tier, dx, dy, ready });
  const place = (...items: Marker[]) => placeMarkers(items, view, [], open);

  it("keeps a badge until it is covered, and takes a bigger one only with room to spare for a while", () => {
    const second = (gap: number, held?: Hold) => place({ ...marker(100, 100), held: hold(0) }, { ...marker(100 + gap, 100), held })[1]!;
    // 38 px is a little too close for a new badge, and fine for one that is there.
    expect(second(38).tier).toBe(1);
    expect(second(38, hold(0)).tier).toBe(0);
    expect(second(35, hold(0)).tier).toBe(1);
    expect(second(41, hold(1, 0, 0, true))).toMatchObject({ tier: 1, wants: false });
    expect(second(44, hold(1))).toMatchObject({ tier: 1, wants: true });
    expect(second(44, hold(1, 0, 0, true)).tier).toBe(0);
  });

  it("lets the vehicle with the badge keep it, without changing the order they are painted in", () => {
    const [first, second] = place({ ...marker(100, 100), held: hold(2) }, { ...marker(104, 100), held: hold(1) });
    expect([first!.tier, second!.tier]).toEqual([2, 1]);
    // But a stale report still gives way to a live one.
    const [live, stale] = place({ ...marker(100, 100), priority: 0, held: hold(2, 0, 0, true) }, { ...marker(104, 100), priority: 1, held: hold(1) });
    expect([live!.tier, stale!.tier]).toEqual([1, 2]);
  });

  it("lets a vehicle wait for its badge while a name is in the way", () => {
    const name = [{ x: 90, y: 85, w: 40, h: 8 }];
    expect(placeMarkers([{ ...marker(100, 100), held: hold(2) }], view, name, open)[0]).toMatchObject({ tier: 2, wants: true });
  });

  it("leaves a dot on its side, and moves it to the next spot along when that is taken", () => {
    // No room for a badge anywhere near the edge, so these are all dots.
    const dot = (x: number, y: number, held?: Hold): Marker => ({ ...marker(x, y), boxes: [around({ x: -50, y: 0 }, 1), around({ x: -50, y: 0 }, 1)], held });
    const beside = place(dot(200, 200, hold(2)), dot(205, 200, hold(2, 0, 7)))[1]!;
    expect(beside.p).toEqual({ x: 205, y: 207 });
    // It returns to its position only once the other is well clear.
    expect(place(dot(200, 200, hold(2)), dot(208, 200, hold(2, 0, 7)))[1]!.p.y).toBe(207);
    expect(place(dot(200, 200, hold(2)), dot(211, 200, hold(2, 0, 7)))[1]!.p).toEqual({ x: 211, y: 200 });
    const moved = place(dot(200, 200, hold(2)), dot(200, 207, hold(2)), dot(200, 200, hold(2, 0, 7)))[2]!;
    expect(moved.p.y).toBeGreaterThanOrEqual(200);
    // A badge that stood far off leaves no dot out there.
    const home = place(dot(200, 200, hold(2)), dot(200, 200, hold(0, 120, 0)))[1]!;
    expect(apart(home.p, { x: 200, y: 200 })).toBeLessThanOrEqual(18.01);
    // One on its way back never pushes out a dot that is there, whichever comes first.
    const [back, there] = place(dot(205, 200, hold(2, 0, 7)), dot(200, 200, hold(2)));
    expect([back!.p, there!.p]).toEqual([{ x: 205, y: 207 }, { x: 200, y: 200 }]);
  });

  it("changes little and never abruptly as two trains creep past each other", () => {
    const run = (calm: boolean) => {
      const motion = new MarkerMotion();
      let last: { x: number; y: number; size: number }[] | undefined;
      let tiers: number[] = [], changes = 0, step = 0, grow = 0;
      for (let f = 0; f < 60 * 30; f++) {
        const ms = f * 1000 / 30;
        // 2 px/s each, with a wobble of half a pixel.
        const ps = [60 - f / 15, f / 15 - 60].map((x, i) => ({ x: 200 + x + Math.sin(f / 3 + 3 * i) / 2, y: 200 + i }));
        const items = ps.map((p, i) => ({ ...marker(p.x, p.y, false, i ? Math.PI / 2 : -Math.PI / 2),
          held: calm ? motion.held(String(i), ms, 1) : undefined }));
        const placed = place(...items);
        const { drawn } = motion.step(placed.map((m, i) => ({ id: String(i), p: ps[i]!, world: ps[i]!, full: 1, placed: m })), ms, 1, !calm);
        const now = drawn.map((d, i) => ({ x: d.x - ps[i]!.x, y: d.y - ps[i]!.y, size: d.size }));
        now.forEach((d, i) => {
          if (last && tiers[i] !== placed[i]!.tier) changes++;
          step = Math.max(step, last ? Math.hypot(d.x - last[i]!.x, d.y - last[i]!.y) : 0);
          grow = Math.max(grow, last ? Math.abs(d.size - last[i]!.size) : 0);
        });
        tiers = placed.map(m => m.tier);
        last = now;
      }
      return { changes, step, grow };
    };
    const jumpy = run(false), calm = run(true);
    expect(jumpy.step).toBeGreaterThan(6);
    expect(jumpy.grow).toBeGreaterThan(.3);
    expect(calm.changes).toBeLessThan(jumpy.changes);
    expect(calm.changes).toBeLessThanOrEqual(8);
    expect(calm.step).toBeLessThan(4);
    expect(calm.grow).toBeLessThan(.1);
  });

  it("slides to a small correction, jumps to a far one, and never eases with reduced motion", () => {
    const at = (x: number, ms: number, motion: MarkerMotion, reduced = false) => {
      const p = { x, y: 100 };
      return motion.step([{ id: "a", p, world: p, full: 1, placed: placeMarkers([marker(x, 100)], view, [], open)[0]! }], ms, 1, reduced);
    };
    const near = new MarkerMotion();
    expect(at(100, 0, near)).toMatchObject({ drawn: [{ x: 100 }], moving: false });
    const first = at(120, 33, near);
    expect(first.moving).toBe(true);
    expect(first.drawn[0]!.x).toBeLessThan(105);
    let x = first.drawn[0]!.x;
    for (let ms = 66; ms < 900; ms += 33) {
      const next = at(120, ms, near).drawn[0]!.x;
      expect(next).toBeGreaterThanOrEqual(x);
      x = next;
    }
    expect(at(120, 933, near)).toMatchObject({ drawn: [{ x: 120 }], moving: false });
    expect(at(200, 966, near)).toMatchObject({ drawn: [{ x: 200 }], moving: false });
    // No frames are drawn while nothing moves. The next change still glides.
    const rested = at(220, 16_000, near);
    expect(rested.moving).toBe(true);
    expect(rested.drawn[0]!.x).toBeLessThan(205);
    const reduced = new MarkerMotion();
    at(100, 0, reduced, true);
    expect(at(120, 33, reduced, true)).toMatchObject({ drawn: [{ x: 120 }], moving: false });
  });

  it("grows at the next report with reduced motion, which draws no frames to wait for", () => {
    const motion = new MarkerMotion();
    const second = (x: number, ms: number) => {
      motion.show("", 1, true);
      const items = [marker(100, 100), marker(x, 100)].map((m, i) => ({ ...m, held: motion.held(String(i), ms, 1) }));
      const placed = place(...items);
      const { moving } = motion.step(placed.map((m, i) => ({ id: String(i), p: items[i]!.p, world: items[i]!.p, full: 1, placed: m })), ms, 1, true);
      expect(moving).toBe(false);
      return placed[1]!.tier;
    };
    expect(second(104, 0)).toBeGreaterThan(0);
    expect(second(200, 15_000)).toBe(0);
  });

  it("stops asking for frames when a vehicle can't have the room it waits for", () => {
    const motion = new MarkerMotion();
    const name = [{ x: 90, y: 85, w: 40, h: 8 }];
    const run = (ms: number) => {
      const item = { ...marker(100, 100), held: motion.held("a", ms, 1) ?? hold(2) };
      return motion.step([{ id: "a", p: item.p, world: item.p, full: 1, placed: placeMarkers([item], view, name, open)[0]! }], ms, 1, false).moving;
    };
    expect(run(0)).toBe(true);
    expect(run(1000)).toBe(true);
    expect(run(1300)).toBe(false);
  });
});

describe("a rush-hour All SF map", () => {
  afterEach(() => vi.unstubAllGlobals());
  const network = rail as unknown as Network;

  const noop = () => {};
  const ctx = new Proxy({}, { get: (_, key) => key === "globalAlpha" ? 1 : noop, set: () => true }) as CanvasRenderingContext2D;

  function draw(cam: SfCamera, fixes: Fix[], selected?: string) {
    vi.stubGlobal("Image", class { naturalWidth = 0; });
    const fleet = new CityFleet(network);
    // Streetcars and cable cars too, for the most markers the map can ever have to place.
    fleet.focus = new Set(fixes.map(f => f.id));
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

  // A train with a queue behind it on the N, in a view of this size.
  function queue(width: number, height: number) {
    const cam = new SfCamera();
    cam.resize(width, height);
    const lead = busyCity(network, 1000).find(f => f.line === "N" && f.x > 700 && f.x < 800)!;
    cam.move(lead, cam.middle, 1);
    const route = network.routes.find(r => r.line === "N")!;
    const path = route.paths[route.directions!.indexOf(lead.direction!)]!;
    const at = path.findIndex(([x, y]) => Math.hypot(x - lead.x, y - lead.y) < 6);
    const fixes = [lead, ...path.slice(Math.max(0, at - 14), at).map(([x, y], i) => ({ ...lead, id: "f" + i, x, y }))];
    const fleet = new CityFleet(network);
    fleet.update(fixes, 1000, 0, true);
    return { cam, lead, fixes, fleet, ids: fleet.select(lead, 1000)!.ids };
  }

  it("shows a crowded follower as a dot when there is no room for its badge", () => {
    const { cam, lead, fixes, ids } = queue(120, 120);
    expect(ids.length).toBeGreaterThan(5);
    const seen = draw(cam, fixes, lead.id);
    expect(seen.has(lead.id)).toBe(true);
    expect(seen.size).toBeGreaterThan(5);
  });

  type Inside = { hits: { fix: Fix; x: number; y: number }[] };
  for (const [width, height] of [[120, 120], [390, 300]] as const) {
    it(`settles the queue behind a chosen train, and leaves it there: ${width}x${height}`, () => {
      vi.stubGlobal("Image", class { naturalWidth = 0; });
      const { cam, lead, fleet } = queue(width, height);
      const layer = new CityVehicles({} as Sprites, noop, () => undefined);
      const frame = (ms: number) => {
        const { moving } = layer.draw(ctx, cam, fleet, [], 1000, ms, false, lead.id);
        return { moving, at: (layer as unknown as Inside).hits.map(h => [h.fix.id, h.x, h.y]) };
      };
      for (let ms = 0; ms < 4000; ms += 33) frame(ms);
      const settled = frame(4000);
      expect(settled.at.length).toBeGreaterThan(5);
      for (let ms = 4033; ms < 8000; ms += 33) expect(frame(ms)).toEqual({ moving: false, at: settled.at });
    });
  }

  it("can tap a vehicle at every moment while its marker changes", () => {
    vi.stubGlobal("Image", class { naturalWidth = 0; });
    const cam = new SfCamera();
    cam.resize(390, 700);
    const lead = busyCity(network, 1000).find(f => f.line === "N" && f.x > 700 && f.x < 800)!;
    cam.move(lead, cam.middle, 1);
    const fleet = new CityFleet(network);
    const layer = new CityVehicles({} as Sprites, noop, () => undefined);
    const other = (dx: number) => ({ ...lead, id: "other", x: lead.x + dx });
    const sizes = new Set<number>();
    const run = (dx: number, from: number) => {
      fleet.update([lead, other(dx)], 1000, from, true);
      for (let ms = from; ms < from + 3000; ms += 33) {
        layer.draw(ctx, cam, fleet, [], 1000, ms, false);
        const hits = (layer as unknown as { hits: { fix: Fix; width: number }[] }).hits;
        // The badge and its nose, or one dot.
        for (const id of [lead.id, "other"]) {
          const mine = hits.filter(h => h.fix.id === id);
          expect([1, 2]).toContain(mine.length);
          sizes.add(mine.length);
        }
      }
    };
    run(60, 0);
    run(1, 3000);
    run(60, 6000);
    expect(sizes.size).toBe(2);
  });
});
