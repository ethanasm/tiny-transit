// Every vehicle in the snapshot, moving along its track from frame to frame.
import type { Agency, MapManifest, Mode, Snapshot, TripPrediction, Vehicle } from "@tms/shared";
import { EDGE_RUN_MPS, inBounds } from "@tms/shared";
import { type Drawn, type Rect, drawnArea, drawnDepth } from "../map/extent";
import { nearestOnLine, toEN } from "../map/geom";
import { LANES, type LineTrack, type Placement, type Tracks, type View, placeVehicle, viewFor } from "../vehicles/place";
import { TUBE_MOUTHS, type TubeMouth } from "../vehicles/portals";
import { SPRITE_SIZE, UNITS_PER_METRE, trainLook } from "../vehicles/sprites";
import { SharedTracks, groundPoint } from "./shared-track";
import { GAP_MARGIN_METRES, type Runner, Spacing, holdAt } from "./spacing";
import type { Track } from "./track";
import { AT_STOP_METRES, BRAKING, HIDE_AFTER_SEC, HOLD_AHEAD_METRES, type MotionState, type PlanStop, SPEED_CAP_KMH, VehicleMotion } from "./vehicle-motion";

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

const noses = new Map<string, number>();
/**
 * Metres of track from a vehicle's lead point forward to the front of its lead car as it is drawn:
 * half the lead car, for the longest of the vehicle's looks. 9.6 m for a Metro train, 6.3 m for a bus.
 */
export function noseMetres(mode: Mode, cars: number): number {
  const key = `${mode}:${cars}`;
  let metres = noses.get(key);
  if (metres === undefined) {
    metres = 0;
    for (const [view, angle] of LOOKS) {
      const look = trainLook(mode, cars, view, angle);
      metres = Math.max(metres, SPRITE_SIZE[look.cars[0]!][look.side ? 0 : 1] / 2 / UNITS_PER_METRE);
    }
    noses.set(key, metres);
  }
  return metres;
}

/** A vehicle fades in over this many seconds when it is first drawn, and out over as many when it goes. */
export const APPEAR_SEC = 0.8;
/**
 * A new fix this many metres back along the track a vehicle is on, and further on along its line's
 * track the other way, means it is running the other way: it has turned round at its terminal and
 * the feed still gives the direction it came in. It is then put on the other track, and kept there
 * while the feed repeats that direction and trip for it. GPS noise and a train held at a platform
 * move a fix back by far less; the recorded turn (Muni 2078 out of Chinatown) was 326 m.
 *
 * Only for a GPS fix. A position the worker estimated from a prediction (BART) moves back whenever
 * the prediction slips, 17 m for each second, and that train has not turned. And not against the
 * bearing: a vehicle that reports one more than a quarter turn off the other track is not on it.
 */
export const TURNED_BACK_METRES = 100;
/**
 * At the edge of the map art, under its fog, a vehicle fades in over this many metres as its lead
 * car comes onto the art, and out over as many as the rear of its last car leaves it.
 */
export const MAP_EDGE_FADE_METRES = 20;
/**
 * The fleet leaves out vehicles past the corridor's edge, where the tracks are cut. So a vehicle new to
 * the feed this close (metres of track) to the cut its track comes in at came in there, and one
 * that drops out of the feed this close to the cut its track goes out at has gone out there. It is
 * run in from where its track comes onto the map art, or on out until all of it is off the art,
 * instead of fading in, or standing and then fading out, where it was reported. A cut on the map
 * art is in view: past it the track carries on straight to the art's edge. About what each mode covers
 * between two fixes. Not BART: its positions are estimated right up to the corridor's edge
 * (RUN_OFF_MPS).
 */
export const EDGE_REACH_METRES: Partial<Record<Mode, number>> = { bus: 300, streetcar: 300, cablecar: 150, metro: 1000 };
/** A vehicle running on out does so at this share of its mode's speed cap. */
export const RUN_OUT_SHARE = 0.65;
/** A vehicle running in starts with its lead point this far off the map art, in metres; one running out stops with its rear as far off it. */
const CLEAR_OF_ART_METRES = 2;
/**
 * A snapshot this long after the one before (the page was hidden, the connection dropped) is read
 * like the first: the vehicles new in it were there already, and the ones gone from it left unseen.
 * None is run in or out. Snapshots come every 15 s.
 */
