import type { StaticData } from "@tms/shared";
import { project } from "@tms/shared";
import { describe, expect, it } from "vitest";
import builtStatic from "../../../shared/data/static.json";
import { Camera } from "../map/view";
import { manifest, staticData } from "../test/fixtures";
import { longManifest } from "../test/long-map";
import {
  buildCorridor,
  cameraS,
  centreAtS,
  clipToRect,
  fitLabels,
  fractionOf,
  reachableRange,
  sAtFraction,
  stepStation,
  valueText,
  worthShowing,
} from "./market";

const realStatic = builtStatic as unknown as StaticData;

/** A phone camera at the page's opening zoom, with the top bar and a sheet covering the map. */
function phone(m = longManifest) {
  const c = new Camera(m.width, m.height, 390, 844);
  c.zoomAt(0.8 / c.scale, 0, 0);
  c.insets = { top: 65, bottom: 220 };
  c.panBy(0, 0);
  return c;
}

describe("buildCorridor", () => {
  it("on the placeholder map: a stretch of Market clipped to the map, top to bottom, with Powell on it", () => {
    const c = buildCorridor(staticData, manifest)!;
    expect(c).not.toBeNull();
    for (const p of c.pts) {
      expect(p.x).toBeGreaterThanOrEqual(-1e-6);
      expect(p.y).toBeGreaterThanOrEqual(-1e-6);
      expect(p.x).toBeLessThanOrEqual(manifest.width + 1e-6);
      expect(p.y).toBeLessThanOrEqual(manifest.height + 1e-6);
    }
    expect(c.pts[0]!.y).toBeLessThan(c.pts.at(-1)!.y);
    // Market runs top to bottom of the map here, so the clipped stretch spans its height.
    expect(c.pts[0]!.y).toBeCloseTo(0, 6);
    expect(c.pts.at(-1)!.y).toBeCloseTo(manifest.height, 6);
    expect(c.stations.map((s) => s.id)).toEqual(["powell"]);
  });

  it("on a long map: trimmed to the first and last stations, which sit at its ends", () => {
    const c = buildCorridor(staticData, longManifest)!;
    // Up the screen is south-west, so Civic Center is at the top and Embarcadero at the bottom.
    expect(c.stations.map((s) => s.id)).toEqual(["civic-center", "powell", "montgomery", "embarcadero"]);
    expect(c.stations[0]!.s).toBeCloseTo(0, 0);
    expect(c.stations.at(-1)!.s).toBeCloseTo(c.track.length, 0);
  });

  it("from the built corridor data: the F's run up The Embarcadero is cut off, and the map edge clips the rest", () => {
    const c = buildCorridor(realStatic, longManifest)!;
    const ids = c.stations.map((s) => s.id);
    for (const id of ["embarcadero", "montgomery", "powell", "civic-center", "van-ness"]) expect(ids).toContain(id);
    expect(ids).not.toContain("castro"); // past the top of this map
    expect(ids.at(-1)).toBe("embarcadero");
    // The bottom end is the Embarcadero station, not the F's terminal loop beyond it.
    const emb = project(longManifest, realStatic.places.find((p) => p.id === "embarcadero")!);
    const end = c.pts.at(-1)!;
    expect(Math.hypot(end.x - emb.x, end.y - emb.y)).toBeLessThan(40 * longManifest.pxPerMetre);
    // Van Ness is on the map, Church is not: the top end is the map's edge.
    expect(c.pts[0]!.y).toBeCloseTo(0, 6);
  });

  it("is null when there is no F shape", () => {
    expect(buildCorridor({ ...staticData, shapes: staticData.shapes.filter((s) => s.line !== "F") }, manifest)).toBeNull();
  });
});

describe("clipToRect", () => {
  it("keeps the longest run inside, cutting the matching ground points at the same places", () => {
    // In, out past x = 100, back in for a shorter run.
    const px = [
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 150, y: 0 },
      { x: 150, y: 10 },
      { x: 80, y: 10 },
    ];
    const ground = px.map((p) => ({ e: p.x * 2, n: p.y * 2 }));
    const r = clipToRect(px, { x0: -10, y0: -10, x1: 100, y1: 100 }, ground)!;
    expect(r.px).toEqual([
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 100, y: 0 },
    ]);
    expect(r.extra.at(-1)).toEqual({ e: 200, n: 0 });
  });

  it("is null when the line never enters", () => {
    expect(clipToRect([{ x: 200, y: 0 }, { x: 300, y: 0 }], { x0: 0, y0: 0, x1: 100, y1: 100 }, [{ e: 0, n: 0 }, { e: 1, n: 0 }])).toBeNull();
  });
});

