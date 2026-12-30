// Who may use the app, and what changes that. RevenueCat's answer is stored so that most requests
// don't have to ask, and asked for again when it may be out of date.
import { currencyIn } from "../../../shared/src/prices";
import type { AccountsConfig } from "../accounts/config";
import { reason } from "../accounts/http";
import type { Log } from "../axiom";
import { APP, type BillingConfig, isOurProduct } from "./config";
import { cancelledEmail, daysEmail, deletedEmail, type Email, reminderEmail, sendEmail, withdrawnEmail } from "./emails";
import { counts, deleteCustomer, postStripePurchase, purchasesOf, toSubscription } from "./revenuecat";
import { reminderDue } from "./reminders";
import { accessUntil, BillingStore, endWithdrawn, isWithdrawn, type Saved, type Subscription } from "./store";
import { type CheckoutSession, Stripe } from "./stripe";
import { inEurope, withdrawUntil } from "./withdrawal";

const HOUR = 3_600;
const DAY = 86_400;
/**
 * How long a period that is set to renew stays open past its end, unless a payment has failed.
 * Stripe charges about an hour late and RevenueCat reports it only once paid. It also covers
 * RevenueCat being down.
 */
const RENEWAL_SECONDS = DAY;
/** How often to ask again while a renewal is due. */
const RETRY_SECONDS = 300;

/** How long opening a payment page can take before another try is let in. */
export const CHECKOUT_SECONDS = 60;

export interface Access {
  /** Until when, or null for someone who has none. */
  until: number | null;
  free: boolean;
  subscriptions: Saved[];
}

/** Until when a subscription opens the app, allowing for a renewal that is on its way. */
function openUntil(s: Subscription): number {
  return accessUntil(s) + (s.willRenew && s.problemSince === null ? RENEWAL_SECONDS : 0);
}

/** Apple tries a failed renewal again for up to 60 days, and Stripe for two weeks. */
const mayStillRenew = (s: Subscription, now: number) => s.willRenew && accessUntil(s) > now - 60 * DAY;

function outOfDate(s: Saved, now: number): boolean {
  const age = now - s.checkedAt;
  if (age > DAY) return accessUntil(s) > now || mayStillRenew(s, now);
  return s.willRenew && accessUntil(s) <= now && age > RETRY_SECONDS && now - accessUntil(s) < 2 * DAY;
}

export class Billing {
  readonly store: BillingStore;
  readonly stripe: Stripe | null;

  constructor(private readonly accounts: AccountsConfig, readonly config: BillingConfig, private readonly deps: { fetch: typeof fetch; clock: () => number; log: Log; waitUntil: (work: Promise<unknown>) => void }) {
    this.store = new BillingStore(accounts.db, accounts.secret, accounts.mode);
    this.stripe = config.stripe && new Stripe(config.stripe, deps.fetch);
  }

  async access(userId: string, now: number): Promise<Access> {
    if (await this.store.isFree(userId)) return { until: Number.MAX_SAFE_INTEGER, free: true, subscriptions: await this.store.subscriptions(userId) };
    let subscriptions = await this.store.subscriptions(userId);
    if (subscriptions.some((s) => outOfDate(s, now))) {
      try {
        await this.refresh(userId, now);
        subscriptions = await this.store.subscriptions(userId);
      } catch (err) {
        this.deps.log(JSON.stringify({ event: "subscription_check_failed", error: reason(err) }));
      }
    }
    const until = Math.max(0, ...subscriptions.map((s) => openUntil(s)));
    return { until: until > now ? until : null, free: false, subscriptions };
  }

  /**
   * Whether an account has something to lose when two are joined, or something still being charged.
   * Asked only just before a join, so it also closes the account's open payment pages: paying one
   * after the account is gone would buy nothing. The caller holds the account's turn at opening one,
   * so no new page appears. Throws if it can't, and the join doesn't happen.
   */
  async inUse(userId: string, now: number): Promise<boolean> {
    if (await this.store.isFree(userId)) return true;
    if ((await this.store.subscriptions(userId)).some((s) => accessUntil(s) > now || mayStillRenew(s, now))) return true;
    const customer = await this.store.stripeCustomer(userId);
    if (!customer) return false;
    if (!this.stripe) throw new Error("Stripe is not set up");
    if (!(await this.stripe.customerExists(customer))) return false;
    await this.stripe.expireOpenSessions(customer);
    // Read after closing them, so a payment made in the last moment shows here.
    return (await this.stripe.subscriptions(customer)).length > 0;
  }

