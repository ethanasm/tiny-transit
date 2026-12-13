// Every vehicle in the snapshot, moving along its track from frame to frame.
import type { MapManifest, Mode, Snapshot, TripPrediction, Vehicle } from "@tms/shared";
import { EDGE_RUN_MPS } from "@tms/shared";
import { type Drawn, type Rect, drawnArea, drawnDepth } from "../map/extent";
import { nearestOnLine, toEN } from "../map/geom";
import { LANES, type LineTrack, type Placement, type Tracks, type View, placeVehicle, viewFor } from "../vehicles/place";
import { TUBE_MOUTHS, type TubeMouth } from "../vehicles/portals";
import { SPRITE_SIZE, UNITS_PER_METRE, trainLook } from "../vehicles/sprites";
import type { Track } from "./track";
import { HIDE_AFTER_SEC, type PlanStop, VehicleMotion } from "./vehicle-motion";

/** Rough length of a lead car in metres, used to turn it gradually through bends. */
const LEAD_METRES: Record<Mode, number> = { bus: 12, streetcar: 14, cablecar: 9, metro: 19, bart: 18 };

const LOOKS: [View, number][] = [
  ["front", 180],
  ["tail", 0],
  ["side-left", 270],
  ["side-right", 90],
];
const tails = new Map<string, number>();
/**
 * Metres of track from a vehicle's lead point, the centre of its lead car, back to the rear of its
 * last car as it is drawn: 134 m for a nine-car BART train, 6 m for a bus. Worked out from the
 * sprites the way vehicles/layer.ts lays the cars out, for the longest of the vehicle's looks.
 */
export function tailMetres(mode: Mode, cars: number): number {
  const key = `${mode}:${cars}`;
  let metres = tails.get(key);
  if (metres === undefined) {
    metres = 0;
    for (const [view, angle] of LOOKS) {
      const look = trainLook(mode, cars, view, angle);
      const lengths = look.cars.map((name) => SPRITE_SIZE[name][look.side ? 0 : 1]);
      let units = lengths[lengths.length - 1]! / 2;
      for (let i = 1; i < lengths.length; i++) units += (lengths[i - 1]! + lengths[i]!) / 2 - look.overlap;
      metres = Math.max(metres, units / UNITS_PER_METRE);
    }
    tails.set(key, metres);
  }
  return metres;
}

/** A vehicle fades in over this many seconds when it is first drawn, and out over as many when it goes. */
export const APPEAR_SEC = 0.8;
/**
 * At the edge of the map art, under its fog, a vehicle fades in over this many metres as its lead
 * car comes onto the art, and out over as many as the rear of its last car leaves it.
 */
export const MAP_EDGE_FADE_METRES = 20;
/** And over this many metres before the end of a track cut at the corridor's edge. */
export const TRACK_END_FADE_METRES = 40;
/**
 * A train first seen up to this far inland of a tube mouth comes out of the tube from where it
 * comes into sight and runs up to where it is, instead of appearing there. Not on the first
 * snapshot: those trains were already there when the page opened.
 */
export const SLIDE_IN_METRES = 600;
/** A tube mouth this far from a track, in metres, is not on it. */
const MOUTH_SNAP_METRES = 80;
/**
 * Past its last stop, a vehicle on a track cut at the corridor's edge keeps going at this speed
 * (m/s) to the edge instead of standing at the stop until it leaves the feed. BART only: its
 * positions are estimated afresh for every snapshot at this speed (see shared/bart.ts).
 */
const RUN_OFF_MPS: Partial<Record<Mode, number>> = { bart: EDGE_RUN_MPS };

export interface FleetItem {
  /** The vehicle, with lat and lon where it is drawn now. */
  vehicle: Vehicle;
  placement: Placement;
  /** 1, except while fading across a large correction. */
  alpha: number;
  /**
   * 1 when fully in sight. Less while it fades in or out: just appeared or gone from the feed,
   * near the map's edge or the corridor's, or seaward of a tube mouth.
   */
  presence: number;
  /** The track it runs on and where along it (map px), when it was matched to one. */
  track?: Track;
  s?: number;
  /**
   * Gone from the feed or from this track, drawn only while it fades out. The same vehicle may be
   * in the list again, live: where it is, what is tapped and what is selected go by that one.
   */
  ghost?: true;
}

interface Entry {
  vehicle: Vehicle;
  lineTrack: LineTrack | null;
  motion: VehicleMotion | null;
  /** Frame time it was first drawn. */
  born?: number;
  /** Frame time it began to go: left the feed, moved to another track, or hidden. */
  gone?: number;
  /** Back while it was still fading out: fade in from how much of it showed then, not from nothing. */
  resume?: Entry;
  /** The presence it fades in from (0 for a new vehicle). */
  from?: number;
}

/** A tube mouth on one track: metres along it, and which way is seaward (+1 toward the track's end). */
interface MouthOn {
  tube: TubeMouth;
  at: number;
  seaward: 1 | -1;
}

const smooth = (u: number) => {
  const x = Math.max(0, Math.min(1, u));
  return x * x * (3 - 2 * x);
};