export const GAP_SEC = 60;
/**
 * The same for one agency's vehicles when its positions were fetched this long after the fetch
 * before, in seconds: the service kept sending snapshots with the old list while the feed was down.
 * Muni's are fetched about every 90 s, and a vehicle's reach is what it covers in one such step,
 * so one missed fetch (two steps, about 180 s) is over the line on purpose. The first list an
 * agency ever sends counts too: nothing says how long its vehicles had been there.
 */
export const FEED_GAP_SEC = 150;
/** A cut on the map art whose track, carried straight on, is still on the art this many metres later is not run out or in over. */
const PAST_CUT_MAX_METRES = 100;
/** A vehicle shown this far past where the feed has it again, in metres, did run on out: it starts afresh. */
const RAN_ON_METRES = 15;
/** Spare seconds a run out needs before the vehicle would be hidden for the age of its last fix. */
const RUN_OUT_SPARE_SEC = 10;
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
/**
 * A vehicle with no stops ahead on its track (no trip, or none of its trip's stops on this track) is
 * run on at its recent pace (VehicleMotion.pace) instead of standing at its fix until the next one:
 * glide(). Not below this pace, in m/s: a vehicle standing at a stop or a terminal reports a few
 * metres of GPS drift between fixes, and 0.5 m/s over a 90 s gap is 45 m, more than drift.
 */
export const GLIDE_MIN_MPS = 0.5;
/**
 * It glides for the time between its last two fixes and this many seconds more, so that it is still
 * on its way when the next fix comes in. A fix reaches the page 10 to 30 s after its time, the page
 * polls every 15 s, and braking to rest from a Metro train's pace takes about 5 s: 30 + 15 + 5.
 */
export const GLIDE_MARGIN_SEC = 50;
/**
 * Nor from two fixes less than this far apart, in metres, however far apart in time: GPS wanders a
 * few metres at a stop, and fixes 15 s apart that wander 9 m give 0.6 m/s, over GLIDE_MIN_MPS. A
 * floor on the distance, not a floor on the pace that grows as the fixes get closer in time.
 */
export const GLIDE_MIN_METRES = 20;
/**
 * And never for longer than this: past it, with no news, it stops where the guess has it.
 *
 * It glides at its whole pace, not a share of it. Replayed with every trip taken away, the twelve
 * trains in web/src/test/metro-live.json glided into 12 new fixes: 9 landed ahead of where they were
 * drawn (41 to 371 m, eased forward), 2 a few metres behind (4 and 11 m, which the ease takes in
 * without a stop), and 1 462 m behind, a train that had stopped, which held 45 s. At 0.8 of the
 * pace that hold is still 42 s and every forward correction 20 to 60 m larger.
 */
export const GLIDE_MAX_SEC = 150;
/**
 * Nor further than this past its fix, in metres: the furthest it can be drawn ahead of a vehicle
 * that stopped at its fix, where no stop of its line is known (Tracks.lineStops bounds the rest).
 * Lower brings standing back: a train running steadily at 5 m/s glides 700 m, and with a cap of
 * 400 m it stands 380 s of 15 min waiting for its fixes, against 213 s at 600 m or with no cap.
 * (A train whose 70 s dwell its fixes miss is drawn at most 181 m ahead of where it is with any cap
 * from 600 m up: GLIDE_CATCH_UP bounds that.)
 */
export const GLIDE_MAX_METRES = HOLD_AHEAD_METRES;

export interface FleetItem {
  /** The vehicle, with lat and lon where it is drawn now. */
  vehicle: Vehicle;
  placement: Placement;
  /** 1, except while fading across a large correction. */
  alpha: number;
  /**
   * 1 when fully in sight. Less while it fades in or out: just appeared or gone from the feed,
   * at the edge of the map art, or seaward of a tube mouth.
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
  /** Not in the latest snapshot. */
  missing?: boolean;
  /**
   * Its fixes run against the direction the feed gives, so it is on the other direction's track
   * (TURNED_BACK_METRES): what the feed said of it then. Dropped when the feed says otherwise.
   */
  turned?: { direction: Vehicle["direction"]; tripId: string | null };
  /** Out of sight at the last frame: off the art, or past a tube's fade. */
  unseen?: boolean;
  /** Brought into sight by a correction too large to slide: fading in as a new vehicle does, not crossfading. */
  landing?: boolean;
  /** Whether, once missing, it was run on out of the corridor. Unset until that is decided, at the next frame. */
  out?: boolean;
  /**
   * What was drawn of it at the last frame, and how much of it the map showed there apart from
   * fading in and out (at the art's edge, at a tube mouth, for room on its track). Unset if nothing
   * was. Its ghost is drawn there.
   */
  drawn?: { item: FleetItem; scene: number };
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
 * crossfades; at the edge of the map art and at a tube mouth it fades as it goes; where its track
 * is cut at the corridor's edge it runs in from the art's edge and on out over it. Vehicles that
 * share a track (a train behind another in one tunnel, a bus behind another in one lane) keep their
 * order and stay a vehicle's length apart (space(), spacing.ts).
 */
export class Fleet {
  private entries = new Map<string, Entry>();
  /** Gone from `entries`, still fading out. */
  private leaving: Entry[] = [];
  private readonly mouths = new Map<LineTrack, MouthOn>();
  /** How far each track carries on past its cut ends to the map art's edge (see pastCut). */
  private readonly cuts = new Map<LineTrack, { start: number; end: number }>();
  /** When the last snapshot was generated; null before the first. */
  private lastAt: number | null = null;
  /** When each agency's positions in the last snapshot were fetched. */
  private readonly fetched: Partial<Record<Agency, number>> = {};
  private readonly drawn: Drawn;
  /** Keeps vehicles that share a track in order and apart (spacing.ts). */
  private readonly spacing: Spacing;