  /**
   * Asks RevenueCat and stores its answer. Doing it twice changes nothing. A purchase missing from
   * the answer hasn't ended: it stays until its own end, unless `movedAway` says that App Store
   * purchases have gone to another account. Returns every purchase of ours that RevenueCat listed.
   */
  async refresh(userId: string, now: number, movedAway = false): Promise<Subscription[]> {
    const { revenueCat } = this.config;
    if (!revenueCat) throw new Error("RevenueCat is not set up");
    const stored = await this.store.subscriptions(userId);
    const readAt = this.deps.clock();
    const purchases = Object.entries(await purchasesOf(revenueCat, userId, this.deps.fetch)).filter(([, p]) => counts(p, this.accounts.mode));
    let stripeIds = new Map<string, string>();
    if (purchases.some(([, p]) => p.store === "stripe")) {
      if (!this.stripe) throw new Error("RevenueCat has a Stripe purchase, and Stripe is not set up");
      stripeIds = await this.stripe.catalog();
    }

    const best = new Map<string, Subscription>();
    const slot = (s: Subscription) => `${s.store} ${s.sandbox}`;
    // Monthly and yearly in one store: the one that lasts longer counts.
    const consider = (s: Subscription) => {
      const other = best.get(slot(s));
      if (!other || accessUntil(s) > accessUntil(other)) best.set(slot(s), s);
    };
    const withdrawnAt = stored.find((s) => s.withdrawnAt !== null)?.withdrawnAt ?? null;
    const listed = new Set<Saved>();
    const answer: Subscription[] = [];
    for (const [id, p] of purchases) {
      if (!counts(p, this.accounts.mode)) continue;
      const product = p.store === "stripe" ? stripeIds.get(id) : id;
      if (!product || !isOurProduct(product)) {
        // Someone may have paid for this and got nothing, so it has to be seen.
        this.deps.log(JSON.stringify({ event: "unknown_product", store: p.store, id }));
        continue;
      }
      const was = stored.find((s) => s.productId === product && s.store === p.store && s.sandbox === (p.is_sandbox === true));
      // A trial on another plan still says when the free days ended, if the news of the switch was missed.
      const trial = stored.find((s) => s.isTrial && s.store === p.store && s.sandbox === (p.is_sandbox === true));
      const found = toSubscription(product, p, was ?? trial);
      if (!found) continue;
      const s = endWithdrawn(found, withdrawnAt);
      if (was) listed.add(was);
      if (s.refundedAt && s.store === "stripe" && was?.willRenew !== false) await this.cancelRefunded(userId, s.productId, s.refundedAt);
      consider(s);
      answer.push(s);
    }
    const unlisted = stored.filter((s) => !listed.has(s));
    const moved = unlisted.filter((s) => movedAway && s.store === "app_store");
    const missing = unlisted.filter((s) => !moved.includes(s));
    // One that is missing and lasts longer than what was found in its store keeps its place.
    for (const s of missing) consider(s);
    const kept = new Set<Subscription>(missing.filter((s) => best.get(slot(s)) === s));
    await this.store.save(userId, { found: [...best.values()].filter((s) => !kept.has(s)), missing: [...kept], moved }, now, readAt);
    return answer;
  }

  /** A refund doesn't stop Stripe from charging again. One bought since the refund is left alone. */
  private async cancelRefunded(userId: string, product: string, refundedAt: number): Promise<void> {
    const customer = await this.store.stripeCustomer(userId);
    if (!customer || !this.stripe) return;
    for (const s of await this.stripe.subscriptions(customer)) {
      if (s.product === product && s.created <= refundedAt) await this.stripe.cancel(s.id);
    }
  }

