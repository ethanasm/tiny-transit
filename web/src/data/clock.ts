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
 * instead: the one that puts the server's clock furthest on. That lead over the latest snapshot
 * shrinks by LEAD_DECAY seconds for every second the latest arrived after it, so a fast reply
 * followed by slow ones is let go of a little at each snapshot, slowly enough for MotionClock to
 * slew, never in one step.
 */
export class ServerClock {
  /**
   * Seconds of lead lost per second of age: far under MotionClock.SLEW, so MotionClock absorbs the
   * small step back at each snapshot (0.15 s every 15 s). A 3 s lead takes five minutes to go.
   */
  static readonly LEAD_DECAY = 0.01;
  /** The least late snapshot so far: its generatedAt and the monotonic time it arrived (ms). */
  private best: { server: number; at: number } | null = null;
  /** When the latest snapshot arrived, monotonic ms. */
  private latestAt = 0;

  constructor(
    private readonly monotonicMs: () => number = () => performance.now(),
    private readonly wallMs: () => number = () => Date.now(),
  ) {}

  /** Call when a snapshot arrives. */
  sync(generatedAt: number): void {
    const at = this.monotonicMs();
    this.latestAt = at;
    // Ranked by how far on each puts the clock, less its decayed lead: generatedAt - at + decay * at.
    const k = ServerClock.LEAD_DECAY;
    const rank = (server: number, atMs: number) => server - atMs / 1000 + (k * atMs) / 1000;
    if (this.best && rank(this.best.server, this.best.at) > rank(generatedAt, at)) return;
    this.best = { server: generatedAt, at };
  }

  /** Server time in unix seconds. Before the first snapshot, the phone's clock is all there is. */
  now(): number {
    if (!this.best) return this.wallMs() / 1000;
    const { server, at } = this.best;
    return server + (this.monotonicMs() - at) / 1000 - (ServerClock.LEAD_DECAY * (this.latestAt - at)) / 1000;
  }
}

export const clock = new ServerClock();

export function serverNow(): number {
  return clock.now();
}
