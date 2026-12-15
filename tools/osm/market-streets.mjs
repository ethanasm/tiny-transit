// Build the labels from the checked-in OpenStreetMap extract (© OpenStreetMap
// contributors, ODbL). Run with node tools/osm/market-streets.mjs.
import { readFileSync, writeFileSync } from "node:fs";
const { elements } = JSON.parse(readFileSync(new URL("cache/routes.json", import.meta.url)));
const nodes = new Map(elements.filter((e) => e.type === "node").map((n) => [n.id, n]));
const roads = elements.filter((e) => e.tags?.highway && e.tags.name && e.nodes);
const market = new Set(roads.filter((e) => e.tags.name === "Market Street").flatMap((e) => e.nodes));

// Priority order also breaks ties at multi-way intersections. The two sides of
// Market often have different names. Keep just one label per named street.
const streets = [
  ...Array.from({ length: 12 }, (_, i) => i + 1 + (["st", "nd", "rd"][i] ?? "th") + " St"),
  "Main St",
  "Drumm St",
  "Beale St",
  "Davis St",
  "Fremont St",
  "Front St",
  "Bush St",
  "Montgomery St",
  "New Montgomery St",
  "Kearny St",
  "Stockton St",
  "Taylor St",
  "Jones St",
  "Van Ness Ave",
  "S Van Ness Ave",
  "Gough St",
  "Valencia St",
  "Duboce Ave",
  "Church St",
  "Castro St",
  "Steuart St",
  "Spear St",
  "Pine St",
  "Sutter St",
  "Geary St",
  "O'Farrell St",
  "Cyril Magnin St",
  "Turk St",
  "Mason St",
  "Golden Gate Ave",
  "McAllister St",
  "Hyde St",
  "Larkin St",
  "Polk St",
  "Fell St",
  "Franklin St",
  "Haight St",
  "Octavia Blvd",
  "Laguna St",
  "Guerrero St",
  "Dolores St",
  "14th St",
  "15th St",
  "Sanchez St",
  "16th St",
  "Noe St",
  "Diamond St",
  "Eureka St",
];
function label(name) {
  const edges = new Map();
  for (const road of roads) {
    const short = road.tags.name
      .replace(/ Street$/, " St")
      .replace(/ Avenue$/, " Ave")
      .replace(/ Boulevard$/, " Blvd")
      .replace(/^South /, "S ");
    if (short !== name) continue;
    road.nodes.forEach((id, i, a) => {
      if (!edges.has(id)) edges.set(id, new Set());
      if (i) edges.get(id).add(a[i - 1]);
      if (i + 1 < a.length) edges.get(id).add(a[i + 1]);
    });
  }
  // Walk out of the intersection so a traffic island or a short turn lane
  // doesn't set the direction. Keep the arm with the most clear street.
  let best;
  for (const start of edges.keys()) {
    if (!market.has(start)) continue;
    const { lat, lon } = nodes.get(start);
    function walk(id, seen) {
      if (seen.has(id) || seen.size > 30) return;
      const n = nodes.get(id);
      const dist = Math.hypot((n.lat - lat) * 110540, (n.lon - lon) * 88000);
      if (dist >= 38) {
        const score = Math.abs(dist - 50);
        if (!best || score < best.score) best = { score, name, lat, lon, end: { lat: n.lat, lon: n.lon } };
        return;
      }
      const visited = new Set([...seen, id]);
      for (const next of edges.get(id)) if (!market.has(next)) walk(next, visited);
    }
    walk(start, new Set());
  }
  if (!best) throw new Error("No Market crossing for " + name);
  const { score, ...record } = best;
  return record;
}
const rows = streets.map((name, i) => ({ ...label(name), minScale: i < streets.indexOf("Steuart St") ? 0.4 : 0.72 }));
writeFileSync(
  new URL("../../shared/data/market-streets.json", import.meta.url),
  "[\n" + rows.map((r) => "  " + JSON.stringify(r)).join(",\n") + "\n]\n",
);
