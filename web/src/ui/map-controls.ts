// The one control over the map, top right on both maps: the map menu, the rider's location, and zoom
// buttons where there is a mouse, or where the rider switched them on.
export interface MapActions {
  locate(): void;
  /** In or out, by one step. */
  zoom(dir: 1 | -1): void;
}
export type MapState = { located?: boolean; atMax?: boolean; atMin?: boolean };

const svg = (inside: string) => `<svg viewBox="0 0 24 24" aria-hidden="true">${inside}</svg>`;
const icons = {
  menu: '<path d="m12 3 9 5-9 5-9-5zM3 12.5l9 5 9-5M3 17l9 5 9-5"/>',
  locate: '<path d="M21 3 3 10.5l7.5 2.9L13.4 21z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
};

export class MapControls {
  readonly root = document.createElement("div");
  readonly menu: HTMLButtonElement;
  private readonly locate: HTMLButtonElement;
  private readonly plus: HTMLButtonElement;
  private readonly minus: HTMLButtonElement;
  private readonly maps: { city?: MapActions; market?: MapActions } = {};

  constructor(private readonly app: HTMLElement) {
    this.root.className = "float";
    this.root.setAttribute("role", "group");
    this.root.setAttribute("aria-label", "Map controls");
    this.menu = this.button("float-menu", "menu", "Map settings");
    this.locate = this.button("float-locate", "locate", "Show my location", (a) => a.locate());
    this.plus = this.button("float-in", "plus", "Zoom in", (a) => a.zoom(1));
    this.minus = this.button("float-out", "minus", "Zoom out", (a) => a.zoom(-1));
    const zoom = document.createElement("div");
    zoom.className = "float-zoom";
    zoom.append(this.plus, this.minus);
    this.root.append(this.menu, this.locate, zoom);
    app.append(this.root);
  }

  private get shown() { return this.app.hasAttribute("data-sf") ? "city" : "market"; }

  private button(cls: string, icon: keyof typeof icons, label: string, press?: (map: MapActions) => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.title = label;
    b.setAttribute("aria-label", label);
    b.innerHTML = svg(icons[icon]);
    if (press) b.addEventListener("click", () => {
      const map = this.maps[this.shown];
      // aria-disabled, not disabled: a button that is switched off while it has the focus would take
      // the keyboard with it in some browsers.
      if (map && b.getAttribute("aria-disabled") !== "true") press(map);
    });
    return b;
  }

  use(map: "city" | "market", actions: MapActions): void {
    this.maps[map] = actions;
  }

  /** What the buttons show, from whichever map is on screen. */
  set(map: "city" | "market", { located = false, atMax = false, atMin = false }: MapState): void {
    if (map !== this.shown) return;
    const put = (b: HTMLElement, name: string, on: boolean) => {
      if (b.getAttribute(name) !== String(on)) b.setAttribute(name, String(on));
    };
    put(this.locate, "aria-pressed", located);
    put(this.plus, "aria-disabled", atMax);
    put(this.minus, "aria-disabled", atMin);
  }
}
