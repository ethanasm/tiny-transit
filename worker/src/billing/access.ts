// Who may use the app, and what changes that. RevenueCat says what was bought and Stripe
// whether a web subscription is paid. Their answers are stored so that most requests don't have to ask,
// and asked for again when they may be out of date.
import { currencyIn } from "../../../shared/src/prices";
import type { AccountsConfig } from "../accounts/config";
import { reason } from "../accounts/http";
import type { Log } from "../axiom";
import { APP, type BillingConfig, isOurProduct } from "./config";
import { cancelledEmail, daysEmail, deletedEmail, type Email, reminderEmail, sendEmail, withdrawnEmail } from "./emails";
import { counts, deleteCustomer, fromApple, postStripePurchase, purchasesOf, seconds } from "./revenuecat";
import { reminderDue } from "./reminders";
import { BillingStore, endWithdrawn, isWithdrawn, mayStillRenew, paymentFailing, type Saved, type Subscription } from "./store";
import { isFailing, isGood, isOver, type News, Stripe, type StripeSubscription } from "./stripe";
import { current, fromStripe } from "./web";
import { inEurope, withdrawUntil } from "./withdrawal";

const HOUR = 3_600;
const DAY = 86_400;
/**
 * How long a period that is set to renew stays open past its end, unless a payment has failed.
 * Stripe charges about an hour late and RevenueCat reports it only once paid. It also covers
 * RevenueCat being down.
 */
export const RENEWAL_SECONDS = DAY;
/** How often to ask again while a renewal is due. */
const RETRY_SECONDS = 300;

/** Longer than telling RevenueCat takes, with its waits. After that, another request may. */
const POST_MS = 40_000;
/** How long to wait for another request that is telling it. */
const WAIT_SECONDS = 5;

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
  return s.expiresAt + (s.willRenew && s.problemSince === null ? RENEWAL_SECONDS : 0);
}

function outOfDate(s: Saved, now: number): boolean {
  const age = now - s.checkedAt;
  if (age > DAY) return s.expiresAt > now || mayStillRenew(s, now);
  return s.willRenew && s.expiresAt <= now && age > RETRY_SECONDS && now - s.expiresAt < 2 * DAY;
}

const asError = (err: unknown) => (err instanceof Error ? err : new Error("no answer"));

export class Billing {
  readonly store: BillingStore;
  readonly stripe: Stripe | null;

  constructor(private readonly accounts: AccountsConfig, readonly config: BillingConfig, private readonly deps: { fetch: typeof fetch; clock: () => number; wait: (ms: number) => Promise<void>; log: Log; waitUntil: (work: Promise<unknown>) => void }) {
    this.store = new BillingStore(accounts.db, accounts.secret, accounts.mode);
    this.stripe = config.stripe && new Stripe(config.stripe, deps.fetch);
  }

  /** Marked in the database, or on the list of people who never pay. */
  isFree(userId: string): Promise<boolean> {
    return this.store.isFree(userId, this.accounts.freePeople ?? new Set());
  }

  async access(userId: string, now: number): Promise<Access> {
    if (!this.accounts.freePeople) this.deps.log(JSON.stringify({ event: "free_people_misconfigured" }));
    if (await this.isFree(userId)) return { until: Number.MAX_SAFE_INTEGER, free: true, subscriptions: await this.store.subscriptions(userId) };
    let subscriptions = await this.store.subscriptions(userId);
    if (subscriptions.some((s) => outOfDate(s, now))) {
      try {
        await this.refresh(userId, now);
      } catch (err) {
        this.deps.log(JSON.stringify({ event: "subscription_check_failed", error: reason(err) }));
      }
      // Also after a failure: one of the two may have answered.
      subscriptions = await this.store.subscriptions(userId);
    }
    const until = Math.max(0, ...subscriptions.filter((s) => !this.unproven(s)).map((s) => openUntil(s)));
    return { until: until > now ? until : null, free: false, subscriptions };
  }

