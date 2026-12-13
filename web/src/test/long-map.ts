// A stand-in for the full corridor art: a manifest covering Market St from beyond Embarcadero to
// Van Ness, at half the placeholder's detail. There are no tiles for it; the phone test serves the
// placeholder's tiles in their place. Used where a test needs more of Market than the one-block
// placeholder map shows.
import type { MapManifest } from "@tms/shared";

export const longManifest: MapManifest = {
  width: 1536,
  height: 8448,
  tileSize: 512,
  levels: [
    { scale: 1, cols: 3, rows: 17, path: "map/z0/{col}_{row}.jpg" },
    { scale: 0.5, cols: 2, rows: 9, path: "map/z1/{col}_{row}.jpg" },
  ],
  origin: { lat: 37.7849, lon: -122.4075 },
  georef: [-2.581, 2.581, 768, 1.825, 1.825, 4354],
  pxPerMetre: 3.65,
  note: "Test only: a long map of Market St, Embarcadero to Van Ness, for the slider tests.",
};
