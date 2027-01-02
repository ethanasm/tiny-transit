// What the free map says: the lines at a stop and where vehicles are, never when they come.
import { liveSeconds } from "@tms/shared";
import type { Calling, Point } from "@tms/shared/city-planner";
import type { CityPlanner } from "../data/city";
import { type BusRoute, type Fix, type Network, modes } from "../map/sf";
import { shortSign } from "../ui/departures";
import { type Icon, esc, icon } from "./html";
import { busCalls, railHeading } from "./routes";
import { type Row, type Way, feedOf, heading, routeDirection, wayFor } from "./times";

type Named = Point & { name: string };
/** The agencies' names for the lines that have one. */
const NAMES: Record<string, string> = {
  F: "F Market & Wharves", J: "J Church", K: "K Ingleside", L: "L Taraval", M: "M Ocean View", N: "N Judah", T: "T Third Street",
  CA: "California Cable Car", PH: "Powell–Hyde Cable Car", PM: "Powell–Mason Cable Car",
  Yellow: "Yellow Line", Blue: "Blue Line", Green: "Green Line", Red: "Red Line", Caltrain: "Caltrain",
};
const AGENCIES = { muni: "Muni", bart: "BART", caltrain: "Caltrain" } as const;
/** Map units, about 120 m: a streetcar stop over a station is part of it. */
const OVER = 10;
const SOUTH = new Set(["Daly City", "SFO Airport", "SFO", "Millbrae"]);

export const lineName = (line: string, buses: readonly BusRoute[]) => {
  const name = NAMES[line] ?? buses.find((b) => b.line === line)?.name;
  return !name ? line : name === line || NAMES[line] ? name : `${line} ${name}`;
};
/** "Streetcar", "BART · Estimated". BART reports no positions, so its trains are placed from its predictions. */
export function modeName({ line, service }: Pick<Fix, "line" | "service">, network: Network): string {
  const mode = network.routes.find((r) => r.line === line)?.mode;
  if (!mode) return line.startsWith("GG:") ? "Golden Gate Transit" : line.startsWith("SM:") ? "SamTrans" : "Muni";
  return [modes[mode], mode === "bart" ? "Estimated" : mode === "train" ? service : ""].filter(Boolean).join(" · ");
}
export const isRecent = (fix: Pick<Fix, "line" | "time"> | undefined, now: number) => !!fix && now - fix.time < liveSeconds(fix.line);

/** The sign that most of a line's vehicles have that way. */
function signOf({ line, mode, direction, destination }: Calling, fixes: readonly Fix[]): string {
  // Which way a train goes is known, and its sign may be for a short trip.
  if (mode !== "bus") return shortSign(destination);
  const signs = new Map<string, number>();
  for (const f of fixes) if (f.line === line && f.destination && f.direction === routeDirection(line, mode, direction)) signs.set(f.destination, (signs.get(f.destination) ?? 0) + 1);
  return shortSign([...signs].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? destination).replaceAll("`", "'");
}
/** Night buses, and buses in place of trains. They are only worth a row while one is out. */
const STAND_IN = /(OWL|BUS)$|^KLM$/;
const inOrder = new Intl.Collator("en", { numeric: true });

/** Every line each way from a stop, in the order that the times are listed in. */
export function linesAt(stop: Named, city: CityPlanner, network: Network, fixes: readonly Fix[]): Row[] {
  const found = city.calling(stop);
  if (found.some((c) => c.mode === "metro" || c.mode === "bart") && !found.some((c) => c.line === "F")) {
    const over = network.stops.filter((s) => s.lines.includes("F") && Math.hypot(s.x - stop.x, s.y - stop.y) <= OVER);
    found.push(...over.flatMap((s) => city.calling(s)).filter((c, i, all) => c.line === "F" && all.findIndex((d) => d.line === "F" && d.direction === c.direction) === i));
  }
  return found.filter((c) => !STAND_IN.test(c.line) || fixes.some((f) => f.line === c.line)).map((c): Row => ({ key: `${c.line}:${c.direction}`, line: c.line, mode: c.mode, sign: signOf(c, fixes), direction: c.direction, times: [] }))
    .sort((a, b) => inOrder.compare(a.line, b.line) || b.direction - a.direction);
}

/** The lines of a station that a rider looks for together. */
export interface Group { key: string; title: string; sub: string; rows: Row[] }
const KINDS: [key: string, title: string][] = [["f", NAMES.F!], ["metro", "Muni Metro"], ["bart", "BART"], ["train", "Caltrain"], ["cable", "Cable cars"], ["bus", "Muni buses"]];
export function groupsOf(rows: readonly Row[]): Group[] {
  return KINDS.flatMap(([key, title]): Group[] => {
    const own = rows.filter((r) => r.mode === key), lines = [...new Set(own.map((r) => r.line))];
    return own.length ? [{ key, title, sub: (lines.length > 1 ? lines : [...new Set(own.map((r) => r.sign))]).join(" · "), rows: own }] : [];
  });
}
export const isStation = (groups: readonly Group[]) => groups.length > 1 && groups.some((g) => g.key === "metro" || g.key === "bart" || g.key === "train");

