// Subscriptions, used trials and pass counts, in D1.
import { mac } from "../accounts/crypto";
import type { Database } from "../accounts/d1";

export type Store = "app_store" | "stripe";

export interface Subscription {
  store: Store;
  sandbox: boolean;
  productId: string;
  isTrial: boolean;
  periodStartedAt: number;
  expiresAt: number;
  graceUntil: number | null;
  /** When the payment that is failing now first failed. */
  problemSince: number | null;
  willRenew: boolean;
  /** Known only when it comes from RevenueCat. */
  refundedAt?: number | null;
}

export interface Saved extends Subscription {
  checkedAt: number;
}

export const accessUntil = (s: Subscription) => Math.max(s.expiresAt, s.graceUntil ?? 0);

interface Row {
  store: Store;
  sandbox: number;
  product_id: string;
  is_trial: number;
  period_started_at: number;
  expires_at: number;
  grace_until: number | null;
  problem_since: number | null;
  will_renew: number;
  checked_at: number;
}

export class BillingStore {
  constructor(private readonly db: Database, private readonly secret: string, private readonly mode: "test" | "live") {}

  async exists(userId: string): Promise<boolean> {
    return (await this.db.prepare("SELECT 1 AS found FROM users WHERE id = ?").bind(userId).first()) !== null;
  }

  async isFree(userId: string): Promise<boolean> {
    return (await this.db.prepare("SELECT free FROM users WHERE id = ?").bind(userId).first<number>("free")) === 1;
  }

  async subscriptions(userId: string): Promise<Saved[]> {
    const { results } = await this.db.prepare("SELECT * FROM subscriptions WHERE user_id = ? ORDER BY expires_at DESC").bind(userId).all<Row>();
    return results
      .map((r) => ({
        store: r.store, sandbox: r.sandbox === 1, productId: r.product_id, isTrial: r.is_trial === 1, periodStartedAt: r.period_started_at,
        expiresAt: r.expires_at, graceUntil: r.grace_until, problemSince: r.problem_since, willRenew: r.will_renew === 1, checkedAt: r.checked_at,
      }))
      .filter((s) => !(this.mode === "live" && s.sandbox && s.store === "stripe"));
  }

  /**
   * Saves what RevenueCat said when asked at `readAt`, and notes any trial. `missing` are stored rows
   * it left out, which stay as they are and are only marked as checked, and `moved` are ones that now belong to another account. A
   * row saved from a later answer is left alone, which is why a moved one is ended and not deleted.
   */
  async save(userId: string, o: { found: Subscription[]; missing: Subscription[]; moved: Subscription[] }, now: number, readAt: number): Promise<void> {
    const trials = o.found.some((s) => s.isTrial) ? await this.identityHashes(userId) : [];
    const change = (set: string, s: Subscription, ...values: number[]) =>
      this.db.prepare(`UPDATE subscriptions SET ${set} WHERE user_id = ? AND store = ? AND sandbox = ? AND product_id = ? AND read_at <= ?`)
        .bind(...values, userId, s.store, Number(s.sandbox), s.productId, readAt);
    await this.db.batch([
      ...o.moved.map((s) => change("expires_at = MIN(expires_at, ?), grace_until = NULL, will_renew = 0, checked_at = ?, read_at = ?", s, now, now, readAt)),
      ...o.missing.map((s) => change("checked_at = ?", s, now)),
      ...o.found.map((s) => this.db.prepare(
        `INSERT INTO subscriptions
         (user_id, store, sandbox, product_id, is_trial, period_started_at, expires_at, grace_until, problem_since, will_renew, checked_at, read_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id, store, sandbox) DO UPDATE SET
         product_id = excluded.product_id, is_trial = excluded.is_trial, period_started_at = excluded.period_started_at, expires_at = excluded.expires_at,
         grace_until = excluded.grace_until, problem_since = excluded.problem_since, will_renew = excluded.will_renew, checked_at = excluded.checked_at, read_at = excluded.read_at
         WHERE read_at <= excluded.read_at`,
      ).bind(userId, s.store, Number(s.sandbox), s.productId, Number(s.isTrial), s.periodStartedAt, s.expiresAt, s.graceUntil, s.problemSince, Number(s.willRenew), now, readAt)),
      ...trials.map((hash) => this.noteTrial(hash, now)),
      // Something to run when there is nothing else, since a batch can't be empty.
      this.db.prepare("DELETE FROM apple_passes WHERE day < ?").bind(Math.floor(now / 86_400) - 1),
    ]);
  }

  private async identityHashes(userId: string): Promise<string[]> {
    const { results } = await this.db.prepare("SELECT provider, subject FROM identities WHERE user_id = ?").bind(userId).all<{ provider: string; subject: string }>();
    return Promise.all(results.map((i) => mac(this.secret, "used trial", `${i.provider}:${i.subject}`)));
  }

  private noteTrial(hash: string, now: number) {
    return this.db.prepare("INSERT OR IGNORE INTO used_trials (identity_hash, created_at) VALUES (?, ?)").bind(hash, now);
  }

  /** Before an account goes: a sign-in added after the trial has had it too. */
  async spreadTrial(userId: string, now: number): Promise<void> {
    if (await this.trialUsed(userId)) await this.db.batch((await this.identityHashes(userId)).map((hash) => this.noteTrial(hash, now)));
  }

  /** Whether any of this account's sign-ins has had a free trial, on this account or a deleted one. */
  async trialUsed(userId: string): Promise<boolean> {
    for (const hash of await this.identityHashes(userId)) {
      if (await this.db.prepare("SELECT 1 AS found FROM used_trials WHERE identity_hash = ?").bind(hash).first()) return true;
    }
    return false;
  }

  async stripeCustomer(userId: string): Promise<string | null> {
    return this.db.prepare("SELECT stripe_customer FROM users WHERE id = ?").bind(userId).first<string>("stripe_customer");
  }

  async keepStripeCustomer(userId: string, customer: string): Promise<void> {
    await this.db.prepare("UPDATE users SET stripe_customer = ? WHERE id = ?").bind(customer, userId).run();
  }

  /**
   * Takes a turn at something, unless the last turn was under `seconds` ago. False means someone
   * else has it.
   */
  async takeTurn(userId: string, what: "checkout_at" | "refresh_at", seconds: number, now: number): Promise<boolean> {
    return (await this.db.prepare(`UPDATE users SET ${what} = ? WHERE id = ? AND (${what} IS NULL OR ${what} <= ?) RETURNING id`)
      .bind(now, userId, now - seconds).first()) !== null;
  }

  /** Ends the turn taken at `at`, and nobody else's. */
  async endTurn(userId: string, what: "checkout_at", at: number): Promise<void> {
    await this.db.prepare(`UPDATE users SET ${what} = NULL WHERE id = ? AND ${what} = ?`).bind(userId, at).run();
  }

  /** Counts one more pass today for an App Store subscription, and says how many that makes. */
  async countApplePass(subscription: string, now: number): Promise<number> {
    return (await this.db.prepare(
      "INSERT INTO apple_passes (subscription, day, passes) VALUES (?, ?, 1) ON CONFLICT (subscription, day) DO UPDATE SET passes = passes + 1 RETURNING passes",
    ).bind(await mac(this.secret, "apple pass", subscription), Math.floor(now / 86_400)).first<number>("passes")) ?? 1;
  }
}
