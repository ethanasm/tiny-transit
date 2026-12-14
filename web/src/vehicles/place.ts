import type { Direction, LatLon, Level, MapManifest, Shape, StaticData, Stop, TripStop, Vehicle } from "@tms/shared";
import { project } from "@tms/shared";
import { type EN, type Line, type OnLine, enToPx, fromEN, leftOf, makeLine, nearestOnLine, nearestPlacesOnLine, shapeLine, toEN } from "../map/geom";
import { Track } from "../motion/track";
import type { PlanStop } from "../motion/vehicle-motion";

export type View = "front" | "tail" | "side-left" | "side-right";

export interface Placement {
  /** Full-resolution image px. */
  x: number;
  y: number;
  /** Direction of travel on screen, degrees clockwise from up. */
  screenAngle: number;
  view: View;
  level: Level;
  /** Metres left of the street centreline, facing outbound. 0 for street vehicles, which keep their GPS lane. */
  lane: number;
}

/** A vehicle farther than this from every shape of its line is drawn from its raw position and bearing. */
export const SNAP_METRES = 40;

/** Tunnel lanes, metres left of the street centreline when facing outbound. */
export const LANES: Record<"metro" | "bart", Record<Direction, number>> = {
  metro: { inbound: 10.5, outbound: 7.5 },
  bart: { inbound: 4.5, outbound: 1.5 },
};

export interface ShapeMatch {
  shape: Shape;
  on: OnLine;
}

/**
 * The shape this vehicle is running on: the nearest of its line's shapes within SNAP_METRES,
 * preferring its reported direction, then the one whose travel matches its bearing.
 */
export function matchShape(v: Vehicle, staticData: StaticData, m: MapManifest): ShapeMatch | null {
  const p = toEN(m, v);
  let best: (ShapeMatch & { score: number }) | null = null;
  for (const shape of staticData.shapes) {
    if (shape.line !== v.line || shape.agency !== v.agency) continue;
    const on = nearestOnLine(shapeLine(m, shape), p);
    if (!on || on.dist > SNAP_METRES) continue;
    let score = on.dist;
    if (v.direction && shape.direction !== v.direction) score += 1000;
    if (v.bearing !== null) {
      const b = bearingVector(v.bearing);
      score += (1 - (b.e * on.t.e + b.n * on.t.n)) * 10; // up to 20 m penalty for running the wrong way
    }
    if (!best || score < best.score) best = { shape, on, score };
  }
  return best && { shape: best.shape, on: best.on };
}

/** Two approaches this close in distance count as a tie, and the earlier one along the line wins. */
const DOUBLE_BACK_SLACK_METRES = 8;

/**
 * Where p sits along a line that may double back past it (a terminal loop runs back up the same
 * street a few metres away). Approaches heading against the vehicle's bearing are skipped; of
 * the rest, the nearest wins, and a near-tie goes to the earlier one so a stop is found on the way
 * out rather than the way back.
 */
export function pickOnLine(line: Line, p: EN, from: number, to: number, bearing: number | null): OnLine | null {
  let cands = nearestPlacesOnLine(line, p, from, to);
  if (bearing !== null) {
    const b = bearingVector(bearing);
    const along = cands.filter((c) => c.t.e * b.e + c.t.n * b.n > 0);
    if (along.length > 0) cands = along;
  }
  if (cands.length === 0) return null;
  const best = Math.min(...cands.map((c) => c.dist));
  return cands.find((c) => c.dist <= best + DOUBLE_BACK_SLACK_METRES)!;
}

function bearingVector(deg: number): EN {
  const r = (deg * Math.PI) / 180;
  return { e: Math.sin(r), n: Math.cos(r) };
}

/** Screen angle (clockwise from up) of a ground direction. */
export function screenAngleOf(m: MapManifest, t: EN): number {
  const g = m.georef;
  const dx = g[0] * t.e + g[1] * t.n;
  const dy = g[3] * t.e + g[4] * t.n;
  const a = (Math.atan2(dx, -dy) * 180) / Math.PI;
  return (a + 360) % 360;
}