describe("slider value and camera", () => {
  const corridor = buildCorridor(realStatic, longManifest)!;

  it("round trips: slider position to camera and back, within 1 screen px", () => {
    const c = phone();
    const range = reachableRange(corridor, c)!;
    for (let f = 0; f <= 1.0001; f += 0.05) {
      const s = sAtFraction(range, f);
      centreAtS(corridor, c, range, s);
      expect(Math.abs(cameraS(corridor, c, range) - s) * c.scale).toBeLessThan(1);
      expect(Math.abs(fractionOf(range, cameraS(corridor, c, range)) - f)).toBeLessThan(1e-3);
      // The camera follows the line, not just y: the street point is in the middle of the open screen.
      const at = c.toScreen(corridor.track.pointAt(s));
      const mid = c.openMiddle();
      expect(Math.hypot(at.x - mid.x, at.y - mid.y)).toBeLessThan(1);
    }
  });

  it("keeps the zoom", () => {
    const c = phone();
    const before = c.scale;
    const range = reachableRange(corridor, c)!;
    centreAtS(corridor, c, range, sAtFraction(range, 0.3));
    expect(c.scale).toBe(before);
  });

  it("ends where the camera meets the map edge, or where Market's stretch ends", () => {
    const c = phone();
    const range = reachableRange(corridor, c)!;
    // The top of the track is the map's edge: just past it the camera is held and the point leaves the middle.
    expect(range.lo).toBeGreaterThan(0);
    const s = range.lo - 30 / c.scale;
    c.centreOn(corridor.track.pointAt(s));
    const at = c.toScreen(corridor.track.pointAt(s));
    expect(Math.abs(at.y - c.openMiddle().y)).toBeGreaterThan(10);
    // The bottom is Embarcadero, well inside the map: the whole way there is reachable.
    expect(range.hi).toBeCloseTo(corridor.track.length, 6);
  });

  it("moves the thumb to match when the map is dragged by hand", () => {
    const c = phone();
    const range = reachableRange(corridor, c)!;
    centreAtS(corridor, c, range, sAtFraction(range, 0.5));
    const before = cameraS(corridor, c, range);
    c.panBy(0, -200); // finger up: the map slides up, the camera looks further down the screen
    expect(cameraS(corridor, c, range)).toBeGreaterThan(before + 150 / c.scale);
  });

  it("is worth showing over about 1.5 screen heights of street, not when it nearly fits on screen", () => {
    expect(worthShowing(corridor, phone(), false)).toBe(true);
    const short = buildCorridor(staticData, manifest)!;
    const c = new Camera(manifest.width, manifest.height, 390, 844);
    c.insets = { top: 65, bottom: 220 };
    c.zoomAt(0.001, 0, 0); // fully out: the 2176 px placeholder is one screen tall
    expect(worthShowing(short, c, false)).toBe(false);
    // Hysteresis: once shown it stays a little longer than it takes to appear.
    const fake = { ...c, scale: (1.4 * 844) / short.track.length, height: 844, insets: c.insets } as unknown as Camera;
    expect(worthShowing(short, fake, false)).toBe(false);
    expect(worthShowing(short, fake, true)).toBe(true);
  });
});

describe("stations along the slider", () => {
  const corridor = buildCorridor(staticData, longManifest)!;
  const [cc, powell, mont, emb] = corridor.stations;
  const range = { lo: 0, hi: corridor.track.length };

  it("names the nearest station", () => {
    expect(valueText(corridor.stations, powell!.s + 10)).toBe("Near Powell");
    expect(valueText(corridor.stations, (powell!.s + mont!.s) / 2 + 5)).toBe("Near Montgomery");
    expect(valueText([], 100)).toBe("Market Street");
  });

  it("steps from station to station, then to the end", () => {
    expect(stepStation(corridor.stations, range, powell!.s, 1)).toBeCloseTo(mont!.s, 6);
    expect(stepStation(corridor.stations, range, powell!.s, -1)).toBeCloseTo(cc!.s, 6);
    expect(stepStation(corridor.stations, range, powell!.s + 30, -1)).toBeCloseTo(powell!.s, 6);
    expect(stepStation(corridor.stations, range, emb!.s, 1)).toBe(range.hi);
    // A station outside the reachable stretch counts as the stretch's end.
    const inner = { lo: cc!.s + 100, hi: emb!.s - 100 };
    expect(stepStation(corridor.stations, inner, powell!.s, -1)).toBeCloseTo(inner.lo, 6);
  });

  it("drops labels that would touch, keeping the main stations", () => {
    const shown = fitLabels(
      [
        { id: "church", y: 10 },
        { id: "van-ness", y: 20 },
        { id: "civic-center", y: 60 },
        { id: "powell", y: 75 },
        { id: "montgomery", y: 120 },
      ],
      24,
    );
    expect([...shown].sort()).toEqual(["montgomery", "powell", "van-ness"]);
  });
});
