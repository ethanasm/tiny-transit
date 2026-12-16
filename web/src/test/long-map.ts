// A stand-in for the corridor art: a manifest covering Market St from beyond Embarcadero to Van Ness.
// There are no tiles for it; the phone test serves the shipped map's first tiles in their place. Used
// where a test needs a long stretch of Market whose extent doesn't change with the art.
import type { MapManifest } from "@tms/shared";

export const longManifest: MapManifest = {
  width: 1536,
  height: 8448,
  tileSize: 512,
  levels: [
    { scale: 1, cols: 3, rows: 17, path: "lidar/z0/{col}_{row}.jpg" },
    { scale: 0.5, cols: 2, rows: 9, path: "lidar/z1/{col}_{row}.jpg" },
  ],
  origin: { lat: 37.7849, lon: -122.4075 },
  georef: [-2.581, 2.581, 768, 1.825, 1.825, 4354],
  pxPerMetre: 3.65,
  note: "Test only: a long map of Market St, Embarcadero to Van Ness, for the slider tests.",
};
