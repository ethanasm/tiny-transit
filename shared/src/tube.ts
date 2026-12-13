// The Transbay Tube. BART is on the "bart" level everywhere in the corridor, so the tube cannot be
// told from the Market St subway by level: the static build (tools/gtfs/build-static.ts) cuts each
// BART line at the San Francisco pierhead and gives the part under the bay a stretch of its own.
import type { Shape } from "./contract";
import { metresBetween } from "./project";

/** The last part of the id of a BART stretch under the bay, in place of its `seq`: "bart:Yellow:inbound:tube". */
export const TUBE_ID_SUFFIX = ":tube";

/**
 * True for the stretch of a BART line that runs under the bay, from the pierhead behind the Ferry
 * Building to the corridor's edge. Its `seq` still orders it against the line's other stretches
 * (first for trains coming from Oakland, last for trains going there), and it meets the Market St
 * subway stretch end to end there.
 */
export function isTransbayTube(shape: Pick<Shape, "agency" | "id">): boolean {
  return shape.agency === "bart" && shape.id.endsWith(TUBE_ID_SUFFIX);
}

/** Stretches of one line whose ends are this close, in metres, are one track (the page joins them the same way). */
const JOIN_METRES = 60;

/**
 * Each line's stretches one way, joined end to end in `seq` order into the path its vehicles run:
 * BART's tube and Market St subway become one track. Stretches whose ends are further apart than
 * JOIN_METRES stay separate. A joined shape keeps the id, level and seq of its first stretch.
 */
export function joinStretches(shapes: Shape[]): Shape[] {
  const tracks = new Map<string, Shape[]>();
  for (const s of shapes) {
    const key = `${s.agency}:${s.line}:${s.direction}`;
    tracks.set(key, [...(tracks.get(key) ?? []), s]);
  }
  const out: Shape[] = [];
  for (const run of tracks.values()) {
    const first = out.length; // where this line's tracks start in `out`
    for (const s of [...run].sort((a, b) => a.seq - b.seq)) {
      const prev = out.length > first ? out[out.length - 1] : undefined;
      const end = prev?.points.at(-1);
      const start = s.points[0];
      if (prev && end && start && metresBetween({ lat: end[0], lon: end[1] }, { lat: start[0], lon: start[1] }) <= JOIN_METRES) {
        const meets = end[0] === start[0] && end[1] === start[1];
        out[out.length - 1] = { ...prev, points: [...prev.points, ...(meets ? s.points.slice(1) : s.points)] };
      } else {
        out.push(s);
      }
    }
  }
  return out;
}
