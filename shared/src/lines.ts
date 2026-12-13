// Per-line rules the feeds do not carry, and the lookup the live normalisers use
// to name trips (built from GTFS by tools/gtfs/build-static.ts).
import type { Agency, Direction } from "./contract";

/** Vehicles per train. The feeds report one vehicle per train and no car count. */
export function carsFor(agency: Agency, line: string): number {
  // Real BART trains run up to 10 cars. Five is Ethan's compromise (2026-12-12): long
  // enough to read as BART, short enough not to cover the map. Not from a feed.
  if (agency === "bart") return 5;
  if (line === "J") return 1;
  if (["K", "L", "M", "N", "T"].includes(line)) return 2;
  return 1;
}

// Mirrors route_color in the GTFS feeds; used when a feed gives none.
const MUNI_COLORS: Record<string, string> = {
  J: "#a96614",
  K: "#437c93",
  L: "#942d83",
  M: "#008547",
  N: "#005b95",
  T: "#bf2b45",
  F: "#b49a36",
  CA: "#b49a36",
  PH: "#b49a36",
  PM: "#b49a36",
};
const BART_COLORS: Record<string, string> = {
  Yellow: "#ffff33",
  Orange: "#ff9933",
  Green: "#339933",
  Red: "#ff0000",
  Blue: "#0099cc",
  Grey: "#b0bec7",
};

export function colorFor(agency: Agency, line: string): string {
  if (agency === "bart") return BART_COLORS[line] ?? "#0099cc";
  if (MUNI_COLORS[line]) return MUNI_COLORS[line];
  if (/^\d+R$/.test(line)) return "#bf2b45"; // Rapid
  if (/OWL$/.test(line) || line === "90" || line === "91") return "#666666";
  return "#005b95";
}

/** Lookups for naming live trips. Worker-side only: the page never needs it. */
export interface TripIndex {
  generatedFrom: { muni: string; bart: string };
  headsigns: string[];
  muni: {
    /** trip_id to headsigns index, for trips that stop in a corridor place */
    trips: Record<string, number>;
    /** route_id to its inbound direction_id and the usual headsign per direction_id */
    routes: Record<string, { inboundDirectionId: 0 | 1 | null; headsigns: [number | null, number | null] }>;
  };
  bart: {
    /** One entry per GTFS route that serves the corridor. */
    routes: {
      line: string;
      direction: Direction;
      headsign: number;
      stations: string[];
      /** Scheduled seconds from leaving stations[i] to reaching stations[i + 1] (median over trips). */
      runTimes: number[];
      trips: number;
    }[];
    /** trip_id to [routes index, headsigns index] */
    trips: Record<string, [number, number]>;
    /** platform stop_id (as in the live feed) to station id, e.g. "M30-1" to "POWL" */
    platforms: Record<string, string>;
  };
}
