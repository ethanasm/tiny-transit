import { describe, expect, it } from "vitest";
import { unproject } from "@tms/shared";
import { drawnArea } from "../map/extent";
import { manifest } from "../test/fixtures";
import { regionalCard } from "../ui/vehicle-card";
import { RegionalBuses } from "./regional";
import { trainLook } from "./sprites";

const bounds = drawnArea([{ x0: 340, y0: 200, x1: 1000, y1: 1800 }], manifest.width, manifest.height);
const at = (x: number, y: number) => unproject(manifest, { x, y });
const gg = { ...at(700, 900), id: "ggt:1", line: "GG:101", time: 1000, bearing: 45 };
const sm = { ...at(700, 1400), id: "samtrans:1", line: "SM:120", time: 1000, bearing: 225 };

describe("Market Street regional overlays", () => {
  it("projects original GPS positions onto the corridor and ignores off-map or invalid reports", () => {
    const buses = new RegionalBuses(manifest, bounds, false);
    buses.update([gg, sm, { ...gg, id: "ggt:2", ...at(200, 800) }, { ...gg, id: "ggt:3", bearing: NaN },
      { ...sm, id: "muni:120" }, { ...gg, id: "ggt:4", line: "120" }], 0);
    const [north, south] = [...buses.frame(new Set(["bus"]), 1000, 0)];
    expect(north?.vehicle).toMatchObject({ agency: "ggt", line: "101" });
    expect(north?.placement.x).toBeCloseTo(700);
    expect(north?.placement.y).toBeCloseTo(900);
    expect(north?.placement.screenAngle).toBeCloseTo(180);
    expect(south?.placement.view).toBe("tail");
    expect([...buses.frame(new Set(["ggt"]), 1000, 0)]).toEqual([south]);
    expect([...buses.frame(new Set(["samtrans"]), 1000, 0)]).toEqual([north]);
    // Fetched every three minutes, so a report stays live for five.
    for (const [now, fresh] of [[1190, "live"], [1299, "live"], [1300, "faded"], [1599, "faded"]] as const) {
      expect([...buses.frame(new Set(), now, 0)].map((b) => b.fresh)).toEqual([fresh, fresh]);
    }
    expect([...buses.frame(new Set(), 1600, 0)]).toEqual([]);
    buses.update([], 1000);
    expect([...buses.frame(new Set(), 1015, 1000)]).toEqual([]);
  });

  it("blends short movements without extrapolation and honors reduced motion", () => {
    for (const reduced of [true, false]) {
      const buses = new RegionalBuses(manifest, bounds, reduced);
      buses.update([gg], 0);
      const next = { ...gg, ...at(700, 1100), time: 1015 };
      buses.update([next], 15000);
      buses.update([next], 20000);
      const y = (ms: number) => [...buses.frame(new Set(), 1015, ms)][0]!.placement.y;
      expect(y(22500)).toBeCloseTo(reduced ? 1100 : 1000);
      expect(y(45000)).toBeCloseTo(1100);
    }
  });

  it("uses matching front, rear and side artwork and keeps cards separate from transit predictions", () => {
    for (const sprite of ["gg", "sm"] as const) {
      expect(trainLook("bus", 1, "front", 180, sprite).cars).toEqual([sprite]);
      expect(trainLook("bus", 1, "tail", 0, sprite).cars).toEqual([sprite + "_rear"]);
      expect(trainLook("bus", 1, "side-left", 270, sprite)).toMatchObject({ cars: [sprite + "_side"], mirror: true });
    }
    const bus = { ...gg, line: "101", agency: "ggt", cars: 1, destination: "Northbound" } as const;
    expect(regionalCard(bus, 1299, true).status).toBe("live");
    const card = regionalCard(bus, 1300, true);
    expect(card).toMatchObject({ title: "Golden Gate Transit 101", subtitle: "Northbound", stops: [], status: "faded", yours: null });
  });
});
