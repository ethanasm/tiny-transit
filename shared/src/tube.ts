// The Transbay Tube. BART is on the "bart" level everywhere in the corridor, so the tube cannot be
// told from the Market St subway by level: the static build (tools/gtfs/build-static.ts) cuts each
// BART line at the San Francisco shore and gives the part under the bay a stretch of its own.
import type { Shape } from "./contract";

/** The last part of the id of a BART stretch under the bay, in place of its `seq`: "bart:Yellow:inbound:tube". */
export const TUBE_ID_SUFFIX = ":tube";

/**
 * True for the stretch of a BART line that runs under the bay, from the shore behind the Ferry
 * Building to the corridor's edge. Its `seq` still orders it against the line's other stretches
 * (first for trains coming from Oakland, last for trains going there), and it meets the Market St
 * subway stretch end to end at the shore.
 */
export function isTransbayTube(shape: Pick<Shape, "agency" | "id">): boolean {
  return shape.agency === "bart" && shape.id.endsWith(TUBE_ID_SUFFIX);
}
