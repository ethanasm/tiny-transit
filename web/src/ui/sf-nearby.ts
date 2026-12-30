// What All SF opens on: the next departures around the rider, and when to set off for each.
import type { Arrival, NearbyLine, NearbyStop } from "@tms/shared/city-planner";
import { departureItem, replaceDepartures } from "./departure-row";
import { shortSign } from "./departures";
import type { RowView } from "./departures";
import { clockTime } from "./format";
import { button, el } from "./sf-elements";
import "./sf-nearby.css";

export interface NearbySource {
  /** Local, Limited or Express, for a Caltrain that reports it. */
  service: (a: Arrival) => string | undefined;
  mode: (mode: string) => string;
  badge: (a: Arrival, service?: string) => { text: string; bg: string; fg: string };
}
export type NearbyRow = RowView & { label: string; direction: number };

/** One line at one stop: when to leave, then when its next vehicles come. */
export function nearbyRow(stop: NearbyStop, { leave, times }: NearbyLine, source: NearbySource): NearbyRow {
  const [a] = times as [Arrival];
  const service = source.service(a);
  const { text, bg, fg } = source.badge(a, service);
  const title = shortSign(a.destination);
  // As on a station's board: Muni's own predictions are live, BART's and worked-out times are estimates.
  const isLive = (t: Arrival) => t.predicted && t.mode !== "bart";
  const live = isLive(a);
  const about = live || a.scheduled ? "" : "~";
  const list = times.map((t) => `${live && !isLive(t) ? "~" : ""}${t.minutes}`).join(", ");
  const next = a.scheduled ? `departs ${clockTime(a.at)}` : `arrives ${about}${list} min`;
  const name = `${source.mode(a.mode)}${service ? ` ${service}` : ""}`;
  const line = a.mode === "train" ? "" : a.mode === "bart" ? `${a.line} Line, ` : `Muni ${a.line}, `;
  const spoken = a.scheduled ? next : `arrives in ${live ? "" : "about "}${list.replaceAll("~", "about ")} ${list === "1" ? "minute" : "minutes"}`;
  return {
    key: [stop.name, a.mode, a.line, title, a.direction].join(":"),
    agency: a.mode === "bart" ? "bart" : a.mode === "train" ? "caltrain" : "muni",
    badge: text, color: bg, textColor: fg, title, sub: name,
    first: leave ? `Leave in ${about}${leave} min` : "Leave now",
    next, live, tone: live ? "live" : a.scheduled ? "scheduled" : "estimated",
    direction: a.direction,
    label: `${line}${title}, ${name}: ${leave ? `leave in ${about && "about "}${leave} ${leave === 1 ? "minute" : "minutes"}` : "leave now"}, ${spoken}.`,
  };
}

export type NearbyView =
  /** Nobody has said yet whether the page may see where the rider is. */
  | { kind: "ask" }
  | { kind: "wait"; message: string }
  | { kind: "list"; stops: NearbyStop[]; empty: string };

export function nearbyPanel(source: NearbySource, hooks: { locate(): void; dismiss(): void; open(stop: NearbyStop, direction: number): void }) {
  const root = el("section", "sf-near");
  root.setAttribute("aria-label", "Departures near you");
  root.hidden = true;
  const list = el("div", "sf-near-list");
  const ask = button("Use my location", hooks.locate, "sf-action");
  const about = el("p", "sf-near-about");
  const head = el("div", "sf-line");
  head.append(el("h2", "sf-copy", "Leaving near you"), button("×", hooks.dismiss, "sf-dismiss", "Close departures near you"));
  about.setAttribute("role", "status");
  const title = head.querySelector("h2")!;
  title.tabIndex = -1;
  root.append(head, about, ask, list);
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
    ask.hidden = view.kind !== "ask";
    const text = view.kind === "ask" ? "See the next trains and buses around you and when to set off for them." :
      view.kind === "wait" ? view.message : view.stops.length ? "" : view.empty;
    if (about.textContent !== text) about.textContent = text;
    about.hidden = !text;
    list.hidden = view.kind !== "list" || !view.stops.length;
    if (view.kind !== "list") return;
    const groups = view.stops.map((stop) => ({ stop, lines: stop.lines.map((l) => nearbyRow(stop, l, source)) }));
    const saying = JSON.stringify(groups.map(({ stop, lines }) => [stop.name, stop.walk, lines]));
    if (saying === said) return;
    said = saying;
    replaceDepartures(list, groups.map(({ stop, lines }) => {
      const group = el("section", "sf-near-stop");
      const heading = el("h3", "", stop.name);
      heading.append(el("small", "", stop.walk ? ` ${stop.walk} min walk` : " you’re here"));
      const rows = el("div", "sf-near-rows");
      rows.setAttribute("role", "list");
      rows.setAttribute("aria-label", `Departures from ${stop.name}`);
      rows.append(...lines.map((row) => departureItem(row, row.label, () => hooks.open(stop, row.direction))));
      group.append(heading, rows);
      return group;
    }));
  }
  return { root, render, focus: () => title.focus({ preventScroll: true }) };
}