  constructor(
    private readonly tracks: Tracks,
    private readonly m: MapManifest,
    /** `drawn`: the rectangles the art fills, when it does not fill the map's (lidar/extent.json). Default: all of it. */
    private readonly opts: { modeOf: (v: Vehicle) => Mode; reducedMotion?: boolean; tubes?: TubeMouth[]; drawn?: Rect[] | null },
  ) {
    this.drawn = drawnArea(opts.drawn ?? null, m.width, m.height);
    this.spacing = new Spacing(new SharedTracks(tracks.all));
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
    // Per agency: nothing was seen of its vehicles for too long to say how they came or went.
    const gap = this.lastAt === null || snap.generatedAt - this.lastAt > GAP_SEC;
    this.lastAt = snap.generatedAt;
    const cold = { muni: gap, bart: gap };
    for (const [agency, at] of [["muni", snap.fetchedAt.muniPositions], ["bart", snap.fetchedAt.bart]] as const) {
      const was = this.fetched[agency];
      if (at === null) continue;
      if (was === undefined || at - was > FEED_GAP_SEC) cold[agency] = true;
      this.fetched[agency] = at;
    }
    for (const v of snap.vehicles) {
      // On its way, still past the corridor's edge: the rows say where it is. It comes into the
      // fleet, and slides in from the edge, once it is inside.
      if (v.agency === "muni" && !inBounds(this.tracks.staticData.bounds, v)) continue;
      const old = this.entries.get(v.id);
      const { loc, turned, from, last } = this.locate(v, old);
      if (!loc) {
        if (old?.lineTrack) this.leaving.push(old); // off its track: crossfade to where the feed puts it
        const kept = old && !old.lineTrack;
        // `turned` is kept: one fix off its line does not undo what its fixes along it showed.
        next.set(v.id, { vehicle: v, lineTrack: null, motion: null, born: kept && old.gone === undefined ? old.born : undefined, resume: kept && old.gone !== undefined ? old : undefined, turned });
        continue;
      }
      const track = loc.lineTrack.track;
      // One that ran on out and is in the feed again with a newer fix starts afresh, its old self
      // fading out where it got to: eased back, it would hold there. One that had not got going
      // carries on as it was.
      const far = old?.out && old.motion && track.metresAt(old.motion.shownAt ?? loc.s) - track.metresAt(loc.s) > RAN_ON_METRES;
      const ranOn = far && v.fixTime > old.vehicle.fixTime;
      const same = old?.motion && old.lineTrack === loc.lineTrack && !ranOn;
      if (same && far) {
        // Back with the fix it ran out with, or an older one: that says nothing new about where it
        // is. It keeps running on out as it was. Started afresh at that fix it would be drawn going
        // back, and given its old plan again it would stand where it got to.
        next.set(v.id, { ...old, vehicle: v });
        continue;
      }
      if (same && v.fixTime < old.vehicle.fixTime) {
        // A fix older than the one it has (the feed sent an earlier one again) says nothing new: it
        // carries on as it was, with its newer fix, its pace and its plan. It is in the feed, though.
        next.set(v.id, { ...old, missing: false, out: undefined });
        continue;
      }
      let motion = same ? old.motion! : null;
      if (!motion) {
        if (old) this.leaving.push(old); // onto another track, or back after running out: crossfade
        motion = new VehicleMotion(track, this.opts.modeOf(v), { reducedMotion: this.opts.reducedMotion });
        if (!old && !cold[v.agency]) {
          this.inFromEdge(motion, loc.lineTrack, loc.s);
          this.outOfTube(motion, loc.lineTrack, loc.s);
        }
        // Turned round: it sets off along its new track from where it was shown on the old one. Its
        // last fix, read on the new track as the turn was found, gives its pace along it.
        if (from !== undefined) motion.startFrom(from);
        if (last !== undefined && old) motion.setFix(last, old.vehicle.fixTime);
      }
      const m = motion;
      m.seen = (at) => this.inSight(loc.lineTrack, at, v, m.mode);
      motion.setFix(loc.s, v.fixTime);
      const trip = v.tripId ? trips.get(v.tripId) : undefined;
      motion.setPlan(this.plan(loc.lineTrack, motion, loc.s, v.fixTime, trip));
      if (same && old.gone !== undefined && v.fixTime <= old.vehicle.fixTime) {
        next.set(v.id, { ...old, vehicle: v }); // the same stale fix again: still going
        continue;
      }
      // Back after being hidden: fade in again, from however much of it still showed.
      next.set(v.id, {
        vehicle: v,
        lineTrack: loc.lineTrack,
        motion,
        born: same && old.gone === undefined ? old.born : undefined,
        resume: same && old.gone !== undefined ? old : undefined,
        turned,
        landing: same ? old.landing : undefined, // a snapshot that comes while it fades in does not stop that
      });
    }
    // A vehicle missing from one snapshot (a feed gap, a layover) keeps its motion, so it comes
    // back eased or faded rather than jumping; it goes once it would be hidden anyway.
    for (const [id, old] of this.entries) {
      if (next.has(id)) continue;
      if (snap.generatedAt - old.vehicle.fixTime <= HIDE_AFTER_SEC) {
        old.missing = true;
        if (cold[old.vehicle.agency]) old.out ??= false; // it went while no one was looking: it stands and fades where it was
        next.set(id, old);
      } else this.leaving.push(old);
    }
    this.entries = next;
  }