export function viewFor(screenAngle: number): View {
  if (screenAngle >= 135 && screenAngle < 225) return "front"; // coming down the screen, toward the camera
  if (screenAngle >= 315 || screenAngle < 45) return "tail";
  return screenAngle < 135 ? "side-right" : "side-left";
}

export function placeVehicle(v: Vehicle, staticData: StaticData, m: MapManifest): Placement | null {
  const match = matchShape(v, staticData, m);
  let ground: EN = toEN(m, v);
  let dir: EN;
  let level: Level = "street";
  let lane = 0;
  if (match) {
    const { shape, on } = match;
    level = shape.level;
    dir = on.t;
    if (level !== "street") {
      lane = LANES[level][shape.direction];
      // Left of outbound: for an inbound shape that is the right of its own direction of travel.
      const l = leftOf(on.t);
      const k = shape.direction === "outbound" ? lane : -lane;
      ground = { e: on.e + l.e * k, n: on.n + l.n * k };
    }
  } else {
    dir = bearingVector(v.bearing ?? 0);
  }
  const px = project(m, fromEN(m, ground));
  if (!(px.x >= 0 && px.x <= m.width && px.y >= 0 && px.y <= m.height)) return null;
  const screenAngle = screenAngleOf(m, dir);
  return { x: px.x, y: px.y, screenAngle, view: viewFor(screenAngle), level, lane };
}

// ---------- tracks ----------

/** Street vehicles run this many metres right of their shape, which is the street's centreline. */
export const STREET_KEEP_RIGHT = 2;
/** A stop farther than this from a vehicle's track is not used to time its movement. */
export const STOP_SNAP_METRES = 120;
/**
 * A stop of a line within this of its track, in metres, is one it may stop at (Tracks.lineStops).
 * Its own stops are within 10 m, the ones across the street within 20 m; stops of the line on
 * another street (a one-way pair) are over 120 m off.
 */
export const LINE_STOP_SNAP_METRES = 30;
/**
 * A line's stops closer than this along its track, in metres, are one place to stop: the two
 * platforms of a Metro station (60 to 92 m apart), a stop and the one across the street.
 */
export const STOP_GROUP_METRES = 100;
/** Stretches of one line closer than this end to start are joined into one track. */
const JOIN_METRES = 60;
/** Where a line changes lane (surfacing, say) it moves across over this distance. */
const TAPER_METRES = 40;

const stopIndex = new WeakMap<StaticData, Map<string, Stop>>();

export function findStop(staticData: StaticData, id: string): Stop | undefined {
  let idx = stopIndex.get(staticData);
  if (!idx) {
    idx = new Map();
    for (const p of staticData.places) for (const s of p.stops) idx.set(s.id, s);
    stopIndex.set(staticData, idx);
  }
  return idx.get(id);
}

/** Metres to the left of a shape's own direction of travel that its vehicles run. */
export function laneOffset(shape: Shape): number {
  if (shape.level === "street") return -STREET_KEEP_RIGHT;
  const lane = LANES[shape.level][shape.direction];
  return shape.direction === "outbound" ? lane : -lane; // LANES are left of outbound
}

export interface Stretch {
  shape: Shape;
  level: Level;
  /** Ground metres along the line track. */
  from: number;
  to: number;
}

/** One line in one direction as a single path through its stretches, each in its lane. */
export interface LineTrack {
  agency: string;
  line: string;
  direction: Direction;
  /** The path in ground metres. */
  ground: Line;
  /** The same path in map px. */
  track: Track;
  stretches: Stretch[];
  /**
   * The track starts or ends on the corridor's edge, where its shapes were cut off: vehicles come
   * in or go out there. A false end is a terminal inside the corridor.
   */
  open: { start: boolean; end: boolean };
}

