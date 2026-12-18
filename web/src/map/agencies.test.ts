import { describe, expect, it, vi } from "vitest";
import type { Sprites } from "../vehicles/sprites";
import { agencyOf, type MapAgency, readHiddenAgencies } from "./agencies";
import { type Fix, SfCamera } from "./sf";
import { CityFleet, lineBadge } from "./sf-fleet";
import { CityVehicles } from "./sf-vehicles";

const data = { routes: [], labels: [], stops: [] };
const bus: Fix = { id: "muni:1", line: "120", mode: "bus", x: 500, y: 500, angle: 180, time: 100 };
const gg = { ...bus, line: "GG:120", id: "ggt:1" };
const sm = { ...bus, line: "SM:120", id: "samtrans:1" };

describe("vehicle visibility by agency", () => {
  it("ignores invalid or unavailable preferences and remembers only explicit opt-outs", () => {
    expect(readHiddenAgencies(null).size).toBe(0);
    expect(readHiddenAgencies({ getItem() { throw new Error("blocked"); } }).size).toBe(0);
    for (const value of ["{", "null", "false", "{}", '["future", "constructor", 4]']) {
      expect(readHiddenAgencies({ getItem: () => value }).size).toBe(0);
    }
    expect([...readHiddenAgencies({ getItem: () => '["muni", "bart", "muni", "unknown"]' })]).toEqual(["muni", "bart"]);
  });

  it("uses one Muni setting across modes and keeps namespaced routes distinct", () => {
    for (const mode of ["metro", "cable", "f", "bus"] as const) expect(agencyOf(mode, "120")).toBe("muni");
    expect(agencyOf("train", "Caltrain")).toBe("caltrain");
    expect(agencyOf("bart", "Blue")).toBe("bart");
    expect(lineBadge(gg.line, "bus", () => undefined)).toMatchObject({ text: "120", operator: "ggt", bg: "#165c43" });
    expect(lineBadge(sm.line, "bus", () => undefined)).toMatchObject({ text: "120", operator: "samtrans", bg: "#114d91" });
    const hidden = new Set<MapAgency>();
    const fleet = new CityFleet(data, hidden);
    fleet.update([bus, gg, sm], 100, 0, true);
    const ids = (scale: number, selected?: string) => [...fleet.frame(100, 0, scale, true, selected)].map(v => v.fix.id);
    expect(ids(.5)).toEqual([]);
    expect(ids(3)).toEqual([bus.id, gg.id, sm.id]);
    hidden.add("muni").add("caltrain").add("bart");
    expect(ids(.5)).toEqual([gg.id, sm.id]);
    hidden.add("ggt");
    expect(ids(3, gg.id)).toEqual([]);
    expect(ids(3)).toEqual([sm.id]);
    expect([...fleet.frame(100, 0, 3, true, undefined, "metro")]).toEqual([]);
    fleet.focus = new Set([bus.id, gg.id]);
    expect(ids(3)).toEqual([]);
    hidden.clear();
    expect(ids(3)).toEqual([bus.id, gg.id]);
  });

  it("draws agency-specific sprites and clears their tap targets immediately", () => {
    vi.stubGlobal("Image", class { naturalWidth = 60; naturalHeight = 222; });
    try {
      const hidden = new Set<MapAgency>();
      const fleet = new CityFleet(data, hidden);
      const cam = new SfCamera();
      cam.resize(390, 844);
      cam.move(gg, cam.middle, 8);
      const layer = new CityVehicles({} as Sprites, () => {}, () => undefined);
      const noop = () => {};
      const drawImage = vi.fn();
      const ctx = { save: noop, restore: noop, translate: noop, scale: noop, rotate: noop, beginPath: noop, roundRect: noop,
        moveTo: noop, lineTo: noop, closePath: noop, fillText: noop, fill: noop, stroke: noop, drawImage } as unknown as CanvasRenderingContext2D;
      for (const [fix, sprite] of [[gg, "gg"], [sm, "sm"]] as const) {
        drawImage.mockClear();
        fleet.update([fix], 100, 0, true);
        layer.draw(ctx, cam, fleet, [], 100, 0, true);
        expect(drawImage.mock.calls.map(([img]) => img.src)).toEqual(["/sprites/" + sprite + ".svg", "/sprites/" + sprite + "_icon.svg"]);
        expect(layer.hit(cam, cam.screen(fix))).toBe(fix);
        hidden.add(agencyOf("bus", fix.line));
        layer.draw(ctx, cam, fleet, [], 100, 0, true);
        expect(layer.hit(cam, cam.screen(fix))).toBeUndefined();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