  /**
   * The track a vehicle is on and where along it. That is the track of the direction the feed
   * gives, unless its fixes run back along that one and on along the other (TURNED_BACK_METRES).
   * `turned` is then what to remember of it, and `from` where it is shown now, as a place on the
   * track it is moved to (map px), when this fix is the one that moved it.
   */
  private locate(v: Vehicle, old: Entry | undefined): { loc: { lineTrack: LineTrack; s: number } | null; turned?: Entry["turned"]; from?: number; last?: number } {
    const facing = (x: Vehicle, flip: boolean): Vehicle => (flip && x.direction ? { ...x, direction: x.direction === "inbound" ? "outbound" : "inbound" } : x);
    const held = old?.turned && old.turned.direction === v.direction && old.turned.tripId === v.tripId;
    let flip = !!held;
    let loc = this.tracks.locateVehicle(facing(v, flip));
    let from: number | undefined;
    let lastS: number | undefined;
    if (loc && v.direction && v.source === "gps" && old && old.lineTrack === loc.lineTrack && v.fixTime > old.vehicle.fixTime) {
      // Its last fix, read as this one is read.
      const last: Vehicle = { ...v, lat: old.vehicle.lat, lon: old.vehicle.lon, bearing: old.vehicle.bearing };
      const metres = (at: { lineTrack: LineTrack; s: number }) => at.lineTrack.track.metresAt(at.s);
      const was = this.tracks.locateVehicle(facing(last, flip));
      if (was && was.lineTrack === loc.lineTrack && metres(was) - metres(loc) > TURNED_BACK_METRES) {
        const a = this.tracks.locateVehicle(facing(last, !flip));
        const b = this.tracks.locateVehicle(facing(v, !flip));
        if (a && b && a.lineTrack === b.lineTrack && b.lineTrack !== loc.lineTrack && metres(b) > metres(a) && this.headsAlong(v, b.lineTrack, b.s)) {
          const shownAt = old.motion?.shownAt;
          const here = shownAt != null ? this.tracks.locateVehicle({ ...facing(v, !flip), bearing: null, ...this.tracks.groundAt(loc.lineTrack, shownAt) }) : null;
          // No further on than its fix: shown past that, it would be faded back to it at once.
          from = here && here.lineTrack === b.lineTrack ? Math.min(here.s, b.s) : a.s;
          lastS = a.s;
          flip = !flip;
          loc = b;
        }
      }
    }
    return { loc, turned: flip ? { direction: v.direction, tripId: v.tripId } : undefined, from, last: lastS };
  }

