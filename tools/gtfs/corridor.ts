// The corridor: its box, the station places and the F's waterfront stops, where Metro lines run
// underground and where BART goes under the bay.
// Coordinates are from GTFS stops where a stop exists; tunnel portals are approximate
// (within about 50 m), read off the map, because GTFS does not mark them.
import type { LatLon } from "../../shared/src/contract";
import type { Bounds } from "../../shared/src/geo";

/**
 * The ground the illustrated map covers (art v3), as lat/lon corners good to about 20 m. On a screen
 * whose up is south-west: a body along Market, a wider bay end, a strip down the Embarcadero, and the
 * waterfront ends past them (Embarcadero & Brannan, on toward 2nd & King, and Embarcadero & Broadway), and
 * SoMa between Market and King St.
 * The art session owns these numbers; when the art's extent moves, move them. The extension quads are
 * the art's own rectangles (extent.json) unprojected through the map's georef.
 */
export const MAP_EXTENT: Record<"body" | "bayEnd" | "embarcadero" | "brannan" | "kingSt" | "broadway" | "soma", LatLon[]> = {
  // Market +-420 m, from Castro to the waterfront.
  body: [
    { lat: 37.79173, lon: -122.39124 },
    { lat: 37.79721, lon: -122.39807 },
    { lat: 37.76295, lon: -122.44189 },
    { lat: 37.75746, lon: -122.43506 },
  ],
  // The Ferry Building, the piers and about 280 m of bay beyond them: BART's Transbay Tube runs under it.
  bayEnd: [
    { lat: 37.79439, lon: -122.38783 },
    { lat: 37.79987, lon: -122.39467 },
    { lat: 37.79721, lon: -122.39807 },
    { lat: 37.79173, lon: -122.39124 },
  ],
  // The Embarcadero south-east of Market to just past the Bay Bridge, where the N runs on the surface.
  embarcadero: [
    { lat: 37.78786, lon: -122.38305 },
    { lat: 37.79334, lon: -122.38989 },
    { lat: 37.79068, lon: -122.39329 },
    { lat: 37.7852, lon: -122.38645 },
  ],
  // The Embarcadero on past the strip to Brannan St (art frame X0).
  brannan: [
    { lat: 37.78297, lon: -122.38967 },
    { lat: 37.78484, lon: -122.39201 },
    { lat: 37.78721, lon: -122.38898 },
    { lat: 37.78534, lon: -122.38664 },
  ],
  // South Beach, on from Brannan toward 2nd & King (X1).
  kingSt: [
    { lat: 37.77964, lon: -122.39051 },
    { lat: 37.78146, lon: -122.39279 },
    { lat: 37.78395, lon: -122.38961 },
    { lat: 37.78213, lon: -122.38733 },
  ],
  // The Embarcadero north-west of the Ferry Building, to Broadway (X2). Its northern corner is set 15 m
  // out from the art's (37.80102): that corner sets the box's north edge, and from the art's own corner the
  // edge fell 11 m from the 39's Coit Tower terminal and 21 m from the 22's Marina one, close enough to
  // read as cut ends (EDGE_METRES 12) or to be moved there by the tunnel layout.
  broadway: [
    { lat: 37.7969, lon: -122.39803 },
    { lat: 37.79851, lon: -122.40004 },
    { lat: 37.80116, lon: -122.39684 },
    { lat: 37.79941, lon: -122.39483 },
  ],
  // SoMa from King St up to Market, the Embarcadero to just west of 4th & King: the N to its 4th &
  // King terminus and the T up 4th St to Union Square. The box around the art's SoMa rectangles
  // (map px x 164 to 7872, y 16700 to 25212; a 16 px strip along its top edge reaches x 96), unprojected.
  // It takes in Brannan's and King St's quads and most of the Embarcadero strip, which runs on 23 m
  // past it. No one extent.json rectangle spans it: tools/gtfs/extent.test.ts matches it to the box
  // around the rectangles inside it.
  soma: [
    { lat: 37.77378, lon: -122.39408 },
    { lat: 37.78187, lon: -122.40419 },
    { lat: 37.79435, lon: -122.38822 },
    { lat: 37.78627, lon: -122.37811 },
  ],
};
/**
 * The data reaches this far past the map on every side, so a vehicle is already known, with a fix
 * or two behind it, when it comes into view at the map's edge.
 */
