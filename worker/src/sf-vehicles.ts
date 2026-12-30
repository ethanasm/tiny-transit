// The city map is north-up and relief-displaced. It has its own paths
// and includes stops outside the illustrated corridor.
import { normaliseBart } from "../../shared/src/bart";
import type { StaticData } from "../../shared/src/contract";
import type { RtFeed, RtTrip } from "../../shared/src/gtfsrt";
import type { BusTimes } from "../../shared/src/city-bus-times";
import type { TripIndex } from "../../shared/src/lines";
import bus from "../../web/public/sf/bus.json";
import rail from "../../web/public/sf/rail.json";
import { caltrainStops } from "./caltrain-times";
import grid from "./sf-elevation.json";
import destinations from "./sf-headsigns.json";

export interface CityVehicle {
  id: string;
  destination?: string;
  // Agency GTFS direction, local to a route. Omit when the feed lacks it.
  direction?: 0 | 1;
  service?: "Local" | "Limited" | "Express";
  mode?: "bus";
  // Original GPS fix for placing regional buses on the oblique Market
  // map. The relief-displaced city artwork cannot be inverted exactly.
  lat?: number;
  lon?: number;
  bearing?: number;
  previous?: { x: number; y: number; angle: number; time: number };
  line: string;
  x: number;
  y: number;
  angle: number; // degrees clockwise from up
  time: number;
  /** A train that reported no heading, so `angle` is only the way its trip goes. */
  idle?: true;
  /** Predicted arrival in Unix seconds at each stop ahead on this trip, by the stop's name. Trains only. */
  stops?: Record<string, number>;
  /** The same for a Muni bus, packed as `packTimes` does (shared/src/city-bus.ts), and for the trip it makes next. */
  due?: BusTimes;
  later?: { direction: 0 | 1; destination?: string; due: BusTimes };
  /** When a Caltrain waiting at 4th & King is due there and at 22nd Street. Not a prediction. */
  timetable?: Record<string, number>;
  /** The trip this vehicle makes after the current one. */
  next?: { line: string; direction: 0 | 1; destination?: string; stops: Record<string, number> };
}

/**
 * A BART train on its way that can't be drawn yet, as it is still outside the city or due later. Its
 * times are for the boards. Kept apart from `vehicles`, which the maps draw.
 */
export interface UpcomingTrain {
  /** The id it will have among the vehicles. */
  id: string;
  line: string;
  /** 0 to the East Bay, 1 from it, as in rail.json. */
  direction: 0 | 1;
  destination?: string;
  time: number;
  /** Predicted arrival in Unix seconds at each stop in the city, by the stop's name. */
  stops: Record<string, number>;
}

/** Seconds ahead that the boards look. */
const BOARD_HORIZON = 3600;

const routes = new Map<string, { agency: string; bus: boolean; directions: number[]; paths: number[][][] }>();
for (const r of rail.routes) routes.set(r.line, { ...r, bus: false });
for (const r of bus.routes) {
  const agency = r.line.startsWith("GG:") ? "ggt" : r.line.startsWith("SM:") ? "samtrans" : "muni";
  routes.set(r.line, { ...r, agency, bus: true });
}
const west = -122.526, north = 37.84;
const sx = 1500 / 0.186, sy = 1080 / 0.141;

/** Map units, about 300 m: the length of the platforms at 4th & King. */
const PLATFORMS = 25;
const caltrainStart = rail.stops.find((s) => s.name === "4th & King" && s.lines.includes("Caltrain"))!;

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
function snap(line: string, x: number, y: number, time: number, bearing: number | null, direction?: string | number) {
  let best = 10 ** 2;
  let fix: Pick<CityVehicle, "line" | "x" | "y" | "angle" | "time"> | undefined;
  const route = routes.get(line);
  if (!route) return;
  for (const [index, path] of route.paths.entries()) {
    if (typeof direction === "string" && bartDirection(path) !== direction) continue;
    if (typeof direction === "number" && route.directions[index] !== direction) continue;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!, b = path[i]!;
      const dx = b[0]! - a[0]!, dy = b[1]! - a[1]!;
      const len2 = dx * dx + dy * dy;
      if (!len2) continue;
      const t = Math.max(0, Math.min(1, ((x - a[0]!) * dx + (y - a[1]!) * dy) / len2));
      const px = a[0]! + t * dx, py = a[1]! + t * dy;
      const d = (px - x) ** 2 + (py - y) ** 2;
      if (!(d < best)) continue;
      best = d;
      let angle = Math.atan2(dx, -dy) * 180 / Math.PI;
      if (bearing !== null && Math.cos((angle - bearing) * Math.PI / 180) < 0) angle += 180;
      fix = { line, x: px, y: py, angle: (angle + 360) % 360, time };
    }
  }
  return fix;
}

