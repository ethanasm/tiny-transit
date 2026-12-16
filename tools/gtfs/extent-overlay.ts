// Draws the corridor data over the map, as an SVG in the map's own pixels: the art that exists
// (its coarsest tiles), the extent the next art will cover, the route shapes and the recorded
// vehicles. For checking that data and art line up before the art for a new area lands.
//
//   npx tsx tools/gtfs/extent-overlay.ts out.svg
//
// Open the SVG in a browser on this machine (it points at the tiles under web/public/lidar by file URL).
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { LatLon, MapManifest, Shape, Snapshot, StaticData } from "../../shared/src/contract";
import { project } from "../../shared/src/project";
import { isTransbayTube } from "../../shared/src/tube";
import { MAP_EXTENT, TRANSBAY_TUBE } from "./corridor";

const root = new URL("../../", import.meta.url);
const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, root), "utf8")) as T;

/** What the overlay picks out; every other shape is drawn thin and grey. Widths are map px. */
const STYLE = {
  other: { stroke: "#5b6470", width: 5, opacity: 0.45 },
  fStreet: { stroke: "#b8860b", width: 12, opacity: 0.9 },
  metro: { stroke: "#7a3fc4", width: 14, opacity: 0.9 },
  bart: { stroke: "#d4a900", width: 18, opacity: 1 },
  nStreet: { stroke: "#005b95", width: 22, opacity: 1 },
  tube: { stroke: "#e2231a", width: 22, opacity: 1 },
};
type Kind = keyof typeof STYLE;

function kindOf(s: Shape): Kind {
  if (isTransbayTube(s)) return "tube";
  if (s.agency === "bart") return "bart";
  if (s.level === "metro") return "metro";
  if (s.line === "N") return "nStreet";
  if (s.line === "F") return "fStreet";
  return "other";
}

export function extentOverlay(m: MapManifest, data: StaticData, snapshot: Snapshot, tileBase: string): string {
  const px = (p: LatLon) => project(m, p);
  const path = (pts: { x: number; y: number }[], close = false) =>
    pts.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ") + (close ? " Z" : "");

  // The view: the art that exists and the planned extent, with room for labels.
  const corners = Object.values(MAP_EXTENT).flat().map(px);
  const pad = 600;
  const x0 = Math.min(0, ...corners.map((c) => c.x)) - pad;
  const y0 = Math.min(0, ...corners.map((c) => c.y)) - pad;
  const x1 = Math.max(m.width, ...corners.map((c) => c.x)) + pad;
  const y1 = Math.max(m.height, ...corners.map((c) => c.y)) + pad;

  const out: string[] = [];
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="${x0.toFixed(0)} ${y0.toFixed(0)} ${(x1 - x0).toFixed(0)} ${(y1 - y0).toFixed(0)}" font-family="system-ui, sans-serif">`,
    `<rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" fill="#eaeef3"/>`,
  );

  // The art that exists: its coarsest level.
  const level = m.levels[m.levels.length - 1]!;
  const size = m.tileSize / level.scale;
  for (let row = 0; row < level.rows; row++) {
    for (let col = 0; col < level.cols; col++) {
      const w = Math.min(size, m.width - col * size);
      const h = Math.min(size, m.height - row * size);
      const href = tileBase + level.path.replace("{col}", String(col)).replace("{row}", String(row));
      out.push(`<image x="${col * size}" y="${row * size}" width="${w}" height="${h}" preserveAspectRatio="none" xlink:href="${href}" href="${href}"/>`);
    }
  }
  out.push(`<rect x="0" y="0" width="${m.width}" height="${m.height}" fill="none" stroke="#111" stroke-width="10"/>`);

  // The extent the next art will cover.
  for (const quad of Object.values(MAP_EXTENT)) {
    out.push(`<path d="${path(quad.map(px), true)}" fill="#3aa0ff" fill-opacity="0.07" stroke="#1769c4" stroke-width="12" stroke-dasharray="60 40"/>`);
  }

  // Shapes: the plain ones first, the ones the overlay picks out on top.
  for (const kind of Object.keys(STYLE) as Kind[]) {
    const st = STYLE[kind];
    for (const s of data.shapes) {
      if (kindOf(s) !== kind) continue;
      const d = path(s.points.map(([lat, lon]) => px({ lat, lon })));
      out.push(`<path d="${d}" fill="none" stroke="${st.stroke}" stroke-width="${st.width}" stroke-opacity="${st.opacity}" stroke-linejoin="round" stroke-linecap="round"/>`);
    }
  }

  // Landmarks that are not in the data.
  const label = (q: { x: number; y: number }, text: string, dx = 44, dy = 26) =>
    `<text x="${(q.x + dx).toFixed(1)}" y="${(q.y + dy).toFixed(1)}" font-size="76" font-weight="700" fill="#111" stroke="#fff" stroke-width="14" paint-order="stroke"${dx < 0 ? ' text-anchor="end"' : ""}>${text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</text>`;
  const mark = (p: LatLon, text: string, dx = 44, dy = 26) => {
    const q = px(p);
    out.push(`<circle cx="${q.x.toFixed(1)}" cy="${q.y.toFixed(1)}" r="26" fill="#fff" stroke="#111" stroke-width="8"/>`, label(q, text, dx, dy));
  };
  mark({ lat: 37.79204, lon: -122.39082 }, "N portal", -44, 110);
  mark(TRANSBAY_TUBE[0], "pierhead: the tube starts", -44, 110);

  // Places: stations as squares, street stops as small rings. Market's own street stops go unnamed.
  for (const place of data.places) {
    const q = px(place);
    if (place.station) out.push(`<rect x="${(q.x - 30).toFixed(1)}" y="${(q.y - 30).toFixed(1)}" width="60" height="60" fill="#fff" stroke="#111" stroke-width="12"/>`);
    else out.push(`<circle cx="${q.x.toFixed(1)}" cy="${q.y.toFixed(1)}" r="20" fill="#fff" stroke="#111" stroke-width="8"/>`);
    if (place.station || !place.id.startsWith("market-")) out.push(label(q, place.name));
  }

  // Recorded vehicles: a dot in the line's colour.
  const colour = new Map(data.lines.map((l) => [`${l.agency}:${l.line}`, l.color]));
  for (const v of snapshot.vehicles) {
    const q = px(v);
    if (q.x < x0 || q.x > x1 || q.y < y0 || q.y > y1) continue;
    out.push(
      `<circle cx="${q.x.toFixed(1)}" cy="${q.y.toFixed(1)}" r="34" fill="${colour.get(`${v.agency}:${v.line}`) ?? "#888"}" stroke="#111" stroke-width="8"/>`,
      `<text x="${q.x.toFixed(1)}" y="${(q.y + 16).toFixed(1)}" font-size="44" font-weight="700" text-anchor="middle" fill="#fff" stroke="#111" stroke-width="6" paint-order="stroke">${v.line}</text>`,
    );
  }
  out.push("</svg>");
  return out.join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dest = process.argv[2];
  if (!dest) {
    console.error("usage: npx tsx tools/gtfs/extent-overlay.ts <out.svg>");
    process.exit(2);
  }
  const svg = extentOverlay(
    read<MapManifest>("web/public/lidar/manifest.json"),
    read<StaticData>("shared/data/static.json"),
    read<Snapshot>("shared/fixtures/snapshot.recorded.json"),
    new URL("web/public/", root).href,
  );
  writeFileSync(dest, svg);
  console.log(`wrote ${dest}`);
}
