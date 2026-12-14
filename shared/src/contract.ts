// The data contract between the transit side (worker, tools) and the web page.
// FROZEN while the workstreams run in parallel: if you need a change, stop and
// report it instead of editing this file.
//
// Times are unix seconds. Angles are degrees clockwise from north.

export type Agency = "muni" | "bart";

/** Where a stop, track or vehicle sits: on the street, in the Muni Metro tunnel, or in the BART tunnel. */
export type Level = "street" | "metro" | "bart";

export type Direction = "inbound" | "outbound"; // inbound = toward Embarcadero

export interface LatLon {
  lat: number;
  lon: number;
}

// ---------- static corridor data (built from GTFS, changes rarely) ----------

export interface Stop extends LatLon {
  id: string; // agency-prefixed GTFS stop id, e.g. "muni:16995", "bart:POWL"
  agency: Agency;
  name: string;
  level: Level;
  lines: string[]; // line ids served, see LineInfo.line
}

/** What the user picks as origin or destination. A station groups every platform and nearby surface stop. */
export interface Place extends LatLon {
  id: string; // slug, e.g. "powell", "church-16th", "market-7th"
  name: string; // shown to the user
  station: boolean; // true for the named stations: BART and Metro, and the J, N and T surface platforms past the portals
  stops: Stop[];
}

/** One stretch of one line in one direction at one level, in travel order. A line that surfaces has several. */
export interface Shape {
  id: string;
  agency: Agency;
  line: string;
  direction: Direction;
  level: Level;
  seq: number; // order of this stretch along the line's direction of travel, from 0
  points: [lat: number, lon: number][];
}

export type Mode = "metro" | "streetcar" | "bus" | "cablecar" | "bart";

export interface LineInfo {
  agency: Agency;
  line: string; // short id shown on badges: "N", "F", "5R", "Yellow"
  name: string; // "N Judah", "Yellow Line"
  mode: Mode;
  color: string; // badge background, #rrggbb
  textColor: string; // badge text, #rrggbb
  cars: number; // vehicles per train: J is 1, other Metro lines 2
}

export interface StaticData {
  generatedFrom: { muni: string; bart: string }; // GTFS feed versions or dates
  bounds: { south: number; west: number; north: number; east: number };
  places: Place[];
  shapes: Shape[];
  lines: LineInfo[];
}

// ---------- live data (one snapshot, refreshed by the worker) ----------

export interface Vehicle extends LatLon {
  id: string; // "muni:<vehicle id>" or "bart:<trip id>"
  agency: Agency;
  line: string;
  headsign: string; // "" when unknown
  label: string; // number painted on the vehicle, "" when unknown
  direction: Direction | null;
  bearing: number | null; // from the feed when present
  cars: number;
  /** "gps": a reported position. "estimated": computed from predictions, never shown as live. */
  source: "gps" | "estimated";
  fixTime: number; // when the position was true
  tripId: string | null;
}

export interface TripStop {
  stopId: string;
  placeId: string;
  arrive: number;
  depart: number;
}

/** One vehicle run through the corridor, with predicted times at corridor stops only. */
export interface TripPrediction {
  tripId: string;
  agency: Agency;
  line: string;
  headsign: string;
  direction: Direction | null;
  vehicleId: string | null; // Vehicle.id the feed assigns to this trip, if any
  vehicleOnTrip: boolean; // true only when that vehicle is reporting itself on this trip
  stops: TripStop[]; // in travel order, future stops only
}

export interface Snapshot {
  generatedAt: number; // server clock
  vehicles: Vehicle[];
  trips: TripPrediction[];
  stale: { muni: boolean; bart: boolean };
  fetchedAt: { muniPositions: number | null; muniTrips: number | null; bart: number | null };
}

// ---------- trip options (computed from a snapshot) ----------

export interface TripOption {
  tripId: string;
  agency: Agency;
  line: string;
  headsign: string;
  vehicleId: string | null;
  vehicleLabel: string;
  boardStopId: string;
  boardStopName: string;
  boardAt: number;
  alightStopId: string;
  arriveAt: number;
  /** live: GPS vehicle on this trip. estimated: BART. assigned: no vehicle reporting on this trip yet. */
  status: "live" | "estimated" | "assigned";
}

// ---------- map art ----------

export interface MapLevel {
  scale: number; // image px of this level per full-resolution px
  cols: number;
  rows: number;
  path: string; // URL template with {col} and {row}, relative to the site root
}

/**
 * The illustrated map. Full-resolution image px (x right, y down) from ground metres:
 *   x = g[0]*E + g[1]*N + g[2]
 *   y = g[3]*E + g[4]*N + g[5]
 * where E and N are metres east and north of `origin`. Use project() and unproject().
 */
export interface MapManifest {
  width: number;
  height: number;
  tileSize: number;
  levels: MapLevel[]; // largest scale first
  origin: LatLon;
  georef: [number, number, number, number, number, number];
  pxPerMetre: number; // full-resolution px per metre across the screen (the unforeshortened axis)
  note?: string;
}
