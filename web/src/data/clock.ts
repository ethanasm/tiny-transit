/**
 * The server's clock as seen from the phone: the last snapshot's generatedAt plus the time
 * elapsed on the phone's monotonic clock since that snapshot arrived. The phone's wall clock
 * may be minutes off, or changed by the user; ages and freshness are never measured against it.
 */
export class ServerClock {
  private base: { server: number; at: number } | null = null;

  constructor(
    private readonly monotonicMs: () => number = () => performance.now(),
    private readonly wallMs: () => number = () => Date.now(),
  ) {}

  /** Call when a snapshot arrives. */
  sync(generatedAt: number): void {
    this.base = { server: generatedAt, at: this.monotonicMs() };
  }

  /** Server time in unix seconds. Before the first snapshot, the phone's clock is all there is. */
  now(): number {
    if (!this.base) return this.wallMs() / 1000;
    return this.base.server + (this.monotonicMs() - this.base.at) / 1000;
  }
}

export const clock = new ServerClock();

export function serverNow(): number {
  return clock.now();
}
