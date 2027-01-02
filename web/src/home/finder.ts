// The stops and lines that the search finds.
import type { Point } from "@tms/shared/city-planner";
import type { BusRoute, Network } from "../map/sf";
import { SF, SF_SOUTH } from "../map/sf";

export interface Stop extends Point { name: string; lines: string[] }

const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f’'.]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
/** Map units. The two sides of a street are one stop. */
const SAME = 30;
/** A stop's board has the trains of the platforms with its name that are this close. */
const PLATFORMS = 20;
/** One with a rail stop's name this close to it is on that stop's board. */
const CORNER = 8;

/** Every stop on the map with the lines that call there, rail first. */
export function allStops(rail: Network, buses: readonly BusRoute[]): Stop[] {
  const stops: Stop[] = rail.stops.map(({ name, x, y, lines }) => ({ name, x, y, lines: [...lines] }));
  const byName = new Map<string, Stop[]>();
  for (const s of stops) byName.set(s.name, [...byName.get(s.name) ?? [], s]);
  for (const { line, stops: calls } of buses) {
    // Other agencies' buses have no times to show.
    if (line.includes(":")) continue;
    for (const { name, x, y, variant } of calls ?? []) {
      if (variant) continue;
      const own = byName.get(name) ?? [];
      const at = own.filter((s) => Math.hypot(s.x - x, s.y - y) <= CORNER);
      if (!at.length) {
        const stop = { name, x, y, lines: [line] };
        stops.push(stop);
        byName.set(name, [...own, stop]);
      }
      for (const s of at) if (!s.lines.includes(line)) s.lines.push(line);
    }
  }
  return stops.filter((s) => s.x >= 0 && s.x <= SF.width && s.y >= 0 && s.y <= SF_SOUTH);
}

export class Finder {
  private readonly entries: { stop: Stop; words: string[]; lines: Set<string> }[];

  constructor(stops: readonly Stop[], names: ReadonlyMap<string, string> = new Map()) {
    this.entries = stops.map((stop) => ({
      stop, words: fold(stop.name).split(" "),
      lines: new Set(stop.lines.flatMap((l) => [l, names.get(l) ?? l]).map(fold)),
    }));
  }

  /** Every word has to start one of a stop's words, or be one of its lines. A stop with just that name comes first, then the nearest. */
  find(query: string, near: Point = { x: 750, y: 540 }, limit = 30): Stop[] {
    const words = fold(query).split(" ").filter((w) => w && w !== "and");
    if (!words.length) return [];
    const whole = words.join(" ");
    const ranked = this.entries.flatMap(({ stop, words: own, lines }) => {
      const line = lines.has(whole);
      if (!line && !words.every((w) => lines.has(w) || own.some((o) => o.startsWith(w)))) return [];
      return [{ stop, rank: own.join(" ") === fold(query) ? 0 : line ? 1 : own[0]!.startsWith(words[0]!) ? 2 : 3, far: Math.hypot(stop.x - near.x, stop.y - near.y) }];
    }).sort((a, b) => a.rank - b.rank || a.far - b.far);
    const out: Stop[] = [];
    for (const { stop } of ranked) {
      const far = (s: Point) => Math.hypot(s.x - stop.x, s.y - stop.y);
      if (out.some((s) => s.name === stop.name && far(s) < SAME)) continue;
      const platforms = this.entries.filter((e) => e.stop.name === stop.name && far(e.stop) <= PLATFORMS);
      out.push({ ...stop, lines: [...new Set([stop, ...platforms.map((e) => e.stop)].flatMap((s) => s.lines))] });
      if (out.length === limit) break;
    }
    return out;
  }
}
