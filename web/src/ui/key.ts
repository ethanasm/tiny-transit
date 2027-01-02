// How to read the map, in the map menu: the key is needed once, and the trip rows and the selected
// vehicle's card already say live, estimated or how old.

import type { MapFilter } from "../map/agencies";
import type { SpriteName } from "../vehicles/sprites";
import "./key.css";

const examples: [MapFilter, SpriteName][] = [
  ["metro", "lrv"], ["bus", "bus"], ["streetcar", "pcc"], ["cablecar", "cable"], ["ggt", "gg"], ["samtrans", "sm"],
];

const ROWS: { icon: string; title: string; text: string }[] = [
  { icon: "live", title: "Live", text: "Position reported in the last 3 minutes." },
  { icon: "faded", title: "Faded", text: "No report for over 3 minutes, so it may have moved on." },
  { icon: "hidden", title: "See-through", text: "Underground in the dark band, or behind a building." },
  { icon: "estimated", title: "Dashed outline", text: "BART positions are estimated from arrival predictions." },
];

/** How vehicles are drawn, with one of a kind that is switched on. */
export function mapKey(hidden: ReadonlySet<MapFilter>): HTMLElement[] {
  const gps = examples.find(([mode]) => !hidden.has(mode))?.[1];
  if (!gps && hidden.has("bart")) {
    const empty = document.createElement("p");
    empty.className = "key-row";
    empty.textContent = "Switch on a service to see its vehicles here.";
    return [empty];
  }
  return ROWS.flatMap((r) => {
    const sprite = r.icon === "estimated" ? (hidden.has("bart") ? null : "bart_lead") : gps;
    if (!sprite) return [];
    const row = document.createElement("div");
    row.className = "key-row";
    const icon = document.createElement("span");
    icon.className = `key-icon ${r.icon}`;
    icon.setAttribute("aria-hidden", "true");
    const img = document.createElement("img");
    img.src = `${import.meta.env.BASE_URL}sprites/${sprite}.svg`;
    img.alt = "";
    icon.append(img);
    const words = document.createElement("span");
    const b = document.createElement("strong");
    b.textContent = r.title;
    words.append(b, document.createTextNode(` ${r.text}`));
    row.append(icon, words);
    return [row];
  });
}
