// Writes shared/fixtures/static.sample.json and snapshot.sample.json: a small, hand-placed
// stand-in for the real corridor data, lined up with the placeholder map so the web page can be
// built before the transit side exists. Positions are given in image px and converted to lat/lon.
import { readFileSync, writeFileSync } from "node:fs";
import type { LineInfo, MapManifest, Place, Shape, Snapshot, StaticData, Stop, TripPrediction, Vehicle } from "../../shared/src/contract";
import { colorFor } from "../../shared/src/lines";
import { unproject } from "../../shared/src/project";

const root = new URL("../../", import.meta.url);
const m = JSON.parse(readFileSync(new URL("shared/fixtures/manifest.sample.json", root), "utf8")) as MapManifest;
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
const at = (x: number, y: number) => { const p = unproject(m, { x, y }); return { lat: r6(p.lat), lon: r6(p.lon) }; };

// Market St runs straight up the image. Centreline x = 506; 5.16 px per metre along it.
const CX = 506, ALONG = m.pxPerMetre * Math.SQRT1_2;
const yOf = { "civic-center": 760 - 680 * ALONG, powell: 760, montgomery: 760 + 820 * ALONG, embarcadero: 760 + 1380 * ALONG };
const T0 = 1797129000; // every time below is relative to this; the page shifts fixtures to now

const lines: LineInfo[] = [
  { agency: "muni", line: "N", name: "N Judah", mode: "metro", color: "#1f5fb8", textColor: "#ffffff", cars: 2 },
  { agency: "muni", line: "J", name: "J Church", mode: "metro", color: "#f0a020", textColor: "#1a1a1a", cars: 1 },
  { agency: "muni", line: "F", name: "F Market & Wharves", mode: "streetcar", color: colorFor("muni", "F"), textColor: "#000000", cars: 1 },
  { agency: "muni", line: "5", name: "5 Fulton", mode: "bus", color: "#d8473a", textColor: "#ffffff", cars: 1 },
  { agency: "muni", line: "9", name: "9 San Bruno", mode: "bus", color: "#d8473a", textColor: "#ffffff", cars: 1 },
  { agency: "muni", line: "27", name: "27 Bryant", mode: "bus", color: "#d8473a", textColor: "#ffffff", cars: 1 },
  { agency: "bart", line: "Yellow", name: "Yellow Line", mode: "bart", color: "#ffd800", textColor: "#1a1a1a", cars: 5 },
];

const levelOf = (l: LineInfo) => (l.mode === "bart" ? "bart" : l.mode === "metro" ? "metro" : "street") as Stop["level"];
const onMarket = lines.filter((l) => l.line !== "27");

const places: Place[] = (Object.keys(yOf) as (keyof typeof yOf)[]).map((id) => {
  const name = id.split("-").map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");
  const stops: Stop[] = (["bart", "metro", "street"] as const).map((level) => ({
    id: `${level === "bart" ? "bart" : "muni"}:${id}-${level}`,
    agency: level === "bart" ? "bart" : "muni",
    name: level === "street" ? `Market St & ${name}` : `${name} Station`,
    level,
    lines: onMarket.filter((l) => levelOf(l) === level).map((l) => l.line),
    ...at(CX, yOf[id]),
  }));
  return { id, name, station: true, stops, ...at(CX, yOf[id]) };
});

const ys: number[] = []; for (let y = -4200; y <= 8200; y += 400) ys.push(y);
const shapes: Shape[] = onMarket.flatMap((l) => (["inbound", "outbound"] as const).map((direction) => ({
  id: `${l.line}-${direction}`, agency: l.agency, line: l.line, direction, level: levelOf(l), seq: 0,
  points: (direction === "inbound" ? ys : [...ys].reverse()).map((y) => { const p = at(CX, y); return [p.lat, p.lon] as [number, number]; }),
})));
const cross = [at(1700, 537), at(900, 537), at(100, 537)].map((p) => [p.lat, p.lon] as [number, number]);
shapes.push({ id: "27-inbound", agency: "muni", line: "27", direction: "inbound", level: "street", seq: 0, points: cross });
shapes.push({ id: "27-outbound", agency: "muni", line: "27", direction: "outbound", level: "street", seq: 0, points: [...cross].reverse() });