/** "Muni · 7 Haight-Noriega" for a stop with one line, or its agencies. */
export function stopNote(rows: readonly Row[], buses: readonly BusRoute[]): string {
  const lines = [...new Set(rows.map((r) => r.line))], [only] = lines;
  const agencies = [...new Set(lines.map((l) => AGENCIES[feedOf(l)]))].join(" · ");
  return lines.length === 1 && only !== "Caltrain" ? `${agencies} · ${lineName(only!, buses)}` : agencies;
}
/** "7 · Ocean Beach / Transit Center", "Muni Metro · F · BART". */
export function linesNote(rows: readonly Row[]): string {
  const lines = [...new Set(rows.map((r) => r.line))], groups = groupsOf(rows);
  if (isStation(groups)) return groups.map((g) => g.key === "f" ? "F" : g.title).join(" · ");
  if (lines.length === 1) return `${lines[0]} · ${[...new Set(rows.map((r) => r.sign))].join(" / ")}`;
  return lines.slice(0, 7).join(" · ") + (lines.length > 7 ? "…" : "");
}

type Upcoming = ReturnType<CityPlanner["nextStops"]>;
/** The stops ahead of a vehicle, nearest first. */
export function ahead(fix: Fix, city: CityPlanner, network: Network, buses: readonly BusRoute[], now: number): Upcoming {
  const route = network.routes.find((r) => r.line === fix.line) ?? buses.find((b) => b.line === fix.line);
  return route ? city.nextStops(route as Parameters<CityPlanner["nextStops"]>[0], fix as Parameters<CityPlanner["nextStops"]>[1], now) : [];
}

/** A line's vehicles that have yet to reach the stop, the nearest first. */
export function coming(stop: Named, row: Row, fixes: readonly Fix[], city: CityPlanner, network: Network, buses: readonly BusRoute[], now: number): string[] {
  const way = routeDirection(row.line, row.mode, row.direction);
  return fixes.flatMap((fix) => {
    if (fix.line !== row.line || !isRecent(fix, now)) return [];
    const goes = row.mode === "bart" ? (SOUTH.has(shortSign(fix.destination ?? "")) ? 1 : 0) : fix.direction;
    if (goes !== undefined && goes !== way) return [];
    const call = ahead(fix, city, network, buses, now).find((s) => s.name === stop.name && Math.hypot(s.x - stop.x, s.y - stop.y) < 30);
    return call ? [{ id: fix.id, at: call.at }] : [];
  }).sort((a, b) => a.at - b.at).map((v) => v.id);
}

export function nearestOf(line: string, to: Point, fixes: readonly Fix[], now: number): Fix | undefined {
  const far = (f: Fix) => Math.hypot(f.x - to.x, f.y - to.y);
  return fixes.filter((f) => f.line === line && isRecent(f, now)).sort((a, b) => far(a) - far(b))[0];
}

/** Which way a vehicle goes over the next few blocks. */
export function vehicleWay(fix: Fix, network: Network, buses: readonly BusRoute[]): Way {
  const bus = buses.find((b) => b.line === fix.line);
  const angle = fix.direction === undefined ? undefined
    : bus ? heading(busCalls(bus, fix.direction), { ...fix, name: "" }) : railHeading(network, fix.line, fix.direction, fix);
  return wayFor(angle ?? fix.angle);
}

// ---------- markup ----------
/** What is under a page's title. */
export const under = (text: string) => `<span class="h-fresh">${esc(text)}</span>`;
export const sheetOf = (html: string) => `<div class="h-page">${html}</div>`;
/** `attrs` has the id and what it does. */
export const choice = (attrs: string, mark: Icon, label: string, sub = "") =>
  `<button class="h-choice" ${attrs}>${icon(mark, 21, 2.22)}<span>${esc(label)}${sub ? `<small>${esc(sub)}</small>` : ""}</span>${icon("chevron", 16, 2.22)}</button>`;
export const main = (attrs: string, label: string) => `<button class="h-go" ${attrs}>${esc(label)}</button>`;
export const soft = (attrs: string, label: string) => `<button class="h-go soft" ${attrs}>${esc(label)}</button>`;
export const say = (title: string, text: string) => `<div class="h-say">${icon("info", 22)}<span><b>${esc(title)}</b>${esc(text)}</span></div>`;
