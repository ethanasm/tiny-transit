// The lane graph for ambient cars: shared/data/lanes.json, built by tools/osm/build-lanes.ts from
// OpenStreetMap (cached Overpass response in tools/osm/cache/).
//
// Cars are decoration: no live car data exists. The lanes are real (lane counts, one-way streets,
// transit-only lanes and car bans from OSM tags); the signal timing is invented.

/** [lat, lon], 6 decimals (about 0.1 m). */
export type LanePoint = [lat: number, lon: number];

export interface Lane {
  /** Short and opaque (base 36), unique within one build; not stable across rebuilds. */
  id: string;
  /** In driving order. Street lanes are offset from the OSM centreline at 3.3 m per lane. */
  points: LanePoint[];
  /** The street is one-way (always true for connectors). */
  oneWay: boolean;
  /** No private cars: a bus or transit lane, or a street where cars are banned (Market east of 10th St). */
  transitOnly: boolean;
  speedKmh: number;
  /**
   * Lanes to continue into at the end. Car lanes list only car lanes, through a connector at a
   * junction. Transit-only lanes list the next lanes directly, with no connector.
   * An empty list means the lane leaves the mapped area.
   */
  next: string[];
}

/**
 * A timed signal for one group of approaches at a junction. Phases are invented (there is no
 * public timing data): each junction gets a deterministic half-cycle `phaseSec` and offset from a
 * hash of its OSM node id, and its two crossing groups are offset by `phaseSec`, so they alternate.
 *
 * A listed lane may run into the junction while `((t - offsetSec) mod (2 * phaseSec)) < phaseSec`,
 * with `t` in seconds on any shared clock (for example `Date.now() / 1000`). Otherwise it stops at
 * the end of the lane. Amber is up to the renderer.
 */
export interface Signal {
  id: string;
  lat: number;
  lon: number;
  /** Car approach lanes that stop at this signal; they end at the stop line. */
  lanes: string[];
  phaseSec: number;
  offsetSec: number;
}

export interface LaneData {
  lanes: Lane[];
  signals: Signal[];
}

/** True when the signal shows green to its lanes at time `t` seconds. */
export function signalGreen(s: Signal, t: number): boolean {
  const cycle = 2 * s.phaseSec;
  return ((((t - s.offsetSec) % cycle) + cycle) % cycle) < s.phaseSec;
}
