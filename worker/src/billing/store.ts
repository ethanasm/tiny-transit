// Subscriptions, used trials and pass counts, in D1.
import { RENEWAL_REMINDER_DAYS } from "../../../shared/src/prices";
import { mac } from "../accounts/crypto";
import type { Database } from "../accounts/d1";
import { PRODUCTS } from "./config";
import { reminderDue } from "./reminders";

export type Store = "app_store" | "stripe";

export interface Subscription {
  store: Store;
  sandbox: boolean;
  productId: string;
  isTrial: boolean;
  periodStartedAt: number;
  expiresAt: number;
  /** When the payment that is failing now first failed. */
  problemSince: number | null;
  willRenew: boolean;
  /** Known only when it was just read. */
  refundedAt?: number | null;
}

export interface Saved extends Subscription {
  checkedAt: number;
  /** From the website's checkout: when it was bought, in what currency, and the billing address's country. */
  soldAt: number | null;
  currency: string | null;
  country: string | null;
  /** When the person withdrew from this row's subscription, or from one before it. */
  withdrawnAt: number | null;
  withdrawalRefunded: boolean;
}

const DAY = 86_400;
/** Apple tries a failed renewal again for up to 60 days, and Stripe for two weeks. */
const RETRY_DAYS = 60;
/** How long to go on telling RevenueCat about something. Stripe repeats its own news for as long. */
const REPORT_DAYS = 3;
export const mayStillRenew = (s: Subscription, now: number) => s.willRenew && s.expiresAt > now - RETRY_DAYS * DAY;
/** A payment failed and its store is still trying. A second subscription would then be paid for too. */
export const paymentFailing = (s: Subscription, now: number) => s.problemSince !== null && mayStillRenew(s, now);

interface Row {
  store: Store;
  sandbox: number;
  product_id: string;
  is_trial: number;
  period_started_at: number;
  expires_at: number;
  problem_since: number | null;
  will_renew: number;
  checked_at: number;
  sold_at: number | null;
  currency: string | null;
  country: string | null;
  withdrawn_at: number | null;
  withdrawal_refunded: number | null;
}

/** Whether a period was over once the person withdrew. A purchase made since has a later one. */
export const isWithdrawn = (s: Subscription, withdrawnAt: number | null) => s.store === "stripe" && withdrawnAt !== null && s.periodStartedAt <= withdrawnAt;

/** RevenueCat can be behind for a while, so what it says about a withdrawn subscription doesn't count. */
export const endWithdrawn = <T extends Subscription>(s: T, withdrawnAt: number | null): T =>
  isWithdrawn(s, withdrawnAt) ? { ...s, expiresAt: Math.min(s.expiresAt, withdrawnAt!), problemSince: null, willRenew: false } : s;

const toSaved = (r: Row): Saved => endWithdrawn({
  store: r.store, sandbox: r.sandbox === 1, productId: r.product_id, isTrial: r.is_trial === 1, periodStartedAt: r.period_started_at,
  expiresAt: r.expires_at, problemSince: r.problem_since, willRenew: r.will_renew === 1, checkedAt: r.checked_at,
  soldAt: r.sold_at, currency: r.currency, country: r.country,
  withdrawnAt: r.withdrawn_at, withdrawalRefunded: r.withdrawal_refunded === 1,
}, r.withdrawn_at);

/** Longer than sending one takes. */
const EMAIL_CLAIM_SECONDS = 60;

export interface Totals {
  total: number;
  new_1d: number;
  new_7d: number;
  trialing: number;
  paying: number;
}

export class BillingStore {
  constructor(private readonly db: Database, private readonly secret: string, private readonly mode: "test" | "live") {}

  async exists(userId: string): Promise<boolean> {
    return (await this.db.prepare("SELECT 1 AS found FROM users WHERE id = ?").bind(userId).first()) !== null;
  }

  /** Set by hand on the account, or one of its verified addresses is on the list. */
  async isFree(userId: string, people: ReadonlySet<string>): Promise<boolean> {
    if ((await this.db.prepare("SELECT free FROM users WHERE id = ?").bind(userId).first<number>("free")) === 1) return true;
    return this.isListed(userId, people);
  }

