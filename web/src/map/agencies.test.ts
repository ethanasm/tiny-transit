import { describe, expect, it, vi } from "vitest";
import gtfs from "../../../shared/data/static.json";
import type { Sprites } from "../vehicles/sprites";
import { behindNote, cityFilter, muniTypes, type MapFilter, readHiddenAgencies } from "./agencies";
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
    expect([...readHiddenAgencies({ getItem: () => '["muni", "bart", "muni", "unknown"]' })]).toEqual([...muniTypes, "bart"]);
  });

  it("maps city reports to the same Muni modes as Market Street, including replacement buses", () => {
    const services = [
      ["N", "metro"], ["F", "f"], ["PM", "cable"], ["CA", "cable"], ["PH", "cable"],
      ["KLM", "bus"], ["FBUS", "bus"], ["NOWL", "bus"], ["38R", "bus"],
    ] as const;
    const hidden = new Set<MapFilter>(["bus", "cablecar"]);
    const fleet = new CityFleet({
      ...data, routes: services.flatMap(([line, mode]) =>
        mode === "bus" ? [] : [{ line, mode, agency: "muni" as const, color: "", paths: [] }]),
    }, hidden);
    const reports = services.map(([line, mode]) => {
      expect(cityFilter(mode, line)).toBe(gtfs.lines.find(l => l.line === line)?.mode);
      return { ...bus, id: line, line, mode: mode === "bus" ? mode : undefined };
    });
    fleet.update(reports, 100, 0, true);
    const visible = () => [...fleet.frame(100, 0, 3, true)].map(v => v.fix.line);
    expect(visible()).toEqual(["N", "F"]);
    hidden.add("metro").delete("cablecar");
    expect(visible()).toEqual(["F", "PM", "CA", "PH"]);
    hidden.add("streetcar").add("cablecar").delete("bus");
    expect(visible()).toEqual(["KLM", "FBUS", "NOWL", "38R"]);
  });

  it("keeps namespaced routes distinct when Muni buses are hidden", () => {
    expect(cityFilter("train", "Caltrain")).toBe("caltrain");
    expect(cityFilter("bart", "Blue")).toBe("bart");
    expect(lineBadge(gg.line, "bus", () => undefined)).toMatchObject({ text: "120", operator: "ggt", bg: "#165c43" });
    expect(lineBadge(sm.line, "bus", () => undefined)).toMatchObject({ text: "120", operator: "samtrans", bg: "#114d91" });
    const hidden = new Set<MapFilter>();
    const fleet = new CityFleet(data, hidden);
    fleet.update([bus, gg, sm], 100, 0, true);
    const ids = (scale: number, selected?: string) => [...fleet.frame(100, 0, scale, true, selected)].map(v => v.fix.id);
    expect(ids(.5)).toEqual([]);
    expect(ids(3)).toEqual([bus.id, gg.id, sm.id]);
    hidden.add("bus");
    expect(ids(3)).toEqual([gg.id, sm.id]);
    hidden.add("caltrain").add("bart");
    expect(ids(.5)).toEqual([]);
    for (const mode of muniTypes) hidden.add(mode);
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
      const hidden = new Set<MapFilter>();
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
        hidden.add(cityFilter("bus", fix.line));
        layer.draw(ctx, cam, fleet, [], 100, 0, true);
        expect(layer.hit(cam, cam.screen(fix))).toBeUndefined();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("behindNote", () => {
  const both = { muni: true, bart: true };
  it("names the agencies with old data, and only those the rider can see", () => {
    expect(behindNote({ muni: false, bart: false }, new Set())).toBe("");
    expect(behindNote(both, new Set())).toBe("Muni and BART data are behind");
    expect(behindNote(both, new Set<MapFilter>(["bart"]))).toBe("Muni data is behind");
    expect(behindNote(both, new Set<MapFilter>(muniTypes))).toBe("BART data is behind");
    expect(behindNote(both, new Set<MapFilter>(["metro"]))).toBe("Muni and BART data are behind");
  });
});
