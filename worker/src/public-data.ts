// The free map's data: where vehicles are and what the agencies say about service, with no arrival or
// departure times. Every field is named here, so one added to the full data stays out until someone adds it.
import type { Snapshot, Vehicle } from "../../shared/src/contract";
import type { CancelledTrains, Elevators } from "./bart-details";
import type { CityFeed } from "./poller";
import type { CancelledRun, SkippingRun } from "./muni-cancelled";
import type { Notice } from "./service-facts";
import type { CityVehicle } from "./sf-vehicles";

export type PublicView = "snapshot" | "rail" | "buses" | "regional" | "service";

/** `estimated`: BART reports no positions, so its trains are placed from its predictions. */
export type PublicCityVehicle = Pick<CityVehicle, "id" | "destination" | "direction" | "service" | "mode" | "lat" | "lon" | "bearing" | "previous" | "line" | "x" | "y" | "angle" | "time" | "idle"> & { estimated?: true };

export interface PublicCity {
  generatedAt: number;
  vehicles: PublicCityVehicle[];
  stale?: Snapshot["stale"];
}

export type PublicSnapshot = Pick<Snapshot, "generatedAt" | "vehicles" | "stale" | "fetchedAt">;

export interface PublicService {
  generatedAt: number;
  /** By agency. `time` is when the agency made its list. With `known` false, no notices doesn't mean that all is well. */
  notices: Record<"muni" | "bart", { time: number | null; known: boolean; items: Notice[] }>;
  /** BART's elevators that are out, in its words. Its notices leave them out. */
  elevators: Elevators;
  /** Muni trips. With `known` false others may be cancelled too. Both lists are empty when nothing recent says. */
  trips: { time: number | null; known: boolean; cancelled: CancelledRun[]; skipping: SkippingRun[] };
  /** BART departures that won't run. */
  trains: CancelledTrains;
}

/** Left out by JSON.stringify where undefined. */
export const publicVehicle = (v: CityVehicle): PublicCityVehicle => ({
  id: v.id, line: v.line, x: v.x, y: v.y, angle: v.angle, time: v.time,
  destination: v.destination, direction: v.direction, service: v.service, mode: v.mode, idle: v.idle,
  lat: v.lat, lon: v.lon, bearing: v.bearing,
  previous: v.previous && { x: v.previous.x, y: v.previous.y, angle: v.previous.angle, time: v.previous.time },
  estimated: v.id.startsWith("bart:") || undefined,
});

export const publicCity = ({ vehicles, stale }: CityFeed, now: number): PublicCity => ({ generatedAt: now, vehicles: vehicles.map(publicVehicle), stale });

const marketVehicle = (v: Vehicle): Vehicle => ({
  id: v.id, agency: v.agency, line: v.line, headsign: v.headsign, label: v.label, direction: v.direction,
  bearing: v.bearing, cars: v.cars, source: v.source, fixTime: v.fixTime, tripId: v.tripId, lat: v.lat, lon: v.lon,
});

export const publicSnapshot = ({ generatedAt, vehicles, stale, fetchedAt }: Snapshot): PublicSnapshot => ({ generatedAt, vehicles: vehicles.map(marketVehicle), stale, fetchedAt });