const corners = [at(0, 0), at(m.width, 0), at(0, m.height), at(m.width, m.height)];
const pad = 0.003;
const staticData: StaticData = {
  generatedFrom: { muni: "sample", bart: "sample" },
  bounds: {
    south: r6(Math.min(...corners.map((c) => c.lat)) - pad), north: r6(Math.max(...corners.map((c) => c.lat)) + pad),
    west: r6(Math.min(...corners.map((c) => c.lon)) - pad), east: r6(Math.max(...corners.map((c) => c.lon)) + pad),
  },
  places, shapes, lines,
};

// Inbound (toward Embarcadero) is down the screen, and keeps to the left half of the street.
const veh = (id: string, line: string, x: number, y: number, o: Partial<Vehicle>): Vehicle => ({
  id, agency: id.startsWith("bart") ? "bart" : "muni", line, headsign: "", label: id.split(":")[1]!, direction: "inbound", bearing: null,
  cars: lines.find((l) => l.line === line)!.cars, source: "gps", fixTime: T0 - 20, tripId: `t-${id}`, ...at(x, y), ...o,
});
const vehicles: Vehicle[] = [
  veh("muni:2112", "N", CX, 140, { headsign: "Embarcadero", bearing: 45 }),
  veh("muni:2051", "J", CX, 1250, { headsign: "Balboa Park", direction: "outbound", bearing: 225, fixTime: T0 - 45 }),
  veh("bart:1561830", "Yellow", CX, -900, { headsign: "Antioch", label: "", source: "estimated", fixTime: T0 }),
  veh("muni:1061", "F", 494, -1500, { headsign: "Fisherman's Wharf", bearing: 45 }),
  veh("muni:8815", "5", 542, 1100, { headsign: "Ocean Beach", direction: "outbound", bearing: 225 }),
  veh("muni:8633", "27", 1150, 537, { headsign: "Jackson + Van Ness", direction: "outbound", bearing: 315, tripId: null }),
  veh("muni:1815", "F", 518, 1900, { headsign: "Castro", direction: "outbound", bearing: 225, fixTime: T0 - 400 }), // old fix: drawn faded
];

const trip = (v: { id: string; line: string; headsign: string } | null, line: string, headsign: string, board: number, onTrip = true, vehicleId: string | null = v?.id ?? null): TripPrediction => {
  const level = levelOf(lines.find((l) => l.line === line)!);
  const leg = level === "bart" ? 110 : level === "metro" ? 130 : 260; // seconds Powell to Montgomery
  const st = (placeId: string, t: number) => ({ stopId: `${level === "bart" ? "bart" : "muni"}:${placeId}-${level}`, placeId, arrive: T0 + t, depart: T0 + t + 20 });
  return {
    tripId: v && onTrip ? `t-${v.id}` : `t-${line}-${board}`, agency: level === "bart" ? "bart" : "muni", line, headsign, direction: "inbound", vehicleId, vehicleOnTrip: onTrip && vehicleId !== null,
    stops: [st("powell", board), st("montgomery", board + leg), st("embarcadero", board + leg * 1.7)],
  };
};
const trips: TripPrediction[] = [
  trip(vehicles[0]!, "N", "Embarcadero", 120),
  trip(vehicles[2]!, "Yellow", "Antioch", 240),
  trip(vehicles[3]!, "F", "Fisherman's Wharf", 360),
  trip(null, "9", "Fisherman's Wharf", 540, false, "muni:8742"), // assigned, vehicle not reporting on the trip
  trip(null, "N", "Embarcadero", 780, false, null), // no vehicle named at all
];

const snapshot: Snapshot = { generatedAt: T0, vehicles, trips, stale: { muni: false, bart: false }, fetchedAt: { muniPositions: T0 - 20, muniTrips: T0 - 60, bart: T0 - 5 } };

writeFileSync(new URL("shared/fixtures/static.sample.json", root), JSON.stringify(staticData, null, 1) + "\n");
writeFileSync(new URL("shared/fixtures/snapshot.sample.json", root), JSON.stringify(snapshot, null, 1) + "\n");
console.log(`places ${places.length}, shapes ${shapes.length}, vehicles ${vehicles.length}, trips ${trips.length}`);