/**
 * A shape end this close to the corridor box's edge, in metres, was cut there. The cut itself is
 * on the edge, but the page lays underground shapes out sideways first (layoutTunnels in band.ts),
 * by up to 1.5 x BAND_METRES (9 m today), which takes a cut end as far as that from the edge. In
 * the shipped data every other shape end is more than 50 m inside the edge, so this takes in no
 * terminal. laid-out.test.ts fails if the layout's largest move or the data stops fitting.
 */
export const EDGE_METRES = 12;

const dist = (a: EN, b: EN) => Math.hypot(a.e - b.e, a.n - b.n);
const toward = (a: EN, b: EN, d: number): EN => {
  const len = dist(a, b) || 1;
  return { e: a.e + ((b.e - a.e) * d) / len, n: a.n + ((b.n - a.n) * d) / len };
};

/**
 * A centreline moved `off` metres to its left, mitred at bends so the lane keeps its width. A
 * lone point goes the same way, square to the direction from `before` to `after` (the points of
 * the track either side of it).
 */
function laneLine(centre: EN[], off: number, before?: EN, after?: EN): EN[] {
  const c = centre.filter((p, i) => i === 0 || dist(centre[i - 1]!, p) >= 0.5);
  const n = c.length;
  const unit = (a: EN, b: EN): EN => {
    const len = dist(a, b) || 1;
    return { e: (b.e - a.e) / len, n: (b.n - a.n) / len };
  };
  if (n < 2) {
    const p = c[0];
    if (!p || (!before && !after) || off === 0) return c;
    const l = leftOf(unit(before ?? p, after ?? p));
    return [{ e: p.e + l.e * off, n: p.n + l.n * off }];
  }
  return c.map((p, i) => {
    const t0 = unit(c[Math.max(0, i - 1)]!, c[Math.max(1, i)]!);
    const t1 = unit(c[Math.min(n - 2, i)]!, c[Math.min(n - 1, i + 1)]!);
    const avg = { e: t0.e + t1.e, n: t0.n + t1.n };
    const len = Math.hypot(avg.e, avg.n) || 1;
    const cos = (t0.e * t1.e + t0.n * t1.n + 1) / 2;
    const k = off / Math.max(0.5, Math.sqrt(Math.max(0, cos)));
    const l = leftOf({ e: avg.e / len, n: avg.n / len });
    return { e: p.e + l.e * k, n: p.n + l.n * k };
  });
}

/**
 * The tracks every vehicle runs on, built once from the static shapes: each line and direction's
 * stretches joined end to end in `seq` order (split where the line leaves the map and comes back),
 * each stretch moved into its lane: tunnel lanes from LANES, street vehicles keeping right.
 */
export class Tracks {
  readonly all: LineTrack[] = [];
  private readonly byShape = new Map<Shape, { lineTrack: LineTrack; stretch: Stretch }>();
  private readonly stopsOn = new Map<LineTrack, number[]>();

  constructor(
    readonly staticData: StaticData,
    private readonly m: MapManifest,
  ) {
    const groups = new Map<string, Shape[]>();
    for (const shape of staticData.shapes) {
      if (shape.points.length < 2) continue;
      const k = `${shape.agency}:${shape.line}:${shape.direction}`;
      groups.set(k, [...(groups.get(k) ?? []), shape]);
    }
    for (const shapes of groups.values()) {
      shapes.sort((a, b) => a.seq - b.seq);
      let run: Shape[] = [];
      for (const shape of shapes) {
        const prev = run[run.length - 1];
        if (prev && dist(shapeLine(m, prev).pts.at(-1)!, shapeLine(m, shape).pts[0]!) > JOIN_METRES) {
          this.add(run);
          run = [];
        }
        run.push(shape);
      }
      this.add(run);
    }
  }

