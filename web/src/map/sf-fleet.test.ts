import { describe, expect, it, vi } from "vitest";
import { type Sprites, trainLook } from "../vehicles/sprites";
import { badgeShape } from "../ui/format";
import type { MapFilter } from "./agencies";
import { type Fix, type Mode, type Network, SfCamera, nameScale } from "./sf";
import { CityFleet, lineBadge, type LineLookup } from "./sf-fleet";
import { CityVehicles } from "./sf-vehicles";
import gtfs from "../../../shared/data/static.json";

const lineOf: LineLookup = ({ agency, line }) => gtfs.lines.find((r) => r.agency === agency && r.line === line);

const data: Network = {
  labels: [], stops: [],
  routes: [
    { mode: "bart", agency: "bart", line: "Blue", color: "", paths: [[[0, 10], [50, 10], [50, 90]]] },
    { mode: "train", agency: "caltrain", line: "Caltrain", color: "", paths: [[[0, 10], [50, 10], [50, 90]]] },
    { mode: "metro", agency: "muni", line: "J", color: "", paths: [[[0, 10], [700, 10]]] },
  ],
};
const train: Fix = { id: "a", line: "Blue", x: 30, y: 10, angle: 90, time: 100 };
const metro: Fix = { ...train, line: "J" };
const bus: Fix = { ...train, line: "38R", mode: "bus" };

