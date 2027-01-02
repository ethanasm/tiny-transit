// The pages that the free map is made of, most of which subscribers have too: a station, a vehicle and the search.
import { followers } from "@tms/shared";
import type { Mode } from "../map/sf";
import { cityCard, stopAt } from "../ui/city-card";
import { shortSign } from "../ui/departures";
import { type Group, ahead, choice, groupsOf, isRecent, lineName, linesAt, linesNote, main, modeName, nearestOf, say, sheetOf, soft, under, vehicleWay } from "./explore";
import type { Stop } from "./finder";
import { esc, icon } from "./html";
import { NOTHING, badge, badgeOf } from "./map";
import { recentPlaces } from "./recents";
import { routesFor } from "./routes";
import type { Page, Screen, View } from "./screens";
import { type Row, ago, bound, byName, keptStop, routeDirection } from "./times";

/** How far in the map comes to a vehicle. */
const BESIDE = 1.85;
/** As many of the vehicles either side as fit in a row. */
const NEAR = 5;

export function stopRow(page: Page, stop: Stop, prefix: string): string {
  const id = `${prefix}-${byName(stop)}`, rail = stop.lines.some((l) => page.network.routes.some((r) => r.line === l));
  return choice(page.act(id, () => page.openStop(stop, id)), rail ? "train" : "east", stop.name, linesNote(linesAt(stop, page.city, page.network, page.fixes)));
}

/** The names of a list of stations, for someone who isn't near any. */
export const everyStation = (page: Page): Stop[] => [...new Set(page.network.stops.filter((s) => s.major).map((s) => s.name))].sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
  .flatMap((name) => page.finder?.named(name) ?? []);

/** What the free map opens with, under its title. */
export function exploreList(page: Page): string {
  // A station under the whole map and a corner, for someone who has yet to say where they are.
  const { near } = page, first = near.length ? near : ["Embarcadero", "Haight St & Pierce St"].flatMap((name) => page.finder?.named(name) ?? []);
  return `${near.length ? '<h2 class="h-part">Near you</h2>' : ""}${first.map((s) => stopRow(page, s, "h-e")).join("")}
    ${near.length ? "" : choice(page.act("h-use", () => page.go({ is: "permit" }, "h-use")), "locate", "Use my location")}${page.noticeRow()}`;
}

export const stationScreen = (page: Page): Screen<View<"station">> => ({
  html({ stop }) {
    const open = (g: Group, id: string) => {
      const [{ line }] = g.rows as [Row];
      if (g.key !== "bus" && g.rows.every((r) => r.line === line)) page.go({ is: "vehicle", id: nearestOf(line, stop, page.fixes, page.now())?.id ?? "", line }, id);
      else page.go({ is: "both", stop, only: g.key }, id);
    };
    return sheetOf(`${page.head(stop.name, under("Station · San Francisco"), true)}${groupsOf(linesAt(stop, page.city, page.network, page.fixes)).map((g) =>
      choice(page.act(`h-k-${g.key}`, () => open(g, `h-k-${g.key}`)), g.key === "bus" ? "east" : "train", g.title, g.sub)).join("")}${page.offerButton()}${page.noticeRow()}`);
  },
  // Its lines are most of the network, so none stands out.
  scene: ({ stop }) => ({ ...NOTHING, pin: { at: stop, way: "both", label: `${stop.name}, both directions` } }),
  kept: ({ is, stop }) => ({ is, stop: keptStop(stop) }),
});