  /**
   * Whether the bearing a vehicle reports lets it be running along a track at s: within a quarter
   * turn of the track there. So does no bearing, and 0, which the feed also sends for "none".
   */
  private headsAlong(v: Vehicle, lt: LineTrack, s: number): boolean {
    if (!v.bearing) return true;
    const d = 10 * this.m.pxPerMetre;
    const a = this.tracks.groundAt(lt, s - d);
    const b = this.tracks.groundAt(lt, s + d);
    const east = (b.lon - a.lon) * Math.cos((a.lat * Math.PI) / 180);
    const north = b.lat - a.lat;
    const rad = (v.bearing * Math.PI) / 180;
    return east * Math.sin(rad) + north * Math.cos(rad) > 0;
  }

  /**
   * A new vehicle near the cut its track comes in at (see EDGE_REACH_METRES) came along the track
   * from there: it starts where that brought it onto the map art and runs up to its fix.
   */
  private inFromEdge(motion: VehicleMotion, lt: LineTrack, s: number): void {
    const reach = EDGE_REACH_METRES[motion.mode];
    if (reach === undefined || !lt.open.start || lt.track.metresAt(s) > reach) return;
    const from = this.ontoArt(lt, s);
    if (from !== null) motion.startFrom(from);
  }

  /**
   * Back along the track from s, and straight on back past a cut start, the nearest place where a
   * vehicle's lead point is just off the map art, in map px along the track. Null if it is off the
   * art at s, or if there is no such place.
   */
  private ontoArt(lt: LineTrack, s: number): number | null {
    const off = (at: number) => this.offArt(lt.track.pointAt(at));
    if (off(s)) return null;
    const step = 5 * this.m.pxPerMetre;
    const past = this.pastCut(lt, "start");
    const back = -((Number.isFinite(past) ? past : 0) + step); // by here, at the latest, it is off the art
    for (let on = s; on > back; on -= step) {
      if (!off(on - step)) continue;
      let lo = on - step;
      let hi = on;
      for (let i = 0; i < 8; i++) {
        const mid = (lo + hi) / 2;
        if (off(mid)) lo = mid;
        else hi = mid;
      }
      return lo - CLEAR_OF_ART_METRES * this.m.pxPerMetre;
    }
    return null;
  }

  /**
   * A vehicle that drops out of the feed near the cut its track goes out at (see
   * EDGE_REACH_METRES) runs on past it, and stops once all of it is off the map art: far enough on
   * that it is still at speed as its rear leaves the art. Not if its last fix is so old that it
   * would be hidden before it got there. Says whether it did.
   */
  private runOut(e: Entry, s: number, now: number): boolean {
    const { lineTrack: lt, motion } = e;
    if (!lt || !motion || !lt.open.end) return false;
    const reach = EDGE_REACH_METRES[motion.mode];
    const past = this.pastCut(lt, "end");
    if (reach === undefined || lt.track.metres - lt.track.metresAt(s) > reach || !Number.isFinite(past)) return false;
    const mps = (RUN_OUT_SHARE * SPEED_CAP_KMH[motion.mode]) / 3.6;
    const clear = tailMetres(motion.mode, e.vehicle.cars || 1) + (mps * mps) / (2 * BRAKING) + CLEAR_OF_ART_METRES;
    const to = lt.track.length + past + clear * this.m.pxPerMetre;
    // It sets off now, or when a stop still ahead in its plan lets it go.
    const setOff = Math.max(now, motion.planEnd ?? now);
    const seconds = (lt.track.metresAt(to) - lt.track.metresAt(s)) / mps + RUN_OUT_SPARE_SEC;
    if (setOff - e.vehicle.fixTime + seconds > HIDE_AFTER_SEC) return false;
    motion.runOn(to, mps, now);
    return true;
  }

  /**
   * Map px from a track's cut end, straight on the way the track was going, to the edge of the map
   * art. 0 for an end that is not cut, or is cut off the art; Infinity if the art's edge is more
   * than PAST_CUT_MAX_METRES on.
   */
  private pastCut(lt: LineTrack, end: "start" | "end"): number {
    let known = this.cuts.get(lt);
    if (!known) {
      const reach = (at: number, on: 1 | -1): number => {
        const off = (px: number) => this.offArt(lt.track.pointAt(at + on * px));
        if (off(0)) return 0;
        const step = 2 * this.m.pxPerMetre;
        for (let hi = step; hi <= PAST_CUT_MAX_METRES * this.m.pxPerMetre; hi += step) {
          if (!off(hi)) continue;
          let lo = hi - step;
          for (let i = 0; i < 8; i++) {
            const mid = (lo + hi) / 2;
            if (off(mid)) hi = mid;
            else lo = mid;
          }
          return hi;
        }
        return Infinity;
      };
      known = { start: lt.open.start ? reach(0, -1) : 0, end: lt.open.end ? reach(lt.track.length, 1) : 0 };
      this.cuts.set(lt, known);
    }
    return known[end];
  }

