/**
 * The server's clock as seen from the phone: a snapshot's generatedAt plus the time elapsed on
 * the phone's monotonic clock since that snapshot arrived. The phone's wall clock may be minutes
 * off, or changed by the user; ages and freshness are never measured against it.
 *
 * A snapshot is always late by the time it took to arrive, and by up to a second more for its
 * whole-second generatedAt; one the Worker fetched a feed for can be seconds late. Reading the
 * clock from the latest snapshot alone set it back by that much each time, which froze every
 * moving vehicle (MotionClock takes a step over 2 s at once, and a vehicle never moves backwards)
 * and then threw them all forward at the next snapshot. So it goes by the least late of the
 * snapshots of the last WINDOW_SEC: the one that puts the server's clock furthest on.
 */
export class ServerClock {
  /** Snapshots that arrived this many seconds ago or less count. */
  static readonly WINDOW_SEC = 120;
  /** Each snapshot's generatedAt and the monotonic time it arrived (ms), oldest first. */
  private samples: { server: number; at: number }[] = [];

  constructor(
    private readonly monotonicMs: () => number = () => performance.now(),
    private readonly wallMs: () => number = () => Date.now(),
  ) {}

  /** Call when a snapshot arrives. */
  sync(generatedAt: number): void {
    const at = this.monotonicMs();
    this.samples = this.samples.filter((s) => at - s.at <= ServerClock.WINDOW_SEC * 1000);
    this.samples.push({ server: generatedAt, at });
  }

  /** Server time in unix seconds. Before the first snapshot, the phone's clock is all there is. */
  now(): number {
    let base: { server: number; at: number } | null = null;
    for (const s of this.samples) {
      if (!base || s.server - s.at / 1000 > base.server - base.at / 1000) base = s;
    }
    if (!base) return this.wallMs() / 1000;
    return base.server + (this.monotonicMs() - base.at) / 1000;
  }
}

export const clock = new ServerClock();

export function serverNow(): number {
  return clock.now();
}
