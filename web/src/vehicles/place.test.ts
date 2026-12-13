import { makeLine } from "../map/geom";
import { describe, expect, it } from "vitest";
import { CX, manifest, staticData, vehicleAt } from "../test/fixtures";
import { fromMetres } from "@tms/shared";
import { STREET_KEEP_RIGHT, Tracks, placeVehicle, pickOnLine } from "./place";

const across = manifest.pxPerMetre; // Market runs up the screen, so across it is the unforeshortened axis

describe("placeVehicle", () => {
  it("snaps a Metro train 10 m off its shape onto the shape, then into the inbound Metro lane", () => {
    const p = placeVehicle(vehicleAt(CX + 10 * across, 900, { line: "N", direction: "inbound" }), staticData, manifest)!;
    expect(p.level).toBe("metro");
    expect(p.lane).toBe(10.5);
    // Inbound Metro sits 10.5 m left of the centreline when facing outbound, which is screen-left here.
    expect(p.x).toBeCloseTo(CX - 10.5 * across, 1);
    expect(p.y).toBeCloseTo(900, 1);
  });

  it("puts the outbound BART lane 1.5 m left of the centreline", () => {
    const p = placeVehicle(vehicleAt(CX, 900, { agency: "bart", line: "Yellow", direction: "outbound", source: "estimated" }), staticData, manifest)!;
    expect(p.level).toBe("bart");
    expect(p.x).toBeCloseTo(CX - 1.5 * across, 1);
  });

  it("leaves a bus 10 m off its shape where its GPS put it", () => {
    const p = placeVehicle(vehicleAt(CX + 10 * across, 900, { line: "5", direction: "outbound", cars: 1 }), staticData, manifest)!;
    expect(p.level).toBe("street");
    expect(p.lane).toBe(0);
    expect(p.x).toBeCloseTo(CX + 10 * across, 1);
    expect(p.y).toBeCloseTo(900, 1);
  });

  it("takes the direction of travel from the shape, not the feed bearing", () => {
    const p = placeVehicle(vehicleAt(CX + 20, 900, { line: "5", direction: "outbound", bearing: 45 }), staticData, manifest)!;
    expect(p.view).toBe("tail"); // outbound runs up the screen, away from the camera
  });

  describe("with no shape within 40 m, it uses the bearing", () => {
    const far = (bearing: number) => placeVehicle(vehicleAt(1300, 1800, { line: "5", bearing }), staticData, manifest)!;
    it("heading 045 (toward the camera) shows the front", () => expect(far(45).view).toBe("front"));
    it("heading 225 (away from the camera) shows the tail", () => expect(far(225).view).toBe("tail"));
    it("heading 315 shows the right side", () => expect(far(315).view).toBe("side-right"));
    it("heading 135 shows the left side", () => expect(far(135).view).toBe("side-left"));
    it("reports the screen angle clockwise from up", () => expect(far(315).screenAngle).toBeCloseTo(90, 6));
  });

  it("returns null for a position outside the image", () => {
    expect(placeVehicle(vehicleAt(-200, 900, { line: "5" }), staticData, manifest)).toBeNull();
    expect(placeVehicle(vehicleAt(700, 2300, { line: "5" }), staticData, manifest)).toBeNull();
  });

  it("copes with a line the static data does not know", () => {
    const p = placeVehicle(vehicleAt(700, 900, { line: "NX", bearing: null }), staticData, manifest);
    expect(p).not.toBeNull();
    expect(p!.level).toBe("street");
  });
});