export const vehicleScreen = (page: Page): Screen<View<"vehicle">> => {
  /** The open vehicle, as it last reported. */
  let watched: Page["fixes"][number] | undefined;
  /** The next stops with their times, and the vehicles either side on its line: what the older map's card says. */
  function details(fix: Page["fixes"][number], mode: Mode | "bus", next: ReturnType<typeof ahead>): string {
    const { network, buses, fixes } = page, now = page.now(), { line } = fix;
    const route = network.routes.find((r) => r.line === line) ?? buses.find((b) => b.line === line);
    const selection = route && followers(route as Parameters<typeof followers>[0], network.stops, fixes.filter((f) => f.line === line && isRecent(f, now)), fix.id, now);
    const model = cityCard({ fix, mode, badge: badgeOf(line, mode), now, next: route || buses.length ? next : undefined, selection, following: false });
    const stops = model.stops.map((s) => {
      const { x, y } = stopAt(s.placeId), id = `h-c-${s.placeId}`, soon = s.minutes === "now" ? "now" : `in ${s.minutes.replace("~", "about ")}`;
      return `<li><button class="h-call" ${page.act(id, () => page.openStop({ name: s.name, x, y }, id))} aria-label="${esc(`${s.name}, ${soon}`)}"><span>${esc(s.name)}</span><strong>${esc(s.minutes)}</strong><small>${esc(s.clock)}</small></button></li>`;
    });
    const near = ([["ahead", model.line?.ahead], ["behind", model.line?.behind]] as const).flatMap(([side, ids]) => ids?.length ? [`<div class="h-near"><span>${ids.length} ${side}</span>${ids.slice(0, NEAR).map((to, i) => {
      const id = `h-n-${to}`;
      return `<button ${page.act(id, () => step(to, id))} aria-label="${esc(`Vehicle ${i + 1} ${side} on ${lineName(line, buses)}`)}">${i + 1}</button>`;
    }).join("")}</div>`] : []);
    return `${model.statusNote ? `<p class="h-copyline">${esc(model.statusNote)}</p>` : ""}${stops.length ? `<h2 class="h-part">Next stops</h2><ol class="h-calling">${stops.join("")}</ol>` : model.noStops ? `<p class="h-none">${esc(model.noStops)}</p>` : ""}
      ${model.footer ? `<p class="h-copyline">${esc(model.footer)}</p>` : ""}${near.join("")}`;
  }
  /** To another on the same line, where the map goes too. */
  function step(id: string, origin: string) {
    const to = page.fixes.find((f) => f.id === id);
    if (!to) return;
    page.go({ is: "vehicle", id, line: to.line }, origin);
    page.close(to, BESIDE);
  }
  function follow(v: View<"vehicle">) {
    if (!watched) return;
    const at = watched;
    if (!v.follow) page.go({ is: "vehicle", id: v.id, line: v.line, follow: true }, "h-follow");
    else v.loose = false;
    page.close(at, BESIDE);
    page.update();
    page.focus("h-stop-follow");
  }
  return {
    refresh(v) {
      const fix = v.id ? page.fixes.find((f) => f.id === v.id) : nearestOf(v.line, page.middle, page.fixes, page.now());
      if (fix) {
        watched = fix;
        [v.id, v.line] = [fix.id, fix.line];
      } else if (watched?.id !== v.id) watched = undefined;
    },
    html(v) {
      const { network, buses, city } = page, now = page.now(), fix = watched, seen = isRecent(fix, now), following = v.follow && !v.loose;
      const mode = modeName(fix ?? v, network), by = network.routes.find((r) => r.line === v.line)?.mode ?? "bus";
      const age = fix && ago(Math.max(0, now - fix.time)), calls = fix && seen ? ahead(fix, city, network, buses, now) : [], [next] = calls;
      // Stopping goes back to the map as it was before.
      const press = following ? soft(page.act("h-stop-follow", page.back), "Stop following") : main(page.act("h-follow", () => follow(v)), "Follow vehicle");
      return sheetOf(`${page.head(fix?.destination ? shortSign(fix.destination) : lineName(v.line, buses), under(`${mode}${age ? ` · ${seen ? "Position" : "Last position"} ${age}` : ""}`), true)}
        <div class="h-identity">${badge({ line: v.line, mode: by })}<span><b>${fix ? bound(vehicleWay(fix, network, buses)) : esc(lineName(v.line, buses))}</b>${next ? `<small>Next · ${esc(next.name)}</small>` : ""}</span></div>
        <div role="status">${seen ? "" : say("Position unavailable", following ? "Following pauses until this vehicle reports again." : "This vehicle hasn’t reported lately.")}</div>
        ${seen ? press : `${main(page.act("h-retry", page.retry), "Retry")}${following ? press : ""}`}
        ${!page.guest && fix && seen ? details(fix, by, calls) : ""}
        ${page.guest && next ? choice(page.act("h-next-stop", () => page.openStop({ name: next.name, x: next.x, y: next.y }, "h-next-stop")), "train", `View ${next.name}`) : ""}${page.noticeRow()}`);
    },
    scene(v) {
      const bus = watched && page.buses.find((b) => b.line === watched!.line), way = watched?.direction;
      // The trains' lines are on the map already.
      const row = bus && way !== undefined ? [{ key: "", line: bus.line, mode: "bus" as const, sign: "", direction: routeDirection(bus.line, "bus", way), times: [] }] : [];
      return { ...NOTHING, routes: routesFor(row, page.network, page.buses), oneWay: true, only: { id: isRecent(watched, page.now()) ? v.id : "", follow: !!v.follow && !v.loose } };
    },
    dragged(v) {
      // The rider looks elsewhere, so the map stops moving by itself.
      if (!v.follow || v.loose) return false;
      return v.loose = true;
    },
  };
};

