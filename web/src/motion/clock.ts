/**
 * Time for animation: the server clock as the page sees it, but smooth. A snapshot that arrives
 * less late than the ones before moves the server clock on (by under a second, for its
 * whole-second generatedAt), and a fading lead moves it back by a little at a time (ServerClock in
 * data/clock.ts). Positions are worked out from time, so a step would make every vehicle freeze or skip.
 * Instead this clock runs on the page's own monotonic time and is pulled toward the server clock
 * at most SLEW of a second per second, so it never runs backwards and never jumps. A gap over
 * `rebaseSec` (the phone's clock replaced by the server's on the first snapshot, say) is taken at
 * once; VehicleMotion still never shows a vehicle moving backwards.
 */
export class MotionClock {
  static readonly SLEW = 0.1;
  private last: { t: number; real: number } | null = null;

  constructor(
    private readonly source: () => number,
    private readonly rebaseSec = 2,
    private readonly real: () => number = () => performance.now() / 1000,
  ) {}

  now(): number {
    const target = this.source();
    const r = this.real();
    if (!this.last) {
      this.last = { t: target, real: r };
      return target;
    }
    const dt = Math.max(0, r - this.last.real);
    const predicted = this.last.t + dt;
    const err = target - predicted;
    const t = Math.abs(err) > this.rebaseSec ? target : predicted + Math.max(-MotionClock.SLEW * dt, Math.min(MotionClock.SLEW * dt, err));
    this.last = { t, real: r };
    return t;
  }
}

/** The start of the `every`-second step that t falls in. */
export function stepped(t: number, every: number): number {
  return Math.floor(t / every) * every;
}