  /** A new train inland of a tube mouth starts where it comes into sight, seaward, and runs out to its fix. */
  private outOfTube(motion: VehicleMotion, lt: LineTrack, s: number): void {
    const mouth = this.mouths.get(lt);
    if (!mouth || mouth.seaward !== -1) return; // only on a track that runs in from the sea
    const metres = lt.track.metresAt(s);
    const from = Math.max(0, mouth.at - mouth.tube.fadeMetres);
    if (metres > from && metres <= mouth.at + SLIDE_IN_METRES) motion.startFrom(lt.track.sAt(from));
  }

  /**
   * The trip's stops on this track, then (where RUN_OFF_MPS says) a run to the corridor's edge. With
   * no stops ahead and no run off, a glide on at its recent pace (glide()). The run off wins over the
   * glide: an estimated BART train with no stops ahead goes on to the corridor's edge as before.
   */
  private plan(lt: LineTrack, motion: VehicleMotion, s: number, fixTime: number, trip: TripPrediction | undefined): PlanStop[] {
    const stops = trip ? this.tracks.planStops(lt, trip.stops) : [];
    const speed = RUN_OFF_MPS[motion.mode];
    if (!speed || !lt.open.end) return this.stopsAhead(lt, stops, s, fixTime) ? stops : this.glide(lt, motion, s, fixTime);
    const last = stops[stops.length - 1];
    const from = last ? Math.max(last.s, s) : s;
    const metres = lt.track.metres - lt.track.metresAt(from);
    if (metres < 1) return stops;
    const arrive = Math.max(last?.depart ?? fixTime, fixTime) + metres / speed;
    return [...stops, { s: lt.track.length, arrive, depart: arrive }];
  }

  /**
   * Whether any of `stops` is ahead of a vehicle at s when fixTime: past it by more than
   * AT_STOP_METRES, or one it is standing at (within AT_STOP_METRES) that it has yet to leave. Stops
   * further behind (a trip's stops it has passed, the ones before it got onto this track) do not
   * count: with none ahead it glides (glide()), rather than standing at each fix.
   */
  private stopsAhead(lt: LineTrack, stops: PlanStop[], s: number, fixTime: number): boolean {
    const m = lt.track.metresAt(s);
    return stops.some((x) => {
      const d = lt.track.metresAt(x.s) - m;
      return d > AT_STOP_METRES || (d >= -AT_STOP_METRES && x.depart > fixTime);
    });
  }

  /**
   * For a vehicle with no stops ahead: one guessed stop where it would be if it kept up its recent
   * pace for the time between its last two fixes and GLIDE_MARGIN_SEC more, capped at GLIDE_MAX_SEC
   * and GLIDE_MAX_METRES. No further on than the next place its line stops (Tracks.lineStops) past
   * the one it may be standing at, within AT_STOP_METRES of its fix: it may be dwelling there, and
   * it waits there for the next fix, as a train does. Nor past the end of its track. It cruises
   * there at that pace and, if no new fix comes first, brakes to rest there. None with a pace under
   * GLIDE_MIN_MPS, or from fixes under GLIDE_MIN_METRES apart, or none at all.
   */
  private glide(lt: LineTrack, motion: VehicleMotion, s: number, fixTime: number): PlanStop[] {
    const pace = motion.pace;
    if (!pace || pace.mps < GLIDE_MIN_MPS || pace.mps * pace.sec < GLIDE_MIN_METRES) return [];
    const mps = pace.mps;
    const from = lt.track.metresAt(s);
    const stop = this.tracks.lineStops(lt).find((m) => m > from + AT_STOP_METRES);
    const metres = Math.min(mps * Math.min(GLIDE_MAX_SEC, pace.sec + GLIDE_MARGIN_SEC), GLIDE_MAX_METRES, (stop ?? Infinity) - from, lt.track.metres - from);
    if (metres < 1) return [];
    const arrive = fixTime + metres / mps;
    return [{ s: lt.track.sAt(from + metres), arrive, depart: arrive, cruise: mps, guess: true }];
  }

