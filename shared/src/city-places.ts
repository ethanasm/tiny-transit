// Coordinates are in the All SF artwork, where relief displaces the ground upwards.
import type { Place, Point } from "./city-planner";
import raw from "../data/city-network.json";
const { grid, rail } = raw;

type Pair = [number, number];
type Edge = [number, number, number, number, number, ...Pair[]];
export const network = raw as unknown as { points: Pair[]; edges: Edge[]; names: string[]; land: Pair[][] };
export const point = ([x, y]: number[]): Point => ({ x: x!, y: y! });
/** Not by `Math.hypot`, which is many times slower. */
export function distance(a: Point, b: Point) {
  const x = b.x - a.x, y = b.y - a.y;
  return Math.sqrt(x * x + y * y);
}
export const interpolate = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

function inside(ring: Pair[], lat: number, lon: number) {
  let hit = false;
  let [a, b] = ring[ring.length - 1]!;
  for (const [x, y] of ring) {
    if ((b > lat) !== (y > lat) && lon < (a - x) * (lat - y) / (b - y) + x) hit = !hit;
    a = x;
    b = y;
  }
  return hit;
}

/** Metres of relief at a point of the map before it is displaced. */
function height(x: number, y: number) {
  const u = x * (grid.cols - 1) / 1500, v = y * (grid.rows - 1) / 1080;
  const i = Math.max(0, Math.min(Math.floor(u), grid.cols - 2)), j = Math.max(0, Math.min(Math.floor(v), grid.rows - 2));
  const k = j * grid.cols + i;
  const row = (a: number) => grid.values[a]! * (1 - u + i) + grid.values[a + 1]! * (u - i);
  return row(k) * (1 - v + j) + row(k + grid.cols) * (v - j);
}

/** Where a coordinate is on the map, or would be past its edges. */
export function project(lat: number, lon: number): Point {
  const x = (lon + 122.526) * 1500 / 0.186, y = (37.84 - lat) * 1080 / 0.141;
  return { x, y: y - height(x, y) * 0.125 };
}

const HIGHEST = grid.values.reduce((a, b) => Math.max(a, b), 0);

/** The coordinate at a point of the map. Relief can put two on one point, where a slope is steep, and this is either. */
export function unproject({ x, y }: Point): { lat: number; lon: number } {
  let low = y, high = y + HIGHEST * 0.125;
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2;
    if (mid - height(x, mid) * 0.125 < y) low = mid;
    else high = mid;
  }
  return { lat: 37.84 - high * 0.141 / 1080, lon: x * 0.186 / 1500 - 122.526 };
}

export function locate(lat: number, lon: number): Place | null {
  if (!(lon >= -122.526 && lon <= -122.34 && lat >= 37.7075 && lat <= 37.84)) return null;
  if (!network.land.some(ring => inside(ring, lat, lon))) return null;
  return { name: "My location", detail: "San Francisco", ...project(lat, lon) };
}

