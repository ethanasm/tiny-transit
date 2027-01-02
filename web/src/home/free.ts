// The pages that the free map is made of, most of which subscribers have too: a station, a vehicle and the search.
import { type LineSelection, followers } from "@tms/shared";
import type { NextStop, Point } from "@tms/shared/city-planner";
import type { Mode } from "../map/sf";
import { cityCard, stopAt, stopKey } from "../ui/city-card";
import { shortSign } from "../ui/departures";
import { clockTime } from "../ui/format";
import { type Group, ahead, choice, groupsOf, isRecent, lineName, linesAt, linesNote, main, modeName, nearestOf, say, sheetOf, soft, under, vehicleWay } from "./explore";
import type { Stop } from "./finder";
import { esc, icon } from "./html";
import { type Other, alongLine, beside, gapText } from "./line";
import { NOTHING, badge, badgeOf } from "./map";
import { recentPlaces } from "./recents";
import type { Page, Screen, View } from "./screens";
import { type Row, ago, bound, byName, clockAndHalf, keptStop } from "./times";

/** How far in the map comes to a vehicle. */
export const BESIDE = 1.85;

export function stopRow(page: Page, stop: Stop, prefix: string): string {
  const id = `${prefix}-${byName(stop)}`, rail = stop.lines.some((l) => page.network.routes.some((r) => r.line === l));
  const shown = page.linesAt(stop);
  return choice(page.act(id, () => page.openStop(stop, id)), rail ? "train" : "east", stop.name, linesNote(shown.length ? shown : linesAt(stop, page.city, page.network, page.fixes)));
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
    return sheetOf(`${page.head(stop.name, under("Station · San Francisco"), true)}${groupsOf(page.linesAt(stop)).map((g) =>
      choice(page.act(`h-k-${g.key}`, () => open(g, `h-k-${g.key}`)), g.key === "bus" ? "east" : "train", g.title, g.sub)).join("") || (page.withoutHidden(stop) ?? "")}${page.offerButton()}${page.noticeRow()}`);
  },
  // Its lines are most of the network, so none stands out.
  scene: ({ stop }) => ({ ...NOTHING, pin: { at: stop, way: "both", label: `${stop.name}, both directions` } }),
  kept: ({ is, stop }) => ({ is, stop: keptStop(stop) }),
});

/** The same time in the short list, the whole line and the button's spoken name. */
function vehicleTime(call: NextStop, bart: boolean, fresh: boolean) {
  const estimate = !call.scheduled && (!call.predicted || bart);
  if (!fresh) {
    const label = call.scheduled ? "Scheduled" : estimate ? "Last estimate" : "Last prediction";
    const clock = clockAndHalf(call.at);
    return { spoken: `${label} ${clock}`, html: `<small>${label}<br>${esc(clock)}</small>` };
  }
  const prefix = estimate ? "~" : "", when = call.minutes ? `${prefix}${call.minutes} min` : "now";
  return {
    spoken: when === "now" ? when : `in ${when.replace("~", "about ")}`,
    html: `<strong>${esc(when)}</strong><small>${esc(prefix + clockTime(call.at))}</small>`,
  };
}