  /** Whether one of its verified addresses is on the list. */
  async isListed(userId: string, people: ReadonlySet<string>): Promise<boolean> {
    if (!people.size) return false;
    const { results } = await this.db.prepare("SELECT trusted_email AS email FROM identities WHERE user_id = ? AND trusted_email IS NOT NULL").bind(userId).all<{ email: string }>();
    return results.some(({ email }) => people.has(email.toLowerCase()));
  }

  async subscriptions(userId: string): Promise<Saved[]> {
    const { results } = await this.db.prepare("SELECT * FROM subscriptions WHERE user_id = ? ORDER BY expires_at DESC").bind(userId).all<Row>();
    return results.map(toSaved).filter((s) => this.real(s));
  }

  private real(s: Subscription): boolean {
    return !(this.mode === "live" && s.sandbox && s.store === "stripe");
  }

  /**
   * Accounts to remind of a yearly payment in the UK. Also ones whose payment day has passed with no
   * news of it for a day, or a missed renewal would leave next year's reminder out. Someone who has no
   * email address is tried once a day. In any order, so that a few that keep failing can't hold up
   * the rest.
   */
  async owingReminders(limit: number, now: number): Promise<string[]> {
    const { results } = await this.db.prepare(
      `SELECT s.*, (SELECT group_concat(kind) FROM emails e WHERE e.user_id = s.user_id AND e.period = s.expires_at AND (e.sent_at IS NOT NULL OR e.claimed_at > ?)) AS done
       FROM subscriptions s WHERE store = 'stripe' AND product_id = ? AND will_renew = 1 AND (country = 'GB' OR currency = 'gbp') AND expires_at > ? AND expires_at <= ?
       ORDER BY RANDOM()`,
    ).bind(now - DAY, PRODUCTS.yearly, now - 60 * DAY, now + RENEWAL_REMINDER_DAYS * DAY).all<Row & { user_id: string; done: string | null }>();
    return results.filter((r) => {
      const s = toSaved(r);
      if (!this.real(s) || !s.willRenew) return false;
      if (s.expiresAt <= now) return s.checkedAt <= now - DAY;
      const kind = reminderDue(s, now);
      return kind !== null && !(r.done?.split(",") ?? []).includes(kind);
    }).slice(0, limit).map((r) => r.user_id);
  }

  /**
   * Accounts whose subscription hasn't been looked at for a day, the longest unchecked first. One that
   * was tried and failed counts from that try, so that a few that keep failing can't hold up the rest.
   */
  async owingChecks(limit: number, now: number): Promise<string[]> {
    const { results } = await this.db.prepare(
      `SELECT s.user_id, MAX(MIN(s.checked_at), COALESCE(u.refresh_at, 0)) AS tried FROM subscriptions s JOIN users u ON u.id = s.user_id
       WHERE s.expires_at > ?1 OR (s.will_renew = 1 AND s.expires_at > ?2) GROUP BY s.user_id HAVING tried <= ?3 ORDER BY tried LIMIT ?4`,
    ).bind(now, now - RETRY_DAYS * DAY, now - DAY, limit).all<{ user_id: string }>();
    return results.map((r) => r.user_id);
  }

  /** Web subscriptions that RevenueCat hasn't been told about. After a few days it has noticed by itself. */
  async owingReports(limit: number, now: number): Promise<{ user_id: string; id: string }[]> {
    const { results } = await this.db.prepare("SELECT user_id, id FROM web_purchases WHERE report_since > ? ORDER BY RANDOM() LIMIT ?").bind(now - REPORT_DAYS * DAY, limit).all<{ user_id: string; id: string }>();
    return results;
  }

  /** Stripe's ids of what RevenueCat still has to be told about. */
  async toReport(userId: string): Promise<string[]> {
    const { results } = await this.db.prepare("SELECT id FROM web_purchases WHERE user_id = ? AND report_since IS NOT NULL").bind(userId).all<{ id: string }>();
    return results.map((r) => r.id);
  }

  private owe(userId: string, id: string, now: number, refundedAt: number | null = null) {
    return this.db.prepare(
      `INSERT INTO web_purchases (id, user_id, refunded_at, report_since) SELECT ?1, id, ?2, ?3 FROM users WHERE id = ?4
       ON CONFLICT (id) DO UPDATE SET refunded_at = COALESCE(refunded_at, excluded.refunded_at),
       -- A refund gets days of its own to be passed on.
       report_since = CASE WHEN excluded.refunded_at IS NULL THEN COALESCE(report_since, excluded.report_since) ELSE excluded.report_since END, news = news + 1`,
    ).bind(id, refundedAt, now, userId);
  }

