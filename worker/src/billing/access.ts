// Who may use the app, and what changes that. RevenueCat's answer is stored so that most requests
// don't have to ask, and asked for again when it may be out of date.
import { currencyIn } from "../../../shared/src/prices";
import type { AccountsConfig } from "../accounts/config";
import { reason } from "../accounts/http";
import type { Log } from "../axiom";
import { type BillingConfig, isOurProduct } from "./config";
import { counts, deleteCustomer, postStripePurchase, purchasesOf, toSubscription } from "./revenuecat";
import { accessUntil, BillingStore, endWithdrawn, isWithdrawn, type Saved, type Subscription } from "./store";
import { type CheckoutSession, Stripe } from "./stripe";
import { withdrawUntil } from "./withdrawal";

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

  constructor(private readonly accounts: AccountsConfig, readonly config: BillingConfig, private readonly deps: { fetch: typeof fetch; clock: () => number; log: Log }) {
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
    if (session.country && !currencyIn(session.country, this.accounts.mode === "live")) this.deps.log(JSON.stringify({ event: "sold_outside", country: session.country }));
  }

  /** Gives the last payment back and ends the web subscription now. Null when the days to do so are over. */
  async withdraw(userId: string, now: number): Promise<{ refunded: boolean; at: number } | null> {
    const customer = await this.store.stripeCustomer(userId);
    if (!this.stripe || !this.config.stripe || !customer) return null;
    const web = (await this.store.subscriptions(userId)).find((s) => s.store === "stripe");
    if (!web) return null;
    // Asked again because the answer got lost: the same one.
    if (isWithdrawn(web, web.withdrawnAt)) return { refunded: web.withdrawalRefunded, at: web.withdrawnAt! };
    if (!withdrawUntil(web, now)) return null;
    const refunded = await this.stripe.refundAndCancel(customer, { since: web.periodStartedAt, paid: !web.isTrial && web.problemSince === null });
    await this.store.withdrawn(userId, refunded, now);
    // The law asks for an email with the date and time. Nothing sends one yet, so the EU and the UK
    // can't buy for real money (NOT_YET_LIVE), and one from someone who moved there is sent by
    // hand: withdrawn_at in the subscriptions table says to whom.
    this.deps.log(JSON.stringify({ event: "withdrawal_not_emailed" }));
    return { refunded, at: now };
  }

  /** Ends a purchase whose account is gone, and the customer that posting it may have made again. */
  private async undo(userId: string, subscription: string): Promise<void> {
    await this.stripe!.cancel(subscription);
    await deleteCustomer(this.config.revenueCat!, userId, this.deps.fetch);
  }

  /** Before an account is deleted. Anything that fails throws, and the account stays to try again. */
  async close(userId: string, now: number): Promise<void> {
    // Held until the account is gone, so that no new payment page appears.
    if (!(await this.store.takeTurn(userId, "checkout_at", CHECKOUT_SECONDS, now))) throw new Error("a payment page is opening");
    try {
      await this.endPayments(userId, now);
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