  /**
   * Test purchases on iPhone, which open nothing for the account in live. RevenueCat also lists ones made
   * in Xcode, which anyone can make up, until the app has had its first real sale. App Review and TestFlight
   * still get in: the app sends Apple's own record of the purchase (apple.ts), signed in or not.
   */
  private unproven(s: Subscription): boolean {
    return this.accounts.mode === "live" && s.store === "app_store" && s.sandbox;
  }

  /** Whether there is a payment to fix. A test purchase never has one: paying it would open nothing. */
  failing(s: Subscription, now: number): boolean {
    return paymentFailing(s, now) && !this.unproven(s);
  }

  /**
   * Asks RevenueCat, and Stripe about a web subscription, and stores what they say. Doing it twice
   * changes nothing. An App Store purchase missing from the answer hasn't ended: it stays until its own
   * end, unless `movedAway` says that those purchases have gone to another account. Throws when either
   * can't be reached: what the other said is saved, and the rest stands as it was. `sold` is a web plan
   * just paid for, which neither RevenueCat nor our own rows may know yet. `webOnly` leaves RevenueCat
   * out, for news that is Stripe's alone. Returns the web purchases RevenueCat listed.
   */
  async refresh(userId: string, now: number, { movedAway = false, sold = null, webOnly = false }: { movedAway?: boolean; sold?: string | null; webOnly?: boolean } = {}): Promise<{ product: string; startedAt: number }[]> {
    const { revenueCat } = this.config;
    if (!revenueCat) throw new Error("RevenueCat is not set up");
    const stored = await this.store.subscriptions(userId);
    const readAt = this.deps.clock();
    let trouble: Error | null = null;
    const answered = webOnly ? null : await purchasesOf(revenueCat, userId, this.deps.fetch).catch((err: unknown) => {
      trouble = asError(err);
      return null;
    });
    const purchases = Object.entries(answered ?? {}).filter(([, p]) => counts(p, this.accounts.mode));

    const best = new Map<string, Subscription>();
    const slot = (s: Subscription) => `${s.store} ${s.sandbox}`;
    // Monthly and yearly in one store: the one that lasts longer counts, or else one still being charged.
    const rank = (s: Subscription) => (s.expiresAt > now ? s.expiresAt : s.willRenew ? now : s.expiresAt);
    const consider = (s: Subscription) => {
      const other = best.get(slot(s));
      if (!other || rank(s) > rank(other)) best.set(slot(s), s);
    };
    // Someone may have paid for this and got nothing, so it has to be seen.
    const unknown = (store: string, id: string) => this.deps.log(JSON.stringify({ event: "unknown_product", store, id }));

    const listed = new Set<Saved>();
    for (const [id, p] of purchases.filter(([, p]) => p.store === "app_store")) {
      if (!isOurProduct(id)) {
        unknown("app_store", id);
        continue;
      }
      const mine = stored.filter((s) => s.store === "app_store" && s.sandbox === (p.is_sandbox === true));
      const was = mine.find((s) => s.productId === id);
      // A trial on another plan still says when the free days ended, if the news of the switch was missed.
      const found = fromApple(id, p, was ?? mine.find((s) => s.isTrial));
      if (!found) continue;
      if (was) listed.add(was);
      consider(found);
    }
    const unlisted = answered ? stored.filter((s) => s.store === "app_store" && !listed.has(s)) : [];
    const moved = movedAway ? unlisted : [];
    const missing = movedAway ? [] : unlisted;
    // One that is missing and lasts longer than what was found in its store keeps its place.
    for (const s of missing) consider(s);
    const kept = new Set<Subscription>(missing.filter((s) => best.get(slot(s)) === s));

    const web = stored.filter((s) => s.store === "stripe");
    const bought = purchases.filter(([, p]) => p.store === "stripe");
    const answer: { product: string; startedAt: number }[] = [];
    const toCancel: { id: string }[] = [];
    const readWeb = async () => {
      if (!this.stripe) throw new Error("someone has a web subscription, and Stripe is not set up");
      const customer = await this.store.stripeCustomer(userId);
      const history = customer ? await this.stripe.history(customer) : [];
      const products = new Set(web.map((s) => s.productId));
      if (sold && isOurProduct(sold)) products.add(sold);
      const refunds = await this.store.refunds(userId);
      for (const [id, p] of bought) {
        const product = history.find((s) => s.names.includes(id))?.product;
        if (!product || !isOurProduct(product)) {
          unknown("stripe", id);
          continue;
        }
        products.add(product);
        answer.push({ product, startedAt: seconds(p.purchase_date) ?? 0 });
        // Only a reason to look: it could be a part, or an earlier period. Stripe's own news of it may have been missed.
        const s = p.refunded_at ? current(history, product, refunds) : undefined;
        if (s && isGood(s) && !refunds.has(s.id) && await this.stripe.isRefunded(s)) {
          await this.store.refund(userId, s.id, false, now, readAt);
          refunds.set(s.id, now);
        }
      }
      // A refund doesn't stop Stripe from charging again.
      toCancel.push(...history.filter((s) => refunds.has(s.id) && !isOver(s)));
      const withdrawnAt = web.find((s) => s.withdrawnAt !== null)?.withdrawnAt ?? null;
      for (const product of products) {
        const was = web.find((s) => s.productId === product);
        const at = current(history, product, refunds);
        const s = at && fromStripe(product, at, { sandbox: this.accounts.mode === "test", was, refundedAt: refunds.get(at.id) ?? null }, now);
        if (s) {
          consider(endWithdrawn(s, withdrawnAt));
        } else if (was && history.some((found) => isGood(found) && found.product === null)) {
          // One runs under a price that has lost its name, and it may be this one.
          unknown("stripe", product);
        } else if (was) {
          // Stripe knows of no such subscription, so nobody is paying for it.
          consider({ ...was, expiresAt: Math.min(was.expiresAt, now), problemSince: null, willRenew: false });
        }
      }
    };
    if (web.length || bought.length || sold) {
      // What the App Store sold is saved all the same.
      await readWeb().catch((err: unknown) => {
        trouble ??= asError(err);
      });
    }
    await this.store.save(userId, { found: [...best.values()].filter((s) => !kept.has(s)), missing: [...kept], moved }, now, readAt);
    // After saving, so that access has ended even if this fails.
    for (const s of toCancel) await this.stripe!.cancel(s.id);
    if (trouble) throw trouble;
    return answer;
  }

