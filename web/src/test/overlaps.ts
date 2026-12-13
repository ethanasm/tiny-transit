// Counts, frame by frame, vehicles drawn on top of one another or passing one another where they
// share a track: the check on the replays in motion/fleet.test.ts. Vehicles share a track where
// SharedTracks says their two tracks are one (or they are on the same track): one of them on the
// shared stretch itself, and the other on it too or within a vehicle's length of either end, where
// it is coming onto the stretch or has just turned off it with its cars still on it.
import type { Mode, Vehicle } from "@tms/shared";
import { type FleetItem, noseMetres, tailMetres } from "../motion/fleet";
import { type SharedTracks, mapAlong } from "../motion/shared-track";
import type { Track } from "../motion/track";
import type { LineTrack } from "../vehicles/place";

export class OverlapCount {
  /** Pairs of vehicle ids ever drawn overlapping: the follower's nose inside the leader's length. */
  readonly pairs = new Set<string>();
  /** Pairs of vehicle ids ever seen sharing a track, overlapping or not. */
  readonly sharing = new Set<string>();
  /** Frames with at least one such pair, and pair-frames in all. */
  frames = 0;
  pairFrames = 0;
  /** "a b@t": a pair seen in one order and then the other in the next frame, both at full strength in both. */
  readonly passes: string[] = [];
  private last = new Map<string, number>();
  private readonly byTrack = new Map<Track, LineTrack>();

  constructor(
    private readonly shared: SharedTracks,
    all: readonly LineTrack[],
    private readonly modeOf: (v: Vehicle) => Mode,
  ) {
    for (const lt of all) this.byTrack.set(lt.track, lt);
  }

  add(items: FleetItem[], t: number): void {
    const live = items
      .filter((i) => !i.ghost && i.track && i.s !== undefined && i.presence > 0 && i.alpha > 0)
      .map((i) => {
        const lt = this.byTrack.get(i.track!)!;
        const mode = this.modeOf(i.vehicle);
        const cars = i.vehicle.cars || 1;
        return { i, lt, m: lt.track.metresAt(i.s!), nose: noseMetres(mode, cars), tail: tailMetres(mode, cars) };
      })
      .sort((a, b) => (a.i.vehicle.id < b.i.vehicle.id ? -1 : 1));
    const now = new Map<string, number>();
    let any = false;
    for (let x = 0; x < live.length; x++) {
      for (let y = x + 1; y < live.length; y++) {
        const p = live[x]!;
        const q = live[y]!;
        if (p.lt.agency !== q.lt.agency) continue;
        if (Math.hypot(p.i.placement.x - q.i.placement.x, p.i.placement.y - q.i.placement.y) > 6000) continue;
        let d: number | null = null; // p ahead of q by d metres
        if (p.lt === q.lt) d = p.m - q.m;
        else
          for (const r of this.shared.runs(p.lt, q.lt)) {
            const len = Math.max(p.nose + p.tail, q.nose + q.tail);
            const pIn = p.m >= r.a[0]! && p.m <= r.a.at(-1)!;
            const qIn = q.m >= r.b[0]! && q.m <= r.b.at(-1)!;
            const pNear = p.m >= r.a[0]! - len && p.m <= r.a.at(-1)! + len;
            const qNear = q.m >= r.b[0]! - len && q.m <= r.b.at(-1)! + len;
            if ((pIn && qNear) || (qIn && pNear)) {
              d = p.m - mapAlong(r.b, r.a, q.m);
              break;
            }
          }
        if (d === null) continue;
        const key = `${p.i.vehicle.id} ${q.i.vehicle.id}`;
        this.sharing.add(key);
        now.set(key, d * (p.i.alpha === 1 && q.i.alpha === 1 ? 1 : NaN));
        const need = d >= 0 ? p.tail + q.nose : q.tail + p.nose;
        if (Math.abs(d) < need) {
          this.pairs.add(key);
          this.pairFrames++;
          any = true;
        }
        const was = this.last.get(key);
        const sd = Math.sign(d);
        if (was !== undefined && !Number.isNaN(was) && p.i.alpha === 1 && q.i.alpha === 1 && sd !== 0 && Math.sign(was) !== 0 && sd !== Math.sign(was)) this.passes.push(`${key}@${t.toFixed(2)}`);
      }
    }
    if (any) this.frames++;
    this.last = now;
  }
}
