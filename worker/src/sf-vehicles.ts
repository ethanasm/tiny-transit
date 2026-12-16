// The city map is north-up and relief-displaced. It has its own rail paths
// and includes stops outside the illustrated corridor.
import { normaliseBart } from "../../shared/src/bart";
import type { StaticData } from "../../shared/src/contract";
import type { RtFeed } from "../../shared/src/gtfsrt";
import type { TripIndex } from "../../shared/src/lines";
import rail from "../../web/public/sf/rail.json";
import grid from "./sf-elevation.json";

export interface CityVehicle {
  line: string;
  x: number;
  y: number;
  angle: number; // degrees clockwise from up
  time: number;
}

const routes = new Map(rail.routes.map((r) => [r.line, r]));
const west = -122.526, north = 37.84;
const sx = 1500 / 0.186, sy = 1080 / 0.141;

export function projectCity(lat: number, lon: number) {
  if (!(lon >= west && lon <= -122.34 && lat >= 37.699 && lat <= north)) return null;
  const x = Math.min(1500, (lon - west) * sx), y = Math.min(1080, (north - lat) * sy);
  const u = x * (grid.cols - 1) / 1500, v = y * (grid.rows - 1) / 1080;
  const i = Math.min(Math.floor(u), grid.cols - 2), j = Math.min(Math.floor(v), grid.rows - 2);
  const k = j * grid.cols + i;
  const row = (a: number) => grid.values[a]! * (1 - u + i) + grid.values[a + 1]! * (u - i);
  const height = row(k) * (1 - (v - j)) + row(k + grid.cols) * (v - j);
  return { x, y: y - height * 0.125 };
}

// Match only the reported line. The maximum distance (about 120 metres)
// allows for tunnel fixes and station platforms, but rejects distant yards.
function snap(line: string, x: number, y: number, time: number, bearing: number | null, direction?: string) {
  let best = 10 ** 2;
  let fix: CityVehicle | undefined;
  for (const path of routes.get(line)?.paths ?? []) {
    if (direction && bartDirection(path) !== direction) continue;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!, b = path[i]!;
      const dx = b[0]! - a[0]!, dy = b[1]! - a[1]!;
      const len2 = dx * dx + dy * dy;
      if (!len2) continue;
      const t = Math.max(0, Math.min(1, ((x - a[0]!) * dx + (y - a[1]!) * dy) / len2));
      const px = a[0]! + t * dx, py = a[1]! + t * dy;
      const d = (px - x) ** 2 + (py - y) ** 2;
      if (d >= best) continue;
      best = d;
      let angle = Math.atan2(dx, -dy) * 180 / Math.PI;
      if (bearing !== null && Math.cos((angle - bearing) * Math.PI / 180) < 0) angle += 180;
      fix = { line, x: px, y: py, angle: (angle + 360) % 360, time };
    }
  }
  return fix;
}

export function cityPositions(feed: RtFeed, agency: "muni" | "caltrain", now: number) {
  const vehicles: CityVehicle[] = [];
  for (const { vehicle } of feed.entities) {
    if (!vehicle?.position || vehicle.trip?.scheduleRelationship === 3) continue;
    const line = agency === "caltrain" ? "Caltrain" : vehicle.trip?.routeId;
    if (!line || routes.get(line)?.agency !== agency) continue;
    const { lat, lon, bearing } = vehicle.position;
    const p = projectCity(lat, lon);
    if (!p) continue;
    const time = Math.min(vehicle.timestamp ?? feed.timestamp, now);
    const fix = snap(line, p.x, p.y, time, bearing);
    if (fix) vehicles.push(fix);
  }
  return vehicles;
}

// Use the same station interpolation, edge speeds and trip matching as the
// corridor. Encode the already projected BART tracks and stops in degrees so
// the estimator measures distances in metres. Don't apply the relief twice.
function bartDirection(path: number[][]) {
  return path[0]![0]! < path.at(-1)![0]! ? "inbound" : "outbound";
}

const bartData: StaticData = {
  bounds: { west, north, east: -122.34, south: 37.699 },
  generatedFrom: { bart: "sf/rail.json", muni: "" },
  lines: [],
  shapes: rail.routes.filter((r) => r.agency === "bart").flatMap(({ line, paths }) =>
    paths.map((path, seq) => ({
      id: `bart:${line}:${seq}`, agency: "bart", level: "bart", line, seq, direction: bartDirection(path),
      points: path.map(([x, y]) => [north - y! / sy, west + x! / sx]),
    }))),
  places: rail.stops.flatMap(({ bart, name, x, y, lines }) => {
    if (!bart) return [];
    const at = { lat: north - y / sy, lon: west + x / sx };
    return [{
      id: bart, name, station: true, ...at,
      stops: [{ id: "bart:" + bart, name, lines, agency: "bart", level: "bart", ...at }],
    }];
  }),
};

export function cityBart(bytes: Uint8Array, index: TripIndex, now: number, time: number) {
  const out: CityVehicle[] = [];
  for (const v of normaliseBart(bytes, bartData, now, index).vehicles) {
    const fix = snap(v.line, (v.lon - west) * sx, (north - v.lat) * sy, time, null, v.direction ?? undefined);
    if (fix) out.push(fix);
  }
  return out;
}
