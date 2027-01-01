// The new daytime home for someone signed in: All SF edge to edge, with the departures around the
// rider in a rail beside the map, or a sheet on a phone. It stays behind `?home=new` until it
// replaces today's home.
import { trackStrokes, strokeTrack } from "../map/sf-tracks";
import type { MapFilter } from "../map/agencies";
import type { Mode } from "../map/sf";
import { BESIDE } from "./bottom-sheet";
import { CORNER_CREDIT, CORNER_OSM } from "./credits";
import { button, el } from "./sf-elements";
import "./new-home.css";

const ATTRIBUTE = "data-home";
/** Opens the map menu at its credits: an event on #app. */
export const SHOW_CREDITS = "showcredits";

export const isNewHome = (app: HTMLElement) => app.hasAttribute(ATTRIBUTE);
export const useNewHome = (app: HTMLElement, on: boolean) => app.toggleAttribute(ATTRIBUTE, on);

const creditsButton = (app: HTMLElement) => button("Credits", () => app.dispatchEvent(new Event(SHOW_CREDITS)), "home-credits");

/** "F, Metro, BART" on the map, drawn as the lines are. */
export function mapLegend(): { root: HTMLElement; update(night: boolean, hidden: ReadonlySet<MapFilter>): void } {
  const root = el("div", "home-legend");
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "Lines on the map");
  const lines: [Mode, MapFilter, string, string][] = [["f", "streetcar", "F", " Streetcar"], ["metro", "metro", "Muni ", "Metro"], ["bart", "bart", "", "BART"]];
  const items = lines.map(([mode, filter, first, second]) => {
    const item = el("span", "home-line"), canvas = el("canvas");
    canvas.width = 96;
    canvas.height = 42;
    canvas.setAttribute("aria-hidden", "true");
    // The words in full where there is room for them.
    const words = el("span");
    words.append(el("span", mode === "metro" ? "wide" : "", first), el("span", mode === "f" ? "wide" : "", second));
    item.append(canvas, words);
    root.append(item);
    return { mode, filter, item, canvas };
  });
  return { root, update(night, hidden) {
    const path = new Path2D();
    path.moveTo(5, 7);
    path.lineTo(27, 7);
    for (const { mode, filter, item, canvas } of items) {
      item.hidden = hidden.has(filter);
      const c = canvas.getContext("2d")!;
      c.setTransform(3, 0, 0, 3, 0, 0);
      c.clearRect(0, 0, 32, 14);
      c.lineCap = "round";
      strokeTrack(c, path, trackStrokes(mode, night, true), 1);
    }
    root.hidden = items.every(i => i.item.hidden);
  } };
}

/** "Credits" beside the two credits on the map. */
export function addCredits(app: HTMLElement) {
  app.querySelector(".attrib")!.append(creditsButton(app));
}

/** The sheet's share of the screen at rest: enough to leave a map no taller than shows the city from Ocean Beach to the Bay. */
export const homeMiddle = (width: number, height: number) => Math.min(0.7, Math.max(0.585, 1 - (width * 0.864 - 30) / height));

export interface NearGroup { name: string; lines: { badge: string; first: string }[] }

/** What the end of the list says of the stops out of sight below it. */
export function peekText([next, after]: NearGroup[], beside: boolean): { name: string; times: string } {
  if (!next) return { name: "", times: "" };
  const [line] = next.lines;
  const same = next.lines.filter(l => l.badge === line?.badge).map(l => l.first.replace(/ min$/, ""))
    .sort((a, b) => (parseInt(a.replace("~", "")) || 0) - (parseInt(b.replace("~", "")) || 0)).slice(0, 2).join(", ");
  const times = line ? `${line.badge} · ${same}${/\d$/.test(same) ? " min" : ""}` : "";
  return beside ? { name: next.name, times } : { name: `More nearby: ${next.name}${times && ` (${times})`}${after ? ` · ${after.name}` : ""}`, times: "" };
}

/** What stands around the list of departures: what it is about above it, and what is further down below it. */
export function homeList(app: HTMLElement, list: HTMLElement, tall: () => void) {
  const head = el("div", "home-head"), about = el("span", "home-about"), column = el("span", "", "Arrives in");
  // The list has its own heading for screen readers.
  head.setAttribute("aria-hidden", "true");
  head.append(about, column);
  const foot = el("div", "home-foot");
  const peek = button("", down, "home-peek"), name = el("span"), times = el("span");
  peek.append(name, times);
  const more = button("More ↑", tall, "home-more", "More departures");
  const nearby = el("div", "home-nearby");
  nearby.append(peek, more);
  const credit = el("div", "home-credit"), words = el("p");
  for (const [i, { text, href }] of [CORNER_CREDIT, CORNER_OSM].entries()) {
    const a = el("a", "", text);
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener";
    words.append(...(i ? [" · "] : []), a);
  }
  credit.append(words, creditsButton(app));
  foot.append(nearby, credit);

  let groups: NearGroup[] = [];
  /** The stops whose first row is out of sight. */
  function below() {
    const end = list.getBoundingClientRect().bottom;
    return [...list.querySelectorAll<HTMLElement>(".sf-near-stop")].filter(g => (g.querySelector(".dep") ?? g).getBoundingClientRect().bottom > end + 1);
  }
  function down() {
    if (!BESIDE.matches) return tall();
    const [next] = below();
    if (next) list.scrollTop += next.getBoundingClientRect().top - list.getBoundingClientRect().top;
  }
  function look() {
    const hidden = list.hidden ? 0 : below().length;
    const text = peekText(hidden ? groups.slice(-hidden) : [], BESIDE.matches);
    if (name.textContent !== text.name) name.textContent = text.name;
    if (times.textContent !== text.times) times.textContent = text.times;
    nearby.classList.toggle("none", !hidden);
    peek.tabIndex = more.tabIndex = hidden ? 0 : -1;
  }
  list.addEventListener("scroll", look, { passive: true });
  new ResizeObserver(look).observe(list);
  return { head, foot, update(at: string | undefined, now: NearGroup[]) {
    groups = now;
    const text = at ? `Nearby · ${at}` : "Nearby";
    if (about.textContent !== text) about.textContent = text;
    column.hidden = !now.length;
    look();
  } };
}
