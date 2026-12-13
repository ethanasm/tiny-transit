// Every vehicle in the snapshot, moving along its track from frame to frame.
import type { MapManifest, Mode, Snapshot, TripPrediction, Vehicle } from "@tms/shared";
import { LANES, type LineTrack, type Placement, type Tracks, placeVehicle, viewFor } from "../vehicles/place";
import type { Track } from "./track";
import { HIDE_AFTER_SEC, VehicleMotion } from "./vehicle-motion";

/** Rough length of a lead car in metres, used to turn it gradually through bends. */
const LEAD_METRES: Record<Mode, number> = { bus: 12, streetcar: 14, cablecar: 9, metro: 19, bart: 18 };

export interface FleetItem {
  /** The vehicle, with lat and lon where it is drawn now. */
  vehicle: Vehicle;
  placement: Placement;
  /** 1, except while fading across a large correction. */
  alpha: number;
  /** The track it runs on and where along it (map px), when it was matched to one. */
  track?: Track;
  s?: number;
}

interface Entry {
  vehicle: Vehicle;
  lineTrack: LineTrack | null;
  motion: VehicleMotion | null;
}

/**
 * Holds one VehicleMotion per vehicle. update() takes each snapshot: a vehicle near one of its
 * line's shapes gets that line's track, its fix and its trip's stops; one near none is drawn where
 * its feed puts it. frame() says where each is drawn at a moment.
 */
export class Fleet {
  private entries = new Map<string, Entry>();

  constructor(
    private readonly tracks: Tracks,
    private readonly m: MapManifest,
    private readonly opts: { modeOf: (v: Vehicle) => Mode; reducedMotion?: boolean },
  ) {}

  update(snap: Snapshot): void {
    const trips = new Map<string, TripPrediction>(snap.trips.map((t) => [t.tripId, t]));
    const next = new Map<string, Entry>();
    for (const v of snap.vehicles) {
      const loc = this.tracks.locateVehicle(v);
      if (!loc) {
        next.set(v.id, { vehicle: v, lineTrack: null, motion: null });
        continue;
      }
      const old = this.entries.get(v.id);
      const motion =
        old?.motion && old.lineTrack === loc.lineTrack
          ? old.motion
          : new VehicleMotion(loc.lineTrack.track, this.opts.modeOf(v), { reducedMotion: this.opts.reducedMotion });
      motion.setFix(loc.s, v.fixTime);
      const trip = v.tripId ? trips.get(v.tripId) : undefined;
      motion.setPlan(trip ? this.tracks.planStops(loc.lineTrack, trip.stops) : []);
      next.set(v.id, { vehicle: v, lineTrack: loc.lineTrack, motion });
    }
    // A vehicle missing from one snapshot (a feed gap, a layover) keeps its motion, so it comes
    // back eased or faded rather than jumping; it is dropped once it would be hidden anyway.
    for (const [id, old] of this.entries) {
      if (!next.has(id) && snap.generatedAt - old.vehicle.fixTime <= HIDE_AFTER_SEC) next.set(id, old);
    }
    this.entries = next;
  }

  frame(now: number): FleetItem[] {
    const out: FleetItem[] = [];
    for (const { vehicle, lineTrack, motion } of this.entries.values()) {
      if (!motion || !lineTrack) {
        const placement = placeVehicle(vehicle, this.tracks.staticData, this.m);
        if (placement) out.push({ vehicle, placement, alpha: 1 });
        continue;
      }
      const r = motion.at(now);
      if (r.hidden) continue;
      const track = lineTrack.track;
      const p = track.pointAt(r.s);
      if (!(p.x >= 0 && p.x <= this.m.width && p.y >= 0 && p.y <= this.m.height)) continue;
      const screenAngle = track.angleAt(r.s, LEAD_METRES[motion.mode] * this.m.pxPerMetre);
      const level = this.tracks.levelAt(lineTrack, r.s);
      out.push({
        vehicle: { ...vehicle, ...this.tracks.groundAt(lineTrack, r.s) },
        placement: { x: p.x, y: p.y, screenAngle, view: viewFor(screenAngle), level, lane: level === "street" ? 0 : LANES[level][lineTrack.direction] },
        alpha: r.alpha,
        track,
        s: r.s,
      });
    }
    return out;
  }
}