export const searchScreen = (page: Page): Screen<View<"search">> => ({
  html(v) {
    const { finder, network, buses, fixes, near } = page, now = page.now(), typed = v.query.trim();
    const lines = typed ? finder?.lines(typed) ?? [] : [];
    const found = typed ? finder?.find(typed, page.me, 20) ?? [] : near.length ? near : !page.guest ? everyStation(page)
      : ["Haight St & Pierce St", "Duboce Park", "Embarcadero", "16th Street / Mission"].flatMap((name) => finder?.named(name) ?? []);
    // In order. The first is what Enter opens.
    const list = [
      ...lines.map((line) => {
        const id = `h-l-${line}`, count = fixes.filter((f) => f.line === line && isRecent(f, now)).length;
        return choice(`data-found ${page.act(id, () => page.go({ is: "vehicle", id: nearestOf(line, page.me ?? page.middle, page.fixes, page.now())?.id ?? "", line }, id))}`, "find",
          lineName(line, buses), `${modeName({ line }, network)} · ${count ? `${count} on the map` : "None reporting"}`);
      }),
      ...found.map((s) => stopRow(page, s, "h-f").replace("<button ", "<button data-found ").replace(/<svg.*?<\/svg>/, icon("find", 21, 2.22))),
    ];
    const clear = () => {
      v.query = document.querySelector<HTMLInputElement>("#h-query")!.value = "";
      page.update();
      page.focus("h-query");
    };
    // Landmarks and addresses are only found there. The free map plans no trips.
    const trip = page.guest ? "" : choice(page.act("h-trip-plan", () => page.plan("h-trip-plan")), "route", "Plan a trip", typed ? "To a place or an address" : "");
    const recent = page.guest || typed ? [] : recentPlaces(page.store);
    const title = (words: string) => `<h2 class="h-part">${words}</h2>`;
    const before = typed || page.guest ? "" : trip + (recent.length ? title("Recent places") + recent.map((to, i) => choice(page.act(`h-recent-${i}`, () => page.plan(`h-recent-${i}`, to)), "find", to.name, page.me ? "From your location" : "Choose where to start")).join("") : "")
      + (found.length ? title(near.length ? "Near you" : "Stations") : "");
    const none = !finder ? '<p class="h-none">The stops are still loading.</p>'
      : !page.guest ? say("No matching stops or lines", "For a place or an address, plan a trip.")
      : `${say("No matching stops", "Try a street, line number or destination.")}${soft(page.act("h-clear", clear), "Clear search")}`;
    return sheetOf(`${page.head("Find a stop or line", under("San Francisco"), true)}<label class="h-field">Search<input type="search" id="h-query" value="${esc(v.query)}" placeholder="Street, station or destination" autocomplete="off" enterkeyhint="search"></label>
      <div class="h-results" aria-live="polite">${before}${list.join("") || none}${typed ? trip : ""}</div>${typed ? "" : choice(page.act("h-point", () => page.go({ is: "manual" }, "h-point")), "compass", "Use a map point", "Set a manual starting point")}`);
  },
  scene: () => page.around(),
  focus: "h-query",
});