  /**
   * What a webhook of Stripe's asks for: our own row first, then RevenueCat's. Throws when it can't be
   * done, so that Stripe sends it again.
   */
  async hear(news: News, now: number): Promise<void> {
    if ("refundedCharge" in news) return this.refunded(news.refundedCharge, news.customer, now);
    const s = await this.stripe!.sold(news.subscription);
    // Somebody else's, or its first payment hasn't gone through.
    if (!s || s.status.startsWith("incomplete")) return;
    const row = (await this.store.subscriptions(s.userId)).find((found) => found.store === "stripe");
    if (isGood(s) && !(row?.soldAt && row.soldAt >= s.created && row.country)) {
      const whole = await this.complete(s.userId, s.id, now);
      // The country decides who can withdraw and what we write to them, so Stripe has to ask again.
      if (!whole && now - s.created < HOUR) throw new Error("the checkout isn't finished yet");
      return;
    }
    if (!(await this.store.exists(s.userId))) return;
    await this.refresh(s.userId, now, { sold: s.product, webOnly: true });
    // RevenueCat refuses one with a failed payment, and goes on listing it as healthy.
    if (!isFailing(s)) await this.post(s.userId, s.id, now);
  }

  /**
   * A refund made in Stripe, by Link or by a withdrawal. The whole of the current period's payment ends
   * access at once, on Stripe's word alone. Then Stripe stops charging, and then RevenueCat is told.
   */
  private async refunded(charge: string, customer: string, now: number): Promise<void> {
    const userId = await this.store.userOf(customer);
    if (!userId) return;
    // More than a few would be too many requests, and only the newest can have a current period.
    const history = (await this.stripe!.history(customer)).filter((s) => !s.status.startsWith("incomplete")).slice(0, 3);
    const s = await this.stripe!.refundOf(charge, history);
    if (typeof s === "string") {
      // It changes nothing. Stripe's dashboard shows whose it was, and somebody may have to act on it.
      this.deps.log(JSON.stringify({ event: "refund_left_alone", why: s }));
      return;
    }
    const others = await this.store.refunds(userId);
    await this.store.refund(userId, s.id, !history.some((other) => other.id !== s.id && isGood(other) && !others.has(other.id)), now, this.deps.clock());
    await this.refresh(userId, now, { sold: s.product, webOnly: true });
    await this.post(userId, s.id, now);
  }