  frame(now: number): FleetItem[] {
    const out: FleetItem[] = [];
    const spaced = this.space(now);
    for (const e of this.entries.values()) {
      const s = spaced.get(e);
      const item = this.place(e, now, s?.state, s?.fit);
      if (item) out.push(item);
    }
    this.leaving = this.leaving.filter((e) => {
      if (e.born === undefined || !e.drawn) return false; // never drawn, or out of sight when it went: nothing to fade
      e.gone ??= now;
      if (this.opts.reducedMotion || now - e.gone >= APPEAR_SEC) return false;
      // It stands where it was last drawn while it fades: it is held behind no one, and gliding on
      // it would run into whatever is ahead of it.
      const presence = this.temporal(e, now) * e.drawn.scene;
      if (presence > 0) out.push({ ...e.drawn.item, presence, ghost: true });
      return true;
    });
    return out;
  }

  /**
   * Where each vehicle on a track is along it at `now`, held behind any vehicle in front of it on
   * the same track (spacing.ts): leaders are worked out first, and each follower is held no further
   * on than its leaders' places this frame, less the gap. Every vehicle on a track takes part, drawn
   * or not (off the art, out in the tube, not yet run in), so vehicles are in order before they come
   * into sight, and ones fading out for an old fix hold others back until they have gone. One fading
   * across a large correction takes part where it lands: it lands behind any vehicle it does not fit
   * in front of, and holds others back from there. Ghosts, the old selves of vehicles that have moved
   * on, do not take part. Then any follower held behind a stuck leader for long enough is let past.
   *
   * No vehicle is drawn before the start of its track: there is no track there. One with no room
   * behind the one ahead before then waits at the start, and is not drawn there, on top of the one
   * ahead: it fades in over the last GAP_MARGIN_METRES of room the one ahead makes (`fit`).
   */
  private space(now: number): Map<Entry, { state: MotionState; fit: number }> {
    const entries: Entry[] = [];
    const runners: Runner[] = [];
    for (const e of this.entries.values()) {
      const { motion, lineTrack: lt } = e;
      if (!motion || !lt) continue;
      // Hidden for the age of its fix: never drawn, or gone: it holds no one back.
      if (now - e.vehicle.fixTime > HIDE_AFTER_SEC && (e.born === undefined || (e.gone !== undefined && (this.opts.reducedMotion || now - e.gone >= APPEAR_SEC)))) continue;
      const m = motion.placeFor(now);
      const p = groundPoint(lt.ground, m);
      const cars = e.vehicle.cars || 1;
      const landing = motion.isLanding;
      entries.push(e);
      const cap = SPEED_CAP_KMH[motion.mode] / 3.6;
      runners.push({
        id: e.vehicle.id,
        agency: lt.agency,
        lt,
        m,
        shown: motion.shownAt !== null && !landing,
        nose: noseMetres(motion.mode, cars),
        tail: tailMetres(motion.mode, cars),
        brake: (cap * cap) / (2 * BRAKING) + cap,
        e: p.e,
        n: p.n,
        key: motion,
        epoch: motion.jumps,
        landing,
      });
    }
    const states = new Map<Entry, { state: MotionState; fit: number }>();
    if (runners.length === 0) return states;
    const plan = this.spacing.plan(runners);
    // Metres along its track where each is this frame; until it is worked out, where it was.
    const at = runners.map((r) => r.m);
    const held = runners.map(() => false);
    const planned = runners.map(() => null as number | null);
    for (const i of plan.order) {
      let limit = Infinity;
      for (const k of plan.leaders[i]!) {
        const link = plan.links[k]!;
        limit = Math.min(limit, holdAt(link, at[link.lead]!));
      }
      const e = entries[i]!;
      const motion = e.motion!;
      const r = motion.at(now, Math.max(0, limit));
      states.set(e, { state: r, fit: limit >= 0 ? 1 : smooth((limit + GAP_MARGIN_METRES) / GAP_MARGIN_METRES) });
      // Landing: others are held back from where it lands, not from where it fades out.
      at[i] = motion.isLanding ? Math.min(motion.placeFor(now), limit) : e.lineTrack!.track.metresAt(r.s);
      // Where the feed has it, not where a guess runs it on to: a guess lets no one past.
      planned[i] = motion.reportedAt(now);
      held[i] = planned[i] !== null && planned[i]! > limit;
    }
    for (const i of this.spacing.settle(runners, plan, at, planned, held, now)) entries[i]!.motion!.jump(now);
    return states;
  }

