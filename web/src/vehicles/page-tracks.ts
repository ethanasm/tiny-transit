// The tracks as the page builds them. The page does not build its tracks from the static data as
// served: it first moves the underground shapes sideways so the tunnel band sits under the street
// (layoutTunnels in band.ts). main.ts and every test that runs vehicles build their tracks here,
// so a test sees the tracks the page sees. Building them from the raw data in tests is how the
// page once drew no BART while every test passed (page-tracks.test.ts keeps it from coming back).
import type { MapManifest, StaticData } from "@tms/shared";
import { layoutTunnels } from "./band";
import { Tracks } from "./place";

export interface PageTracks {
  /** The static data with the underground shapes laid out: what the tunnel band and the place labels are drawn from. */
  data: StaticData;
  /** The tracks every vehicle runs on, built from `data`. */
  tracks: Tracks;
}

export function pageTracks(staticData: StaticData, m: MapManifest): PageTracks {
  const data = layoutTunnels(staticData, m);
  return { data, tracks: new Tracks(data, m) };
}