describe("All SF service detail", () => {
  it("prioritizes major, BART and Caltrain names ahead of Metro and local stops", () => {
    const modes = new Map([["M", "metro"], ["Blue", "bart"], ["F", "f"], ["Caltrain", "train"]] as const);
    const stop = (line: string, major = false) => nameScale({ name: "City", lines: [line], x: 0, y: 0, major }, modes);
    expect([stop("Blue"), stop("Caltrain"), stop("M", true), stop("M"), stop("F")]).toEqual([0, 0, 0, 6, 12]);
  });

  it("uses the Market badge shapes, line colors and direction of the cable sprite", () => {
    const bart = lineBadge("Blue", "bart", lineOf);
    expect(bart.text).toBe("B");
    expect(badgeShape(bart.text)).toBe("square");
    expect(badgeShape(lineBadge("J", "metro", lineOf).text)).toBe("circle");
    expect(lineBadge("38R", "bus", lineOf).bg).not.toBe(lineBadge("38", "bus", lineOf).bg);
    expect(trainLook("cablecar", 1, "front", 0)).toMatchObject({ cars: ["cable"], rotate: -180 });
    expect(trainLook("cablecar", 1, "front", 180)).toMatchObject({ cars: ["cable"], rotate: 0 });
  });

  it("uses Market Street's GTFS colors and contrasting text for express and replacement buses", () => {
    for (const line of ["1X", "FBUS", "KBUS", "KLM", "TBUS"]) {
      const info = lineOf({ agency: "muni", line })!;
      expect(lineBadge(line, "bus", lineOf)).toEqual({ text: line, bg: info.color, fg: info.textColor });
    }
    expect(lineBadge("38R", "bus", () => undefined)).toMatchObject({ bg: "#bf2b45" });
  });

  it("distinguishes Caltrain services by symbol and color, with a neutral fallback", () => {
    expect(lineBadge("Caltrain", "train", lineOf)).toEqual({ text: "CT", bg: "#c21e2d", fg: "#fff" });
    expect(lineBadge("Caltrain", "train", lineOf, "Local")).toEqual({ text: "CT•", bg: "#c82032", fg: "#fff" });
    expect(lineBadge("Caltrain", "train", lineOf, "Limited")).toEqual({ text: "CT›", bg: "#b23c18", fg: "#fff" });
    expect(lineBadge("Caltrain", "train", lineOf, "Express")).toEqual({ text: "CT»", bg: "#a00f43", fg: "#fff" });
  });

  it("uses a single position per shield through medium zoom and filters by mode or selected vehicle", () => {
    const f = new CityFleet({ ...data, routes: [
      ...data.routes, { mode: "cable", agency: "muni", line: "PH", color: "", paths: [] },
    ] });
    f.update([metro, { ...metro, id: "b", line: "PH" }, { ...train, id: "c" }, { ...train, id: "d", line: "Caltrain" }], 100, 0, true);
    expect(lineBadge("PH", "cable", lineOf)).toEqual({ text: "PH", bg: "#794796", fg: "#fff" });
    expect(lineBadge("F", "f", lineOf).bg).not.toBe(lineBadge("PH", "cable", lineOf).bg);
    for (const scale of [.26, 1, 3, 5.99]) {
      expect([...f.frame(100, 0, scale, true)].map((v) => v.cars.length)).toEqual(scale < 1 ? [1, 1, 1] : [1, 1, 1, 1]);
    }
    for (const scale of [.26, 1, 3, 6, 64]) {
      expect([...f.frame(100, 0, scale, true, undefined, "cable")].map((v) => v.fix.id)).toEqual(["b"]);
      expect([...f.frame(100, 0, scale, true, "c")].map((v) => v.fix.id)).toEqual(["c"]);
    }
  });

  it("holds streetcars and cable cars back from the widest view", () => {
    const routes = [
      ...data.routes, ...([["f", "F"], ["cable", "PH"]] as const).map(([mode, line]) => ({ mode, agency: "muni" as const, line, color: "", paths: [] })),
    ];
    const hidden = new Set<MapFilter>();
    const f = new CityFleet({ ...data, routes }, hidden);
    f.update([metro, { ...metro, id: "f", line: "F" }, { ...metro, id: "ph", line: "PH" }, { ...metro, id: "bus", line: "38", mode: "bus" }], 100, 0, true);
    const shown = (scale: number, selected?: string, filter?: Mode) => [...f.frame(100, 0, scale, true, selected, filter)].map(v => v.fix.id);
    expect(shown(.82)).toEqual([metro.id]);
    expect(shown(.99)).toEqual([metro.id]);
    expect(shown(1)).toEqual([metro.id, "f", "ph"]);
    expect(shown(2.5)).toEqual([metro.id, "f", "ph", "bus"]);
    // Asked for by name, they show at any zoom.
    expect(shown(.82, "f")).toEqual(["f"]);
    expect(shown(.82, undefined, "cable")).toEqual(["ph"]);
    f.focus = new Set(["f", "bus"]);
    expect(shown(.82)).toEqual(["f"]);
    f.focus = undefined;
    // With every train turned off they would otherwise leave an empty map.
    for (const agency of ["metro", "bart", "caltrain"] as const) hidden.add(agency);
    expect(shown(.82)).toEqual(["f", "ph"]);
  });

  it("bends a five-car BART train around a turn in either direction", () => {
    const f = new CityFleet(data);
    f.update([{ ...train, x: 50, y: 14, angle: 180 }, { ...train, id: "b", x: 46, angle: 270 }], 100, 0, false);
    const [south, west] = [...f.frame(100, 1, 20, false)];
    expect(south!.cars).toHaveLength(5);
    expect(south!.cars.at(-1)!.x).toBeLessThan(50);
    expect(south!.cars.at(-1)!.y).toBe(10);
    expect(west!.cars.at(-1)!.x).toBe(50);
    expect(west!.cars.at(-1)!.y).toBeGreaterThan(10);
    expect(west!.cars[0]!.angle).toBeCloseTo(270);
  });

  it("keeps all seven Caltrain cars on the curve in both directions", () => {
    const f = new CityFleet(data);
    const fix = { ...train, line: "Caltrain" };
    f.update([{ ...fix, x: 50, y: 16, angle: 180 }, { ...fix, id: "b", x: 44, angle: 270 }], 100, 0, false);
    const [south, west] = [...f.frame(100, 1, 20, false)];
    expect(south!.cars).toHaveLength(7);
    expect(south!.cars[0]).toMatchObject({ x: 50, y: 16, angle: 180 });
    expect(south!.cars.at(-1)!.angle).toBeCloseTo(90);
    expect(south!.cars.at(-1)!.y).toBe(10);
    expect(west!.cars).toHaveLength(7);
    expect(west!.cars[0]!.x).toBeCloseTo(44);
    expect(west!.cars[0]).toMatchObject({ y: 10, angle: 270 });
    expect(west!.cars.at(-1)!.angle).toBeCloseTo(0);
    expect(west!.cars.at(-1)!.x).toBe(50);
  });

  it("keeps the tail on the tracks leaving 4th & King and uses one icon at city scale", () => {
    // Both GTFS path orientations at the actual Caltrain terminal.
    const path: [number, number][] = [[1057.17, 486.73], [1045.86, 495.53], [1037.02, 502.23]];
    for (const points of [path, [...path].reverse()]) {
      const f = new CityFleet({ ...data, routes: [
        { mode: "train", agency: "caltrain", line: "Caltrain", color: "", paths: [points] },
      ] });
      const fix = { ...train, line: "Caltrain", x: 1057.17, y: 486.73, angle: 234 };
      f.update([fix], 100, 0, true);
      for (const scale of [0.26, 3, 12]) {
        expect([...f.frame(100, 0, scale, true)][0]!.cars).toHaveLength(1);
      }
      f.update([{ ...fix, x: 1045.86, y: 495.53, time: 115 }], 115, 0, true);
      expect([...f.frame(115, 0, 2, true)][0]!.cars).toHaveLength(1);
      expect([...f.frame(115, 0, 3, true)][0]!.cars).toHaveLength(1);
      expect([...f.frame(115, 0, 12, true)][0]!.cars).toHaveLength(7);
    }
  });

  it("draws outward-facing Caltrain cabs and lets every coach open the same train", () => {
    vi.stubGlobal("Image", class { naturalWidth = 70; naturalHeight = 362; });
    try {
      const f = new CityFleet({ ...data, routes: [
        { mode: "train", agency: "caltrain", line: "Caltrain", color: "", paths: [[[500, 400], [500, 600]]] },
      ] });
      const fix = { ...train, line: "Caltrain", x: 500, y: 500, angle: 180 };
      f.update([fix], 100, 0, true);
      const cam = new SfCamera();
      cam.resize(390, 844);
      cam.move(fix, cam.middle, 3);
      const layer = new CityVehicles({} as Sprites, () => {}, lineOf);
      const drawImage = vi.fn(), rotate = vi.fn(), arc = vi.fn(), fillText = vi.fn();
      const noop = () => {};
      const ctx = { save: noop, restore: noop, translate: noop, scale: noop, beginPath: noop, roundRect: noop, fillRect: noop, arc,
        moveTo: noop, lineTo: noop, closePath: noop, setLineDash: noop, fillText,
        measureText: () => ({ width: 16 }), fill: noop, stroke: noop, drawImage, rotate } as unknown as CanvasRenderingContext2D;
      // One directional shield at medium zoom, full cabs at street level.
      layer.draw(ctx, cam, f, [], 100, 0, true);
      expect(drawImage).not.toHaveBeenCalled();
      expect(rotate.mock.calls).toEqual([[Math.PI]]);
      expect(arc).toHaveBeenCalledWith(0, 0, 19, 0, 2 * Math.PI);
      expect(fillText.mock.calls.map(([text]) => text)).toEqual(["CT"]);
      arc.mockClear();
      rotate.mockClear();
      cam.move(fix, cam.middle, 6);
      layer.draw(ctx, cam, f, [], 100, 0, true);
      const cab = "/sprites/caltrain.svg", middle = "/sprites/caltrain_mid.svg";
      expect(drawImage.mock.calls.map(([img]) => img.src)).toEqual([cab, ...Array(5).fill(middle), cab]);
      expect(rotate.mock.calls).toHaveLength(8); // seven south-facing poses and the reversed cab
      expect(rotate).toHaveBeenLastCalledWith(Math.PI);
      for (const car of [...f.frame(100, 0, cam.scale, true)][0]!.cars) {
        expect(layer.hit(cam, cam.screen(car))).toBe(fix);
      }
      // A partially visible train leaving the terminal still has only
      // one cab until the seventh car has entered the route.
      drawImage.mockClear();
      const leaving = { ...fix, y: 406 };
      cam.move(leaving, cam.middle, 6);
      f.update([leaving], 100, 0, true);
      layer.draw(ctx, cam, f, [], 100, 0, true);
      expect(drawImage.mock.calls.map(([img]) => img.src)).toEqual([cab, middle, middle]);
      const nearEdge = { ...fix, x: 1002, y: 1010 };
      f.update([nearEdge], 100, 0, true);
      expect(arc).not.toHaveBeenCalled();
      cam.fit();
      const frame = layer.draw(ctx, cam, f, [], 100, 0, true);
      expect(frame.pulsing).toBe(false);
      expect(arc).toHaveBeenCalledWith(0, 0, 19, 0, 2 * Math.PI);
      expect(layer.hit(cam, cam.screen(nearEdge))).toBe(nearEdge);
      expect(layer.hit(cam, cam.screen({ x: 1002, y: 1033 }))).toBeUndefined();

      fillText.mockClear();
      f.update([fix], 100, 0, true);
      layer.draw(ctx, cam, f, [], 100, 0, true);
      expect(fillText.mock.calls.map(([text]) => text)).toEqual(["CT"]);
      const bus = { ...fix, mode: "bus" as const, id: "bus", line: "24" };
      f.update([bus], 100, 0, true);
      fillText.mockClear();
      layer.draw(ctx, cam, f, [], 100, 0, true);
      expect(fillText).not.toHaveBeenCalled();
      layer.draw(ctx, cam, f, [], 100, 0, true, bus.id);
      expect(fillText.mock.calls.map(([text]) => text)).toEqual(["24"]);
      expect(arc).toHaveBeenCalledWith(0, 0, 21, 0, 2 * Math.PI);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps displaced follower badges tappable above the southern fog", () => {
    vi.stubGlobal("Image", class {});
    try {
      const f = new CityFleet({ ...data, routes: [
        { mode: "metro", agency: "muni", line: "J", color: "", paths: [[[500, 1008], [1000, 1008]]] },
      ] });
      const fixes = ["lead", "second", "third"].map((id, i) => ({ ...metro, id, x: 750 - i * 4, y: 1008 }));
      f.update(fixes, 100, 0, true);
      f.select(fixes[0], 100);
      const cam = new SfCamera();
      cam.resize(390, 844);
      cam.fit();
      const layer = new CityVehicles({} as Sprites, () => {}, lineOf);
      const noop = () => {};
      const translate = vi.fn();
      const ctx = { save: noop, restore: noop, translate, scale: noop, rotate: noop, beginPath: noop, roundRect: noop, arc: noop,
        moveTo: noop, lineTo: noop, closePath: noop, fillText: noop, fill: noop, stroke: noop } as unknown as CanvasRenderingContext2D;
      layer.draw(ctx, cam, f, [], 100, 0, true, "lead");
      // One locator ring, then the actual three badge centers.
      expect(translate.mock.calls).toHaveLength(4);
      expect(translate.mock.calls.slice(1).map(([x, y]) => layer.hit(cam, { x, y })?.id))
        .toEqual(["lead", "second", "third"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reserves and targets a marker for every vehicle at a crowded stop", () => {
    vi.stubGlobal("Image", class {});
    try {
      const f = new CityFleet(data);
      const point = { x: 500, y: 500 };
      const j = { ...metro, ...point, id: "j" };
      const b = { ...train, ...point, id: "b", time: -200 };
      const rapid = { ...bus, ...point, id: "bus" };
      f.update([rapid, b, j], 100, 0, true);
      const cam = new SfCamera();
      cam.resize(390, 844);
      cam.move(point, cam.middle, 3);
      const layer = new CityVehicles({} as Sprites, () => {}, lineOf);
      const noop = () => {};
      const arc = vi.fn(), fillText = vi.fn(), roundRect = vi.fn();
      const ctx = { save: noop, restore: noop, translate: noop, scale: noop, rotate: noop, beginPath: noop, roundRect, arc,
        moveTo: noop, lineTo: noop, closePath: noop, fillText, fill: noop, stroke: noop } as unknown as CanvasRenderingContext2D;
      const boxes = layer.reserved(cam, f, false, 100);
      expect(boxes).toHaveLength(3);
      // The J keeps its letter on a small badge, without a locator ring.
      expect(boxes[0]!.x + boxes[0]!.w).toBeGreaterThanOrEqual(cam.middle.x + 15);
      expect(layer.draw(ctx, cam, f, [], 100, 0, false).pulsing).toBe(false);
      expect(fillText.mock.calls.map(([text]) => text)).toEqual(["J"]);
      expect(roundRect.mock.calls[0]).toEqual([-12.5, -12.5, 25, 25, 12.5]);
      expect(layer.hit(cam, { x: cam.middle.x + 14, y: cam.middle.y })).toBe(j);
      expect(boxes.map(({ x, y, w, h }) => layer.hit(cam, { x: x + w / 2, y: y + h / 2 })?.id)).toEqual(["j", "b", "bus"]);
      // The dots under it keep their outlines: a square for BART, a rectangle for the bus.
      expect(roundRect.mock.calls.slice(1).map((c) => c.slice(2))).toEqual([[8, 8, .8], [11, 8, 2.4]]);
      roundRect.mockClear();

      layer.filter = "bart";
      arc.mockClear();
      expect(layer.draw(ctx, cam, f, [], 100, 0, false).pulsing).toBe(false);
      expect(arc).not.toHaveBeenCalled();
      expect(roundRect.mock.calls[0]).toEqual([-12, -12.5, 24, 25, 4]);
      expect(layer.hit(cam, cam.middle)).toBe(b);
      layer.filter = "train";
      expect(layer.reserved(cam, f, false, 100)).toHaveLength(0);
      layer.draw(ctx, cam, f, [], 100, 0, false);
      expect(layer.hit(cam, cam.middle)).toBeUndefined();

      layer.filter = undefined;
      layer.draw(ctx, cam, f, [], 100, 0, false, rapid.id);
      expect(layer.hit(cam, cam.middle)).toBe(rapid);
      expect(fillText.mock.calls.map(([text]) => text)).toEqual(["J", "B", "38R"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps moving through repeated polls, including BART estimates on the same feed timestamp", () => {
    const f = new CityFleet(data);
    f.update([train], 100, 0, false);
    const next = { ...train, x: 50, y: 30, angle: 180 };
    f.update([next], 115, 15_000, false);
    f.update([next], 117, 17_000, false);
    expect([...f.frame(122, 22_500, 20, false)][0]!.cars[0]).toMatchObject({ x: 50, y: 10 });
    expect([...f.frame(130, 30_000, 20, false)][0]!.cars[0]).toMatchObject({ x: 50, y: 30 });
  });

  it("glides between distant GPS reports but only draws the last approach on first open", () => {
    const f = new CityFleet(data);
    const next = { ...metro, x: 230, time: 280, previous: metro };
    f.update([metro], 100, 0, false);
    f.update([next], 281, 180_000, false);
    f.update([next], 296, 195_000, false);
    expect([...f.frame(326, 225_000, 10, false)][0]!.cars[0]!.x).toBe(130);
    const cold = new CityFleet(data);
    cold.update([next], 281, 0, false);
    expect([...cold.frame(281, 0, 10, false)][0]!.cars[0]!.x).toBe(220);
    expect([...cold.frame(281, 0, 10, true)][0]!.cars[0]!.x).toBe(230);
    expect([...cold.frame(296, 15_000, 10, false)][0]!.cars[0]!.x).toBe(230);
  });

  it("snaps upstream corrections instead of gliding against either reported heading", () => {
    for (const vehicle of [metro, bus]) {
      for (const [start, end] of [[90, 90], [90, 270], [270, 90]] as const) {
        const f = new CityFleet(data);
        f.update([{ ...vehicle, x: 60, angle: start }], 100, 0, false);
        f.update([{ ...vehicle, x: 45, angle: end, time: 115 }], 115, 15_000, false);
        const frame = [...f.frame(116, 16_000, 10, false)][0]!;
        expect(frame.moving).toBe(false);
        expect(frame.cars[0]!.x).toBeCloseTo(45);
      }
    }
  });

  it("shows buses only at medium zoom and blends short gaps before geometry arrives", () => {
    const f = new CityFleet(data);
    f.update([bus], 100, 0, false);
    f.update([{ ...bus, time: 115, x: 40 }], 115, 15_000, false);
    expect([...f.frame(117, 17_500, 2.49, false)]).toHaveLength(0);
    const [selected] = [...f.frame(117, 17_500, 1, false, bus.id)];
    expect(selected).toMatchObject({ moving: true, cars: [{ x: 35 }] });
    expect([...f.frame(300, 17_500, 1, false, bus.id)][0]!.alpha).toBe(.45);
    expect([...f.frame(715, 17_500, 1, false, bus.id)]).toHaveLength(0);
    expect([...f.frame(117, 17_500, 2.5, false)][0]!.cars[0]!.x).toBe(35);
    expect([...f.frame(117, 17_500, 2.5, true)][0]!.cars[0]!.x).toBe(40);
    expect([...f.frame(715, 17_500, 2.5, false)]).toHaveLength(0);
  });
});