/**
 * Holds one VehicleMotion per vehicle. update() takes each snapshot: a vehicle near one of its
 * line's shapes gets that line's track, its fix and its trip's stops; one near none is drawn where
 * its feed puts it. frame() says where each is drawn at a moment, and how much of it shows: no
 * vehicle pops in or out. One that appears or goes fades; one that moves to another track
 * crossfades; at the map's edge, the corridor's edge and a tube mouth it fades along its track.
 */
export class Fleet {
  private entries = new Map<string, Entry>();
  /** Gone from `entries`, still fading out. */
  private leaving: Entry[] = [];
  private readonly mouths = new Map<LineTrack, MouthOn>();
  private primed = false;
  private readonly drawn: Drawn;

  constructor(
    private readonly tracks: Tracks,
    private readonly m: MapManifest,
    /** `drawn`: the rectangles the art fills, when it does not fill the map's (map/extent.json). Default: all of it. */
    private readonly opts: { modeOf: (v: Vehicle) => Mode; reducedMotion?: boolean; tubes?: TubeMouth[]; drawn?: Rect[] | null },
  ) {
    this.drawn = drawnArea(opts.drawn ?? null, m.width, m.height);
    for (const tube of opts.tubes ?? TUBE_MOUTHS) {
      const p = toEN(m, tube.mouth);
      for (const lt of tracks.all) {
        if (lt.agency !== tube.agency) continue;
        const on = nearestOnLine(lt.ground, p);
        if (!on || on.dist > MOUTH_SNAP_METRES) continue;
        // Seaward is toward the track's open end nearer the mouth: the end cut at the corridor's edge, out in the bay.
        const toStart = lt.open.start ? on.s : Infinity;
        const toEnd = lt.open.end ? lt.ground.length - on.s : Infinity;
        if (toStart === Infinity && toEnd === Infinity) continue; // both ends inside the corridor: no sea to come from
        this.mouths.set(lt, { tube, at: on.s, seaward: toStart < toEnd ? -1 : 1 });
      }
    }
  }

  update(snap: Snapshot): void {
    const trips = new Map<string, TripPrediction>(snap.trips.map((t) => [t.tripId, t]));
    const next = new Map<string, Entry>();
    for (const v of snap.vehicles) {
      const old = this.entries.get(v.id);
      const loc = this.tracks.locateVehicle(v);
      if (!loc) {
        if (old?.lineTrack) this.leaving.push(old); // off its track: crossfade to where the feed puts it
        const kept = old && !old.lineTrack;
        next.set(v.id, { vehicle: v, lineTrack: null, motion: null, born: kept && old.gone === undefined ? old.born : undefined, resume: kept && old.gone !== undefined ? old : undefined });
        continue;
      }
      const same = old?.motion && old.lineTrack === loc.lineTrack;
      let motion = same ? old.motion! : null;
      if (!motion) {
        if (old) this.leaving.push(old); // onto another track: crossfade
        motion = new VehicleMotion(loc.lineTrack.track, this.opts.modeOf(v), { reducedMotion: this.opts.reducedMotion });
        if (!old && this.primed) this.outOfTube(motion, loc.lineTrack, loc.s);
      }
      motion.setFix(loc.s, v.fixTime);
      const trip = v.tripId ? trips.get(v.tripId) : undefined;
      motion.setPlan(this.plan(loc.lineTrack, motion, loc.s, v.fixTime, trip));
      if (same && old.gone !== undefined && v.fixTime <= old.vehicle.fixTime) {
        next.set(v.id, { ...old, vehicle: v }); // the same stale fix again: still going
        continue;
      }
      // Back after being hidden: fade in again, from however much of it still showed.
      next.set(v.id, { vehicle: v, lineTrack: loc.lineTrack, motion, born: same && old.gone === undefined ? old.born : undefined, resume: same && old.gone !== undefined ? old : undefined });
    }
    // A vehicle missing from one snapshot (a feed gap, a layover) keeps its motion, so it comes
    // back eased or faded rather than jumping; it goes once it would be hidden anyway.
    for (const [id, old] of this.entries) {
      if (next.has(id)) continue;
      if (snap.generatedAt - old.vehicle.fixTime <= HIDE_AFTER_SEC) next.set(id, old);
      else this.leaving.push(old);
    }
    this.entries = next;
    this.primed = true;
  }

  /** A new train inland of a tube mouth starts where it comes into sight, seaward, and runs out to its fix. */
  private outOfTube(motion: VehicleMotion, lt: LineTrack, s: number): void {
    const mouth = this.mouths.get(lt);
    if (!mouth || mouth.seaward !== -1) return; // only on a track that runs in from the sea
    const metres = lt.track.metresAt(s);
    const from = Math.max(0, mouth.at - mouth.tube.fadeMetres);
    if (metres > from && metres <= mouth.at + SLIDE_IN_METRES) motion.startFrom(lt.track.sAt(from));
  }