describe("Tracks", () => {
  const tracks = new Tracks(staticData, manifest);
  const at = (v: ReturnType<typeof vehicleAt>) => {
    const r = tracks.locateVehicle(v)!;
    return { ...r, p: r.lineTrack.track.pointAt(r.s) };
  };

  it("runs a tunnel train in its lane: inbound Metro 10.5 m left of the centreline facing outbound", () => {
    const r = at(vehicleAt(CX + 10 * across, 900, { line: "N", direction: "inbound" }));
    expect(r.p.x).toBeCloseTo(CX - 10.5 * across, 1);
    expect(r.p.y).toBeCloseTo(900, 1);
    expect(tracks.levelAt(r.lineTrack, r.s)).toBe("metro");
  });

  it("runs the outbound BART train 1.5 m left of the centreline", () => {
    const r = at(vehicleAt(CX, 900, { agency: "bart", line: "Yellow", direction: "outbound", source: "estimated" }));
    expect(r.p.x).toBeCloseTo(CX - 1.5 * across, 1);
  });

  it("keeps a street vehicle to the right of its shape, whatever lane its GPS reported", () => {
    // Inbound runs down the screen here, so its right is screen-left.
    const r = at(vehicleAt(CX + 10 * across, 900, { line: "F", direction: "inbound", cars: 1 }));
    expect(r.p.x).toBeCloseTo(CX - STREET_KEEP_RIGHT * across, 1);
    expect(tracks.levelAt(r.lineTrack, r.s)).toBe("street");
  });

  it("measures a vehicle's place along its track, increasing in its direction of travel", () => {
    const a = at(vehicleAt(CX, 900, { line: "F", direction: "inbound" }));
    const b = at(vehicleAt(CX, 1000, { line: "F", direction: "inbound" }));
    expect(b.s).toBeGreaterThan(a.s);
    expect(b.s - a.s).toBeCloseTo(100, 0);
  });

  it("places a trip's stops along the track in travel order, leaving out stops off the line", () => {
    const r = at(vehicleAt(CX, 140, { line: "N", direction: "inbound" }));
    const stops = tracks.planStops(r.lineTrack, [
      { stopId: "muni:powell-metro", placeId: "powell", arrive: 1140, depart: 1160 },
      { stopId: "muni:nowhere", placeId: "x", arrive: 1200, depart: 1210 },
      { stopId: "muni:montgomery-metro", placeId: "montgomery", arrive: 1290, depart: 1310 },
    ]);
    expect(stops.map((x) => x.arrive)).toEqual([1140, 1290]);
    expect(r.lineTrack.track.pointAt(stops[0]!.s).y).toBeCloseTo(760, 0); // Powell on the placeholder map
    expect(stops[1]!.s).toBeGreaterThan(stops[0]!.s);
  });

  it("returns null for a vehicle on no shape", () => expect(tracks.locateVehicle(vehicleAt(700, 900, { line: "NX" }))).toBeNull());

  describe("stretches joined in one lane or across lanes", () => {
    // Synthetic, in ground metres from the map origin.
    const ll = (e: number, n: number): [number, number] => {
      const p = fromMetres(manifest.origin, e, n);
      return [p.lat, p.lon];
    };
    const shape = (seq: number, level: "metro" | "street", pts: [number, number][]) => ({
      id: `X-${seq}`, agency: "muni" as const, line: "X", direction: "outbound" as const, level, seq, points: pts,
    });
    const groundOf = (shapes: ReturnType<typeof shape>[]) => {
      const t = new Tracks({ ...staticData, shapes }, manifest);
      return t.all.find((x) => x.line === "X")!;
    };

    it("turns a corner between two street stretches mitred, in its lane", () => {
      // North to (0, 200), then east: keeping right, the lane's corner is at (2, 198).
      const lt = groundOf([shape(0, "street", [ll(0, 0), ll(0, 200)]), shape(1, "street", [ll(0, 200), ll(200, 200)])]);
      const pts = lt.ground.pts;
      expect(Math.min(...pts.map((p) => Math.hypot(p.e - 2, p.n - 198)))).toBeLessThan(0.3);
      // Never more than half a metre off the lane: x = 2 going north, y = 198 going east.
      for (const p of pts) expect(Math.min(Math.abs(p.e - 2) + (p.n > 198.5 ? 99 : 0), Math.abs(p.n - 198) + (p.e < 1.5 ? 99 : 0))).toBeLessThan(0.5);
    });

    it("changes from one stretch to the next where they meet, however long the next one's first segment is", () => {
      // 600 m of tunnel, then a stretch in the same lane that is two points 1000 m apart (the
      // Transbay Tube, once thinned). Halfway along that segment would be 500 m too late.
      const lt = groundOf([shape(0, "metro", [ll(0, 0), ll(0, 300), ll(0, 600)]), shape(1, "metro", [ll(0, 600), ll(0, 1600)])]);
      expect(lt.stretches.map((x) => [Math.round(x.from), Math.round(x.to)])).toEqual([[0, 600], [600, 1600]]);
    });

    it("changes where a tunnel stretch and a street stretch meet in their lanes", () => {
      // Metro outbound runs 7.5 m left of its centreline and the street 2 m right of its own: with
      // the street's centreline 9.5 m to the left, the two lanes are one line and meet at n 300.
      const lt = groundOf([shape(0, "metro", [ll(0, 0), ll(0, 300)]), shape(1, "street", [ll(-9.5, 300), ll(-9.5, 1300)])]);
      expect(lt.stretches.map((x) => [Math.round(x.from), Math.round(x.to)])).toEqual([[0, 300], [300, 1300]]);
    });

    it("changes where they meet when the meeting point is dropped as a repeat in its lane", () => {
      // 100 m north, a left quarter turn of radius 7.5 m with a point every 0.6 m (in the Metro lane,
      // 7.5 m to the left, the turn closes to a point), then a two-point stretch 1000 m long.
      const turn = Array.from({ length: 21 }, (_, i) => (i / 20) * (Math.PI / 2)).map((a) => ll(-7.5 + 7.5 * Math.cos(a), 100 + 7.5 * Math.sin(a)));
      const lt = groundOf([shape(0, "metro", [ll(0, 0), ll(0, 100), ...turn]), shape(1, "metro", [turn.at(-1)!, ll(-1007.5, 107.5)])]);
      expect(lt.stretches[0]!.to).toBe(lt.stretches[1]!.from);
      expect(lt.stretches[0]!.to).toBeGreaterThan(95);
      expect(lt.stretches[0]!.to).toBeLessThan(105);
    });

    it("changes halfway across a gap between two stretches that do not meet", () => {
      const lt = groundOf([shape(0, "metro", [ll(0, 0), ll(0, 600)]), shape(1, "metro", [ll(0, 640), ll(0, 1600)])]);
      expect(lt.stretches.map((x) => [Math.round(x.from), Math.round(x.to)])).toEqual([[0, 620], [620, 1600]]);
    });

    it("puts a stretch that is a single point into its own lane", () => {
      // A 0.3 m Metro stub between two street stretches: Metro outbound runs 7.5 m left (west).
      const lt = groundOf([
        shape(0, "street", [ll(0, 0), ll(0, 200)]),
        shape(1, "metro", [ll(0, 200), ll(0, 200.3)]),
        shape(2, "street", [ll(0, 200.3), ll(0, 400)]),
      ]);
      const stub = lt.stretches[1]!;
      const i = lt.ground.cum.findIndex((c) => c >= (stub.from + stub.to) / 2);
      expect(lt.ground.pts[i]!.e).toBeLessThan(-0.5); // the street lane is at +2; tapers either side pull it back from -7.5
    });
  });

  describe("a line that comes up from the tunnel and turns a corner", () => {
    // Synthetic, in ground metres from the map origin: J outbound runs north in the Metro tunnel,
    // surfaces at n = 300, turns east onto a cross street at n = 400, leaves the map, and comes back.
    const ll = (e: number, n: number): [number, number] => {
      const p = fromMetres(manifest.origin, e, n);
      return [p.lat, p.lon];
    };
    const shape = (seq: number, level: "metro" | "street", pts: [number, number][]) => ({
      id: `J-${seq}`, agency: "muni" as const, line: "J", direction: "outbound" as const, level, seq, points: pts,
    });
    const sd = {
      ...staticData,
      shapes: [
        shape(1, "street", [ll(0, 300), ll(0, 400), ll(300, 400)]),
        shape(0, "metro", [ll(0, 0), ll(0, 300)]),
        shape(2, "street", [ll(0, 2400), ll(0, 2600)]),
      ],
    };
    const t = new Tracks(sd, manifest);
    const v = { ...vehicleAt(0, 0, { line: "J", direction: "outbound" }), ...fromMetres(manifest.origin, 0, 100) };
    const lt = t.locateVehicle(v)!.lineTrack;

    it("is one track across the tunnel and street stretches, split where the line leaves the map", () => {
      expect(t.all.filter((x) => x.line === "J")).toHaveLength(2);
      expect(lt.stretches.map((x) => x.level)).toEqual(["metro", "street"]);
      expect(t.levelAt(lt, lt.track.sAt(10))).toBe("metro");
      expect(t.levelAt(lt, lt.track.sAt(lt.track.metres - 10))).toBe("street");
    });

    it("moves from the tunnel lane to the street lane gradually, not in one sideways step", () => {
      // Up to the corner the path never heads more than 20 degrees off north.
      const g = lt.ground;
      let checked = 0;
      for (let i = 1; i < g.pts.length && g.pts[i]!.e < 5; i++) {
        const de = g.pts[i]!.e - g.pts[i - 1]!.e;
        const dn = g.pts[i]!.n - g.pts[i - 1]!.n;
        expect(Math.abs((Math.atan2(de, dn) * 180) / Math.PI)).toBeLessThan(20);
        checked++;
      }
      expect(checked).toBeGreaterThanOrEqual(3);
    });
  });
});

describe("pickOnLine where the line doubles back", () => {
  // 150 m north, a 4 m step east, then 150 m back south: a terminal loop down one street.
  const line = makeLine([{ e: 0, n: 0 }, { e: 0, n: 150 }, { e: 4, n: 150 }, { e: 4, n: 0 }]);

  it("puts a northbound vehicle on the way out even when GPS puts it nearer the way back", () => {
    const on = pickOnLine(line, { e: 2.5, n: 60 }, 0, Infinity, 0)!;
    expect(on.s).toBeCloseTo(60, 6);
  });

  it("puts a southbound vehicle on the way back", () => {
    const on = pickOnLine(line, { e: 1.5, n: 60 }, 0, Infinity, 180)!;
    expect(on.s).toBeCloseTo(150 + 4 + 90, 6);
  });

  it("finds a stop on the way out when both legs are about as near", () => {
    const on = pickOnLine(line, { e: 2.5, n: 60 }, 0, Infinity, null)!;
    expect(on.s).toBeCloseTo(60, 6);
  });
});
