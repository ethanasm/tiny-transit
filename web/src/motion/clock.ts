/**
 * Time for animation: the server clock as the page sees it, held still instead of running
 * backwards. Each snapshot re-syncs the server clock, and network delay makes that a small step
 * back; positions are worked out from time, so a step back would make every vehicle pause and
 * hold. A step back of more than `rebaseSec` (the phone's own clock replaced by the server's on
 * the first snapshot, say) is taken as it is rather than freezing everything until time catches
 * up; VehicleMotion still never shows a vehicle moving backwards.
 */
export class MotionClock {
  private last = -Infinity;

  constructor(
    private readonly source: () => number,
    private readonly rebaseSec = 1,
  ) {}

  now(): number {
    const t = this.source();
    if (t > this.last || t < this.last - this.rebaseSec) this.last = t;
    return this.last;
  }
}

/** The start of the `every`-second step that t falls in. */
export function stepped(t: number, every: number): number {
  return Math.floor(t / every) * every;
}