  /**
   * After a checkout is paid. The return page and Stripe's webhook both call it, in either order.
   * Throws until RevenueCat lists the purchase and it is saved, so that Stripe sends it again.
   */
  async complete(session: CheckoutSession, now: number): Promise<void> {
    if (!this.stripe || !this.config.stripe || session.status !== "complete" || !session.userId || !session.subscription) return;
    // The account was deleted while the payment page was open. Nobody could use what it bought, or cancel it.
    if (!(await this.store.exists(session.userId))) return this.undo(session.userId, session.subscription);
    const bought = await this.stripe.running(session.subscription);
    // An old checkout, sent again after what it bought has ended.
    if (!bought) return void (await this.refresh(session.userId, now));
    const customer = await this.store.stripeCustomer(session.userId);
    if (customer) {
      // Another payment page left open could be paid too. First, as what follows can fail.
      await this.stripe.expireOpenSessions(customer);
      const paying = (await this.stripe.subscriptions(customer)).length;
      if (paying > 1) this.deps.log(JSON.stringify({ event: "duplicate_subscription", subscriptions: paying }));
    }
    await postStripePurchase(this.config.stripe, session.userId, bought.id, this.deps.fetch);
    let listed: Subscription[] = [];
    try {
      listed = await this.refresh(session.userId, now);
    } catch (err) {
      // Nothing can be saved for an account that went a moment ago.
      if (await this.store.exists(session.userId)) throw err;
    }
    if (!(await this.store.exists(session.userId))) return this.undo(session.userId, bought.id);
    // An earlier purchase of the same plan has the same name, so the dates have to fit too.
    if (!listed.some((s) => s.store === "stripe" && (!bought.product || s.productId === bought.product) && s.periodStartedAt >= bought.created - HOUR)) {
      throw new Error("RevenueCat doesn't list a paid checkout yet");
    }
    await this.store.keepSale(session.userId, { at: bought.created, currency: bought.currency, country: session.country });
    // Behind a VPN, or with an address abroad. The sale stands, and somebody has to look at it: the
    // log names no account, and the country finds it in the subscriptions table.
    if (session.country && !currencyIn(session.country, { live: this.accounts.mode === "live", emails: this.config.emailKey !== null })) this.deps.log(JSON.stringify({ event: "sold_outside", country: session.country }));
  }

  /** Gives the last payment back and ends the web subscription now. Null when the days to do so are over. */
  async withdraw(userId: string, now: number): Promise<{ refunded: boolean; at: number; emailed: boolean } | null> {
    const customer = await this.store.stripeCustomer(userId);
    if (!this.stripe || !this.config.stripe || !customer) return null;
    const web = (await this.store.subscriptions(userId)).find((s) => s.store === "stripe");
    if (!web) return null;
    // Asked again because the answer got lost: the same one.
    if (isWithdrawn(web, web.withdrawnAt)) {
      this.reportLater(userId);
      return this.confirmWithdrawal(userId, web.withdrawnAt!, web.withdrawalRefunded, now);
    }
    if (!withdrawUntil(web, now)) return null;
    const done = await this.stripe.refundAndCancel(customer, { since: web.periodStartedAt, paid: !web.isTrial && web.problemSince === null });
    await this.store.withdrawn(userId, done, now);
    this.reportLater(userId);
    return this.confirmWithdrawal(userId, now, done.refunded, now);
  }

  /** Neither holds up the answer nor fails it: the withdrawal is done, and runJobs tries again. */
  private reportLater(userId: string): void {
    this.deps.waitUntil(this.report(userId).catch((err) => this.deps.log(JSON.stringify({ event: "withdrawal_report_failed", error: reason(err) }))));
  }

  /**
   * Has RevenueCat look again at what a withdrawal ended. It would notice by itself within two hours,
   * and the iPhone app would stay open until then.
   */
  async report(userId: string): Promise<void> {
    const ended = await this.store.toReport(userId);
    if (!ended || !this.config.stripe) return;
    for (const id of ended.split(" ")) await postStripePurchase(this.config.stripe, userId, id, this.deps.fetch);
    // Posting makes the customer again, and a deleted account must not have one.
    if (!(await this.store.exists(userId))) return deleteCustomer(this.config.revenueCat!, userId, this.deps.fetch);
    await this.store.reported(userId, ended);
  }

  /** The law asks for an email with the date and time. The withdrawal counts without it. */
  private async confirmWithdrawal(userId: string, at: number, refunded: boolean, now: number) {
    let emailed = false;
    try {
      emailed = await this.email(userId, "withdrawn", at, withdrawnEmail(at, refunded), now);
    } catch (err) {
      this.deps.log(JSON.stringify({ event: "email_failed", error: reason(err) }));
    }
    // Then somebody has to write by hand. withdrawn_at in the subscriptions table says to whom.
    if (!emailed) this.deps.log(JSON.stringify({ event: "withdrawal_not_emailed" }));
    return { refunded, at, emailed };
  }

