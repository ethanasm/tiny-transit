// Market Street's side of a vehicle card's line: the same order along the track as All SF's,
// worked out from the corridor's own shapes and places. Also bundled for the iPhone app.
import { followers } from "./city-followers";
import type { LatLon, Place, Shape, Vehicle } from "./contract";

/** The line's places on this map in travel order, and the vehicles either side, nearest first. */
export type MarketLine = { direction: number; stops: { placeId: string; name: string }[]; behind: string[]; ahead: string[] };

// Metres per unit, about All SF's scale, which the snapping limits in followers() are set for.
const UNIT = 12;
const LAT = 37.77, LON = -122.42;
const METRES = 111_320;
const flat = ({ lat, lon }: LatLon) => ({
  x: (lon - LON) * METRES * Math.cos(LAT * Math.PI / 180) / UNIT,
  y: (LAT - lat) * METRES / UNIT,
});
const code = (direction: string) => (direction === "outbound" ? 0 : 1);

/** `vehicles` are the ones that can be shown: leave out any past the map's edge or switched off. */
export function marketLine(shapes: Shape[], places: Place[], vehicles: Vehicle[], selectedId: string, now: number): MarketLine {
  const selected = vehicles.find(v => v.id === selectedId);
  if (!selected) return { direction: -1, stops: [], behind: [], ahead: [] };
  const { agency, line } = selected;
  const own = <T extends { agency: string }>(x: T) => x.agency === agency;
  const paths: number[][][] = [], directions: number[] = [];
  for (const direction of ["outbound", "inbound"]) {
    // One path each way, from stretches that change level or leave the map for a while.
    const points = shapes.filter(s => own(s) && s.line === line && s.direction === direction)
      .sort((a, b) => a.seq - b.seq)
      .flatMap(s => s.points.map(([lat, lon]) => { const p = flat({ lat, lon }); return [p.x, p.y]; }));
    if (points.length < 2) continue;
    paths.push(points);
    directions.push(code(direction));
  }
  const platforms = places.flatMap(place => place.stops.filter(own)
    .map(stop => ({ name: place.id, ...flat(stop), lines: stop.lines })));
  const fixes = vehicles.filter(v => own(v) && v.line === line).map(v => ({
    id: v.id, line, ...flat(v), time: v.fixTime,
    ...(v.bearing !== null && v.bearing !== undefined && { angle: v.bearing }),
    ...(v.direction && { direction: code(v.direction) }),
  }));
  const { direction, stops, ids, ahead } = followers({ line, paths, directions }, platforms, fixes, selectedId, now);
  const names = new Map(places.map(p => [p.id, p.name]));
  return { direction, stops: stops.map(s => ({ placeId: s.name, name: names.get(s.name)! })), behind: ids, ahead };
}