  /** Has RevenueCat look at a web subscription again. A deleted account must not be a customer there. */
  private async post(userId: string, subscription: string, now: number): Promise<void> {
    await this.tell(userId, subscription, now);
    if (!(await this.store.exists(userId))) await deleteCustomer(this.config.revenueCat!, userId, this.deps.fetch);
  }

  /** One at a time for each subscription, as RevenueCat refuses the second of two. Until it works, runJobs tries it too. */
  private async tell(userId: string, subscription: string, now: number): Promise<void> {
    if (!(await this.store.exists(userId))) return;
    let until = 0;
    const start = () => this.store.startPost(userId, subscription, now, this.deps.clock(), (until = this.deps.clock() + POST_MS));
    let mine = await start();
    for (let tries = 1; !mine; tries++, mine = await start()) {
      if (tries > WAIT_SECONDS) throw new Error("another request is still telling RevenueCat");
      await this.deps.wait(1_000);
    }
    let told: number | null = null;
    try {
      await postStripePurchase(this.config.stripe!, userId, subscription, this.deps);
      told = mine.news;
    } finally {
      await this.store.endPost(subscription, until, told);
    }
  }

  /**
   * After a checkout is paid. The return page and Stripe's webhook both call it, in either order.
   * `country` is the billing address's, when the caller knows it. Throws until RevenueCat lists the
   * purchase and it is saved, so that Stripe sends it again. False while its checkout isn't finished, and
   * with it the country unknown.
   */
  async complete(userId: string, subscription: string, now: number, country?: string | null): Promise<boolean> {
    if (!this.stripe || !this.config.stripe) return true;
    // The account was deleted while the payment page was open. Nobody could use what it bought, or cancel it.
    if (!(await this.store.exists(userId))) {
      await this.undo(userId, subscription);
      return true;
    }
    const bought = await this.stripe.running(subscription);
    // An old checkout, sent again after what it bought has ended, was refunded or stopped being paid.
    if (!bought || !isGood(bought) || (await this.store.refunds(userId)).has(bought.id)) {
      await this.refresh(userId, now);
      return true;
    }
    const from = country === undefined ? await this.stripe.countryOf(bought.id) : country;
    const customer = await this.store.stripeCustomer(userId);
    if (customer) {
      // Another payment page left open could be paid too. First, as what follows can fail. But not
      // while the one that sold this is itself still open.
      if (from !== undefined) await this.stripe.expireOpenSessions(customer);
      const paying = (await this.stripe.subscriptions(customer)).length;
      if (paying > 1) this.deps.log(JSON.stringify({ event: "duplicate_subscription", subscriptions: paying }));
    }
    // Our own row comes first. RevenueCat may be down or busy, and what was paid for opens the app all the same.
    let trouble: Error | null = null;
    const failed = (err: unknown) => {
      trouble ??= asError(err);
    };
    await this.refresh(userId, now, { sold: bought.product, webOnly: true }).catch(failed);
    // Nothing can be saved for an account that went a moment ago.
    if (!(await this.store.exists(userId))) {
      await this.undo(userId, bought.id);
      return true;
    }
    await this.store.keepSale(userId, { at: bought.created, currency: bought.currency, country: from ?? null });
    // Behind a VPN, or with an address abroad. The sale stands, and somebody has to look at it: the
    // log names no account, and the country finds it in the subscriptions table.
    if (from && !currencyIn(from, { live: this.accounts.mode === "live", emails: this.config.emailKey !== null })) this.deps.log(JSON.stringify({ event: "sold_outside", country: from }));
    if (trouble) throw trouble;
    const rest = this.confirmSale(userId, bought, now);
    // Whoever comes back from paying is let in on Stripe's word, and doesn't wait for RevenueCat.
    if (country === undefined) await rest;
    else this.deps.waitUntil(rest.catch((err) => this.deps.log(JSON.stringify({ event: "sale_check_failed", error: reason(err) }))));
    return from !== undefined;
  }

