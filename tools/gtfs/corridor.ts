// The corridor: its box, the eleven station places and where Metro lines run underground.
// Coordinates are from GTFS stops where a stop exists; tunnel portals are approximate
// (within about 50 m), read off the map, because GTFS does not mark them.
import type { LatLon } from "../../shared/src/contract";
import type { Bounds } from "../../shared/src/geo";

/** Market centreline ends and the BART branch end, from the design. */
export const CORRIDOR_POINTS: LatLon[] = [
  { lat: 37.7945, lon: -122.3948 }, // Market at the Embarcadero
  { lat: 37.7627, lon: -122.4353 }, // Castro station
  { lat: 37.7652, lon: -122.4197 }, // 16th St Mission
  // The waterfront: the bay off the Ferry Building, where BART comes out of the Transbay Tube, and
  // the Embarcadero south to Brannan, where the N and T run on the surface from the Folsom portal.
  { lat: 37.7955, lon: -122.389 }, // 400 m into the bay off the Ferry Building
  { lat: 37.7843, lon: -122.3877 }, // the Embarcadero at Brannan
];
export const PAD_METRES = 300;

export function corridorBounds(): Bounds {
  const lats = CORRIDOR_POINTS.map((p) => p.lat);
  const lons = CORRIDOR_POINTS.map((p) => p.lon);
  const midLat = (Math.min(...lats) + Math.max(...lats)) / 2;
  const dLat = PAD_METRES / 110_540;
  const dLon = PAD_METRES / (111_320 * Math.cos((midLat * Math.PI) / 180));
  const r = (x: number) => Math.round(x * 1e6) / 1e6;
  return {
    south: r(Math.min(...lats) - dLat),
    north: r(Math.max(...lats) + dLat),
    west: r(Math.min(...lons) - dLon),
    east: r(Math.max(...lons) + dLon),
  };
}

/** Surface lines whose stops near a station join that station's place. */
export const SURFACE_LINES = ["F", "5", "5R", "7", "9", "9R"];
export const SURFACE_RADIUS_METRES = 150;
/** Metro lines (route_type 0 apart from the F). */
export const METRO_LINES = ["J", "K", "L", "M", "N", "T"];

export interface StationDef {
  id: string;
  name: string;
  /** BART parent station id. */
  bart?: string;
  /** Muni Metro platforms: stop name pattern, matched only on stops a Metro line serves. */
  metro?: RegExp;
  /** Surface stops of these lines within `radius` of `near` (for the J and N places past the portal). */
  surface?: { lines: string[]; near: LatLon; radius: number };
}

export const STATIONS: StationDef[] = [
  { id: "embarcadero", name: "Embarcadero", bart: "EMBR", metro: /^Metro Embarcadero Station/ },
  { id: "montgomery", name: "Montgomery", bart: "MONT", metro: /^Metro Montgomery Station/ },
  { id: "powell", name: "Powell", bart: "POWL", metro: /^Metro Powell Station/ },
  { id: "civic-center", name: "Civic Center", bart: "CIVC", metro: /^Metro Civic Center Station/ },
  { id: "van-ness", name: "Van Ness", metro: /Van Ness Station/ },
  {
    id: "church",
    name: "Church",
    metro: /^Metro Church Station/,
    // The J stops on Church St at Market, beside the station entrance.
    surface: { lines: ["J"], near: { lat: 37.7674, lon: -122.429 }, radius: 60 },
  },
  { id: "castro", name: "Castro", metro: /^Metro Castro Station/ },
  { id: "church-16th", name: "Church & 16th", surface: { lines: ["J"], near: { lat: 37.7645, lon: -122.4287 }, radius: 80 } },
  {
    id: "duboce-church",
    name: "Duboce & Church",
    surface: { lines: ["J", "N"], near: { lat: 37.7694, lon: -122.4292 }, radius: 80 },
  },
  { id: "duboce-park", name: "Duboce Park", surface: { lines: ["N"], near: { lat: 37.7692, lon: -122.4336 }, radius: 80 } },
  { id: "16th-st-mission", name: "16th St Mission", bart: "16TH" },
];

/** An unassigned F stop this close to a stop already in a place joins that place (the stop across the street). */
export const PAIR_METRES = 60;
/** A one-direction F stop pairs with the nearest stop of the other direction within this distance. */
export const OPPOSITE_PAIR_METRES = 160;

// The Market St subway runs on past Embarcadero station: the turnback under Steuart St and the
// tunnel to the portal on The Embarcadero between Howard and Folsom, where the N and T surface.
const EMBARCADERO_PORTAL: LatLon = { lat: 37.7915, lon: -122.3905 };
const DUBOCE_PORTAL: LatLon = { lat: 37.7694, lon: -122.428 }; // Duboce Ave east of Church
const WEST_PORTAL: LatLon = { lat: 37.7406, lon: -122.4658 }; // outside the corridor
const CHINATOWN: LatLon = { lat: 37.7975, lon: -122.4085 }; // just past the end of the line
// The N leaves Duboce Park through the Sunset Tunnel; its east portal (from OSM way 160297020) is
// inside the box, its west portal at Carl & Cole outside it.
const SUNSET_EAST_PORTAL: LatLon = { lat: 37.76924, lon: -122.43451 };
const SUNSET_WEST_PORTAL: LatLon = { lat: 37.76642, lon: -122.4487 };
const CENTRAL_SUBWAY_PORTAL: LatLon = { lat: 37.78031, lon: -122.39898 }; // 4th St between Harrison and Bryant (where OSM's tunnel ends)

/** Where each Metro line is underground, as pairs of points along its path. */
export const TUNNELS: Record<string, [LatLon, LatLon][]> = {
  J: [[EMBARCADERO_PORTAL, DUBOCE_PORTAL]],
  N: [
    [EMBARCADERO_PORTAL, DUBOCE_PORTAL],
    [SUNSET_EAST_PORTAL, SUNSET_WEST_PORTAL],
  ],
  K: [[EMBARCADERO_PORTAL, WEST_PORTAL]],
  L: [[EMBARCADERO_PORTAL, WEST_PORTAL]],
  M: [[EMBARCADERO_PORTAL, WEST_PORTAL]],
  T: [[CHINATOWN, CENTRAL_SUBWAY_PORTAL]],
};

/** Inbound means toward this point when a feed's direction names do not say. */
export const EMBARCADERO = { lat: 37.7929, lon: -122.3971 };
