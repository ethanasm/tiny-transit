import type { MapManifest, StaticData } from "@tms/shared";
import { project, unproject } from "@tms/shared";
import { describe, expect, it } from "vitest";
import builtStatic from "../../../shared/data/static.json";
import { longManifest } from "../test/long-map";
import { BAY, FERRY, wideExtent, wideManifest } from "../test/wide-map";
import { placeInView, placesOnArt } from "../ui/departures";
import { bandsOf, parseExtent } from "./extent";
import { FERRY_BUILDING, openingView } from "./opening";
import { Camera } from "./view";

const places = (builtStatic as unknown as StaticData).places;
const whole = (m: MapManifest) => bandsOf(null, m.width, m.height);

describe("openingView", () => {
  it("frames the Ferry Building between the foot of Market and the bay when the art covers it", () => {
    const bands = bandsOf(parseExtent(wideExtent, wideManifest), wideManifest.width, wideManifest.height);
    const o = openingView(wideManifest, bands, places);
    const fb = project(wideManifest, FERRY_BUILDING);
    expect(Math.hypot(fb.x - FERRY.x, fb.y - FERRY.y)).toBeLessThan(5); // the stand-in agrees with the landmark
    expect(o.centre.x).toBeCloseTo(fb.x, 6);
    expect(o.span).not.toBeNull();
    const y0 = o.centre.y - o.span! / 2;
    const y1 = o.centre.y + o.span! / 2;
    // The building is inside the frame, with Market above it and water below.
    expect(fb.y).toBeGreaterThan(y0 + 300);
    expect(fb.y).toBeLessThan(y1 - 300);
    expect(y1).toBeLessThan(BAY.y1);
    // About 250 m of ground, top to bottom.
    const metres = (y1 - y0) / (wideManifest.pxPerMetre * Math.SQRT1_2);
    expect(metres).toBeGreaterThan(200);
    expect(metres).toBeLessThan(320);
  });

  it("on a phone the frame fits the open screen with the building near its middle", () => {
    const bands = bandsOf(parseExtent(wideExtent, wideManifest), wideManifest.width, wideManifest.height);
    const o = openingView(wideManifest, bands, places);
    const c = new Camera(wideManifest.width, wideManifest.height, 390, 844, 36, bands);
    c.zoomAt(Math.min(0.8, (844 * 0.5) / o.span!) / c.scale, 0, 0);
    c.insets = { top: 110, bottom: 300 };
    c.centreOn(o.centre);
    const fb = c.toScreen(project(wideManifest, FERRY_BUILDING));
    expect(fb.x).toBeCloseTo(195, 3);
    expect(fb.y).toBeGreaterThan(110 + 60);
    expect(fb.y).toBeLessThan(844 - 300 - 60);
    // The frame's ends are on screen too, give or take the bars.
    expect(c.toScreen({ x: 0, y: o.centre.y - o.span! / 2 }).y).toBeGreaterThan(0);
    expect(c.toScreen({ x: 0, y: o.centre.y + o.span! / 2 }).y).toBeLessThan(844 - 300 + 5);
  });

  it("when the map stops short of the building: the station nearest it, at the usual zoom", () => {
    // The long stand-in ends a little past Embarcadero station: the building is beyond its bottom edge.
    const m = longManifest;
    const fb = project(m, FERRY_BUILDING);
    expect(fb.y).toBeGreaterThan(m.height);
    const o = openingView(m, whole(m), places);
    expect(o.span).toBeNull();
    expect(o.centre).toEqual(project(m, places.find((p) => p.id === "embarcadero")!));
    expect(o.centre.y).toBeLessThan(m.height);
  });

  it("with no station on the map either: the nearest drawn point to the building", () => {
    const m = longManifest;
    const fb = project(m, FERRY_BUILDING);
    const o = openingView(m, whole(m), []);
    expect(o.span).toBeNull();
    expect(o.centre.y).toBe(m.height);
    expect(o.centre.x).toBeCloseTo(fb.x, 6);
  });

  it("counts a building in an undrawn corner of the rectangle as not covered", () => {
    const bands = bandsOf([{ x0: 0, y0: 0, x1: 4000, y1: wideManifest.height }], wideManifest.width, wideManifest.height);
    const o = openingView(wideManifest, bands, places);
    expect(o.span).toBeNull();
    expect(o.centre.x).toBe(4000);
  });

  it("a station too far from the building is not opened on", () => {
    const m = longManifest;
    const far = places.filter((p) => p.station).map((p) => ({ ...p, ...unproject(m, { x: m.width / 2, y: 2000 }) }));
    const o = openingView(m, whole(m), far);
    expect(o.centre.y).toBe(m.height);
  });
});

// What the page does with the opening: the sheet names the place in the middle of it, out of the
// places the art shows. That is the place a first drag would bring up, so the heading holds.
describe("the place the opening view names", () => {
  const named = (m: MapManifest, extent: ReturnType<typeof parseExtent>) => {
    const o = openingView(m, bandsOf(extent, m.width, m.height), places);
    return placeInView(placesOnArt(places, m, extent), unproject(m, o.centre), null);
  };

  it("is the Ferry Building's stop when the art shows the building", () => {
    expect(named(wideManifest, parseExtent(wideExtent, wideManifest))?.id).toBe("ferry-building");
    expect(named(wideManifest, null)?.id).toBe("ferry-building");
  });

  it("is Embarcadero station when the map stops short of the building", () => {
    // The Ferry Building's stop is past this map's end, so it cannot take the heading.
    expect(named(longManifest, null)?.id).toBe("embarcadero");
  });

  it("holds through a small drag: nothing else is within the slack of the middle", () => {
    const m = wideManifest;
    const extent = parseExtent(wideExtent, m);
    const onArt = placesOnArt(places, m, extent);
    const o = openingView(m, bandsOf(extent, m.width, m.height), places);
    const first = placeInView(onArt, unproject(m, o.centre), null);
    // 20 screen px at the opening's zoom is under 60 map px, any way the finger goes.
    for (const [dx, dy] of [[60, 0], [-60, 0], [0, 60], [0, -60]] as const) {
      expect(placeInView(onArt, unproject(m, { x: o.centre.x + dx, y: o.centre.y + dy }), first)?.id).toBe(first?.id);
    }
  });
});
