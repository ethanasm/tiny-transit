// The Overpass query behind the underground shapes in static.json, and its cached response.
//
// GTFS draws the Muni Metro and BART subways as coarse polylines: straight chords across blocks to
// the Duboce portal, hard kinks where the T leaves Market for 4th St. OpenStreetMap maps every
// subway track (railway=subway or light_rail with tunnel=yes), so build-static.ts map-matches each
// underground stretch to those tracks and rounds its corners (smooth.ts).
//
// One query: every Muni and BART rail (subway, light rail, tram) in TUNNEL_BOX, tunnel or not, and
// the streets beside them. The surface rails are there so the portals can be found (a portal is
// where a tunnel rail meets a surface one); the streets so the band can be drawn under the middle
// of the street a subway runs under (OSM draws the Muni and BART subways side by side under
// Market, though they are stacked). The response is trimmed to the tags the build reads and cached in
// tools/osm/cache/tunnels.json, which is committed, so tests and rebuilds never touch the network.
// Fetch again only to refresh the data, and then once: Overpass is a shared, free service.
//
//   npx tsx tools/osm/tunnels.ts --fetch
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { LatLon } from "../../shared/src/contract";
import { OVERPASS_URL, type OsmNode, type OsmWay, type OverpassResponse } from "./overpass";
import { trimResponse } from "./routes";

/** Generic, names the tool only. */
export const TUNNELS_USER_AGENT = "tiny-transit-build-static/1.0 (one-off map data build)";
export const TUNNELS_CACHE_URL = new URL("./cache/tunnels.json", import.meta.url);

/**
 * South, west, north, east. The wider map (Castro to the bay, the Embarcadero to the Bay Bridge)
 * with room to spare: the Twin Peaks tunnel past Castro, the Sunset Tunnel to Cole St, the Central
 * Subway to its portal on 4th St and BART down Mission past 16th St.
 */
export const TUNNEL_BOX: [number, number, number, number] = [37.75, -122.452, 37.803, -122.38];

/** Rails a Muni Metro or BART train runs on. Caltrain (railway=rail) is left out. */
export const TUNNEL_RAILWAYS = ["subway", "light_rail", "tram"];

/** Streets a subway may run under; the band is drawn under their middle. */
export const STREET_HIGHWAYS = ["trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "living_street", "busway", "pedestrian"];
/** Streets within this distance of a rail are fetched. */
export const STREET_AROUND_METRES = 40;

export function tunnelsQuery(box = TUNNEL_BOX): string {
  return [
    "[out:json][timeout:180];",
    `way["railway"~"^(${TUNNEL_RAILWAYS.join("|")})$"](${box.join(",")})->.rails;`,
    `way(around.rails:${STREET_AROUND_METRES})["highway"~"^(${STREET_HIGHWAYS.join("|")})$"]->.streets;`,
    "(.rails; .streets;)->.ways;",
    ".ways out body;",
    "node(w.ways);",
    "out skel;",
  ].join("\n");
}

const underground = (t: Record<string, string>) =>
  t.tunnel === "yes" || (Number(t.layer ?? 0) < 0 && (t.tunnel ?? "no") !== "building_passage");

/**
 * Tunnel portals: the nodes where a running rail in a tunnel (not a crossover or siding) meets one
 * on the surface. In travel order of the elements, so the result is deterministic.
 */
export function portals(osm: OverpassResponse): LatLon[] {
  const nodes = new Map<number, OsmNode>();
  for (const e of osm.elements) if (e.type === "node") nodes.set(e.id, e);
  const ways = osm.elements.filter((e): e is OsmWay => e.type === "way" && !!e.tags?.railway);
  const surfaceNodes = new Set<number>();
  for (const w of ways) if (!underground(w.tags!)) for (const n of w.nodes) surfaceNodes.add(n);
  const out: LatLon[] = [];
  const seen = new Set<number>();
  for (const w of ways) {
    if (!underground(w.tags!) || /^(crossover|siding|yard|spur)$/.test(w.tags!.service ?? "")) continue;
    for (const id of [w.nodes[0]!, w.nodes[w.nodes.length - 1]!]) {
      const nd = nodes.get(id);
      if (!nd || seen.has(id) || !surfaceNodes.has(id)) continue;
      seen.add(id);
      out.push({ lat: nd.lat, lon: nd.lon });
    }
  }
  return out;
}

export function readTunnelsCache(url: URL = TUNNELS_CACHE_URL): OverpassResponse | null {
  if (!existsSync(url)) return null;
  return JSON.parse(readFileSync(url, "utf8")) as OverpassResponse;
}

/** One POST to Overpass, no retries. Writes the trimmed response to the cache. */
export async function fetchTunnelsOnce(query = tunnelsQuery(), url: URL = TUNNELS_CACHE_URL): Promise<OverpassResponse> {
  const res = await fetch(OVERPASS_URL, {
    method: "POST",
    headers: { "User-Agent": TUNNELS_USER_AGENT, "Content-Type": "application/x-www-form-urlencoded" },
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

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes("--fetch")) {
  fetchTunnelsOnce().then(
    (r) => console.log(`fetched ${r.elements.length} OSM elements (${r.osm3s?.timestamp_osm_base}) into tools/osm/cache/tunnels.json`),
    (err) => {
      console.error(err);
      process.exit(1);
    },
  );
}
