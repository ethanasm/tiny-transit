import type { StaticData } from "@tms/shared";
import { project } from "@tms/shared";
import { describe, expect, it } from "vitest";
import builtStatic from "../../../shared/data/static.json";
import { Camera } from "../map/view";
import { Track } from "../motion/track";
import { manifest, staticData } from "../test/fixtures";
import { bandsOf, parseExtent } from "../map/extent";
import { longManifest } from "../test/long-map";
import { BAY, FERRY, STRIP, spineExtent, wideExtent, wideManifest } from "../test/wide-map";
import {
  buildCorridor,
  cameraLateral,
  cameraS,
  centreAtS,
  clipToRect,
  fitLabels,
  fractionOf,
  reachableRange,
  sAtFraction,
  stepStation,
  travelTo,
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

  it("on a long map: runs from edge to edge of the map, straight on past its end stations", () => {
    const c = buildCorridor(staticData, longManifest)!;
    // Up the screen is south-west, so Civic Center is at the top and Embarcadero at the bottom.
    expect(c.stations.map((s) => s.id)).toEqual(["civic-center", "powell", "montgomery", "embarcadero"]);
    expect(c.pts[0]!.y).toBeCloseTo(0, 6);
    expect(c.pts.at(-1)!.y).toBeCloseTo(longManifest.height, 6);
    expect(c.stations[0]!.s).toBeGreaterThan(100);
    expect(c.stations.at(-1)!.s).toBeLessThan(c.track.length - 100);
    // Still Market's own line: the stations are on it.
    for (const st of c.stations) {
      const p = project(longManifest, staticData.places.find((x) => x.id === st.id)!);
      expect(Math.abs(c.track.locate(p).offset)).toBeLessThan(40 * longManifest.pxPerMetre);
    }
  });

  it("from the built corridor data: the F's run up The Embarcadero is cut off, and the map edge clips the rest", () => {
    const c = buildCorridor(realStatic, longManifest)!;
    const ids = c.stations.map((s) => s.id);
    for (const id of ["embarcadero", "montgomery", "powell", "civic-center", "van-ness"]) expect(ids).toContain(id);
    expect(ids).not.toContain("castro"); // past the top of this map
    expect(ids.at(-1)).toBe("embarcadero");
    // Past Embarcadero station the line carries straight on down Market to the map's edge; it does
    // not follow the F round its terminal loop on The Embarcadero.
    const emb = project(longManifest, realStatic.places.find((p) => p.id === "embarcadero")!);
    const end = c.pts.at(-1)!;
    expect(end.y).toBeCloseTo(longManifest.height, 6);
    expect(Math.abs(end.x - emb.x)).toBeLessThan(40 * longManifest.pxPerMetre);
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

  it("on a street that crosses the map at a slant, stops where the map's side holds the camera off it", () => {
    // Corner to corner of the long map: near both ends the street is too close to a side to centre.
    const pts = [
      { x: 0, y: 0 },
      { x: longManifest.width, y: longManifest.height },
    ];
    const slant = { track: new Track(pts), pts, cum: [0, Math.hypot(longManifest.width, longManifest.height)], stations: [] };
    const c = phone();
    const range = reachableRange(slant, c)!;
    const half = 390 / 2 / c.scale;
    // Within the few map px that still leave the thumb under a screen px out.
    expect(slant.track.pointAt(range.lo).x).toBeGreaterThan(half - 8);
    expect(slant.track.pointAt(range.lo).x).toBeLessThan(half + 8);
    expect(slant.track.pointAt(range.hi).x).toBeLessThan(longManifest.width - half + 8);
    expect(slant.track.pointAt(range.hi).x).toBeGreaterThan(longManifest.width - half - 8);
    expect(range.hi - range.lo).toBeGreaterThan(4000);
    for (let f = 0; f <= 1.0001; f += 0.05) {
      const s = sAtFraction(range, f);
      centreAtS(slant, c, range, s);
      expect(Math.abs(cameraS(slant, c, range) - s) * c.scale).toBeLessThan(1.5);
    }
    // A street straight down the side of the map is fine: the camera is held off it, level with it.
    const side = [
      { x: 40, y: 0 },
      { x: 40, y: longManifest.height },
    ];
    const edge = { track: new Track(side), pts: side, cum: [0, longManifest.height], stations: [] };
    const r = reachableRange(edge, c)!;
    centreAtS(edge, c, r, sAtFraction(r, 0.5));
    expect(Math.abs(cameraS(edge, c, r) - sAtFraction(r, 0.5)) * c.scale).toBeLessThan(1);
    expect(r.hi - r.lo).toBeGreaterThan(7000);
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
    // The bottom of the track is the map's edge too: the travel stops where the camera does.
    expect(range.hi).toBeLessThan(corridor.track.length);
    c.centreOn(corridor.track.pointAt(range.hi));
    expect(Math.abs(c.toScreen(corridor.track.pointAt(range.hi)).y - c.openMiddle().y)).toBeLessThan(1);
    c.centreOn(corridor.track.pointAt(range.hi + 30 / c.scale));
    expect(Math.abs(c.toScreen(corridor.track.pointAt(range.hi + 30 / c.scale)).y - c.openMiddle().y)).toBeGreaterThan(10);
  });

  it("moves the thumb to match when the map is dragged by hand", () => {
    const c = phone();
    const range = reachableRange(corridor, c)!;
    centreAtS(corridor, c, range, sAtFraction(range, 0.5));
    const before = cameraS(corridor, c, range);
    c.panBy(0, -200); // finger up: the map slides up, the camera looks further down the screen
    expect(cameraS(corridor, c, range)).toBeGreaterThan(before + 150 / c.scale);
  });

  it("is worth showing when half an open screen or more of street is off screen, not when it nearly fits", () => {
    const far = phone();
    expect(worthShowing(reachableRange(corridor, far), far, false)).toBe(true);
    const short = buildCorridor(staticData, manifest)!;
    const c = new Camera(manifest.width, manifest.height, 390, 844);
    c.insets = { top: 65, bottom: 220 };
    c.zoomAt(0.001, 0, 0); // fully out: the 2176 px placeholder is one screen tall
    expect(worthShowing(reachableRange(short, c), c, false)).toBe(false);
    expect(worthShowing(null, c, true)).toBe(false);
    // Hysteresis: once shown it stays a little longer than it takes to appear.
    const open = 844 - 65 - 220;
    const travel = (share: number) => ({ lo: 0, hi: (share * open) / c.scale });
    expect(worthShowing(travel(0.45), c, false)).toBe(false);
    expect(worthShowing(travel(0.45), c, true)).toBe(true);
    expect(worthShowing(travel(0.55), c, false)).toBe(true);
    expect(worthShowing(travel(0.35), c, true)).toBe(false);
  });
});

describe("on a wide, T-shaped map", () => {
  const m = wideManifest;
  const corridor = buildCorridor(realStatic, m)!;
  const cam = (extent = wideExtent) => {
    const c = new Camera(m.width, m.height, 390, 844, 36, bandsOf(parseExtent(extent, m), m.width, m.height));
    c.insets = { top: 110, bottom: 300 };
    c.panBy(0, 0);
    return c;
  };

  it("reaches Castro: past Church the line keeps to Market, not the F's way round by 17th St", () => {
    const castro = project(m, realStatic.places.find((p) => p.id === "castro")!);
    const church = project(m, realStatic.places.find((p) => p.id === "church")!);
    const names = corridor.stations.map((s) => s.id);
    expect(names[0]).toBe("castro");
    expect(names).toContain("church");
    // The line passes through the station, and carries on to the map's top edge.
    expect(Math.abs(corridor.track.locate(castro).offset)).toBeLessThan(1);
    expect(corridor.pts[0]!.y).toBeCloseTo(0, 6);
    // Church to Castro is one straight run: nowhere does it stray the width of a block from the
    // line between the two stations, as the F does on its way round.
    const a = corridor.track.locate(castro).s;
    const b = corridor.track.locate(church).s;
    const dx = church.x - castro.x;
    const dy = church.y - castro.y;
    for (let s = a; s <= b; s += 50) {
      const p = corridor.track.pointAt(s);
      const off = Math.abs((p.x - castro.x) * dy - (p.y - castro.y) * dx) / Math.hypot(dx, dy);
      expect(off).toBeLessThan(20 * m.pxPerMetre);
    }
    // A phone at the opening zoom can bring Castro to the middle of the open map, with art above it.
    const c = cam();
    c.zoomAt(0.8 / c.scale, 0, 0);
    const range = reachableRange(corridor, c)!;
    expect(range.lo).toBeLessThan(a);
    centreAtS(corridor, c, range, a);
    const at = c.toScreen(castro);
    expect(Math.hypot(at.x - c.openMiddle().x, at.y - c.openMiddle().y)).toBeLessThan(1);
    expect(c.toScreen({ x: castro.x, y: 0 }).y).toBeLessThan(0); // the map's top edge is off screen above
    // Stepping up from Church lands on Castro, and the slider says so.
    expect(valueText(corridor.stations, stepStation(corridor.stations, range, b, -1))).toBe("Near Castro");
  });

  it("the line runs the height of the map, through the Ferry Building and out over the bay", () => {
    expect(corridor.pts[0]!.y).toBeCloseTo(0, 6);
    expect(corridor.pts.at(-1)!.y).toBeCloseTo(m.height, 6);
    const at = corridor.track.locate(FERRY);
    expect(Math.abs(at.offset)).toBeLessThan(25 * m.pxPerMetre);
    expect(corridor.stations.at(-1)!.id).toBe("embarcadero");
    expect(at.s).toBeGreaterThan(corridor.stations.at(-1)!.s + 1000);
  });

  it("at the minimum zoom there is still Market to travel, and the slider shows", () => {
    for (const extent of [wideExtent, spineExtent]) {
      const c = cam(extent);
      c.zoomAt(0.0001, 195, 400);
      const range = reachableRange(corridor, c)!;
      expect((range.hi - range.lo) * c.scale).toBeGreaterThan(400);
      expect(worthShowing(range, c, false)).toBe(true);
      // Its travel ends at the drawn bay, short of the rectangle's undrawn bottom margin.
      expect(corridor.track.pointAt(range.hi).y).toBeLessThan(BAY.y1);
      centreAtS(corridor, c, range, range.hi);
      expect(Math.abs(cameraS(corridor, c, range) - range.hi) * c.scale).toBeLessThan(1);
    }
  });

  it("the slider reaches from the top of Market to the Ferry Building and the water at any zoom", () => {
    for (const scale of [0.8, 0.35, 0.1]) {
      const c = cam();
      c.zoomAt(scale / c.scale, 195, 400);
      const range = reachableRange(corridor, c)!;
      // At the bottom of its travel the end of the drawn bay is at the bottom of the open screen,
      // and on the way there it passes the Ferry Building (or has it on screen the whole time).
      centreAtS(corridor, c, range, range.hi);
      expect(c.toScreen({ x: FERRY.x, y: BAY.y1 }).y).toBeCloseTo(844 - 300, 3);
      const fb = c.toScreen(FERRY);
      expect(corridor.track.locate(FERRY).s <= range.hi || (fb.y > 110 && fb.y < 844 - 300)).toBe(true);
      // At the top, the top of the map is.
      centreAtS(corridor, c, range, range.lo);
      expect(c.toScreen({ x: 0, y: 0 }).y).toBeCloseTo(0, 3);
      for (let f = 0; f <= 1.0001; f += 0.1) {
        const s = sAtFraction(range, f);
        centreAtS(corridor, c, range, s);
        expect(Math.abs(cameraS(corridor, c, range) - s) * c.scale).toBeLessThan(1);
      }
    }
  });

  it("moving along Market keeps a sideways offset: a view of the Embarcadero strip travels parallel, no jump back", () => {
    const c = cam();
    c.zoomAt(0.5 / c.scale, 195, 400);
    const range = reachableRange(corridor, c)!;
    // Looking along the strip, well to the left of Market.
    c.centreOn({ x: STRIP.x0 + 1200, y: (STRIP.y0 + STRIP.y1) / 2 });
    const lateral = cameraLateral(corridor, c, range);
    expect(Math.abs(lateral)).toBeGreaterThan(5000);
    const s0 = cameraS(corridor, c, range);
    const x0 = c.toImage(c.openMiddle()).x;
    // A short move down the street: the view moves down, not across.
    travelTo(corridor, c, range, s0 + 300);
    const after = c.toImage(c.openMiddle());
    expect(Math.abs(after.x - x0)).toBeLessThan(5);
    expect(cameraS(corridor, c, range)).toBeCloseTo(s0 + 300, 0);
    expect(cameraLateral(corridor, c, range)).toBeCloseTo(lateral, 0);
    // Going to a station instead centres on the street itself.
    centreAtS(corridor, c, range, s0 + 300);
    expect(Math.abs(cameraLateral(corridor, c, range))).toBeLessThan(1);
  });

  it("on the straight of Market, travel with an offset lands where it was sent, to either side", () => {
    const c = cam();
    c.zoomAt(0.5 / c.scale, 195, 400);
    const range = reachableRange(corridor, c)!;
    const vanNess = corridor.stations.find((s) => s.id === "van-ness")!.s;
    for (const side of [-900, 900]) {
      centreAtS(corridor, c, range, vanNess, side);
      for (let f = 0.1; f <= 0.9; f += 0.2) {
        const s = vanNess + (range.hi - 600 - vanNess) * f;
        travelTo(corridor, c, range, s);
        expect(Math.abs(cameraS(corridor, c, range) - s) * c.scale).toBeLessThan(1);
        expect(cameraLateral(corridor, c, range)).toBeCloseTo(side, 0);
      }
    }
  });

  it("travel with an offset always makes headway, round the bends at the Castro end too", () => {
    for (const side of [-900, 900]) {
      const c = cam();
      c.zoomAt(0.5 / c.scale, 195, 400);
      const range = reachableRange(corridor, c)!;
      centreAtS(corridor, c, range, range.lo, side);
      let steps = 0;
      let y = c.toImage(c.openMiddle()).y;
      while (cameraS(corridor, c, range) < range.hi - 1 && steps < 2000) {
        travelTo(corridor, c, range, cameraS(corridor, c, range) + 60);
        const now = c.toImage(c.openMiddle()).y;
        expect(now).toBeGreaterThan(y + 5); // down the screen every step
        y = now;
        steps++;
      }
      expect(steps).toBeLessThan(2000);
      expect(cameraS(corridor, c, range)).toBeGreaterThanOrEqual(range.hi - 1);
    }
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