  /**
   * Where an entry is drawn at `now`, or null if it isn't. `given`: its motion's state this frame, if
   * already worked out. `fit`: how much of it shows for the room it has on its track (space()).
   */
  private place(e: Entry, now: number, given?: MotionState, fit = 1): FleetItem | null {
    const { vehicle, lineTrack, motion } = e;
    e.drawn = undefined;
    if (!motion || !lineTrack) {
      const placement = placeVehicle(vehicle, this.tracks.staticData, this.m);
      if (!placement) return null;
      // On no track there is no tail to find: it goes by where the feed puts it.
      const scene = this.nearMapEdge(placement);
      const item = { vehicle, placement, alpha: 1, presence: this.temporal(e, now) * scene };
      e.drawn = { item, scene };
      return item;
    }
    const r = given ?? motion.at(now);
    if (r.hidden) {
      if (e.born === undefined) return null; // already hidden when it arrived
      e.gone ??= now;
    }
    if (e.missing && e.out === undefined) e.out = this.runOut(e, r.s, now);
    const track = lineTrack.track;
    const p = track.pointAt(r.s);
    const { edge, along } = this.sight(lineTrack, r.s, vehicle, motion.mode);
    if (edge === 0 || along === 0) {
      e.unseen = true;
      return null;
    }
    // A correction too large to slide is crossfaded: out where the vehicle was shown, in at its
    // fix (VehicleMotion, over FADE_SEC). When it was out of sight where it was shown there is
    // nothing to fade from, and the second half alone would bring it into sight in half of
    // FADE_SEC. It arrives as a new vehicle does instead, over APPEAR_SEC.
    if (r.alpha === 1) e.landing = undefined;
    else if (e.unseen && e.gone === undefined) {
      e.landing = true;
      e.born = undefined;
      e.resume = undefined; // from nothing, not from what showed of it before it was hidden
    }
    e.unseen = false;
    const screenAngle = track.angleAt(r.s, LEAD_METRES[motion.mode] * this.m.pxPerMetre);
    const level = this.tracks.levelAt(lineTrack, r.s);
    const placement: Placement = { x: p.x, y: p.y, screenAngle, view: viewFor(screenAngle), level, lane: level === "street" ? 0 : LANES[level][lineTrack.direction] };
    const scene = edge * along * fit;
    const presence = this.temporal(e, now) * scene;
    if (presence <= 0 && e.gone !== undefined) return null;
    const item = { vehicle: { ...vehicle, ...this.tracks.groundAt(lineTrack, r.s) }, placement, alpha: e.landing ? 1 : r.alpha, presence, track, s: r.s };
    e.drawn = { item, scene };
    return item;
  }

  /**
   * How much of a vehicle at s on lt the map shows: `edge` toward the art's edge, `along` toward a
   * tube's fade. Out of sight where either is 0.
   */
  private sight(lt: LineTrack, s: number, v: Vehicle, mode: Mode): { edge: number; along: number } {
    // The fog past the art's edge is solid, and a train is in sight until its last car is under it
    // too: at the edge it shows by whichever of its two ends is deeper inside the art.
    const lead = this.nearMapEdge(lt.track.pointAt(s));
    const edge = lead === 1 ? 1 : Math.max(lead, this.nearMapEdge(lt.track.pointAt(s - this.lengthPx(v, mode))));
    const along = edge === 0 ? 0 : this.alongTrack(lt, s); // 0 beyond a tube's fade: out of sight
    return { edge, along };
  }

  /** Whether a vehicle at s on lt is in sight (sight()): where place() draws it, and where it does not. */
  private inSight(lt: LineTrack, s: number, v: Vehicle, mode: Mode): boolean {
    const { edge, along } = this.sight(lt, s, v, mode);
    return edge > 0 && along > 0;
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

  /** Off the map art, or on its very edge: where nearMapEdge shows nothing. The one test of it, for the runs in and out too. */
  private offArt(p: { x: number; y: number }): boolean {
    return this.nearMapEdge(p) <= 0;
  }

  /**
   * Fading out seaward of a tube mouth. Not toward a cut end of the track: a vehicle near one is
   * out of sight when it is off the map art, and in plain sight when it is on it.
   */
  private alongTrack(lt: LineTrack, s: number): number {
    const mouth = this.mouths.get(lt);
    if (!mouth) return 1;
    const seaward = (lt.track.metresAt(s) - mouth.at) * mouth.seaward;
    return seaward > 0 ? 1 - smooth(seaward / mouth.tube.fadeMetres) : 1;
  }
}
