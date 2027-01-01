// What All SF opens on: the next departures around the rider, and when to set off for each. With the
// map moved elsewhere, the departures there.
import type { Arrival, NearbyLine, NearbyStop } from "@tms/shared/city-planner";
import { departureItem, replaceDepartures } from "./departure-row";
import { shortSign } from "./departures";
import type { RowView } from "./departures";
import { clockTime, isLive } from "./format";
import { button, el } from "./sf-elements";

export interface NearbySource {
  /** Local, Limited or Express, for a Caltrain that reports it. */
  service: (a: Arrival) => string | undefined;
  mode: (mode: string) => string;
  badge: (a: Arrival, service?: string) => { text: string; bg: string; fg: string };
}
export type NearbyRow = RowView & { label: string; direction: number };

/**
 * One line at one stop: the minutes until the rider has to leave, then when its next vehicles come.
 * Where the rider is only `looking`, the minutes until the first one comes.
 */
export function nearbyRow(stop: NearbyStop, { leave, times }: NearbyLine, source: NearbySource, looking = false): NearbyRow {
  const [a] = times as [Arrival];
  const service = source.service(a);
  const { text, bg, fg } = source.badge(a, service);
  const title = shortSign(a.destination);
  // As on a station's board: Muni's own predictions are live, BART's and worked-out times are estimates.
  const live = isLive(a);
  const about = live || a.scheduled ? "" : "~";
  const minutes = times.map((t) => `${live && !isLive(t) ? "~" : ""}${t.minutes}`);
  const list = minutes.join(", "), later = minutes.slice(1).join(", ");
  const estimated = live || a.scheduled ? "" : ", estimated";
  const next = a.scheduled ? `leaves at ${clockTime(a.at)}, scheduled` : !looking ? `arrives in ${list} min${estimated}` :
    later ? `then ${later} min${estimated}` : estimated && "estimated";
  const wait = looking ? a.minutes : leave;
  const first = wait ? `${about}${wait} min` : "Now";
  const name = `${source.mode(a.mode)}${service ? ` ${service}` : ""}`;
  const line = a.mode === "train" ? "" : a.mode === "bart" ? `${a.line} Line, ` : `Muni ${a.line}, `;
  const spoken = a.scheduled ? next : `arrives in ${live ? "" : "about "}${list.replaceAll("~", "about ")} ${list === "1" ? "minute" : "minutes"}`;
  return {
    key: [stop.name, a.mode, a.line, title, a.direction].join(":"),
    agency: a.mode === "bart" ? "bart" : a.mode === "train" ? "caltrain" : "muni",
    badge: text, color: bg, textColor: fg, title, sub: service ?? "",
    first, next, live, tone: live ? "live" : a.scheduled ? "scheduled" : "estimated",
    direction: a.direction,
    label: `${line}${title}, ${name}: ${looking ? "" : leave ? `leave in ${about && "about "}${leave} ${leave === 1 ? "minute" : "minutes"}, ` : "leave now, "}${spoken}.`,
  };
}

export type NearbyView =
  /** Nobody has said yet whether the page may see where the rider is. */
  | { kind: "ask" }
  | { kind: "wait"; message: string }
  /** `at` names the place the map was moved to, when that isn't where the rider is. */
  | { kind: "list"; stops: NearbyStop[]; empty: string; at?: string };

const inOrder = new Intl.Collator("en", { numeric: true }).compare;
/** The new home keeps each row in its place as times come and go: by line, then direction, then sign. */
export function steady(lines: NearbyLine[]): NearbyLine[] {
  return [...lines].sort(({ times: [a] }, { times: [b] }) =>
    inOrder(a!.line, b!.line) || a!.direction - b!.direction || inOrder(a!.destination, b!.destination));
}
/** Minutes at which the new home's count turns urgent. */
const SOON = 3;

/** `home`: the new home's list, which says when each one comes, and has its own words above it. */
export function nearbyPanel(source: NearbySource, hooks: { locate(): void; open(stop: NearbyStop, direction: number): void }, home = false) {
  const root = el("section", "sf-near panel-scroll");
  root.setAttribute("aria-label", "Departures near you");
  root.hidden = true;
  // The stops' names are what one sees. This one is for getting around by headings.
  const title = el("h2", "sr-only", "Leaving near you");
  title.tabIndex = -1;
  const about = el("p", "sf-near-about");
  about.setAttribute("role", "status");
  const ask = button("Use my location", hooks.locate, "d-btn quiet wide");
  const list = el("div", "sf-near-list");
  root.append(title, about, ask, list);
  /** What the list says now, so that a poll without news leaves its rows alone. */
  let said = "";

  function render(view?: NearbyView) {
    root.hidden = !view;
    if (view?.kind !== "list") {
      said = "";
      list.replaceChildren();
    }
    if (!view) return;
    root.dataset.view = view.kind;
    const at = view.kind === "list" ? view.at : undefined;
    root.toggleAttribute("data-looking", at !== undefined);
    const heading = `Leaving near ${at ?? "you"}`;
    if (title.textContent !== heading) {
      title.textContent = heading;
      root.setAttribute("aria-label", `Departures near ${at ?? "you"}`);
      root.scrollTop = 0;
    }
    ask.hidden = view.kind !== "ask";
    const text = view.kind === "ask" ? "See what’s leaving near you and when to set off." :
      view.kind === "wait" ? view.message : view.stops.length ? "" : view.empty;
    if (about.textContent !== text) about.textContent = text;
    about.hidden = !text;
    list.hidden = view.kind !== "list" || !view.stops.length;
    if (view.kind !== "list") return;
    const groups = view.stops.map((stop) => ({ stop, lines: (home ? steady(stop.lines) : stop.lines).map((l) => ({ ...nearbyRow(stop, l, source, home || at !== undefined), soon: home && !l.times[0]!.scheduled && l.times[0]!.minutes <= SOON })) }));
    const saying = JSON.stringify([at, groups.map(({ stop, lines }) => [stop.name, stop.walk, lines])]);
    if (saying === said) return;
    said = saying;
    const scroll = root.scrollTop;
    replaceDepartures(list, groups.map(({ stop, lines }) => {
      const group = el("section", "sf-near-stop");
      const head = el("div", "list-head");
      const name = el("h3", "", stop.name);
      if (at === undefined && !home) name.append(el("small", "", stop.walk ? ` ${stop.walk} min walk` : " you’re here"));
      const column = el("span", "", at === undefined ? "Leave in" : "Arrives in");
      column.setAttribute("aria-hidden", "true");
      head.append(name, ...(home ? [] : [column]));
      const rows = el("div", "sf-near-rows");
      rows.setAttribute("role", "list");
      rows.setAttribute("aria-label", `Departures from ${stop.name}`);
      rows.append(...lines.map((row) => {
        const item = departureItem(row, row.label, () => hooks.open(stop, row.direction));
        item.firstElementChild!.classList.toggle("soon", row.soon);
        return item;
      }));
      group.append(head, rows);
      return group;
    }));
    root.scrollTop = scroll;
  }
  return { root, render, focus: () => title.focus({ preventScroll: true }) };
}
