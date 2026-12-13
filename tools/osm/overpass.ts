// The one Overpass query behind lanes.json, and the cached response it was answered with.
//
// The area is a buffer around the corridor's streets (Market, Church, Duboce, and Mission down to
// 16th St), taken from the shapes in shared/data/static.json. The response is cached in
// tools/osm/cache/ and committed, so tests and rebuilds never touch the network. Fetch again only
// to refresh the data, and then once: Overpass is a shared, free service.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { StaticData } from "../../shared/src/contract";
import type { Pt } from "../../shared/src/geo";
import { metresBetween } from "../../shared/src/project";

export const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
/** Generic, names the tool only. */
export const USER_AGENT = "tiny-transit-build-lanes/1.0 (one-off map data build)";
/** Roads within this distance of a corridor street are kept. */
export const BUFFER_METRES = 150;
export const CACHE_URL = new URL("./cache/overpass.json", import.meta.url);

/** Road classes a car (or a bus) may drive. Service roads and alleys are left out on purpose. */
export const HIGHWAYS = [
  "trunk",
  "primary",
  "secondary",
  "tertiary",
  "unclassified",
  "residential",
  "living_street",
  "trunk_link",
  "primary_link",
  "secondary_link",
  "tertiary_link",
  "busway",
];

export interface OsmNode {
  type: "node";
  id: number;
  lat: number;
  lon: number;
  tags?: Record<string, string>;
}
export interface OsmWay {
  type: "way";
  id: number;
  nodes: number[];
  tags?: Record<string, string>;
}
export interface OsmRelation {
  type: "relation";
  id: number;
  members: { type: "node" | "way" | "relation"; ref: number; role: string }[];
  tags?: Record<string, string>;
}
export type OsmElement = OsmNode | OsmWay | OsmRelation;
export interface OverpassResponse {
  osm3s?: { timestamp_osm_base?: string };
  elements: OsmElement[];
}

/** Drop vertices closer than `minGap` metres to the last kept one (the shapes are already sparse). */
function thin(points: Pt[], minGap: number): Pt[] {
  const out: Pt[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || metresBetween({ lat: last[0], lon: last[1] }, { lat: p[0], lon: p[1] }) >= minGap) out.push(p);
  }
  const end = points[points.length - 1];
  if (end && out[out.length - 1] !== end) out.push(end);
  return out;
}

/**
 * The corridor streets as polylines:
 * - Market St from the Embarcadero to Castro: the F's street shape, cut where it turns north
 *   onto The Embarcadero (the corridor's east end, 37.7945, -122.3948).
 * - Church St from Market to the box edge: the J's street shape.
 * - Duboce Ave from Church to the box edge: the N's shapes inbound up to its first street one.
 * - Mission St from Civic Center to 16th St: the BART shape south of Civic Center station.
 */
export function corridorSpines(data: StaticData): Pt[][] {
  const shape = (id: string): Pt[] => {
    const s = data.shapes.find((x) => x.id === id);
    if (!s) throw new Error(`static.json has no shape ${id}`);
    return s.points as Pt[];
  };
  const civic = data.places.find((p) => p.id === "civic-center");
  if (!civic) throw new Error("static.json has no civic-center place");
  const market = shape("muni:F:inbound:0").filter((p) => p[0] <= 37.7948 && p[1] <= -122.3946);
  const church = shape("muni:J:inbound:0");
  // The N inbound up to its first street stretch: out of the Sunset Tunnel at the box edge, then
  // Duboce Park and Duboce Ave to Church (the area the cached query was made for).
  const nInbound = data.shapes
    .filter((x) => x.agency === "muni" && x.line === "N" && x.direction === "inbound")
    .sort((a, b) => a.seq - b.seq);
  const firstStreet = nInbound.findIndex((x) => x.level === "street");
  if (firstStreet < 0) throw new Error("static.json has no N street shape");
  const duboce = nInbound.slice(0, firstStreet + 1).flatMap((x) => x.points as Pt[]);
  const mission = shape("bart:Green:inbound:0").filter((p) => p[0] <= civic.lat + 0.0005);
  return [market, church, duboce, mission].map((s) => thin(s, 30));
}

export function overpassQuery(spines: Pt[][], buffer = BUFFER_METRES): string {
  const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
  const hw = `^(${HIGHWAYS.join("|")})$`;
  const clauses = spines
    .map((s) => `  way["highway"~"${hw}"](around:${buffer},${s.map((p) => `${r6(p[0])},${r6(p[1])}`).join(",")});`)
    .join("\n");
  return [
    "[out:json][timeout:120];",
    "(",
    clauses,
    ")->.roads;",
    ".roads out body;",
    "node(w.roads);",
    "out body;",
    "rel(bw.roads)[type=restriction];",
    "out body;",
  ].join("\n");
}

export function readCache(url: URL = CACHE_URL): OverpassResponse {
  return JSON.parse(readFileSync(url, "utf8")) as OverpassResponse;
}

/** One POST to Overpass, no retries. Writes the raw response to the cache. */
export async function fetchOnce(query: string, url: URL = CACHE_URL): Promise<OverpassResponse> {
  const res = await fetch(OVERPASS_URL, {
    method: "POST",
    headers: { "User-Agent": USER_AGENT, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ data: query }).toString(),
  });
  if (!res.ok) throw new Error(`Overpass answered ${res.status} ${res.statusText}; not retrying`);
  const text = await res.text();
  const parsed = JSON.parse(text) as OverpassResponse;
  if (!Array.isArray(parsed.elements) || parsed.elements.length === 0) throw new Error("Overpass returned no elements");
  const dir = new URL("./", url);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(url, text);
  return parsed;
}