  /** The trip's stops on this track, then (where RUN_OFF_MPS says) a run to the corridor's edge. */
  private plan(lt: LineTrack, motion: VehicleMotion, s: number, fixTime: number, trip: TripPrediction | undefined): PlanStop[] {
    const stops = trip ? this.tracks.planStops(lt, trip.stops) : [];
    const speed = RUN_OFF_MPS[motion.mode];
    if (!speed || !lt.open.end) return stops;
    const last = stops[stops.length - 1];
    const from = last ? Math.max(last.s, s) : s;
    const metres = lt.track.metres - lt.track.metresAt(from);
    if (metres < 1) return stops;
    const arrive = Math.max(last?.depart ?? fixTime, fixTime) + metres / speed;
    return [...stops, { s: lt.track.length, arrive, depart: arrive }];
  }

  frame(now: number): FleetItem[] {
    const out: FleetItem[] = [];
    for (const e of this.entries.values()) {
      const item = this.place(e, now);
      if (item) out.push(item);
    }
    this.leaving = this.leaving.filter((e) => {
      if (e.born === undefined) return false; // never drawn: nothing to fade
      e.gone ??= now;
      if (this.opts.reducedMotion || now - e.gone >= APPEAR_SEC) return false;
      const item = this.place(e, now);
      if (item) out.push({ ...item, ghost: true });
      return true;
    });
    return out;
  }

  /** Where an entry is drawn at `now`, or null if it isn't. */
  private place(e: Entry, now: number): FleetItem | null {
    const { vehicle, lineTrack, motion } = e;
    if (!motion || !lineTrack) {
      const placement = placeVehicle(vehicle, this.tracks.staticData, this.m);
      if (!placement) return null;
      // On no track there is no tail to find: it goes by where the feed puts it.
      const presence = this.temporal(e, now) * this.nearMapEdge(placement);
      return { vehicle, placement, alpha: 1, presence };
    }
    const r = motion.at(now);
    if (r.hidden) {
      if (e.born === undefined) return null; // already hidden when it arrived
      e.gone ??= now;
    }
    const track = lineTrack.track;
    const p = track.pointAt(r.s);
    // The fog past the art's edge is solid, and a train is in sight until its last car is under it
    // too: at the edge it shows by whichever of its two ends is deeper inside the art.
    const lead = this.nearMapEdge(p);
    const edge = lead === 1 ? 1 : Math.max(lead, this.nearMapEdge(track.pointAt(Math.max(0, r.s - this.lengthPx(vehicle, motion.mode)))));
    if (edge === 0) return null;
    const along = this.alongTrack(lineTrack, r.s);
    if (along === 0) return null; // beyond a tube's fade: out of sight
    const screenAngle = track.angleAt(r.s, LEAD_METRES[motion.mode] * this.m.pxPerMetre);
    const level = this.tracks.levelAt(lineTrack, r.s);
    const placement: Placement = { x: p.x, y: p.y, screenAngle, view: viewFor(screenAngle), level, lane: level === "street" ? 0 : LANES[level][lineTrack.direction] };
    const presence = this.temporal(e, now) * edge * along;
    if (presence <= 0 && e.gone !== undefined) return null;
    return { vehicle: { ...vehicle, ...this.tracks.groundAt(lineTrack, r.s) }, placement, alpha: r.alpha, presence, track, s: r.s };
  }

  /** Fading in since it was first drawn, and out since it began to go. Reduced motion: no fading. */
  private temporal(e: Entry, now: number): number {
    if (e.born === undefined) {
      e.born = now;
      e.from = e.resume && !this.opts.reducedMotion ? this.temporal(e.resume, now) : 0;
      e.resume = undefined;
    }
    if (this.opts.reducedMotion) return e.gone === undefined ? 1 : 0;
    const f = e.from ?? 0;
    const fadeIn = f + (1 - f) * smooth((now - e.born) / APPEAR_SEC);
    const fadeOut = e.gone === undefined ? 1 : 1 - smooth((now - e.gone) / APPEAR_SEC);
    return fadeIn * fadeOut;
  }

  /** Track from a vehicle's lead point back to the rear of its last car, in map px. */
  private lengthPx(v: Vehicle, mode: Mode): number {
    return tailMetres(mode, v.cars || 1) * this.m.pxPerMetre;
  }

  /** Fading out toward the edge of the map art; 0 off it. */
  private nearMapEdge(p: { x: number; y: number }): number {
    return smooth(drawnDepth(this.drawn, p) / this.m.pxPerMetre / MAP_EDGE_FADE_METRES);
  }

  /** Fading out toward a track end cut at the corridor's edge, and seaward of a tube mouth. */
  private alongTrack(lt: LineTrack, s: number): number {
    const metres = lt.track.metresAt(s);
    const toEnd = Math.min(lt.open.start ? metres : Infinity, lt.open.end ? lt.track.metres - metres : Infinity);
    let a = smooth(toEnd / TRACK_END_FADE_METRES);
    const mouth = this.mouths.get(lt);
    if (mouth) {
      const seaward = (metres - mouth.at) * mouth.seaward;
      if (seaward > 0) a *= 1 - smooth(seaward / mouth.tube.fadeMetres);
    }
    return a;
  }
}