export const vehicleScreen = (page: Page): Screen<View<"vehicle">> => {
  /** The open vehicle, as it last reported. */
  let watched: Page["fixes"][number] | undefined;
  /** Its stops with their times, and the whole line with the others on it. The older map's card says the same. */
  function details(v: View<"vehicle">, fix: Page["fixes"][number], mode: Mode | "bus", next: ReturnType<typeof ahead>, fresh: boolean): string {
    const { network, buses, fixes, city } = page, now = page.now(), { line } = fix, bus = mode === "bus";
    const route = network.routes.find((r) => r.line === line) ?? buses.find((b) => b.line === line);
    const selection = route && followers(route as Parameters<typeof followers>[0], network.stops, fixes.filter((f) => f.line === line && isRecent(f, now)), fix.id, now);
    const model = cityCard({ fix, mode, badge: badgeOf(line, mode), now, next: route || buses.length ? next : undefined, selection, opened: v.opened && fixes.some((f) => f.id === v.opened && isRecent(f, now)) ? v.opened : undefined, following: false });
    const find = (at: Point) => () => {
      if (v.follow) v.loose = true;
      page.find(at);
      page.update();
    };
    const stops = model.stops.map((s, i) => {
      const at = { name: s.name, ...stopAt(s.placeId) }, id = `h-c-${s.placeId}`, time = vehicleTime(next[i]!, mode === "bart", fresh);
      const rideable = fresh && s.rideable;
      return `<li><button class="h-call" ${page.act(id, rideable ? () => page.ride(fix.id, at, id) : find(at))} aria-label="${esc(`${rideable ? `Ride to ${s.name}` : `Find ${s.name} on the map`}, ${time.spoken}`)}"><span>${esc(s.name)}</span>${time.html}</button></li>`;
    });
    const back = model.line?.back;
    return `${back ? `<button class="h-more h-opened" ${page.act("h-opened", () => step(v, back.id))}>${icon("back", 21)}<span>${esc(back.text)}${back.where ? `<small>${esc(back.where)}</small>` : ""}</span></button>` : ""}
      ${model.statusNote ? `<p class="h-copyline">${esc(model.statusNote)}</p>` : ""}
      ${stops.length ? `<h2 class="h-part">Next stops<small>${bus || !fresh ? "Tap one to find it on the map" : model.stops.some((s) => s.rideable) ? "Tap one to ride there" : ""}</small></h2><ol class="h-calling">${stops.join("")}</ol>` : model.noStops ? `<p class="h-none">${esc(model.noStops)}</p>` : ""}
      ${model.footer ? `<p class="h-copyline">${esc(model.footer)}</p>` : ""}${selection?.stops.length ? whole(v, fix, mode, selection, fresh, (id) => id === fix.id ? next : ahead(fixes.find((f) => f.id === id)!, city, network, buses, now), find) : ""}`;
  }
  /** Every stop, in the order that it goes, with the line's other vehicles between the stops where they are. */
  function whole(v: View<"vehicle">, fix: Page["fixes"][number], mode: Mode | "bus", selection: LineSelection, fresh: boolean, calls: (id: string) => ReturnType<typeof ahead>, find: (at: Point) => () => void): string {
    const { fixes } = page, { line } = fix, kind = mode === "bus" ? "bus" : mode === "f" ? "streetcar" : mode === "cable" ? "cable car" : "train", ordered = selection.direction >= 0;
    const list = alongLine(selection, fix, new Map(fixes.map((f) => [f.id, f])), calls), { length } = list;
    const about = mode === "bart", mark = badge({ line, mode });
    /** Another one on the line: where it goes, how far off it is, and a press opens it. */
    const train = (t: Other, prefix: string, look = "") => {
      const id = `${prefix}-${t.id}`, to = t.destination ? `To ${shortSign(t.destination)}` : lineName(line, page.buses), gap = gapText({ side: t.side, gap: fresh ? t.gap : undefined, about: t.about || about });
      return `<button ${look}${page.act(id, () => step(v, t.id))} aria-label="${esc(`${lineName(line, page.buses)} ${kind} ${to.replace(/^T/, "t")}, ${gap.replace("~", "about ")}. Open it`)}">${mark}<span>${esc(to)}<small>${esc(gap)}</small></span>${icon("chevron", 16)}</button>`;
    };
    const near = ordered ? beside(list).map((t) => train(t, "h-b", 'class="h-more" ')).join("") : "";
    const toggle = `${near}<button class="h-all" ${page.act("h-all", () => {
      v.all = !v.all;
      page.update();
      // The list begins at the far end of the line, which can be a long way before the vehicle.
      if (v.all) document.getElementById("h-own")?.scrollIntoView({ block: "center" });
    })} aria-expanded="${!!v.all}"><span>${length === 1 ? "1 stop" : `All ${length} stops`}${ordered ? "" : "<small>Direction unknown</small>"}</span>${icon("chevron", 18)}</button>`;
    if (!v.all) return toggle;
    return `${toggle}<ol class="h-line" aria-label="${ordered ? "Stops in travel order" : "Stops on this line"}" style="--line:${esc(badgeOf(line, mode).bg)}">${list.map(({ stop, call, trains }, i) => {
      const id = `h-s-${i}-${stopKey(stop)}`, time = call && vehicleTime(call, about, fresh);
      return `${ordered ? trains.map((t) => t === "own" ? `<li class="h-train" id="h-own"><div>${mark}<span>This ${kind}</span></div></li>` : `<li class="h-train">${train(t, "h-n")}</li>`).join("") : ""}<li${call || !ordered ? "" : ' class="h-past"'}><button ${page.act(id, find(stop))} aria-label="${esc(`Find ${stop.name} on the map${time ? `, ${time.spoken}` : ""}`)}"><span>${esc(stop.name)}</span>${time?.html ?? ""}</button></li>`;
    }).join("")}</ol>`;
  }
  /** To another on the same line, where the map goes too. The way back is from the first one. */
  function step(v: View<"vehicle">, id: string, there = true) {
    const to = page.fixes.find((f) => f.id === id);
    if (!to) return;
    page.swap({ ...v, id, line: to.line, opened: v.opened ?? v.id });
    if (there) page.close(to, BESIDE);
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
      // A last position stays useful for Follow even when the feed can't give live times.
      const fresh = !!fix && seen && page.fresh.has(fix.line) && page.fixes.includes(fix);
      const age = fix && ago(Math.max(0, now - fix.time)), calls = fix && seen ? ahead(fix, city, network, buses, now) : [], [next] = calls;
      const name = buses.find((b) => b.line === v.line)?.name;
      // Stopping goes back to the map as it was before.
      const press = following ? soft(page.act("h-stop-follow", page.back), "Stop following") : main(page.act("h-follow", () => follow(v)), "Follow vehicle");
      return sheetOf(`${page.head(fix?.destination ? shortSign(fix.destination) : lineName(v.line, buses), under(`${mode}${name ? ` · ${name}` : ""}${age ? ` · ${fresh ? "Position" : "Last position"} ${age}` : ""}`), true)}
        <div class="h-identity">${badge({ line: v.line, mode: by })}<span><b>${fix ? bound(vehicleWay(fix, network, buses)) : esc(lineName(v.line, buses))}</b>${next ? `<small>Next · ${esc(next.name)}</small>` : ""}</span></div>
        <div role="status">${seen ? "" : say("Position unavailable", following ? "Following pauses until this vehicle reports again." : "This vehicle hasn’t reported lately.")}</div>
        ${seen ? press : `${main(page.act("h-retry", page.retry), "Retry")}${following ? press : ""}`}
        ${!page.guest && fix && seen ? details(v, fix, by, calls, fresh) : ""}
        ${page.guest && next ? choice(page.act("h-next-stop", () => page.openStop({ name: next.name, x: next.x, y: next.y }, "h-next-stop")), "train", `View ${next.name}`) : ""}${page.noticeRow()}`);
    },
    scene(v) {
      return { ...NOTHING, only: { id: isRecent(watched, page.now()) ? v.id : "", line: v.line, follow: !!v.follow && !v.loose } };
    },
    // Along the same line it stays one page, whose way back is out of it.
    pressVehicle(v, id) {
      if (id === v.id || page.fixes.find((f) => f.id === id)?.line !== v.line) return false;
      // It is on the map already, which stays as the rider left it.
      step(v, id, false);
      return true;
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
