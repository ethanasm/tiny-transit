// Who may use the app, and what changes that. RevenueCat's answer is stored so that most requests
// don't have to ask, and asked for again when it may be out of date.
import type { AccountsConfig } from "../accounts/config";
import type { BillingConfig } from "./config";
import { deleteCustomer, postStripePurchase, purchasesOf, toSubscription } from "./revenuecat";
import { accessUntil, BillingStore, type Saved, type Subscription } from "./store";
import { type CheckoutSession, Stripe } from "./stripe";

const HOUR = 3_600;
const DAY = 86_400;
/** Stripe charges about an hour after a period ends, so a renewal reaches us late. */
const RENEWAL_SECONDS = 3 * HOUR;
/** How often to ask again while a renewal is due. */
const RETRY_SECONDS = 300;

export interface Access {
  /** Until when, or null for someone who has none. */
  until: number | null;
  free: boolean;
  subscriptions: Saved[];
}

/** Until when a subscription opens the app, allowing for a renewal that is on its way. */
function openUntil(s: Subscription, extra: number): number {
  return accessUntil(s) + (s.willRenew && s.problemSince === null ? extra : 0);
}

function outOfDate(s: Saved, now: number): boolean {
  const age = now - s.checkedAt;
  if (age > DAY) return s.willRenew || accessUntil(s) > now;
  return s.willRenew && accessUntil(s) <= now && age > RETRY_SECONDS && now - accessUntil(s) < 2 * DAY;
}

export class Billing {
  readonly store: BillingStore;
  readonly stripe: Stripe | null;

  constructor(private readonly accounts: AccountsConfig, readonly config: BillingConfig, private readonly fetchImpl: typeof fetch) {
    this.store = new BillingStore(accounts.db, accounts.secret, accounts.mode);
    this.stripe = config.stripe && new Stripe(config.stripe, fetchImpl);
  }

  async access(userId: string, now: number): Promise<Access> {
    if (await this.store.isFree(userId)) return { until: Number.MAX_SAFE_INTEGER, free: true, subscriptions: await this.store.subscriptions(userId) };
    let subscriptions = await this.store.subscriptions(userId);
    let extra = RENEWAL_SECONDS;
    if (subscriptions.some((s) => outOfDate(s, now))) {
      try {
        await this.refresh(userId, now);
        subscriptions = await this.store.subscriptions(userId);
      } catch (err) {
        console.error(JSON.stringify({ event: "subscription_check_failed", error: err instanceof Error ? err.message : "unknown" }));
        // Someone who was paying isn't shut out because RevenueCat is down.
        extra = DAY;
      }
    }
    const until = Math.max(0, ...subscriptions.map((s) => openUntil(s, extra)));
    return { until: until > now ? until : null, free: false, subscriptions };
  }

  /** Whether an account has something to lose when two are joined, or something still being charged. */
  async inUse(userId: string, now: number): Promise<boolean> {
    if (await this.store.isFree(userId)) return true;
    return (await this.store.subscriptions(userId)).some((s) => s.willRenew || accessUntil(s) > now);
  }

  /** Asks RevenueCat and stores its answer. Doing it twice changes nothing. */
  async refresh(userId: string, now: number): Promise<void> {
    const { revenueCat } = this.config;
    if (!revenueCat) throw new Error("RevenueCat is not set up");
    const stored = await this.store.subscriptions(userId);
    const purchases = await purchasesOf(revenueCat, userId, this.fetchImpl);
    const best = new Map<string, Subscription>();
    const slot = (s: Subscription) => `${s.store} ${s.sandbox}`;
    for (const [product, purchase] of Object.entries(purchases)) {
      const was = stored.find((s) => s.productId === product && s.store === purchase.store && s.sandbox === (purchase.is_sandbox === true));
      const s = toSubscription(product, purchase, this.accounts.mode, was);
      if (!s) continue;
      if (s.refundedAt && s.store === "stripe" && was?.willRenew !== false) await this.cancelRefunded(userId, s.productId, s.refundedAt);
      // Monthly and yearly in one store: the one that lasts longer counts.
      const other = best.get(slot(s));
      if (!other || accessUntil(s) > accessUntil(other)) best.set(slot(s), s);
    }
    // RevenueCat lists purchases by product id, and both stores use the same ids. When one store's
    // purchase hides the other's, the hidden one stays as it was until it runs out.
    const hidden = (s: Saved) => purchases[s.productId] !== undefined && purchases[s.productId]!.store !== s.store;
    await this.store.save(userId, [...best.values()], stored.filter((s) => !best.has(slot(s)) && !hidden(s)), now);
  }

  /** A refund doesn't stop Stripe from charging again. One bought since the refund is left alone. */
  private async cancelRefunded(userId: string, product: string, refundedAt: number): Promise<void> {
    const customer = await this.store.stripeCustomer(userId);
    if (!customer || !this.stripe) return;
    for (const s of await this.stripe.subscriptions(customer)) {
      if (s.product === product && s.created <= refundedAt) await this.stripe.cancel(s.id);
    }
  }

  /** After a checkout is paid. The return page and Stripe's webhook both call it, in either order. */
  async complete(session: CheckoutSession, now: number): Promise<boolean> {
    if (!this.stripe || !this.config.stripe || session.status !== "complete" || !session.userId || !session.subscription) return false;
    if (!(await this.store.exists(session.userId))) {
      // The account was deleted while the payment page was open. Nobody could use what it bought.
      await this.stripe.cancel(session.subscription);
      return false;
    }
    await postStripePurchase(this.config.stripe, session.userId, session.subscription, this.fetchImpl);
    await this.refresh(session.userId, now);
    return true;
  }

  /** Before an account is deleted. Anything that fails throws, and the account stays to try again. */
  async close(userId: string, now: number): Promise<void> {
    const customer = await this.store.stripeCustomer(userId);
    if (customer) {
      if (!this.stripe) throw new Error("Stripe is not set up");
      if (await this.stripe.customerExists(customer)) {
        await this.stripe.expireOpenSessions(customer);
        for (const s of await this.stripe.subscriptions(customer)) await this.stripe.cancel(s.id);
      }
    }
    if (this.config.revenueCat) await deleteCustomer(this.config.revenueCat, userId, this.fetchImpl);
    await this.store.spreadTrial(userId, now);
  }
}
