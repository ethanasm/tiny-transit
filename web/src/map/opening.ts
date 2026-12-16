// Without an explicit starting place, frame Market from Embarcadero to the Ferry Building.
// On wider multi-band maps, start over the waterfront. If the art ends before the bay,
// use the station or the nearest drawn point to the building.
// The sheet stays on that station, which has BART, the Metro and the buses, until the map has been
// moved out of the opening frame, or up Market past the station (inOpeningHold): a small drag to
// look around does not swap the board for the Ferry Building stop's, which is the F line only.
import type { LatLon, MapManifest, Place } from "@tms/shared";
import { metresBetween, project } from "@tms/shared";
import type { Band, Rect } from "./extent";

export const FERRY_BUILDING: LatLon = { lat: 37.7955, lon: -122.3937 };
/** Market St at Steuart St, where the street meets the plaza in front of the building. */
const FOOT_OF_MARKET: LatLon = { lat: 37.79443, lon: -122.39493 };
/** About 120 m out over the bay behind the building, on Market's line. */
const ON_THE_BAY: LatLon = { lat: 37.79626, lon: -122.39273 };
/** The departures shown for the opening view come from the station nearest the building, if one is this near. */
const STATION_WITHIN_METRES = 800;

export interface Opening {
  /** Map px to put in the middle of the open screen. */
  centre: { x: number; y: number };
  /** Map px, top to bottom, that the screen should take in; null to keep the page's usual zoom. */
  span: number | null;
  /** The station whose departures go with this view: Embarcadero, with today's data. */
  station: Place | null;
  /**
   * Where the middle of the open map can be with the sheet still on the station.
   * Use the frame but stop at the station itself going up Market, so scrolling
   * beyond Embarcadero can reveal the next departures. Null without a frame.
   */
  hold: Rect | null;
}

/**
 * Whether the middle of the open map is still where the opening's station holds the sheet. An
 * opening with no frame of its own (a map that stops short of the building) is left by any move.
 */
export function inOpeningHold(o: Opening, middle: { x: number; y: number }): boolean {
  const h = o.hold;
  return h !== null && middle.x >= h.x0 && middle.x <= h.x1 && middle.y >= h.y0 && middle.y <= h.y1;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function openingView(m: MapManifest, bands: Band[], places: Place[]): Opening {
  const fb = project(m, FERRY_BUILDING);
  const top = bands[0]!.y0;
  const end = bands[bands.length - 1]!.y1;
  const at = (y: number) => bands.find((b) => y >= b.y0 && y <= b.y1) ?? (y < top ? bands[0]! : bands[bands.length - 1]!);

  let station: Place | null = null;
  let best = STATION_WITHIN_METRES;
  for (const p of places) {
    if (!p.station) continue;
    const d = metresBetween(FERRY_BUILDING, p);
    if (d < best) {
      station = p;
      best = d;
    }
  }

  const isDrawn = (p: { x: number; y: number }) => {
    const b = at(p.y);
    return p.y >= top && p.y <= end && p.x >= b.x0 && p.x <= b.x1;
  };
  const drawn = isDrawn(fb);
  if (!drawn) {
    // The sheet lists the station's departures, so show the station: the end of the map is just
    // beyond it. With no station on the map, the nearest drawn point to the building.
    const st = station ? project(m, station) : null;
    if (st && isDrawn(st)) return { centre: st, span: null, station, hold: null };
    const y = clamp(fb.y, top, end);
    const b = at(y);
    return { centre: { x: clamp(fb.x, b.x0, b.x1), y }, span: null, station, hold: null };
  }
  const st = station ? project(m, station) : fb;
  // In the straight Market corridor, leave room above Embarcadero for the
  // station and its approaches, and below the Ferry Building for the pier.
  // The existing waterfront frame still suits maps with lateral branches.
  const gap = fb.y - st.y;
  const corridor = bands.length === 1 && gap > 0 && isDrawn(st);
  const ys = (corridor ? [st.y - .76 * gap, fb.y + .24 * gap] :
    [project(m, FOOT_OF_MARKET).y, fb.y, project(m, ON_THE_BAY).y]).map((y) => clamp(y, top, end));
  const y0 = Math.min(...ys);
  const y1 = Math.max(...ys);
  const centre = { x: corridor ? st.x : fb.x, y: (y0 + y1) / 2 };
  const half = (y1 - y0) / 2;
  const hold = {
    x0: Math.min(centre.x - half, st.x),
    y0: corridor ? st.y : Math.min(centre.y - half, st.y),
    x1: Math.max(centre.x + half, st.x),
    y1: Math.max(centre.y + half, st.y),
  };
  return { centre, span: y1 - y0, station, hold };
}