  /**
   * Has RevenueCat's next word about a web subscription wait for this request, which holds it until
   * `until`. Null while another request has it. Otherwise what `endPost` needs, and until then it still
   * has to be told.
   */
  async startPost(userId: string, id: string, now: number, clock: number, until: number): Promise<{ news: number } | null> {
    await this.owe(userId, id, now).run();
    return this.db.prepare("UPDATE web_purchases SET posting_until = ? WHERE id = ? AND (posting_until IS NULL OR posting_until <= ?) RETURNING news").bind(until, id, clock).first<{ news: number }>();
  }

  /** `told` is the news that RevenueCat now has, or null when it couldn't be told. */
  async endPost(id: string, until: number, told: number | null): Promise<void> {
    await this.db.prepare("UPDATE web_purchases SET posting_until = NULL, report_since = CASE WHEN news = ? THEN NULL ELSE report_since END WHERE id = ? AND posting_until = ?").bind(told, id, until).run();
  }

  /** Notes a payment given back in full, for good. `ends` says that the stored row is about it, and closes it against any answer read before `readAt`. */
  async refund(userId: string, id: string, ends: boolean, now: number, readAt: number): Promise<void> {
    await this.db.batch([
      this.owe(userId, id, now, now),
      ...(ends ? [this.db.prepare("UPDATE subscriptions SET expires_at = MIN(expires_at, ?), will_renew = 0, problem_since = NULL, read_at = MAX(read_at, ?) WHERE user_id = ? AND store = 'stripe'").bind(now, readAt, userId)] : []),
    ]);
  }

