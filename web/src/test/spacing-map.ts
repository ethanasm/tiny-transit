// A made-up map for the tests of vehicles that share a track (motion/shared-track.ts and
// motion/spacing.ts). Places are in metres, x east and y down from the art's top left corner; the art
// is 400 m wide and 2000 m tall, at 2 px to the metre. Every line runs north, up the screen, the way
// its feed calls "outbound", unless it says otherwise.
//
//   y 0 ┌───────────────────────┐
//       │   M         L         │  y 800 to 600: the M (Muni Metro, two cars) bears left to x 100
//       │    ╲       ╱          │  and the L (Muni Metro, two cars) right to x 300: up to there they
//       │      ╲   ╱            │  share the tunnel under x 200, from their terminal at y 1900.
//       │        │  y 800       │  Both run back south too ("inbound"), on the tunnel's other track.
//       │  9 F E │ 38 Y         │  x 200: also the Y (BART, five cars) beneath, and the 38 bus above
//       │  │ │ │ │              │  on the street. x 150: the 9 bus up and down the street; the 19
//       │  │ │ │ │              │  bus up it from y 1500 to y 500, where it turns east, its feed
//       │  │ │ │ │              │  calling that "inbound". x 151: the F streetcar on its rails in
//       │                       │  the 9's lane, its feed calling it "inbound". x 154: the E
//       │                       │  streetcar, 4 m over, in a lane of its own. x 346 and x 350: the X
//  2000 └───────────────────────┘  bus up one street and the Z bus down the next, both called
//                                    "outbound": each keeps 2 m right, so both run along x 348.
import type { LineInfo, MapManifest, Mode, Shape, Snapshot, StaticData, Vehicle } from "@tms/shared";
import { fromMetres } from "@tms/shared";
import { snapshot } from "./fixtures";

const origin = { lat: 37.79, lon: -122.4 };
export const PX = 2;
const W = 400;
const H = 2000;
export const spacingManifest: MapManifest = { width: W * PX, height: H * PX, tileSize: 512, levels: [{ scale: 1, cols: 2, rows: 8, path: "lidar/z0/{col}_{row}.jpg" }], origin, georef: [PX, 0, 0, 0, -PX, H * PX], pxPerMetre: PX };
const at = (x: number, y: number) => fromMetres(origin, x, H - y);

const MODES: Record<string, Mode> = { M: "metro", L: "metro", Y: "bart", F: "streetcar", E: "streetcar", "9": "bus", "19": "bus", "38": "bus", X: "bus", Z: "bus" };
const CARS: Record<Mode, number> = { metro: 2, bart: 5, streetcar: 1, cablecar: 1, bus: 1 };
export const modeOf = (v: Vehicle): Mode => MODES[v.line]!;
const agencyOf = (lineId: string) => (lineId === "Y" ? "bart" : "muni");

type Pts = [number, number][];
const shape = (lineId: string, direction: Shape["direction"], level: Shape["level"], pts: Pts): Shape => ({
  id: `${agencyOf(lineId)}:${lineId}:${direction}`,
  agency: agencyOf(lineId),
  line: lineId,
  direction,
  level,
  seq: 0,
  points: pts.map(([x, y]) => [at(x, y).lat, at(x, y).lon]),
});
const both = (lineId: string, level: Shape["level"], north: Pts): Shape[] => [shape(lineId, "outbound", level, north), shape(lineId, "inbound", level, [...north].reverse())];
const line = (id: string): LineInfo => ({ agency: agencyOf(id), line: id, name: id, mode: MODES[id]!, color: "#000000", textColor: "#ffffff", cars: CARS[MODES[id]!] });

export const spacingStatic: StaticData = {
  generatedFrom: { muni: "test", bart: "test" },
  // Wider than the art all round: no track is cut where a test runs.
  bounds: { south: at(0, 2600).lat, north: at(0, -600).lat, west: at(-200, 0).lon, east: at(600, 0).lon },
  places: [],
  shapes: [
    ...both("M", "metro", [[200, 1900], [200, 800], [100, 600], [100, 100]]),
    ...both("L", "metro", [[200, 1900], [200, 800], [300, 600], [300, 100]]),
    ...both("Y", "bart", [[200, 1900], [200, 100]]),
    ...both("9", "street", [[150, 1900], [150, 100]]),
    shape("19", "inbound", "street", [[150, 1500], [150, 500], [400, 500]]),
    shape("F", "inbound", "street", [[151, 1900], [151, 100]]),
    shape("E", "outbound", "street", [[154, 1900], [154, 100]]),
    shape("38", "outbound", "street", [[200, 1900], [200, 100]]),
    shape("X", "outbound", "street", [[346, 1900], [346, 100]]),
    shape("Z", "outbound", "street", [[350, 100], [350, 1900]]),
  ],
  lines: ["M", "L", "Y", "9", "19", "F", "E", "38", "X", "Z"].map(line),
};

/** A vehicle the feed puts at (x, y) on the map, on `lineId`, saying it runs `direction`. */
export function vehicle(id: string, lineId: string, direction: Vehicle["direction"], x: number, y: number, fixTime: number, o: Partial<Vehicle> = {}): Vehicle {
  const agency = agencyOf(lineId);
  return { id: `${agency}:${id}`, agency, line: lineId, headsign: "", label: id, direction, bearing: null, cars: CARS[MODES[lineId]!], source: "gps", fixTime, tripId: null, ...at(x, y), ...o };
}

export const spacingSnap = (t: number, vehicles: Vehicle[]): Snapshot => ({ ...snapshot, generatedAt: t, vehicles, trips: [] });
