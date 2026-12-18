// The map key: a small "i" button over the map that opens a short card explaining how vehicles
// are drawn. It replaces a legend that sat on the map all the time: the key is needed once, and
// the trip rows and the selected vehicle's label already say live, estimated or how old.

import type { MapFilter } from "../map/agencies";
import type { SpriteName } from "../vehicles/sprites";

const examples: [MapFilter, SpriteName][] = [
  ["metro", "lrv"], ["bus", "bus"], ["streetcar", "pcc"], ["cablecar", "cable"], ["ggt", "gg"], ["samtrans", "sm"],
];

const ROWS: { icon: string; title: string; text: string }[] = [
  { icon: "live", title: "Live", text: "Position reported in the last 3 minutes." },
  { icon: "faded", title: "Faded", text: "No report for over 3 minutes, so it may have moved on." },
  { icon: "hidden", title: "See-through", text: "Underground in the dark band, or behind a building." },
  { icon: "estimated", title: "Dashed outline", text: "BART positions are estimated from arrival predictions." },
];

export function mapKey(app: HTMLElement, hidden: ReadonlySet<MapFilter>): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "key";

  const button = document.createElement("button");
  button.type = "button";
  button.className = "key-btn";
  button.setAttribute("aria-label", "How to read the map");
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-controls", "map-key");
  button.textContent = "i";

  const card = document.createElement("div");
  card.id = "map-key";
  card.className = "key-card";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "How to read the map");
  card.hidden = true;
  const h = document.createElement("h2");
  h.textContent = "Reading the map";
  function render() {
    card.replaceChildren(h);
    const gps = examples.find(([mode]) => !hidden.has(mode))?.[1];
    if (!gps && hidden.has("bart")) {
      const empty = document.createElement("p");
      empty.className = "key-row";
      empty.textContent = "Choose services in map settings to see vehicles here.";
      card.append(empty);
      return;
    }
    for (const r of ROWS) {
      const sprite = r.icon === "estimated" ? (hidden.has("bart") ? null : "bart_lead") : gps;
      if (!sprite) continue;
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
      card.append(row);
    }
  }

  const setOpen = (open: boolean) => {
    if (open) render();
    card.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
  };
  button.addEventListener("click", (e) => {
    e.stopPropagation();
    setOpen(card.hidden === true);
  });
  // Leave taps on the button to its click handler. Moving keyboard focus to
  // another control should reveal it as well, especially the zoom buttons.
  const closeOutside = (e: Event) => {
    if (!card.hidden && !wrap.contains(e.target as Node)) setOpen(false);
  };
  app.addEventListener("pointerdown", closeOutside);
  app.addEventListener("focusin", closeOutside);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !card.hidden) {
      setOpen(false);
      button.focus();
    }
  });

  wrap.append(button, card);
  return wrap;
}
