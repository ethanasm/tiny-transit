import type { LatLon, MapManifest } from "./contract";

const M_PER_DEG_LAT = 110_540;
const M_PER_DEG_LON = 111_320;

/** Metres east and north of an origin. Flat-earth maths, fine over a few kilometres. */
export function toMetres(origin: LatLon, p: LatLon): { e: number; n: number } {
  return {
    e: (p.lon - origin.lon) * M_PER_DEG_LON * Math.cos((origin.lat * Math.PI) / 180),
    n: (p.lat - origin.lat) * M_PER_DEG_LAT,
  };
}

export function fromMetres(origin: LatLon, e: number, n: number): LatLon {
  return {
    lat: origin.lat + n / M_PER_DEG_LAT,
    lon: origin.lon + e / (M_PER_DEG_LON * Math.cos((origin.lat * Math.PI) / 180)),
  };
}

/** Ground position to full-resolution image px. */
export function project(m: MapManifest, p: LatLon): { x: number; y: number } {
  const { e, n } = toMetres(m.origin, p);
  const g = m.georef;
  return { x: g[0] * e + g[1] * n + g[2], y: g[3] * e + g[4] * n + g[5] };
}

/** Full-resolution image px to ground position. */
export function unproject(m: MapManifest, pt: { x: number; y: number }): LatLon {
  const g = m.georef;
  const det = g[0] * g[4] - g[1] * g[3];
  const dx = pt.x - g[2];
  const dy = pt.y - g[5];
  return fromMetres(m.origin, (g[4] * dx - g[1] * dy) / det, (g[0] * dy - g[3] * dx) / det);
}

/** Distance in metres between two points. */
export function metresBetween(a: LatLon, b: LatLon): number {
  const { e, n } = toMetres(a, b);
  return Math.hypot(e, n);
}