function lookup<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

// 511 uses the Caltrain route names in GTFS-RT. If a report omits
// the route, use Caltrain's published number ranges only for an exact
// trip in our 511 timetable. Vehicle IDs and special trains are ambiguous.
function caltrainService(trip: RtTrip | null): CityVehicle["service"] {
  if (!trip) return;
  const route = trip.routeId.trim();
  if (/^Local(?: Weekday| Weekend)?$/i.test(route)) return "Local";
  if (/^Limited$/i.test(route)) return "Limited";
  if (/^Express$/i.test(route)) return "Express";
  if (route && route !== "Caltrain" && route !== "CT") return;
  if (!/^\d{3}$/.test(trip.tripId) || !lookup(destinations.caltrain, trip.tripId)) return;
  switch (trip.tripId[0]) {
    case "1": case "6": return "Local";
    case "4": return "Limited";
    case "5": return "Express";
  }
}

/** Where a Muni trip is signed for. */
export function muniSign(line: string, direction: number | null, tripId: string): string | undefined {
  // Some SF trip ids carry a service calendar suffix, others are bare.
  const base = tripId.split("_", 1)[0]!;
  return lookup(destinations.exceptions, base) || (direction === null ? undefined : lookup(destinations.routes, line)?.[direction]) || undefined;
}

function destination(line: string, trip: RtTrip | null, angle: number): string | undefined {
  const key = trip?.tripId ?? "";
  if (line === "Caltrain") {
    const headsign = lookup(destinations.caltrain, key);
    if (headsign) return headsign;
    const northbound = trip?.directionId == null ? angle < 90 || angle >= 270 : trip.directionId === 0;
    return northbound ? "Northbound" : "Southbound";
  }
  if (line.startsWith("GG:") || line.startsWith("SM:")) {
    // The direction of a regional trip is more useful than the local
    // heading of a winding street. Never reuse a Muni headsign by ID.
    if (["GG:704", "SM:24", "SM:29", "SM:30"].includes(line)) return undefined;
    if (trip?.directionId === 0) return "Northbound";
    if (trip?.directionId === 1) return "Southbound";
    return ["Northbound", "Eastbound", "Southbound", "Westbound"][Math.round(angle / 90) % 4]!;
  }
  return muniSign(line, trip?.directionId ?? null, key) || ["Northbound", "Eastbound", "Southbound", "Westbound"][Math.round(angle / 90) % 4]!;
}

// 511's regional feed namespaces identifiers with the operator code. Keep
// that namespace on bus lines (both agencies run a 120), but remove it
// from individual trip and vehicle IDs to match the single-operator feeds.
export function regionalPositions(feed: RtFeed, now: number, trains: CityVehicle[], buses: CityVehicle[]) {
  const groups: Record<"CT" | "GG" | "SM", RtFeed> = {
    CT: { timestamp: feed.timestamp, entities: [] },
    GG: { timestamp: feed.timestamp, entities: [] },
    SM: { timestamp: feed.timestamp, entities: [] },
  };
  for (const { id, vehicle } of feed.entities) {
    if (!vehicle?.position) continue;
    const trip = vehicle.trip;
    const codes = [trip?.routeId, trip?.tripId, vehicle.vehicleId, id]
      .map(key => key?.match(/^([A-Z0-9]{2}):/)?.[1]).filter(Boolean);
    const code = codes[0];
    if ((code !== "CT" && code !== "GG" && code !== "SM") || codes.some(c => c !== code)) continue;
    const local = (key: string) => key.startsWith(code + ":") ? key.slice(3) : key;
    const route = local(trip?.routeId ?? "");
    if (code !== "CT" && (!route || vehicle.position.lat < 37.7078)) continue;
    const line = code === "CT" ? route : code + ":" + route.replace(/-\d+$/, "");
    groups[code].entities.push({
      id: local(id), tripUpdate: null,
      vehicle: {
        ...vehicle, vehicleId: local(vehicle.vehicleId),
        trip: trip && { ...trip, routeId: line, tripId: local(trip.tripId) },
      },
    });
  }
  return {
    // Check the operator before clipping to SF. Fresh trains elsewhere on
    // the Peninsula are a valid empty SF map. Stale, canceled or future
    // reports must not suppress the next reserved direct Caltrain poll.
    hasCaltrain: groups.CT.entities.some(({ vehicle }) => {
      if (!vehicle || vehicle.trip?.scheduleRelationship === 3) return false;
      const age = now - (vehicle.timestamp ?? feed.timestamp);
      return age >= -60 && age < 180;
    }),
    trains: cityPositions(groups.CT, "caltrain", now, trains),
    buses: [...cityPositions(groups.GG, "ggt", now, buses), ...cityPositions(groups.SM, "samtrans", now, buses)],
  };
}