export const MARGIN_METRES = 200;

/**
 * The corridor box: the lat/lon box around the map's extent, grown by the margin. The map is turned
 * 45 degrees from north, so the box also takes in ground the map never shows (its north and south
 * corners); lines there keep their shapes and vehicles, as they did in the first, narrower box.
 */
export function corridorBounds(): Bounds {
  const corners = Object.values(MAP_EXTENT).flat();
  const lats = corners.map((p) => p.lat);
  const lons = corners.map((p) => p.lon);
  const midLat = (Math.min(...lats) + Math.max(...lats)) / 2;
  const dLat = MARGIN_METRES / 110_540;
  const dLon = MARGIN_METRES / (111_320 * Math.cos((midLat * Math.PI) / 180));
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
  /** More surface stops, on top of the ones the station picks up around itself: these lines within `radius` of `near`. */
  also?: { lines: string[]; near: LatLon; radius: number };
  /** A station off Market St: it takes its platforms only, not the stops of Market's surface lines nearby. */
  offMarket?: true;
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
  // Some F runs (14 a day) end at 17th St & Noe St, 199 m from the station and outside its pickup;
  // the rest go on to 17th St & Castro St, where the F loads. All are signed "Castro + Market":
  // without the Noe St stop here the departures board would read those runs as never reaching the
  // place on their sign.
  { id: "castro", name: "Castro", metro: /^Metro Castro Station/, also: { lines: ["F"], near: { lat: 37.762645, lon: -122.432991 }, radius: 30 } },
  { id: "church-16th", name: "Church & 16th", surface: { lines: ["J"], near: { lat: 37.7645, lon: -122.4287 }, radius: 80 } },
  {
    id: "duboce-church",
    name: "Duboce & Church",
    surface: { lines: ["J", "N"], near: { lat: 37.7694, lon: -122.4292 }, radius: 80 },
  },
  { id: "duboce-park", name: "Duboce Park", surface: { lines: ["N"], near: { lat: 37.7692, lon: -122.4336 }, radius: 80 } },
  { id: "16th-st-mission", name: "16th St Mission", bart: "16TH" },
  // The wider map. The T's Central Subway: Union Square is on the map, under Stockton St a block
  // off Market; Yerba Buena/Moscone is on the SoMa part of the map, by Moscone Center. Union
  // Square's platforms are 148 m from the Market St subway: the page and the iPhone app hang a
  // station's platform strip and label on the nearest outbound shape of its level, which is the
  // T's own tunnel (tools/gtfs/extent.test.ts checks that for every station).
  { id: "union-square", name: "Union Square", metro: /^Union Square\/Market St Station/, offMarket: true },
  { id: "yerba-buena", name: "Yerba Buena/Moscone", metro: /^Yerba Buena\/Moscone Station/, offMarket: true },
  // The N's platforms on The Embarcadero past the portal, both on the map. The T no longer runs here.
  { id: "embarcadero-folsom", name: "Embarcadero & Folsom", surface: { lines: ["N"], near: { lat: 37.7906, lon: -122.3898 }, radius: 60 } },
  { id: "embarcadero-brannan", name: "Embarcadero & Brannan", surface: { lines: ["N"], near: { lat: 37.7845, lon: -122.3881 }, radius: 60 } },
  // SoMa, on the map from King St up to Market. The N runs on along King St past 2nd St to its
  // terminus at 4th St; the T comes up 3rd St to 4th & King, then up 4th St past Brannan into the
  // Central Subway portal between Bryant and Harrison. All three are surface platforms (GTFS names
  // them without "Station"); the owl and substitute buses at the same corners are left out.
  { id: "2nd-king", name: "2nd & King", surface: { lines: ["N"], near: { lat: 37.77967, lon: -122.38985 }, radius: 60 }, offMarket: true },
  { id: "4th-king", name: "4th & King", surface: { lines: ["N", "T"], near: { lat: 37.77622, lon: -122.39398 }, radius: 60 }, offMarket: true },
  { id: "4th-brannan", name: "4th & Brannan", surface: { lines: ["T"], near: { lat: 37.77837, lon: -122.3966 }, radius: 60 }, offMarket: true },
];

