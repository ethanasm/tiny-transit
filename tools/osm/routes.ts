// The Overpass query behind the street route shapes in static.json, and its cached response.
//
// GTFS street shapes are coarse (the Powell cable car shape is nine points and cuts across the
// Flood Building), so build-static.ts map-matches every street-running stretch to OpenStreetMap:
// roads for buses, rails for the cable cars, the F and the Metro where it runs on the street. This
// query fetches those roads and rails in 100 m grid cells within ROUTE_BUFFER_METRES of the GTFS
// street stretches.
//
// The response is trimmed to the tags the matcher reads and cached in tools/osm/cache/routes.json,
// which is committed, so tests and rebuilds never touch the network. Fetch again only to refresh
// the data, and then once: Overpass is a shared, free service.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Pt } from "../../shared/src/geo";
import { fromMetres, metresBetween, toMetres } from "../../shared/src/project";
import { OVERPASS_URL, type OsmElement, type OverpassResponse } from "./overpass";

/** Generic, names the tool only. */
export const ROUTES_USER_AGENT = "tiny-transit-build-static/1.0 (one-off map data build)";
/** Roads and rails within this distance of a GTFS street stretch are fetched. */
export const ROUTE_BUFFER_METRES = 80;
export const ROUTES_CACHE_URL = new URL("./cache/routes.json", import.meta.url);

/** Roads a bus may use. Service roads count (terminals, the Transbay ramps); parking aisles and driveways don't. */
export const BUS_HIGHWAYS = [
  "motorway",
  "trunk",
  "primary",
  "secondary",
  "tertiary",
  "unclassified",
  "residential",
  "living_street",
  "motorway_link",
  "trunk_link",
  "primary_link",
  "secondary_link",
  "tertiary_link",
  "busway",
  "service",
];
/** Rails a Muni streetcar, light rail train or cable car runs on. */
export const RAILWAYS = ["tram", "light_rail", "rail", "narrow_gauge", "subway"];

/** The only tags the matcher reads; everything else is dropped from the cache. */
const KEEP_TAGS = new Set([
  "highway",
  "railway",
  "service",
  "oneway",
  "oneway:bus",
  "oneway:psv",
  "junction",
  "tunnel",
  "bridge",
  "covered",
  "layer",
  "name",
  "tram",
  "usage",
]);

/** Grid cell size for the query area. */
const CELL_METRES = 100;
const GRID_ORIGIN = { lat: 37.778, lon: -122.415 };

/** Splits long segments so no two consecutive points are farther apart than `step` metres. */
function densify(points: Pt[], step: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const prev = points[i - 1];
    if (prev) {
      const d = metresBetween({ lat: prev[0], lon: prev[1] }, { lat: p[0], lon: p[1] });
      const n = Math.floor(d / step);
      for (let k = 1; k <= n; k++) {
        const t = k / (n + 1);
        out.push([prev[0] + (p[0] - prev[0]) * t, prev[1] + (p[1] - prev[1]) * t]);
      }
    }
    out.push(p);
  }
  return out;
}

/**
 * The query area as boxes [south, west, north, east]: the 100 m grid cells the stretches pass
 * through, grown by enough cells to cover `buffer`, merged into row runs and then into boxes of
 * identical runs on consecutive rows. Deterministic for the same stretches.
 */
