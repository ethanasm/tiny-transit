// Asking the server for something again and again, for as long as the page is looked at.

/**
 * Only the latest request counts: an answer from before the page was hidden, or one that comes after a newer one was
 * asked for, says nothing about now. So `ask` only fetches, and `answered` keeps what it got.
 */
export class Poll<T> {
  private asks = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running = false;

  /** `answered` gets undefined when the server didn't answer. `every` is in milliseconds, from the last answer. */
  constructor(private readonly ask: () => Promise<T>, private readonly every: number, private readonly answered: (answer: T | undefined) => void) {}

  /** Starts, or asks again at once. */
  start(wait = 0): void {
    this.stop();
    this.running = true;
    if (wait) this.timer = setTimeout(() => void this.once(), wait);
    else void this.once();
  }

  /** What was asked for already still counts when it comes. */
  stop(): void {
    this.running = false;
    clearTimeout(this.timer);
  }

  /** Stops, and what was asked for no longer counts either. */
  end(): void {
    this.stop();
    this.asks++;
  }

  /** Runs only while it is needed, without asking again when it runs already. */
  keep(needed: boolean): void {
    if (!needed) this.stop();
    else if (!this.running) this.start();
  }

  private async once(): Promise<void> {
    const own = ++this.asks, answer = await this.ask().catch(() => undefined);
    if (own !== this.asks) return;
    // First, so that an answer that can't be used isn't the last.
    if (this.running) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.once(), this.every);
    }
    this.answered(answer);
  }
}