export interface StreetPlaceDef {
  id: string;
  name: string;
  /** Street stops of these lines within `radius` of `near`. */
  lines: string[];
  near: LatLon;
  radius: number;
}

/**
 * Street stops off Market that get a place of their own, like the F's stops on Market: the F on the
 * waterfront, in the order it passes them on its way to Market. The Ferry Building place takes the
 * stop at the building and the one on Don Chee Way beside it; Broadway is about 100 m off the map's
 * edge, inside the margin.
 */
export const STREET_PLACES: StreetPlaceDef[] = [
  { id: "embarcadero-broadway", name: "Embarcadero & Broadway", lines: ["F"], near: { lat: 37.79923, lon: -122.39765 }, radius: 60 },
  { id: "embarcadero-washington", name: "Embarcadero & Washington", lines: ["F"], near: { lat: 37.79672, lon: -122.39543 }, radius: 60 },
  // The F's stop on the Embarcadero, not the building: the page's opening shot aims at the building
  // itself (FERRY_BUILDING in web/src/map/opening.ts), about 120 m from here.
  { id: "ferry-building", name: "Ferry Building", lines: ["F"], near: { lat: 37.7944, lon: -122.3936 }, radius: 90 },
];

/** An unassigned F stop this close to a stop already in a place joins that place (the stop across the street). */
export const PAIR_METRES = 60;
/** A one-direction F stop pairs with the nearest stop of the other direction within this distance. */
export const OPPOSITE_PAIR_METRES = 160;

// The Market St subway runs on past Embarcadero station: the turnback under Steuart St and the
// tunnel to the portal in the middle of The Embarcadero between Howard and Folsom, where the N comes
// up to run on the surface past the Folsom and Brannan stops to King St. The point is where OSM's
// tunnel ends (ways 160333986 and 551273341, one per track, 9 m apart; this is the second's end,
// the portal in tools/osm/cache/tunnels.json); the ramp south of it is open to the sky.
const EMBARCADERO_PORTAL: LatLon = { lat: 37.79204, lon: -122.39082 };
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

/**
 * BART's Transbay Tube, from the San Francisco shore to its Oakland end. BART is underground the
 * whole way through the corridor, so this is not a change of level: the build cuts each BART line
 * here and gives the part under the bay its own stretch, which `isTransbayTube` in shared picks out.
 * The shore point is where the track crosses the pierhead line behind the Ferry Building, so the
 * whole stretch is under open water and the part under the building and its piers stays with the
 * subway. It is the same point as the page's tube mouth (web/src/vehicles/portals.ts): move the two
 * together. The far point is West Oakland station, outside the box.
 */
export const TRANSBAY_TUBE: [LatLon, LatLon] = [
  { lat: 37.7957, lon: -122.3921 },
  { lat: 37.804888, lon: -122.295151 },
];
/**
 * The tube's land end is the end of the smoothed Market St subway, which sits a few metres from the
 * pierhead above (4.6 m today). The build stops past this, and the page's test of its tube mouth
 * allows the same: its trains fade over 350 m there, so this much either way does not show.
 */
export const TUBE_JOIN_METRES = 25;
/**
 * Each tube stretch has a vertex this far from its land end. The page used to split a track's
 * stretches halfway along the segment where the next one starts; with the tube as one long (then 1.1 km)
 * segment that was halfway to the box's edge, and a train leaving for Oakland was drawn there the
 * moment it passed the pierhead. The page now splits two stretches where they meet (Tracks in
 * web/src/vehicles/place.ts), and its tunnel layout thins this vertex away, so the vertex only
 * serves readers that split by segment.
 */
export const TUBE_LEAD_METRES = 10;

/** Inbound means toward this point when a feed's direction names do not say. */
export const EMBARCADERO = { lat: 37.7929, lon: -122.3971 };