  /** When each refunded web subscription was, by Stripe's id. */
  async refunds(userId: string): Promise<Map<string, number>> {
    const { results } = await this.db.prepare("SELECT id, refunded_at FROM web_purchases WHERE user_id = ? AND refunded_at IS NOT NULL").bind(userId).all<{ id: string; refunded_at: number }>();
    return new Map(results.map((r) => [r.id, r.refunded_at]));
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
      ...o.moved.map((s) => change("expires_at = MIN(expires_at, ?), will_renew = 0, checked_at = ?, read_at = ?", s, now, now, readAt)),
      ...o.missing.map((s) => change("checked_at = ?", s, now)),
      ...o.found.map((s) => this.db.prepare(
        `INSERT INTO subscriptions
         (user_id, store, sandbox, product_id, is_trial, period_started_at, expires_at, problem_since, will_renew, checked_at, read_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id, store, sandbox) DO UPDATE SET
         product_id = excluded.product_id, is_trial = excluded.is_trial, period_started_at = excluded.period_started_at, expires_at = excluded.expires_at,
         problem_since = excluded.problem_since, will_renew = excluded.will_renew, checked_at = excluded.checked_at, read_at = excluded.read_at
         WHERE read_at <= excluded.read_at`,
      ).bind(userId, s.store, Number(s.sandbox), s.productId, Number(s.isTrial), s.periodStartedAt, s.expiresAt, s.problemSince, Number(s.willRenew), now, readAt)),
      ...trials.map((hash) => this.noteTrial(hash, now)),
      // Something to run when there is nothing else, since a batch can't be empty.
      this.clearApplePasses(now),
    ]);
  }

  /** Notes what the website's checkout said. One for an earlier purchase than the one noted changes nothing. */
  async keepSale(userId: string, sale: { at: number; currency: string | null; country: string | null }): Promise<void> {
    await this.db.prepare(
      // The webhook knows the country, and a purchase found another way doesn't.
      `UPDATE subscriptions SET country = CASE WHEN sold_at = ?1 THEN COALESCE(?3, country) ELSE ?3 END, currency = ?2, sold_at = ?1
       WHERE user_id = ?4 AND store = 'stripe' AND (sold_at IS NULL OR sold_at <= ?1)`,
    ).bind(sale.at, sale.currency, sale.country, userId).run();
  }

  /**
   * How many accounts there are, for the hourly log. Days are UTC days, today included. Someone with both
   * a trial and a paid subscription is paying. Purchases that cost nothing, such as TestFlight's,
   * don't count. Nor do iPhone subscribers who never signed in: they have no account, and only RevenueCat sees them.
   */
  async totals(now: number, renewalSeconds: number): Promise<Totals> {
    const today = now - (now % 86_400);
    const row = await this.db.prepare(
      `WITH open AS (
         SELECT user_id, MIN(is_trial) AS trial FROM subscriptions
         WHERE sandbox = ? AND expires_at + (CASE WHEN will_renew = 1 AND problem_since IS NULL THEN ? ELSE 0 END) > ?
           AND NOT (store = 'stripe' AND withdrawn_at IS NOT NULL AND period_started_at <= withdrawn_at)
         GROUP BY user_id
       )
       SELECT (SELECT COUNT(*) FROM users) AS total,
         (SELECT COUNT(*) FROM users WHERE created_at >= ?) AS new_1d,
         (SELECT COUNT(*) FROM users WHERE created_at >= ?) AS new_7d,
         (SELECT COUNT(*) FROM open WHERE trial = 1) AS trialing,
         (SELECT COUNT(*) FROM open WHERE trial = 0) AS paying`,
    ).bind(Number(this.mode === "test"), renewalSeconds, now, today, today - 6 * 86_400).first<Totals>();
    return row!;
  }

  /** Ends the website's subscription for good. `ended` are Stripe's ids, for RevenueCat. */
  async withdrawn(userId: string, { refunded, ended }: { refunded: boolean; ended: string[] }, now: number): Promise<void> {
    await this.db.batch([
      this.db.prepare("UPDATE subscriptions SET withdrawn_at = ?, withdrawal_refunded = ? WHERE user_id = ? AND store = 'stripe'").bind(now, Number(refunded), userId),
      ...ended.map((id) => this.owe(userId, id, now)),
    ]);
  }

  /** Where to write to someone, if a sign-in of theirs says. */
  async email(userId: string): Promise<string | null> {
    return this.db.prepare("SELECT email FROM identities WHERE user_id = ? AND email IS NOT NULL ORDER BY created_at LIMIT 1").bind(userId).first<string>("email");
  }

  /** Claims an email, so that it goes once: "mine" to send now, "sent" already, or "busy" when another request has it. */
  async claimEmail(userId: string, kind: string, period: number, now: number): Promise<"mine" | "sent" | "busy"> {
    const mine = await this.db.prepare(
      `INSERT INTO emails (user_id, kind, period, claimed_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id, kind, period) DO UPDATE SET claimed_at = excluded.claimed_at
       WHERE sent_at IS NULL AND claimed_at <= excluded.claimed_at - ${EMAIL_CLAIM_SECONDS} RETURNING kind`,
    ).bind(userId, kind, period, now).first();
    if (mine) return "mine";
    const sent = await this.db.prepare("SELECT 1 AS found FROM emails WHERE user_id = ? AND kind = ? AND period = ? AND sent_at IS NOT NULL").bind(userId, kind, period).first();
    return sent ? "sent" : "busy";
  }

  async emailSent(userId: string, kind: string, period: number, now: number): Promise<void> {
    await this.db.prepare("UPDATE emails SET sent_at = ? WHERE user_id = ? AND kind = ? AND period = ?").bind(now, userId, kind, period).run();
  }

  /** So that it can be sent, or sent again. */
  async forgetEmail(userId: string, kind: string, period: number): Promise<void> {
    await this.db.prepare("DELETE FROM emails WHERE user_id = ? AND kind = ? AND period = ?").bind(userId, kind, period).run();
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

  async userOf(customer: string): Promise<string | null> {
    return this.db.prepare("SELECT id FROM users WHERE stripe_customer = ?").bind(customer).first<string>("id");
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

  private clearApplePasses(now: number) {
    return this.db.prepare("DELETE FROM apple_passes WHERE day < ?").bind(Math.floor(now / 86_400) - 1);
  }

  /** Counts one more pass today for an App Store subscription, and says how many that makes. */
  async countApplePass(subscription: string, now: number): Promise<number> {
    await this.clearApplePasses(now).run();
    return (await this.db.prepare(
      "INSERT INTO apple_passes (subscription, day, passes) VALUES (?, ?, 1) ON CONFLICT (subscription, day) DO UPDATE SET passes = passes + 1 RETURNING passes",
    ).bind(await mac(this.secret, "apple pass", subscription), Math.floor(now / 86_400)).first<number>("passes")) ?? 1;
  }
}
