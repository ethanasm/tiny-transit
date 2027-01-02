// The map menu's settings: which map, which services, and how to read it. They are the older page's, and both keep them in the same place.
import { type MapFilter, cityFilter, hiddenAgenciesKey, readHiddenAgencies } from "../map/agencies";
import { mapKey } from "../ui/key";
import { services } from "../ui/services";
import cityURL from "../ui/maps/city.webp";
import marketURL from "../ui/maps/market.webp";
import { esc, icon } from "./html";
import { trackSample } from "./map";
import "./settings.css";

/** The Market Street map, which is a page of its own. */
export const MARKET = "/?home=market";

/** The services that the rider has switched off. */
export class Services {
  readonly hidden: Set<MapFilter>;
  constructor(private readonly store: Storage | null) { this.hidden = readHiddenAgencies(store); }

  shows = ({ mode, line }: { mode: string; line: string }) => !this.hidden.has(cityFilter(mode as Parameters<typeof cityFilter>[0], line));
  set(id: MapFilter, on: boolean) {
    if (on) this.hidden.delete(id);
    else this.hidden.add(id);
    this.keep();
  }
  showAll() {
    this.hidden.clear();
    this.keep();
  }
  /** Those of these lines again. */
  show(lines: readonly { mode: string; line: string }[]) {
    for (const { mode, line } of lines) this.hidden.delete(cityFilter(mode as Parameters<typeof cityFilter>[0], line));
    this.keep();
  }
  private keep() {
    try {
      this.store?.setItem(hiddenAgenciesKey, JSON.stringify([...this.hidden]));
    } catch {
      // For as long as the page is open, then.
    }
  }
}

export const settings = (hidden: ReadonlySet<MapFilter>) => `
  <div class="h-maps" role="group" aria-label="Map">
    <button type="button" data-market="" aria-pressed="true"><img alt="" src="${cityURL}">All of San Francisco</button>
    <button type="button" data-market="on" aria-pressed="false"><img alt="" src="${marketURL}">Market Street</button>
  </div>
  <div role="group" aria-label="Services on the map">${services.map(({ id, name, icon: sprite, line }) => `<label class="h-switch"><img alt="" width="32" height="32" src="${import.meta.env.BASE_URL}sprites/${sprite}_icon.svg"><span>${esc(name)}</span>${line ? trackSample(line) : ""}<input type="checkbox" role="switch" data-service="${id}"${hidden.has(id) ? "" : " checked"}></label>`).join("")}</div>
  <button type="button" data-all${hidden.size ? "" : " hidden"}>Show all</button>`;

export const keyRow = `<button type="button" data-key aria-expanded="false" aria-controls="h-map-key"><span>How to read the map</span>${icon("chevron", 16)}</button><div id="h-map-key" hidden></div>`;

/** Makes what `settings` and `keyRow` put in the dialog work. */
export function wire(root: HTMLElement, services: Services, changed: () => void): void {
  const all = root.querySelector<HTMLElement>("[data-all]")!, key = root.querySelector<HTMLElement>("[data-key]")!, box = root.querySelector<HTMLElement>("#h-map-key")!;
  const switches = [...root.querySelectorAll<HTMLInputElement>("[data-service]")];
  const refresh = () => {
    for (const s of switches) s.checked = !services.hidden.has(s.dataset.service as MapFilter);
    all.hidden = !services.hidden.size;
    if (!box.hidden) box.replaceChildren(...mapKey(services.hidden));
    changed();
  };
  for (const s of switches) s.onchange = () => {
    services.set(s.dataset.service as MapFilter, s.checked);
    refresh();
  };
  all.onclick = () => {
    services.showAll();
    refresh();
    // The button goes away under the keyboard.
    switches[0]!.focus({ preventScroll: true });
  };
  key.onclick = () => {
    box.hidden = !box.hidden;
    key.setAttribute("aria-expanded", String(!box.hidden));
    if (!box.hidden) box.replaceChildren(...mapKey(services.hidden));
  };
  root.querySelector<HTMLElement>('[data-market="on"]')!.onclick = () => location.assign(MARKET);
}
