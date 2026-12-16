import type { MapManifest, StaticData } from "@tms/shared";
import { project, unproject } from "@tms/shared";
import { describe, expect, it } from "vitest";
import corridorManifest from "../../public/lidar/manifest.json";
import builtStatic from "../../../shared/data/static.json";
import { longManifest } from "../test/long-map";
import { BAY, FERRY, wideExtent, wideManifest } from "../test/wide-map";
import { bandsOf, parseExtent } from "./extent";
import { FERRY_BUILDING, inOpeningHold, openingView } from "./opening";
import { Camera } from "./view";

const places = (builtStatic as unknown as StaticData).places;
const whole = (m: MapManifest) => bandsOf(null, m.width, m.height);

describe("openingView", () => {
  it("frames the Market corridor around Embarcadero and releases the board just past the station", () => {
    const m = corridorManifest as MapManifest;
    const o = openingView(m, [{ x0: 7872, x1: 12800, y0: 260, y1: 25200 }], places);
    const station = project(m, o.station!);
    const ferry = project(m, FERRY_BUILDING);
    expect(o.station!.id).toBe("embarcadero");
    expect(o.centre.x).toBe(station.x);
    expect((station.y - o.centre.y) / o.span! + .5).toBeCloseTo(.38);
    expect((ferry.y - o.centre.y) / o.span! + .5).toBeCloseTo(.88);
    expect(inOpeningHold(o, o.centre)).toBe(true);
    expect(inOpeningHold(o, station)).toBe(true);
    expect(inOpeningHold(o, { ...station, y: station.y - 1 })).toBe(false);
  });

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

  it("when the map stops short of the building: the station whose departures it shows, at the usual zoom", () => {
    // The long stand-in ends a little past Embarcadero station: the building is beyond its bottom edge.
    const m = longManifest;
    const fb = project(m, FERRY_BUILDING);
    expect(fb.y).toBeGreaterThan(m.height);
    const o = openingView(m, whole(m), places);
    expect(o.span).toBeNull();
    expect(o.station?.id).toBe("embarcadero");
    expect(o.centre).toEqual(project(m, o.station!));
    expect(o.centre.y).toBeLessThan(m.height);
  });

  it("with no station on the map either: the nearest drawn point to the building", () => {
    const m = longManifest;
    const fb = project(m, FERRY_BUILDING);
    const o = openingView(m, whole(m), []);
    expect(o.station).toBeNull();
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

  it("goes with the nearest station's departures: Embarcadero", () => {
    expect(openingView(wideManifest, whole(wideManifest), places).station?.id).toBe("embarcadero");
    expect(openingView(longManifest, whole(longManifest), places).station?.id).toBe("embarcadero");
    // No station within reach: none, and the page falls back to the place in view.
    const far = places.filter((p) => p.station).map((p) => ({ ...p, ...unproject(wideManifest, { x: 7990, y: 2000 }) }));
    expect(openingView(wideManifest, whole(wideManifest), far).station).toBeNull();
  });
});

// The sheet stays on the opening's station while the middle of the open map is in its hold: the
// opening frame, stretched to take in the station.
describe("inOpeningHold", () => {
  const bands = bandsOf(parseExtent(wideExtent, wideManifest), wideManifest.width, wideManifest.height);
  const o = openingView(wideManifest, bands, places);
  const half = o.span! / 2;
  const st = project(wideManifest, o.station!);

  it("holds for the opening's own middle and for a small move any way", () => {
    expect(inOpeningHold(o, o.centre)).toBe(true);
    // 20 screen px at the opening's zoom is under 100 map px.
    for (const [dx, dy] of [[100, 0], [-100, 0], [0, 100], [0, -100], [100, 100]] as const) {
      expect(inOpeningHold(o, { x: o.centre.x + dx, y: o.centre.y + dy })).toBe(true);
    }
  });

  it("ends half the frame's span from its centre, out over the bay and along the Embarcadero", () => {
    expect(half).toBeGreaterThan(400); // about 100 m of ground each way
    // The station is up Market, a little to one side of the frame's centre line.
    expect(st.y).toBeLessThan(o.centre.y - half);
    expect(Math.abs(st.x - o.centre.x)).toBeLessThan(half);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1]] as const) {
      expect(inOpeningHold(o, { x: o.centre.x + dx * (half - 1), y: o.centre.y + dy * (half - 1) })).toBe(true);
      expect(inOpeningHold(o, { x: o.centre.x + dx * (half + 1), y: o.centre.y + dy * (half + 1) })).toBe(false);
    }
  });

  it("carries on up Market as far as the station, so the way there does not pass through another board", () => {
    // Half way from the frame to the station, and at the station: still held. Past it: not.
    expect(inOpeningHold(o, { x: o.centre.x, y: (o.centre.y - half + st.y) / 2 })).toBe(true);
    expect(inOpeningHold(o, { x: o.centre.x, y: st.y + 1 })).toBe(true);
    expect(inOpeningHold(o, { x: o.centre.x, y: st.y - 1 })).toBe(false);
    // The stretch is no wider than the frame: beside Market, level with the station, is outside.
    expect(inOpeningHold(o, { x: o.centre.x + half + 1, y: st.y + 50 })).toBe(false);
    expect(o.hold).toEqual({ x0: o.centre.x - half, y0: st.y, x1: o.centre.x + half, y1: o.centre.y + half });
  });

  it("with no station the hold is the frame alone", () => {
    const none = openingView(wideManifest, bands, places.filter((p) => !p.station));
    expect(none.station).toBeNull();
    expect(none.hold).toEqual({ x0: none.centre.x - half, y0: none.centre.y - half, x1: none.centre.x + half, y1: none.centre.y + half });
  });

  it("an opening with no frame of its own is left by any move", () => {
    const short = openingView(longManifest, whole(longManifest), places);
    expect(short.span).toBeNull();
    expect(short.hold).toBeNull();
    expect(inOpeningHold(short, short.centre)).toBe(false);
  });
});
