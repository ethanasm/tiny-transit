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

/**
 * What the open view asks for itself: only while it is open and looked at, and at once for each view that opens. The
 * answer to one view's request never reaches the next, even if that one asks the same.
 */
export class Asking<V, T = any> {
  private polls: Poll<T>[] = [];
  private id: string | undefined;

  /** `id` tells one view from another. */
  keep(id: string, view: V, asks: readonly { ask(view: V): Promise<T>; every: number; answered(answer: T | undefined, view: V): void; when?(view: V): boolean }[], looked: boolean): void {
    if (id !== this.id) {
      for (const p of this.polls) p.end();
      this.id = id;
      this.polls = asks.filter((a) => a.when?.(view) ?? true).map((a) => new Poll(() => a.ask(view), a.every, (answer) => a.answered(answer, view)));
    }
    for (const p of this.polls) p.keep(looked);
  }
}