  /**
   * Tells an EU or UK subscriber about 14 new days to withdraw, or that they cancelled. Called when
   * RevenueCat reports a change. Throws if an email can't be sent, so that RevenueCat reports it again.
   */
  async notify(userId: string, now: number): Promise<void> {
    const s = (await this.store.subscriptions(userId)).find((found) => found.store === "stripe");
    if (!this.config.emailKey || !this.config.stripe || !s || s.soldAt === null || !inEurope(s) || accessUntil(s) <= now) return;
    const site = this.config.stripe.server;
    const until = withdrawUntil(s, now);
    // The page itself told them about the days that start with subscribing.
    if (until && !s.isTrial && s.problemSince === null && s.periodStartedAt > s.soldAt + DAY) await this.notice(userId, "days", s.periodStartedAt, daysEmail(s, until, site), now);
    if (s.willRenew) await this.store.forgetEmail(userId, "cancelled", s.expiresAt);
    else await this.notice(userId, "cancelled", s.expiresAt, cancelledEmail(s, site), now);
  }

  /** Reminds someone in the UK of a yearly payment. Asks RevenueCat first, as they may have cancelled. */
  async remind(userId: string, now: number): Promise<void> {
    await this.refresh(userId, now);
    // Whatever the missed news was about.
    await this.notify(userId, now);
    for (const s of await this.store.subscriptions(userId)) {
      const kind = reminderDue(s, now);
      if (kind) await this.notice(userId, kind, s.expiresAt, reminderEmail(s, this.config.stripe!.server, now), now);
    }
  }

  private async notice(userId: string, kind: string, period: number, email: Email, now: number): Promise<void> {
    // Somebody has to find another way to tell them. The emails table lists who was told.
    if (await this.email(userId, kind, period, email, now)) return;
    this.deps.log(JSON.stringify({ event: "notice_not_emailed", kind }));
    // Noted as tried, so that runJobs leaves them alone for a day.
    await this.store.claimEmail(userId, kind, period, now);
  }

  /** Sends an email once. False when there is no address to send it to, or no key. */
  private async email(userId: string, kind: string, period: number, email: Email, now: number): Promise<boolean> {
    const to = await this.store.email(userId);
    if (!this.config.emailKey || !to) return false;
    const claim = await this.store.claimEmail(userId, kind, period, now);
    if (claim === "sent") return true;
    if (claim === "busy") throw new Error("another request is sending this email");
    try {
      await sendEmail(this.config.emailKey, to, email, `${APP}-${kind}-${period}-${userId}-${Math.floor(now / HOUR)}`, this.deps.fetch);
    } catch (err) {
      await this.store.forgetEmail(userId, kind, period);
      throw err;
    }
    await this.store.emailSent(userId, kind, period, now);
    return true;
  }

  /** Ends a purchase whose account is gone, and the customer that posting it may have made again. */
  private async undo(userId: string, subscription: string): Promise<void> {
    await this.stripe!.cancel(subscription);
    await deleteCustomer(this.config.revenueCat!, userId, this.deps.fetch);
  }

  /**
   * Before an account is deleted. Anything that fails throws, and the account stays to try again.
   * Returns what to do once it is gone: tell them that their subscription has ended.
   */
  async close(userId: string, now: number): Promise<() => Promise<void>> {
    // Held until the account is gone, so that no new payment page appears.
    if (!(await this.store.takeTurn(userId, "checkout_at", CHECKOUT_SECONDS, now))) throw new Error("a payment page is opening");
    try {
      const web = (await this.store.subscriptions(userId)).find((s) => s.store === "stripe" && accessUntil(s) > now && inEurope(s));
      const to = web ? await this.store.email(userId) : null;
      await this.endPayments(userId, now);
      return async () => {
        if (!web || !this.config.emailKey) return;
        try {
          if (to) return await sendEmail(this.config.emailKey, to, deletedEmail(now), `${APP}-deleted-${userId}`, this.deps.fetch);
        } catch (err) {
          this.deps.log(JSON.stringify({ event: "email_failed", error: reason(err) }));
        }
        this.deps.log(JSON.stringify({ event: "notice_not_emailed", kind: "deleted" }));
      };
    } catch (err) {
      await this.store.endTurn(userId, "checkout_at", now);
      throw err;
    }
  }

  private async endPayments(userId: string, now: number): Promise<void> {
    const customer = await this.store.stripeCustomer(userId);
    if (customer) {
      if (!this.stripe) throw new Error("Stripe is not set up");
      if (await this.stripe.customerExists(customer)) {
        await this.stripe.expireOpenSessions(customer);
        for (const s of await this.stripe.subscriptions(customer)) await this.stripe.cancel(s.id);
      }
    }
    if (this.config.revenueCat) await deleteCustomer(this.config.revenueCat, userId, this.deps.fetch);
    await this.store.spreadTrial(userId, now);
  }
}
