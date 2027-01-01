// The map menu: which map, day or night, which services, zoom buttons, how to read the map and where
// its data comes from. The lines beside the services are drawn as on the map, so it is the legend too.
import { type MapFilter, agencies, muniModes, regional } from "../map/agencies";
import { type Lighting, isNight } from "../map/lighting";
import { strokeTrack, trackStrokes } from "../map/sf-tracks";
import type { Mode } from "../map/sf";
import { BottomSheet } from "./bottom-sheet";
import { creditList } from "./credits";
import { mapKey } from "./key";
import type { MapControls } from "./map-controls";
import { SHOW_CREDITS } from "./new-home";
import { button, el } from "./sf-elements";
import cityURL from "./maps/city.webp";
import marketURL from "./maps/market.webp";
import "./lighting.css";

const LIGHT_KEY = "mapLighting", ZOOM_KEY = "mapZoom";

const services: { id: MapFilter; name: string; icon: string; line?: Mode }[] = [
  { id: "metro", name: "Muni Metro", icon: "muni", line: "metro" },
  { id: "bus", name: "Muni buses", icon: "muni_bus" },
  { id: "cablecar", name: "Cable cars", icon: "muni_cablecar", line: "cable" },
  { id: "streetcar", name: "Streetcars", icon: "muni_streetcar", line: "f" },
  { id: "bart", name: agencies.bart, icon: "bart", line: "bart" },
  { id: "caltrain", name: agencies.caltrain, icon: "caltrain", line: "train" },
  { id: "ggt", name: agencies.ggt, icon: regional.ggt.sprite },
  { id: "samtrans", name: agencies.samtrans, icon: regional.samtrans.sprite },
];

function read(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function save(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* Storage may be blocked. Keep the choice for this session. */ }
}

/** Switch services back on from elsewhere on the page: an event on #app with a list of filters. */
export const SHOW_SERVICES = "showservices";

export interface MapMenuOptions {
  controls: MapControls;
  hidden: Set<MapFilter>;
  /** The services shown have changed. */
  onChange: () => void;
  setNight: (night: boolean) => void;
  /** Go to All SF, or to Market Street. */
  show: (city: boolean) => void;
}