  private add(run: Shape[]): void {
    // Consecutive stretches in one lane are one line: centrelines joined, then moved into the lane
    // together (laneLine), so they meet mitred. Lines in different lanes are joined in lane space,
    // not by centreline: layoutTunnels moves a tunnel sideways to centre its band on the street,
    // so at a portal its lane meets the street lane while its centreline sits metres off the street's.
    // `meets`: the next stretch starts at this very point (its own first point is dropped as a repeat).
    const groups: { off: number; pts: { p: EN; k: number; meets: boolean }[] }[] = [];
    run.forEach((shape, k) => {
      const off = laneOffset(shape);
      let g = groups[groups.length - 1];
      if (!g || g.off !== off) groups.push((g = { off, pts: [] }));
      for (const p of shapeLine(this.m, shape).pts) {
        const prev = g.pts[g.pts.length - 1];
        if (prev && dist(prev.p, p) < 0.5) {
          if (prev.k !== k) prev.meets = true;
          continue;
        }
        g.pts.push({ p, k, meets: false });
      }
    });
    const v: { p: EN; k: number; first: boolean; meets: boolean }[] = [];
    groups.forEach((g, gi) => {
      const before = groups[gi - 1]?.pts.at(-1)?.p;
      const after = groups[gi + 1]?.pts[0]?.p;
      laneLine(
        g.pts.map((x) => x.p),
        g.off,
        before,
        after,
      ).forEach((p, j) => {
        const prev = v[v.length - 1];
        const { k, meets } = g.pts[j]!;
        if (prev && dist(prev.p, p) < 0.5) {
          // The lanes meet: nothing to cross. Or it repeats the point before it, and hands on its own mark.
          if (prev.k !== k || meets) prev.meets = true;
          return;
        }
        v.push({ p, k, first: j === 0 && gi > 0, meets });
      });
    });
    // Where a stretch starts in another lane than the last one ends (surfacing, say), cross over
    // between a point just before the join and one just after it instead of stepping sideways.
    for (let i = v.length - 2; i >= 1; i--) {
      const a = v[i]!;
      const b = v[i + 1]!;
      if (!b.first || i + 2 >= v.length) continue;
      const back = Math.min(TAPER_METRES / 2, dist(v[i - 1]!.p, a.p) * 0.45);
      const ahead = Math.min(TAPER_METRES / 2, dist(b.p, v[i + 2]!.p) * 0.45);
      a.p = toward(a.p, v[i - 1]!.p, back);
      b.p = toward(b.p, v[i + 2]!.p, ahead);
    }
    if (v.length < 2) return;
    const n = v.length;
    const pts = v.map(({ p }) => p);
    const ground = makeLine(pts);
    const track = new Track(
      pts.map((p) => enToPx(this.m, p)),
      pts,
    );
    // Two stretches that meet at a point change over there. Where there is a gap or a crossing
    // between them, they change over halfway along it. (Halfway along whatever segment came next
    // put the change 570 m into the Transbay Tube once its stretch was two points long.)
    const stretches: Stretch[] = run.map((shape) => ({ shape, level: shape.level, from: 0, to: ground.length }));
    for (let i = 0; i < n - 1; i++) {
      if (v[i]!.k === v[i + 1]!.k) continue;
      const at = v[i]!.meets ? ground.cum[i]! : (ground.cum[i]! + ground.cum[i + 1]!) / 2;
      stretches[v[i]!.k]!.to = at;
      stretches[v[i + 1]!.k]!.from = at;
    }
    const first = run[0]!;
    const b = this.staticData.bounds;
    const onEdge = ([lat, lon]: [number, number]) => {
      const p = toEN(this.m, { lat, lon });
      const edges = [toEN(this.m, { lat: b.south, lon }), toEN(this.m, { lat: b.north, lon }), toEN(this.m, { lat, lon: b.west }), toEN(this.m, { lat, lon: b.east })];
      return edges.some((q) => dist(p, q) < EDGE_METRES);
    };
    const open = { start: onEdge(first.points[0]!), end: onEdge(run[run.length - 1]!.points.at(-1)!) };
    const lineTrack: LineTrack = { agency: first.agency, line: first.line, direction: first.direction, ground, track, stretches, open };
    this.all.push(lineTrack);
    for (const stretch of stretches) this.byShape.set(stretch.shape, { lineTrack, stretch });
  }