export function cityPositions(feed: RtFeed, agency: "muni" | "caltrain" | "ggt" | "samtrans", now: number, prior: CityVehicle[] = []) {
  const byId = new Map(prior.map((v) => [v.id, v]));
  const vehicles = new Map<string, CityVehicle>();
  for (const { vehicle, id: entityId } of feed.entities) {
    if (!vehicle?.position || vehicle.trip?.scheduleRelationship === 3) continue;
    const line = agency === "caltrain" ? "Caltrain" : vehicle.trip?.routeId;
    if (!line) continue;
    const route = routes.get(line);
    if (route?.agency !== agency) continue;
    const key = vehicle.vehicleId || vehicle.trip?.tripId || entityId;
    if (!key) continue;
    const id = agency + ":" + key;
    const time = Math.min(vehicle.timestamp ?? feed.timestamp, now);
    const previous = vehicles.get(id);
    if (previous && previous.time >= time) continue;
    const { lat, lon, bearing } = vehicle.position;
    const p = projectCity(lat, lon);
    if (!p) continue;
    // A stopped Muni vehicle often reports bearing 0 regardless of its
    // destination. Use the scheduled direction of its path in that case.
    const direction = vehicle.trip?.directionId;
    const idle = bearing === null || (bearing === 0 && !vehicle.position.speed);
    const directed = idle && direction != null ? snap(line, p.x, p.y, time, null, direction) : undefined;
    const fix = directed ?? snap(line, p.x, p.y, time, bearing);
    if (!fix) continue;
    const v: CityVehicle = { ...fix, id, destination: destination(line, vehicle.trip, fix.angle) };
    if (direction === 0 || direction === 1) v.direction = direction;
    if (route.bus) v.mode = "bus";
    else if (directed) v.idle = true;
    if (agency === "ggt" || agency === "samtrans") {
      v.lat = lat;
      v.lon = lon;
      // When idle, convert the matched route's heading from city pixels
      // to a true compass bearing using the local metres per pixel.
      const radians = fix.angle * Math.PI / 180;
      const east = Math.sin(radians) * Math.cos(lat * Math.PI / 180) / sx;
      const north = Math.cos(radians) / sy;
      v.bearing = idle ? (Math.atan2(east, north) * 180 / Math.PI + 360) % 360 : bearing;
    }
    if (agency === "caltrain") {
      const service = caltrainService(vehicle.trip);
      if (service) v.service = service;
      if (Math.hypot(v.x - caltrainStart.x, v.y - caltrainStart.y) < PLATFORMS) {
        const timetable = caltrainStops(vehicle.trip?.tripId ?? "", time);
        if (timetable) v.timetable = timetable;
      }
    }
    // Share one previous point so a newly opened map needn't wait for
    // another 511 poll. Never chain the history or cross a turnback.
    const old = byId.get(id);
    if (old && old.line === line && old.destination === v.destination && old.direction === v.direction) {
      if (time > old.time && time - old.time <= 240) {
        v.previous = { x: old.x, y: old.y, angle: old.angle, time: old.time };
      } else if (time === old.time && old.previous) {
        v.previous = old.previous;
      }
    }
    vehicles.set(id, v);
  }
  return [...vehicles.values()];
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

/** Every BART train with a stop to come in the city: those that can be placed on the map, and the rest. */
export function cityBart(bytes: Uint8Array, index: TripIndex, now: number, time: number) {
  const out: CityVehicle[] = [];
  const { vehicles, trips } = normaliseBart(bytes, bartData, now, index);
  const names = new Map(bartData.places.map((p) => [p.id, p.name]));
  const calls = new Map(trips.map((t) => [`bart:${t.tripId}`, Object.fromEntries(t.stops.map((s) => [names.get(s.placeId)!, s.arrive]))]));
  for (const v of vehicles) {
    const fix = snap(v.line, (v.lon - west) * sx, (north - v.lat) * sy, time, null, v.direction ?? undefined);
    const stops = calls.get(v.id);
    if (fix) out.push({ ...fix, id: v.id, destination: v.headsign || v.direction || undefined, ...(stops && { stops }) });
  }
  const placed = new Set(out.map((v) => v.id));
  const upcoming: UpcomingTrain[] = [];
  for (const { tripId, line, headsign, direction, stops } of trips) {
    const id = `bart:${tripId}`;
    if (placed.has(id) || !direction || !stops.some((s) => s.arrive - now <= BOARD_HORIZON)) continue;
    upcoming.push({ id, line, direction: direction === "inbound" ? 0 : 1, destination: headsign || undefined, time, stops: calls.get(id)! });
  }
  return { vehicles: out, upcoming };
}