const ordinals = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth"];
const normalize = (s: string) => s.toLowerCase().replace(/[’'.]/g, "").replace(/[^a-z0-9]+/g, " ")
  .replace(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)\b/g, word => {
    const n = ordinals.indexOf(word) + 1;
    return n + (["", "st", "nd", "rd"][n] ?? "th");
  })
  .replace(/\bstreet\b/g, "st").replace(/\bavenue\b/g, "ave").replace(/\bboulevard\b/g, "blvd")
  .replace(/\bdrive\b/g, "dr").replace(/\broad\b/g, "rd").replace(/\bstation\b/g, "").trim();
const streetKeys = network.names.map(normalize);
const points = network.points.map(point);
const places: Place[] = [];
const stationModes = new Map<Place, string[]>();
function stationDetail(modes: string[]) {
  return [...new Set(modes.map(m => m === "bart" ? "BART" : m === "train" ? "Caltrain" : "Muni"))].join(" · ") || "Station";
}
function addPlace(name: string, detail: string, p: Point, modes?: string[]) {
  if (places.some(q => q.name === name && distance(p, q) < 10)) return;
  const place = { name, detail, x: p.x, y: p.y };
  places.push(place);
  if (modes) stationModes.set(place, modes);
}
for (const [name, detail, lat, lon] of [
  ["Ferry Building", "1 Ferry Building", 37.7955, -122.3937],
  ["Union Square", "333 Post St", 37.7879, -122.4075],
  ["SFMOMA", "151 3rd St", 37.7857, -122.401],
  ["Oracle Park", "24 Willie Mays Plaza", 37.7786, -122.3893],
  ["Chase Center", "1 Warriors Way", 37.768, -122.3877],
  ["City Hall", "1 Dr Carlton B Goodlett Pl", 37.7793, -122.4185],
  ["Golden Gate Park", "Music Concourse", 37.7702, -122.4688],
  ["Dolores Park", "19th St & Dolores St", 37.7598, -122.4251],
  ["Pier 39", "Fisherman’s Wharf", 37.8082, -122.4099],
  ["Golden Gate Bridge", "Welcome Center", 37.8077, -122.475],
] as const) {
  const p = locate(lat, lon);
  if (p) addPlace(name, detail, p);
}
for (const s of rail.stops) {
  if (s.name === "Bayshore") continue;
  const lines = new Set(rail.stops.filter(t => t.name === s.name && distance(s, t) < 10).flatMap(t => t.lines));
  const modes = rail.routes.filter(r => lines.has(r.line)).map(r => r.mode);
  addPlace(s.name, stationDetail(modes), s, modes);
}
for (const p of rail.labels) {
  // Artwork label anchors may sit well away from the real entrance.
  if (p.name === p.name.toUpperCase() || p.name === "Bayshore" || places.some(q => q.name === p.name)) continue;
  addPlace(p.name, "San Francisco", p);
}

const intersections = new Map<number, Set<number>>();
for (const [a, b, street] of network.edges) {
  for (const n of [a, b]) {
    if (!intersections.has(n)) intersections.set(n, new Set());
    intersections.get(n)!.add(street);
  }
}

/** Map units: a station or landmark this close, about a block, says more than the street corner. */
const LANDMARK = 12;
/** Further than this from every corner there is no street to name. */
const OFF_STREETS = 40;
/** What to call a point on the map: the station or landmark there, or the nearest street corner. */
export function placeAt(p: Point): Place {
  const nearest = (items: Iterable<Place>, reach: number) => {
    let best: Place | undefined;
    for (const item of items) {
      const gap = distance(p, item);
      if (gap <= reach) {
        best = item;
        reach = gap;
      }
    }
    return best;
  };
  const name = nearest(places, LANDMARK)?.name ?? nearest(corners(), OFF_STREETS)?.name;
  return { name: name ?? "here", detail: "San Francisco", x: p.x, y: p.y };
}
let named: Place[] | undefined;
function corners() {
  return named ??= [...intersections].flatMap(([n, streets]) => {
    const [a, b] = [...streets].map(s => network.names[s]!).filter(name => !name.startsWith("Unnamed"));
    return a && b ? [{ name: `${a} & ${b}`, detail: "San Francisco", ...points[n]! }] : [];
  });
}

function streetSearch(query: string): Place[] {
  const parts = query.split(/&|\/|\bat\b|\band\b/i);
  const out: Place[] = [];
  const add = (name: string, p: Point, detail: string) => {
    if (!out.some(o => o.name === name)) out.push({ name, detail, ...p });
  };
  if (parts.length === 2) {
    const [left, right] = parts.map(normalize);
    if (!left || !right) return [];
    for (const [n, streets] of intersections) {
      const a = [...streets].find(s => streetKeys[s]!.startsWith(left));
      const b = [...streets].find(s => s !== a && streetKeys[s]!.startsWith(right));
      if (a !== undefined && b !== undefined) add(network.names[a] + " & " + network.names[b], points[n]!, "San Francisco");
      if (out.length >= 8) break;
    }
  } else {
    const address = /^(\d+) (.+)$/.exec(normalize(query));
    if (!address) return [];
    const number = Number(address[1]);
    for (const [a, b, street, low, high] of network.edges) {
      if (!low || low > number || high < number || !streetKeys[street]!.startsWith(address[2]!)) continue;
      const t = (number - low) / Math.max(1, high - low);
      add(number + " " + network.names[street], interpolate(points[a]!, points[b]!, t), "Approximate address · SF");
      if (out.length >= 8) break;
    }
  }
  return out;
}

// What stations are called on signs and by the agencies, where the map's name is shorter.
const official: Record<string, string[]> = {
  Powell: ["Powell Street"], Montgomery: ["Montgomery Street"], Castro: ["Castro Street"], Church: ["Church Street"],
  "Van Ness": ["Van Ness Avenue"], "Civic Center": ["Civic Center/UN Plaza", "UN Plaza"],
  "4th & King": ["San Francisco Caltrain", "SF Caltrain", "Caltrain/Ballpark", "Caltrain Depot"],
  "SF Zoo": ["San Francisco Zoo"], "Yerba Buena/Moscone": ["Moscone Center"],
  "Ocean Ave/CCSF Pedestrian Bridge": ["City College", "City College of San Francisco", "CCSF"],
};
const agencyModes: Record<string, (mode: string) => boolean> = {
  bart: m => m === "bart", caltrain: m => m === "train", muni: m => m !== "bart" && m !== "train",
};
const index = places.map(place => ({
  place, keys: [place.name, ...(stationModes.has(place) ? official[place.name] ?? [] : [])].map(normalize), detail: normalize(place.detail),
}));
/** Every word of the query starts a word of the name, in any order: "16th mission", "Market & Powell". */
function hasWords(key: string, words: string[]) {
  const own = key.split(" ");
  return words.length > 1 && words.every(w => own.some(o => o.startsWith(w)));
}
/** The query without the city, state, ZIP and country that a copied address ends with. */
function withoutCity(query: string) {
  return query.trim().replace(/\s+/g, " ").replace(/,? (?:usa|united states)$/i, "").replace(/,? 94\d{3}(?:-\d{4})?$/, "")
    .replace(/,? (?:san francisco|sf)(?:,? (?:ca|california))?$/i, "");
}
/** What says where in the building an address is: ", Apt 4", " #600", " (5th Floor)". "FL" alone, or before a ZIP, is Florida. */
const unit = new RegExp("(?:" + [
  String.raw`[, (]{1,3}(?:apartment|apt|unit|suite|ste|floor|fl(?!(?:\.? \d{5}(?:-\d{4})?)?$)|room|rm)(?:\b\.?[ #]{0,3}|(?=\d))[a-z0-9-]*`,
  String.raw`[, (]{0,3}# ?[a-z0-9-]+`,
  String.raw`[, (]{1,3}(?:\d+(?:st|nd|rd|th)|${ordinals.join("|")}) (?:floor|fl)`,
].join("|") + "){1,2}$", "i");
export function search(query: string, excludedModes: readonly string[] = []): Place[] {
  const text = withoutCity(query);
  const found = find(text, excludedModes);
  if (found.length) return found;
  // Only when nothing has the whole text, as "100 Fl" may be on its way to Florida St.
  const building = text.replace(/[.,) ]{1,4}$/, "").replace(unit, "");
  return building !== text && /^\d+ ./.test(building) ? find(withoutCity(building), excludedModes) : [];
}
function find(text: string, excludedModes: readonly string[]): Place[] {
  const key = normalize(text);
  // A filtered station is still a valid walking endpoint. Match a service
  // name only if that service remains visible in the result.
  const choices = excludedModes.length ? index.map(item => {
    const modes = stationModes.get(item.place);
    if (!modes) return item;
    const detail = stationDetail(modes.filter(mode => !excludedModes.includes(mode)));
    return { ...item, detail: normalize(detail), place: { ...item.place, detail } };
  }) : index;
  if (!key) return text ? [] : choices.slice(0, 8).map(p => p.place);
  function named(key: string, items = choices) {
    const words = key.split(" ").filter(w => w !== "and" && w !== "at");
    const rank = (p: typeof index[number]) => Math.min(...p.keys.map(k =>
      k === key ? 0 : k.startsWith(key) ? 1 : k.includes(key) ? 2 : hasWords(k, words) ? 3 : p.detail.includes(key) ? 4 : 5));
    return items.map(p => ({ p, rank: rank(p) })).filter(r => r.rank < 5).sort((a, b) => a.rank - b.rank).map(r => r.p.place);
  }
  let sorted = named(key);
  // "Powell BART": the agency's own stations of that name.
  const [, name, agency] = /^(.+) (bart|muni|caltrain)$/.exec(key) ?? [];
  if (!sorted.length && name && agency) {
    sorted = named(name, choices.filter((_, i) =>
      stationModes.get(index[i]!.place)?.some(m => agencyModes[agency]!(m) && !excludedModes.includes(m))));
  }
  const addresses = streetSearch(text);
  return [...sorted.slice(0, 3), ...addresses.filter(p => !sorted.some(q => p.name === q.name)), ...sorted.slice(3)].slice(0, 10);
}
