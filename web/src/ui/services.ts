// The services that the map menus switch on and off, by the names and icons that both have.
import { type MapFilter, agencies, regional } from "../map/agencies";
import type { Mode } from "../map/sf";

/** `line` is how its tracks are drawn, which the menu shows beside it. */
export const services: { id: MapFilter; name: string; icon: string; line?: Mode }[] = [
  { id: "metro", name: "Muni Metro", icon: "muni", line: "metro" },
  { id: "bus", name: "Muni buses", icon: "muni_bus" },
  { id: "cablecar", name: "Cable cars", icon: "muni_cablecar", line: "cable" },
  { id: "streetcar", name: "Streetcars", icon: "muni_streetcar", line: "f" },
  { id: "bart", name: agencies.bart, icon: "bart", line: "bart" },
  { id: "caltrain", name: agencies.caltrain, icon: "caltrain", line: "train" },
  { id: "ggt", name: agencies.ggt, icon: regional.ggt.sprite },
  { id: "samtrans", name: agencies.samtrans, icon: regional.samtrans.sprite },
];
