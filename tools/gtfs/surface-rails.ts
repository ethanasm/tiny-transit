// A surface train runs 2 m right of its shape in each client. Independent matches
// can swap sides when a shape follows the other track at a crossover. Give the
// two lanes one continuous centreline BEFORE either client offsets it.
import type { Shape } from "../../shared/src/contract";
import { type Pt, cumulative, pointAlong } from "../../shared/src/geo";
import { fromMetres, toMetres } from "../../shared/src/project";
import { ORIGIN } from "../osm/match";
import { type EN, roundCorners, smoothCourse } from "../osm/smooth";

const TRACK_SPACING_LIMIT_METRES = 8;
const en = ([lat, lon]: Pt) => toMetres(ORIGIN, { lat, lon });
const distance = (a: EN, b: EN) => Math.hypot(a.e - b.e, a.n - b.n);

/** Compare the same fraction of each run so bends correspond even with uneven
 * vertex spacing. Leave distinct routings, terminal loops and one-way spurs alone. */
function paired(a: Pt[], b: Pt[]): EN[] | null {
  if (distance(en(a[0]!), en(b[0]!)) > 1 || distance(en(a.at(-1)!), en(b.at(-1)!)) > 1) return null;
  const u = cumulative(a);
  const v = cumulative(b);
  const length = Math.max(u.at(-1)!, v.at(-1)!);
  if (length < 40) return null;
  const count = Math.ceil(length / 5);
  const middle: EN[] = [];
  for (let i = 0; i <= count; i++) {
    const p = en(pointAlong(a, (i / count) * u.at(-1)!, u));
    const q = en(pointAlong(b, (i / count) * v.at(-1)!, v));
    if (distance(p, q) > TRACK_SPACING_LIMIT_METRES) return null;
    middle.push({ e: (p.e + q.e) / 2, n: (p.n + q.n) / 2 });
  }
  return middle;
}

// Along Fourth and King the matcher can follow one rail past a platform, then
// switch to its neighbour. Keep a single tangent between the real bends.
// Use the matched vertices nearest these landmarks. Leave the course alone
// if a new feed moves either endpoint or detours beyond the track pair.
function straightenIfSafe(course: EN[], start: Pt, end: Pt): boolean {
  const nearest = (point: Pt) => {
    const p = en(point);
    const i = course.reduce((best, q, k) => (distance(q, p) < distance(course[best]!, p) ? k : best), 0);
    return distance(course[i]!, p) <= TRACK_SPACING_LIMIT_METRES ? i : -1;
  };
  const a = nearest(start);
  const b = nearest(end);
  if (a < 0 || b <= a) return true; // Outside this corridor, keep the usual smoothing.
  const p = course[a]!;
  const de = course[b]!.e - p.e;
  const dn = course[b]!.n - p.n;
  const lengthSquared = de * de + dn * dn;
  if (!lengthSquared) return false;
  // Clamp to the segment. A run can stay on the same line and double back
  // beyond a landmark. In that case skip corner simplification as well.
  for (let i = a + 1; i < b; i++) {
    const q = course[i]!;
    const t = Math.max(0, Math.min(1, ((q.e - p.e) * de + (q.n - p.n) * dn) / lengthSquared));
    if (distance(q, { e: p.e + t * de, n: p.n + t * dn }) > TRACK_SPACING_LIMIT_METRES) return false;
  }
  course.splice(a + 1, b - a - 1);
  return true;
}

// The final straight reaches the Folsom portal at a slight angle to the
// tunnel. Ease into its tangent without moving either end of the segment.
function easePortal(course: EN[], tunnel: Shape | undefined): void {
  if (course.length < 2 || !tunnel || tunnel.points.length < 2) return;
  const a = course.at(-2)!, b = course.at(-1)!;
  const join = en(tunnel.points[0]!), next = en(tunnel.points[1]!);
  const length = distance(a, b), span = distance(join, next);
  if (distance(b, join) > 1 || span < 1 || length < 15 || length > 70) return;
  // Cubic Hermite correction to a straight chord. Only the derivative
  // at t=1 changes. Avoid reshaping a reroute with a large turn.
  const de = (next.e - join.e) * length / span - (b.e - a.e);
  const dn = (next.n - join.n) * length / span - (b.n - a.n);
  if (Math.hypot(de, dn) > 0.3 * length) return;
  const steps = Math.ceil(length / 3);
  course.pop();
  for (let i = 1; i < steps; i++) {
    const t = i / steps, k = t * t * (t - 1);
    course.push({ e: a.e + (b.e - a.e) * t + k * de, n: a.n + (b.n - a.n) * t + k * dn });
  }
  course.push(b);
}

export function smoothSurfaceRails(shapes: Shape[]): void {
  const street = shapes.filter((s) => s.agency === "muni" && s.level === "street" && ["J", "N", "T"].includes(s.line) && s.points.length >= 2);
  const incoming = new Set(street.filter((s) => s.direction === "inbound"));
  for (const out of street.filter((s) => s.direction === "outbound")) {
    for (const back of incoming) {
      if (out.line !== back.line) continue;
      const middle = paired(out.points, back.points.slice().reverse());
      if (!middle) continue;
      const fourth = out.line === "T";
      // The long waterfront alignment has broader bends than Duboce and
      // Fourth. Filter short platform deviations before fitting tangent arcs.
      const waterfront = out.line === "N" && distance(middle.at(-1)!, en([37.792059, -122.390761])) < TRACK_SPACING_LIMIT_METRES;
      const course = smoothCourse(middle, fourth ? 8 : waterfront ? 75 : 35);
      // Fourth from the I-80 portal past King, and King up to the Embarcadero curve.
      if (fourth && !straightenIfSafe(course, [37.780287, -122.399018], [37.7755053, -122.3930311])) continue;
      if (out.line === "N" && !straightenIfSafe(course, [37.7739668, -122.3970866], [37.7804769, -122.3888327])) continue;
      const rounded = roundCorners(course, {
        tolerance: fourth ? 0.2 : waterfront ? 1.2 : 0.8,
        maxRadius: fourth ? 56 : waterfront ? 310 : 175,
      });
      if (waterfront) {
        const tunnel = shapes.find((s) => s.agency === out.agency && s.line === out.line &&
          s.direction === out.direction && s.level === "metro" && s.seq === out.seq + 1);
        easePortal(rounded, tunnel);
      }
      const interior = rounded.slice(1, -1).map(({ e, n }): Pt => {
        const p = fromMetres(ORIGIN, e, n);
        return [Number(p.lat.toFixed(7)), Number(p.lon.toFixed(7))];
      });
      // Keep each original portal, terminal and clipped map boundary exact.
      out.points = [out.points[0]!, ...interior, out.points.at(-1)!];
      back.points = [back.points[0]!, ...interior.reverse(), back.points.at(-1)!];
      incoming.delete(back);
      break;
    }
  }
}
