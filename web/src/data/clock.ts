/**
 * The server's clock as seen from the phone: a snapshot's generatedAt plus the time elapsed on
 * the phone's monotonic clock since that snapshot arrived. The phone's wall clock may be minutes
 * off, or changed by the user; ages and freshness are never measured against it.
 *
 * A snapshot is always late by the time it took to arrive, and by up to a second more for its
 * whole-second generatedAt; one the Worker fetched a feed for can be seconds late. Reading the
 * clock from the latest snapshot alone set it back by that much each time, which froze every
 * moving vehicle (MotionClock takes a step over 2 s at once, and a vehicle never moves backwards)
 * and then threw them all forward at the next snapshot. So it goes by the least late snapshot
 * instead: the one that puts the server's clock furthest on. Its lead over the later snapshots
 * shrinks by LEAD_DECAY seconds for every second between snapshots, but by no more than
 * MAX_LOST_PER_SNAPSHOT at any one, so a fast reply followed by slow ones is let go of a little at
 * each snapshot. Even after the page has been away for minutes the clock goes back at most half a
 * second at once, which MotionClock slews, never a step it would take whole.
 */
export class ServerClock {
  /**
   * Seconds of lead lost per second between snapshots: far under MotionClock.SLEW, so MotionClock
   * absorbs the small step back at each snapshot (0.15 s every 15 s). A 3 s lead takes five minutes to go.
   */
  static readonly LEAD_DECAY = 0.01;
  /** The most lead lost at one snapshot, however long since the one before: a quarter of MotionClock's 2 s rebase. */
  static readonly MAX_LOST_PER_SNAPSHOT = 0.5;
  /** The least late snapshot so far: its generatedAt and the monotonic time it arrived (ms). */
  private best: { server: number; at: number } | null = null;
  /** Seconds of the best snapshot's lead lost so far. */
  private lost = 0;
  /** When the latest snapshot arrived, monotonic ms. */
  private latestAt = 0;

  constructor(
    private readonly monotonicMs: () => number = () => performance.now(),
    private readonly wallMs: () => number = () => Date.now(),
  ) {}

  /** Call when a snapshot arrives. */
  sync(generatedAt: number): void {
    const at = this.monotonicMs();
    if (this.best) {
      this.lost += Math.min((ServerClock.LEAD_DECAY * (at - this.latestAt)) / 1000, ServerClock.MAX_LOST_PER_SNAPSHOT);
      this.latestAt = at;
      // Kept while, less what it has lost, it still puts the clock further on than this one.
      if (this.best.server + (at - this.best.at) / 1000 - this.lost > generatedAt) return;
    }
    this.best = { server: generatedAt, at };
    this.lost = 0;
    this.latestAt = at;
  }

  /** Server time in unix seconds. Before the first snapshot, the phone's clock is all there is. */
  now(): number {
    if (!this.best) return this.wallMs() / 1000;
    const { server, at } = this.best;
    return server + (this.monotonicMs() - at) / 1000 - this.lost;
  }
}

export const clock = new ServerClock();

export function serverNow(): number {
  return clock.now();
}