  /** Tells RevenueCat of a sale, and throws unless it then lists it. */
  private async confirmSale(userId: string, bought: StripeSubscription, now: number): Promise<void> {
    let trouble: Error | null = null;
    const listed = await this.tell(userId, bought.id, now).then(() => this.refresh(userId, now, { sold: bought.product })).catch((err: unknown) => {
      trouble = asError(err);
      return [];
    });
    // The account can go at any moment of this, and then nothing can be saved for it.
    if (!(await this.store.exists(userId))) return this.undo(userId, bought.id);
    if (trouble) throw trouble;
    // An earlier purchase of the same plan has the same name, so the dates have to fit too.
    if (!listed.some((s) => (!bought.product || s.product === bought.product) && s.startedAt >= bought.created - HOUR)) {
      throw new Error("RevenueCat doesn't list a paid checkout yet");
    }
  }

  /** Gives the last payment back and ends the web subscription now. Null when the days to do so are over. */
  async withdraw(userId: string, now: number): Promise<{ refunded: boolean; at: number; emailed: boolean } | null> {
    const customer = await this.store.stripeCustomer(userId);
    if (!this.stripe || !this.config.stripe || !customer) return null;
    const web = (await this.store.subscriptions(userId)).find((s) => s.store === "stripe");
    if (!web) return null;
    // Asked again because the answer got lost: the same one.
    if (isWithdrawn(web, web.withdrawnAt)) {
      this.reportLater(userId, now);
      return this.confirmWithdrawal(userId, web.withdrawnAt!, web.withdrawalRefunded, now);
    }
    if (!withdrawUntil(web, now)) return null;
    const done = await this.stripe.refundAndCancel(customer, { since: web.periodStartedAt, paid: !web.isTrial && web.problemSince === null });
    await this.store.withdrawn(userId, done, now);
    this.reportLater(userId, now);
    return this.confirmWithdrawal(userId, now, done.refunded, now);
  }

  /** Neither holds up the answer nor fails it: the withdrawal is done, and runJobs tries again. */
  private reportLater(userId: string, now: number): void {
    this.deps.waitUntil(this.report(userId, now).catch((err) => this.deps.log(JSON.stringify({ event: "withdrawal_report_failed", error: reason(err) }))));
  }

  /**
   * Has RevenueCat look again at what a withdrawal ended, and at anything it was too busy for. It
   * would notice by itself within two hours. A refunded one is cancelled first, if that failed before.
   * With `only`, just that one of them.
   */
  async report(userId: string, now: number, only?: string): Promise<void> {
    if (!this.config.stripe) return;
    const refunds = await this.store.refunds(userId);
    let trouble: Error | null = null;
    for (const id of only ? [only] : await this.store.toReport(userId)) {
      try {
        if (refunds.has(id)) await this.stripe!.cancel(id);
        await this.post(userId, id, now);
      } catch (err) {
        // One that RevenueCat won't take doesn't stop the others.
        trouble ??= asError(err);
      }
    }
    if (trouble) throw trouble;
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
    if (!this.config.emailKey || !this.config.stripe || !s || s.soldAt === null || !inEurope(s) || s.expiresAt <= now) return;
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
      const web = (await this.store.subscriptions(userId)).find((s) => s.store === "stripe" && s.expiresAt > now && inEurope(s));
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
