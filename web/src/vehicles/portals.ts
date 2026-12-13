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
 * Building, and trains come up out of the bay over the 350 m before it. Both are off the art until
 * the waterfront block lands; move them to match its shoreline then.
 */
export const TUBE_MOUTHS: TubeMouth[] = [{ name: "Transbay Tube", agency: "bart", mouth: { lat: 37.7957, lon: -122.3921 }, fadeMetres: 350 }];
