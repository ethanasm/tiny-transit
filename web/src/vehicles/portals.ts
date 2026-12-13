// Where vehicles come into sight other than at the edge of the map art.
import type { Agency, LatLon } from "@tms/shared";

export interface TubeMouth {
  name: string;
  agency: Agency;
  /** Where the tube reaches the shore. Trains are fully shown from here inland. */
  mouth: LatLon;
  /**
   * Seaward of the mouth, trains fade in (or out) over this many metres of track, as if seen
   * through the water; beyond that they are hidden. The far end is where they come into sight.
   */
  fadeMetres: number;
}

/**
 * The Transbay Tube. The mouth is where BART's track crosses the pierhead line east of the Ferry
 * Building, the same point where the corridor data's tube stretch begins (tools/gtfs/corridor.ts;
 * fleet-presence.test.ts holds the two within TUBE_JOIN_METRES). Trains come up out of the bay over
 * the 350 m before it. The waterfront art draws its shoreline about 65 m further out along the
 * track (the illustration drifts from the pierhead line), so the last 65 m of a train's fade-in is
 * over the drawn waterfront block rather than open water; most of the fade is past the map's
 * bottom edge, under the edge fog, anyway. To follow a redrawn shoreline, move this point and the
 * data's tube cut together.
 */
export const TUBE_MOUTHS: TubeMouth[] = [{ name: "Transbay Tube", agency: "bart", mouth: { lat: 37.7957, lon: -122.3921 }, fadeMetres: 350 }];