export function queryBoxes(stretches: Pt[][], buffer = ROUTE_BUFFER_METRES): [number, number, number, number][] {
  const toCell = (p: Pt) => {
    const m = toMetres(GRID_ORIGIN, { lat: p[0], lon: p[1] });
    return [Math.floor(m.e / CELL_METRES), Math.floor(m.n / CELL_METRES)] as const;
  };
  const grow = Math.ceil(buffer / CELL_METRES);
  const cells = new Set<string>();
  for (const s of stretches) {
    for (const p of densify(s, CELL_METRES / 4)) {
      const [cx, cy] = toCell(p);
      for (let dx = -grow; dx <= grow; dx++) for (let dy = -grow; dy <= grow; dy++) cells.add(`${cx + dx},${cy + dy}`);
    }
  }
  const rows = new Map<number, number[]>();
  for (const k of cells) {
    const [x, y] = k.split(",").map(Number) as [number, number];
    rows.set(y, [...(rows.get(y) ?? []), x]);
  }
  // Row runs: [x0, x1] inclusive, per row.
  const runsByRow = new Map<number, [number, number][]>();
  for (const [y, xs] of rows) {
    xs.sort((a, b) => a - b);
    const runs: [number, number][] = [];
    for (const x of xs) {
      const last = runs[runs.length - 1];
      if (last && x === last[1] + 1) last[1] = x;
      else runs.push([x, x]);
    }
    runsByRow.set(y, runs);
  }
  // Stack identical runs on consecutive rows into one box.
  const boxes: [number, number, number, number][] = []; // x0, y0, x1, y1 in cells
  const open = new Map<string, [number, number, number, number]>();
  for (const y of [...runsByRow.keys()].sort((a, b) => a - b)) {
    const seen = new Set<string>();
    for (const [x0, x1] of runsByRow.get(y)!) {
      const k = `${x0},${x1}`;
      seen.add(k);
      const box = open.get(k);
      if (box && box[3] === y - 1) box[3] = y;
      else {
        if (box) boxes.push(box);
        open.set(k, [x0, y, x1, y]);
      }
    }
    for (const [k, box] of open) if (!seen.has(k) && box[3] < y) (boxes.push(box), open.delete(k));
  }
  boxes.push(...open.values());
  const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
  return boxes
    .map(([x0, y0, x1, y1]) => {
      const sw = fromMetres(GRID_ORIGIN, x0 * CELL_METRES, y0 * CELL_METRES);
      const ne = fromMetres(GRID_ORIGIN, (x1 + 1) * CELL_METRES, (y1 + 1) * CELL_METRES);
      return [r6(sw.lat), r6(sw.lon), r6(ne.lat), r6(ne.lon)] as [number, number, number, number];
    })
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

/**
 * Roads and rails in the boxes around the stretches. Ways in tunnels are fetched too: the matcher
 * leaves them out, and they show where a line goes underground.
 */
export function routesQuery(stretches: Pt[][], buffer = ROUTE_BUFFER_METRES): string {
  const hw = `^(${BUS_HIGHWAYS.join("|")})$`;
  const rw = `^(${RAILWAYS.join("|")})$`;
  const clauses = queryBoxes(stretches, buffer).flatMap((b) => [
    `  way["highway"~"${hw}"]["service"!~"^(parking_aisle|driveway|drive-through)$"](${b.join(",")});`,
    `  way["railway"~"${rw}"](${b.join(",")});`,
  ]);
  return ["[out:json][timeout:180];", "(", ...clauses, ")->.ways;", ".ways out body;", "node(w.ways);", "out skel;"].join("\n");
}

/** Keeps the matcher's tags and the elements' order, so the cache diffs cleanly. */
export function trimResponse(r: OverpassResponse): OverpassResponse {
  const elements: OsmElement[] = r.elements.map((e) => {
    if (e.type === "node") return { type: "node", id: e.id, lat: e.lat, lon: e.lon };
    if (e.type !== "way") return e;
    const tags: Record<string, string> = {};
    for (const [k, v] of Object.entries(e.tags ?? {})) if (KEEP_TAGS.has(k)) tags[k] = v;
    return { type: "way", id: e.id, nodes: e.nodes, tags };
  });
  return { osm3s: { timestamp_osm_base: r.osm3s?.timestamp_osm_base }, elements };
}

export function readRoutesCache(url: URL = ROUTES_CACHE_URL): OverpassResponse | null {
  if (!existsSync(url)) return null;
  return JSON.parse(readFileSync(url, "utf8")) as OverpassResponse;
}

/** One POST to Overpass, no retries. Writes the trimmed response to the cache. */
export async function fetchRoutesOnce(query: string, url: URL = ROUTES_CACHE_URL): Promise<OverpassResponse> {
  const res = await fetch(OVERPASS_URL, {
    method: "POST",
    headers: { "User-Agent": ROUTES_USER_AGENT, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ data: query }).toString(),
  });
  if (!res.ok) throw new Error(`Overpass answered ${res.status} ${res.statusText}; not retrying`);
  const parsed = JSON.parse(await res.text()) as OverpassResponse;
  if (!Array.isArray(parsed.elements) || parsed.elements.length === 0) throw new Error("Overpass returned no elements");
  const trimmed = trimResponse(parsed);
  const dir = new URL("./", url);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  // One element per line: a refresh shows up as a readable diff.
  writeFileSync(
    url,
    `{"osm3s":${JSON.stringify(trimmed.osm3s)},"elements":[\n${trimmed.elements.map((e) => JSON.stringify(e)).join(",\n")}\n]}\n`,
  );
  return trimmed;
}