  /** The line track a shape belongs to, and its stretch of it. */
  of(shape: Shape): { lineTrack: LineTrack; stretch: Stretch } | undefined {
    return this.byShape.get(shape);
  }

  /** Street, Metro tunnel or BART tunnel at map px s along the track. */
  levelAt(lt: LineTrack, s: number): Level {
    const metres = lt.track.metresAt(s);
    return (lt.stretches.find((x) => metres < x.to) ?? lt.stretches[lt.stretches.length - 1]!).level;
  }

  /** Ground position at map px s along the track. */
  groundAt(lt: LineTrack, s: number): LatLon {
    const metres = Math.max(0, Math.min(lt.ground.length, lt.track.metresAt(s)));
    let i = 0;
    while (i < lt.ground.cum.length - 2 && lt.ground.cum[i + 1]! < metres) i++;
    const a = lt.ground.pts[i]!;
    return fromEN(this.m, toward(a, lt.ground.pts[i + 1]!, metres - lt.ground.cum[i]!));
  }

  /**
   * The track a vehicle is on and where along it (map px): the shape matchShape picks, then the
   * nearest point of that shape's stretch. Null when it is near none of its line's shapes.
   */
  locateVehicle(v: Vehicle): { lineTrack: LineTrack; s: number } | null {
    const match = matchShape(v, this.staticData, this.m);
    const found = match && this.of(match.shape);
    if (!found) return null;
    const { lineTrack, stretch } = found;
    const on = pickOnLine(lineTrack.ground, toEN(this.m, v), stretch.from, stretch.to, v.bearing);
    return on && { lineTrack, s: lineTrack.track.sAt(on.s) };
  }

  /**
   * Where along a track (ground metres) a vehicle of its line may stop, from the static data alone:
   * each group of its line's stops (STOP_GROUP_METRES) at its far end, in travel order. The far end:
   * a Metro station has a platform for each direction, and each direction's is the further on. Only
   * stops in the static data, which has the stops near the corridor: none for a line that only
   * crosses it.
   */
  lineStops(lt: LineTrack): number[] {
    const known = this.stopsOn.get(lt);
    if (known) return known;
    const at: number[] = [];
    const seen = new Set<string>();
    for (const place of this.staticData.places) {
      for (const stop of place.stops) {
        if (seen.has(stop.id) || stop.agency !== lt.agency || !stop.lines.includes(lt.line)) continue;
        seen.add(stop.id);
        const on = pickOnLine(lt.ground, toEN(this.m, stop), 0, Infinity, null);
        if (on && on.dist <= LINE_STOP_SNAP_METRES) at.push(lt.track.metresAt(lt.track.sAt(on.s)));
      }
    }
    at.sort((a, b) => a - b);
    const out: number[] = [];
    let first = -Infinity;
    for (const m of at) {
      if (m - first < STOP_GROUP_METRES) out[out.length - 1] = m;
      else {
        out.push(m);
        first = m;
      }
    }
    this.stopsOn.set(lt, out);
    return out;
  }

  /**
   * A trip's predicted stops as places along the track (map px), in travel order. A stop farther
   * than STOP_SNAP_METRES from the track is left out; each stop is looked for only beyond the last.
   */
  planStops(lt: LineTrack, stops: TripStop[]): PlanStop[] {
    const out: PlanStop[] = [];
    let from = 0;
    for (const ts of stops) {
      const stop = findStop(this.staticData, ts.stopId);
      if (!stop) continue;
      const on = pickOnLine(lt.ground, toEN(this.m, stop), from, Infinity, null);
      if (!on || on.dist > STOP_SNAP_METRES) continue;
      out.push({ s: lt.track.sAt(on.s), arrive: ts.arrive, depart: ts.depart });
      from = on.s;
    }
    return out;
  }
}