export function mapSettings(app: HTMLElement, { controls, hidden, onChange, setNight, show }: MapMenuOptions): void {
  const saved = read(LIGHT_KEY);
  let mode: Lighting = saved === "day" || saved === "night" ? saved : "auto";
  const opener = controls.menu;
  opener.setAttribute("aria-controls", "map-menu");
  opener.setAttribute("aria-expanded", "false");

  const panel = el("section", "map-menu");
  panel.id = "map-menu";
  panel.hidden = true;
  panel.setAttribute("aria-label", "Map settings");
  const title = el("h2", "d-title", "Map");
  title.tabIndex = -1;
  const close = button("", () => open(false), "d-icon", "Close map settings");
  close.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  const words = el("div");
  words.append(title);
  const head = el("div", "panel-head");
  head.append(words, close);
  const body = el("div", "panel-scroll");
  panel.append(head, body);

  // ---------- which map ----------
  const maps = el("div", "menu-maps");
  maps.setAttribute("role", "group");
  maps.setAttribute("aria-label", "Map");
  const choices = [["All of San Francisco", cityURL, true], ["Market Street", marketURL, false]] as const;
  const tiles = choices.map(([name, url, city]) => {
    const b = button("", () => {
      show(city);
      open(false);
    }, "menu-map");
    const img = new Image();
    img.alt = "";
    img.src = url;
    b.append(img, name);
    maps.append(b);
    return { b, city };
  });

  // ---------- day or night ----------
  const lights = el("div", "d-segment");
  lights.setAttribute("role", "group");
  lights.setAttribute("aria-label", "Map lighting");
  for (const option of ["auto", "day", "night"] as const) {
    const b = button(option[0]!.toUpperCase() + option.slice(1), () => {
      mode = option;
      save(LIGHT_KEY, mode);
      refresh();
    });
    b.id = `light-${option}`;
    lights.append(b);
  }

  // ---------- what to show ----------
  const list = el("div", "menu-services");
  list.setAttribute("role", "group");
  list.setAttribute("aria-label", "Services on the map");
  function toggle(name: string, press: () => void) {
    const row = button("", press, "d-row");
    row.setAttribute("role", "switch");
    row.append(el("span", "menu-name", name), el("span", "d-switch"));
    return row;
  }
  const samples: { canvas: HTMLCanvasElement; line: Mode }[] = [];
  const rows = services.map(({ id, name, icon, line }) => {
    const row = toggle(name, () => {
      if (!hidden.delete(id)) hidden.add(id);
      servicesChanged();
    });
    const img = new Image(32, 32);
    img.alt = "";
    img.src = `${import.meta.env.BASE_URL}sprites/${icon}_icon.svg`;
    row.prepend(img);
    if (line) {
      const canvas = el("canvas", "menu-line");
      canvas.width = 108;
      canvas.height = 48;
      canvas.setAttribute("aria-hidden", "true");
      samples.push({ canvas, line });
      row.lastElementChild!.before(canvas);
    } else if (id === "bus") row.lastElementChild!.before(el("span", "menu-line buses"));
    list.append(row);
    return { row, id };
  });
  const all = button("Show all", () => {
    hidden.clear();
    servicesChanged();
    // The button goes away under the keyboard.
    rows[0]!.row.focus({ preventScroll: true });
  }, "menu-show-all d-btn quiet wide");
  function servicesChanged() {
    refreshServices();
    onChange();
  }
  app.addEventListener(SHOW_SERVICES, (e) => {
    for (const id of (e as CustomEvent<MapFilter[]>).detail) hidden.delete(id);
    servicesChanged();
  });

  // ---------- zoom buttons, where two fingers do the same ----------
  let zoom = read(ZOOM_KEY) === "on";
  const zoomRow = toggle("Zoom buttons", () => {
    zoom = !zoom;
    save(ZOOM_KEY, zoom ? "on" : "off");
    refreshZoom();
  });
  zoomRow.classList.add("menu-zoom");
  function refreshZoom() {
    app.toggleAttribute("data-zoom", zoom);
    zoomRow.setAttribute("aria-checked", String(zoom));
  }

  // ---------- more to read ----------
  function more(name: string, id: string, fill: () => HTMLElement[]) {
    const box = el("div", "menu-more");
    box.id = id;
    box.hidden = true;
    const row = button("", () => {
      box.hidden = !box.hidden;
      row.setAttribute("aria-expanded", String(!box.hidden));
      if (!box.hidden) box.replaceChildren(...fill());
    }, "d-row");
    row.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>';
    row.prepend(el("span", "menu-name", name));
    row.setAttribute("aria-expanded", "false");
    row.setAttribute("aria-controls", id);
    return { row, box, fold() {
      box.hidden = true;
      row.setAttribute("aria-expanded", "false");
    } };
  }
  const key = more("How to read the map", "map-key", () => mapKey(hidden));
  const credits = more("Map and data credits", "credits", () => creditList(app.hasAttribute("data-sf")));
  const pages = [["Privacy policy", "/privacy"], ["Terms", "/terms"]].map(([name, href]) => {
    const a = el("a", "d-row", name);
    a.href = href!;
    a.target = "_blank";
    a.rel = "noopener";
    return a;
  });
  body.append(maps, lights, list, all, zoomRow, key.row, key.box, credits.row, credits.box, ...pages);
  app.append(panel);
  const sheet = new BottomSheet(panel, { scroller: () => body, middle: 0.74 });

  function refreshServices() {
    for (const { row, id } of rows) row.setAttribute("aria-checked", String(!hidden.has(id)));
    opener.toggleAttribute("data-filtered", hidden.size > 0);
    all.hidden = !hidden.size;
    refreshLabel();
  }
  function refreshLabel() {
    const active = mode === "auto" ? `Auto (${document.body.hasAttribute("data-night") ? "night" : "day"})` : mode;
    const names: Record<MapFilter, string> = { metro: "Muni Metro", bus: `Muni ${muniModes.bus.toLowerCase()}`, cablecar: "cable cars", streetcar: "streetcars", bart: agencies.bart, caltrain: agencies.caltrain, ggt: agencies.ggt, samtrans: agencies.samtrans };
    const off = hidden.size ? `, hidden: ${[...hidden].map((id) => names[id]).join(", ")}` : "";
    opener.setAttribute("aria-label", `Map settings, lighting ${active}${off}`);
  }
  function paintLines() {
    const night = document.body.hasAttribute("data-night");
    const path = new Path2D();
    path.moveTo(5, 8);
    path.lineTo(31, 8);
    for (const { canvas, line } of samples) {
      const c = canvas.getContext("2d")!;
      c.setTransform(3, 0, 0, 3, 0, 0);
      c.clearRect(0, 0, 36, 16);
      c.lineCap = "round";
      strokeTrack(c, path, trackStrokes(line, night), 1);
    }
  }
  function refresh() {
    const night = isNight(mode, Date.now());
    document.body.toggleAttribute("data-night", night);
    setNight(night);
    paintLines();
    refreshLabel();
    for (const b of lights.children) b.setAttribute("aria-pressed", String(b.id === `light-${mode}`));
  }
  function refreshMaps() {
    for (const { b, city } of tiles) b.setAttribute("aria-pressed", String(city === app.hasAttribute("data-sf")));
  }

  function open(on: boolean) {
    if (on === !panel.hidden) return;
    const inside = panel.contains(document.activeElement);
    panel.hidden = !on;
    // Other panels wait underneath, out of reach (panel.css).
    app.toggleAttribute("data-menu", on);
    opener.setAttribute("aria-expanded", String(on));
    if (on) {
      refreshMaps();
      key.fold();
      credits.fold();
      body.scrollTop = 0;
      sheet.set("middle");
      title.focus({ preventScroll: true });
    } else {
      sheet.fit();
      if (inside) opener.focus({ preventScroll: true });
    }
  }
  app.addEventListener(SHOW_CREDITS, () => {
    open(true);
    credits.row.click();
    credits.row.focus({ preventScroll: true });
    body.scrollTop += credits.row.getBoundingClientRect().top - body.getBoundingClientRect().top;
  });
  opener.addEventListener("click", () => open(panel.hidden === true));
  app.addEventListener("pointerdown", (e) => {
    if (!panel.hidden && e.target instanceof HTMLCanvasElement) open(false);
  });
  app.addEventListener("coveragechange", refreshMaps);
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || panel.hidden) return;
    // The maps have their own use for it.
    e.stopPropagation();
    e.preventDefault();
    open(false);
  }, true);

  refresh();
  refreshMaps();
  refreshServices();
  refreshZoom();
  setInterval(() => { if (mode === "auto" && !document.hidden) refresh(); }, 60_000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
}
