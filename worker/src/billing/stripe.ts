// Stripe, over its HTTP API. It sells on the website only; RevenueCat keeps the record of who paid.
import { type Currency, type Plan, PRICES, TRIAL_DAYS } from "../../../shared/src/prices";
import { hexMacMatches } from "../accounts/crypto";
import { APP, PRODUCTS, type StripeConfig } from "./config";

const API = "https://api.stripe.com/v1";
/** The same in all four of the owner's apps, on requests and on our webhook endpoint. The portal's browser binding needs it. */
const VERSION = "2026-12-16.endive";
const TIMEOUT_MS = 10_000;
const MAX_WEBHOOK_AGE = 300;

export class StripeError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(`Stripe answered ${status} ${code}`);
  }
}

export interface StripeSubscription {
  id: string;
  status: string;
  created: number;
  product: string | null;
  currency: string | null;
  /** Stripe's own ids for what it sells, one of which RevenueCat knows it by. */
  names: string[];
  /** The current period. It moves on when a renewal is due, whether or not that gets paid. */
  periodStart: number;
  periodEnd: number;
  trialEnd: number | null;
  /** When it ends by the person's choice. */
  cancelAt: number | null;
  endedAt: number | null;
  /** Ended by Stripe, after the last try at a failed payment. */
  gaveUp: boolean;
}

export interface CheckoutSession {
  id: string;
  url: string | null;
  status: string;
  app: string | undefined;
  /** The public address of the server that opened it. Test servers can share a Stripe sandbox. */
  server: string | undefined;
  userId: string | undefined;
  subscription: string | null;
  /** The billing address's, once paid. */
  country: string | null;
}

/** What a webhook is about: a subscription, or a payment given back. The fresh state of either is read from Stripe. */
export type News = { subscription: string } | { refundedCharge: string; customer: string };

interface RawEvent {
  id?: string;
  metadata?: Record<string, string>;
  customer?: string | { id: string } | null;
  parent?: { subscription_details?: { subscription?: string | { id: string } | null; metadata?: Record<string, string> | null } | null } | null;
}

interface RawSession {
  id: string;
  url?: string | null;
  status?: string;
  metadata?: Record<string, string>;
  subscription?: string | { id: string } | null;
  managed_payments?: { enabled?: boolean } | null;
  customer_details?: { address?: { country?: string | null } | null } | null;
}

const toSession = (s: RawSession): CheckoutSession => ({
  id: s.id, url: s.url ?? null, status: s.status ?? "", app: s.metadata?.app, server: s.metadata?.server, userId: s.metadata?.app_user_id,
  subscription: typeof s.subscription === "string" ? s.subscription : s.subscription?.id ?? null,
  country: s.customer_details?.address?.country ?? null,
});

interface RawSubscription {
  id: string;
  status: string;
  created: number;
  currency?: string;
  metadata?: Record<string, string>;
  trial_end?: number | null;
  cancel_at?: number | null;
  cancel_at_period_end?: boolean;
  ended_at?: number | null;
  cancellation_details?: { reason?: string | null } | null;
  items?: { data?: { current_period_start?: number; current_period_end?: number; price?: { id?: string; product?: string; lookup_key?: string | null } }[] };
}

const toSubscription = (s: RawSubscription): StripeSubscription => {
  const item = s.items?.data?.[0];
  const periodEnd = item?.current_period_end ?? s.created;
  return {
    id: s.id, status: s.status, created: s.created, product: item?.price?.lookup_key ?? null, currency: s.currency ?? null,
    names: [item?.price?.id, item?.price?.product].filter((name) => name !== undefined),
    periodStart: item?.current_period_start ?? s.created, periodEnd, trialEnd: s.trial_end ?? null,
    cancelAt: s.cancel_at ?? (s.cancel_at_period_end ? periodEnd : null), endedAt: s.ended_at ?? null, gaveUp: s.cancellation_details?.reason === "payment_failed",
  };
};
/** The only ones that are paid for, or in their free days. */
export const isGood = (s: { status: string }) => s.status === "trialing" || s.status === "active";
/** Stripe is still trying to get paid. */
export const isFailing = (s: { status: string }) => s.status === "past_due" || s.status === "unpaid";
/** Stripe and RevenueCat can date the start of a period a little differently. */
const INVOICE_SLACK = 3 * 86_400;
const OVER = new Set(["canceled", "incomplete_expired"]);
export const isOver = (s: { status: string }) => OVER.has(s.status);

interface RawAmount {
  unit_amount?: number | null;
  tax_behavior?: string | null;
}
interface RawPrice extends RawAmount {
  id: string;
  currency: string;
  currency_options?: Partial<Record<Currency, RawAmount>>;
}
interface RawInvoice {
  created: number;
  amount_paid: number;
  payments?: { data: { status: string; payment: { type: string; payment_intent?: string; charge?: string } }[] };
}

export class Stripe {
  constructor(private readonly config: StripeConfig, private readonly fetchImpl: typeof fetch) {}

  private async call<T>(method: "GET" | "POST" | "DELETE", path: string, fields: Record<string, string> = {}, idempotencyKey?: string): Promise<T> {
    const form = new URLSearchParams(fields);
    const query = method === "GET" && form.size ? `?${form}` : "";
    const res = await this.fetchImpl(`${API}${path}${query}`, {
      method,
      headers: {
        authorization: `Bearer ${this.config.secretKey}`,
        "stripe-version": VERSION,
        ...(method === "POST" ? { "content-type": "application/x-www-form-urlencoded" } : {}),
        ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
      },
      ...(method === "POST" ? { body: form.toString() } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: { code?: string; type?: string } } | null;
      throw new StripeError(res.status, body?.error?.code ?? body?.error?.type ?? "unknown");
    }
    return (await res.json()) as T;
  }

  /** `replaces` is a customer that no longer exists, so that asking again doesn't return it. */
  async createCustomer(userId: string, replaces: string | null): Promise<string> {
    const { id } = await this.call<{ id: string }>("POST", "/customers", { "metadata[app]": APP, "metadata[app_user_id]": userId },
      `${APP}-customer-${userId}${replaces ? `-${replaces}` : ""}`);
    return id;
  }

  async customerExists(customer: string): Promise<boolean> {
    try {
      return !(await this.call<{ deleted?: boolean }>("GET", `/customers/${encodeURIComponent(customer)}`)).deleted;
    } catch (err) {
      if (err instanceof StripeError && err.status === 404) return false;
      throw err;
    }
  }

  /** One subscription, or null when it is over. */
  async running(id: string): Promise<StripeSubscription | null> {
    try {
      const s = toSubscription(await this.call<RawSubscription>("GET", `/subscriptions/${encodeURIComponent(id)}`));
      return isOver(s) ? null : s;
    } catch (err) {
      if (err instanceof StripeError && err.status === 404) return null;
      throw err;
    }
  }

  /** Every subscription that hasn't ended. */
  async subscriptions(customer: string): Promise<StripeSubscription[]> {
    const { data } = await this.call<{ data: RawSubscription[] }>(
      "GET", "/subscriptions", { customer, limit: "100" });
    // Stripe leaves out cancelled ones itself.
    return data.map(toSubscription).filter((s) => !isOver(s));
  }

  /** Every subscription the customer has had, the newest first. */
  async history(customer: string): Promise<StripeSubscription[]> {
    try {
      const { data } = await this.call<{ data: RawSubscription[] }>("GET", "/subscriptions", { customer, status: "all", limit: "100" });
      return data.map(toSubscription).sort((a, b) => b.created - a.created);
    } catch (err) {
      // A customer that is gone has nothing that runs.
      if (err instanceof StripeError && err.code === "resource_missing") return [];
      throw err;
    }
  }

  /**
   * The billing address's country, from the checkout that sold a subscription. Undefined when Stripe
   * has no finished one: the news of a subscription can come before its checkout is through.
   */
  async countryOf(subscription: string): Promise<string | null | undefined> {
    const { data: [found] } = await this.call<{ data: RawSession[] }>("GET", "/checkout/sessions", { subscription, limit: "1" });
    const session = found && toSession(found);
    return session?.status === "complete" ? session.country : undefined;
  }

  /** Ends it now. One that is already over is fine. */
  async cancel(subscription: string): Promise<void> {
    try {
      await this.call("DELETE", `/subscriptions/${encodeURIComponent(subscription)}`);
    } catch (err) {
      if (!(err instanceof StripeError && err.status === 404)) throw err;
    }
  }

  /** Closes payment pages left open, so none of them can be paid after this. */
  async expireOpenSessions(customer: string): Promise<void> {
    const { data } = await this.call<{ data: { id: string }[] }>("GET", "/checkout/sessions", { customer, status: "open", limit: "100" });
    for (const s of data) await this.call("POST", `/checkout/sessions/${encodeURIComponent(s.id)}/expire`);
  }

  /**
   * Gives back what a customer paid for the period that began at `since`, then ends every web
   * subscription. In that order, so nobody is left cancelled and unpaid. Doing it again is safe.
   * Returns whether there was a payment and what was ended, and throws when there should have been a
   * payment (`paid`). The billing page doesn't let anyone switch plans, so a period has one invoice.
   */
  async refundAndCancel(customer: string, { since, paid }: { since: number; paid: boolean }): Promise<{ refunded: boolean; ended: string[] }> {
    const { data } = await this.call<{ data: RawSubscription[] }>("GET", "/subscriptions", { customer, status: "all", limit: "100" });
    const running = data.filter((s) => !isOver(s));
    // None is left when an earlier try got as far as ending it.
    const mine = running.length ? running : data.sort((a, b) => b.created - a.created).slice(0, 1);
    if (!mine.length) throw new Error("Stripe has no subscription to withdraw from");
    const payments: { kind: "payment_intent" | "charge"; id: string }[] = [];
    for (const s of mine) {
      const { data: [last] } = await this.call<{ data: RawInvoice[] }>("GET", "/invoices", { subscription: s.id, limit: "1", "expand[]": "data.payments" });
      // A trial's invoice is for nothing, and a second subscription's can be from before.
      if (!last || last.amount_paid <= 0 || last.created < since - INVOICE_SLACK) continue;
      const found = (last.payments?.data ?? []).filter((p) => p.status === "paid").map((p) => p.payment);
      if (!found.length || !found.every((p) => p.payment_intent || p.charge)) throw new Error("a payment can't be refunded here");
      payments.push(...found.map((p) => (p.payment_intent ? { kind: "payment_intent" as const, id: p.payment_intent } : { kind: "charge" as const, id: p.charge! })));
    }
    if (paid && !payments.length) throw new Error("Stripe has no payment for a paid period");
    for (const p of payments) await this.refund(p.kind, p.id);
    for (const s of running) await this.cancel(s.id);
    return { refunded: payments.length > 0, ended: mine.map((s) => s.id) };
  }

  /**
   * The subscription whose current period a charge paid for, once all of it was given back. Otherwise
   * why not: part of it was, or it paid for something else, such as an earlier period.
   */
  async refundOf(charge: string, history: StripeSubscription[]): Promise<StripeSubscription | "partial" | "earlier"> {
    const { refunded, payment_intent: intent } = await this.call<{ refunded?: boolean; payment_intent?: string | null }>("GET", `/charges/${encodeURIComponent(charge)}`);
    if (!refunded) return "partial";
    for (const s of history) {
      if ((await this.currentPayments(s)).some((p) => p.charge === charge || (p.payment_intent !== undefined && p.payment_intent === intent))) return s;
    }
    return "earlier";
  }

  /** Whether all that was paid for a subscription's current period was given back. */
  async isRefunded(s: StripeSubscription): Promise<boolean> {
    const payments = await this.currentPayments(s);
    for (const p of payments) {
      const charges = p.payment_intent
        ? (await this.call<{ data: { refunded?: boolean; status?: string }[] }>("GET", "/charges", { payment_intent: p.payment_intent, limit: "10" })).data.filter((c) => c.status === "succeeded")
        : p.charge ? [await this.call<{ refunded?: boolean }>("GET", `/charges/${encodeURIComponent(p.charge)}`)] : [];
      if (!charges.length || !charges.every((c) => c.refunded)) return false;
    }
    return payments.length > 0;
  }

  private async currentPayments(s: StripeSubscription) {
    const { data: [last] } = await this.call<{ data: RawInvoice[] }>("GET", "/invoices", { subscription: s.id, status: "paid", limit: "1", "expand[]": "data.payments" });
    if (!last || last.created < s.periodStart - INVOICE_SLACK) return [];
    return (last.payments?.data ?? []).filter((p) => p.status === "paid").map((p) => p.payment);
  }

  /** Without an idempotency key: Stripe refuses a second refund itself, and with one a failure would be repeated for a day. */
  private async refund(kind: "payment_intent" | "charge", id: string): Promise<void> {
    try {
      await this.call("POST", "/refunds", { [kind]: id, reason: "requested_by_customer" });
    } catch (err) {
      if (!(err instanceof StripeError && err.code === "charge_already_refunded")) throw err;
    }
  }

  /** The price to sell, once Stripe agrees with the one that the page showed. */
  private async price(plan: Plan, currency: Currency): Promise<string> {
    const { data: [price] } = await this.call<{ data: RawPrice[] }>("GET", "/prices", { "lookup_keys[0]": PRODUCTS[plan], active: "true", limit: "1", "expand[]": "data.currency_options" });
    if (!price) throw new Error(`no price for ${PRODUCTS[plan]}`);
    const amount = price.currency_options?.[currency] ?? (price.currency === currency ? price : undefined);
    if (amount?.unit_amount !== PRICES[currency][plan] || amount.tax_behavior !== (currency === "usd" ? "exclusive" : "inclusive")) {
      throw new Error(`Stripe's ${currency} price for ${PRODUCTS[plan]} isn't ours: ${amount?.unit_amount ?? "none"} ${amount?.tax_behavior ?? ""}`);
    }
    return price.id;
  }

  async checkout(o: { userId: string; customer: string; plan: Plan; currency: Currency; trial: boolean }): Promise<string> {
    const price = await this.price(o.plan, o.currency);
    const made = await this.call<RawSession>("POST", "/checkout/sessions", {
      mode: "subscription",
      "managed_payments[enabled]": "true",
      "line_items[0][price]": price,
      "line_items[0][quantity]": "1",
      // Always said, or Stripe picks one by where it thinks the person is.
      currency: o.currency,
      customer: o.customer,
      client_reference_id: o.userId,
      payment_method_collection: "always",
      ...(o.trial ? { "subscription_data[trial_period_days]": String(TRIAL_DAYS) } : {}),
      "metadata[app]": APP,
      "metadata[app_user_id]": o.userId,
      "metadata[server]": this.config.server,
      "subscription_data[metadata][app]": APP,
      "subscription_data[metadata][app_user_id]": o.userId,
      "subscription_data[metadata][server]": this.config.server,
      "branding_settings[display_name]": "Tiny Transit",
      "branding_settings[icon][type]": "url",
      "branding_settings[icon][url]": "https://tiny-transit.ethanasm.me/icons/icon-512.png",
      // Stripe fills in the braces itself.
      success_url: `${this.config.server}/api/billing/return?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${this.config.server}/?subscribe=cancelled`,
    });
    // Without it we would be the seller, and the receipt would show our own address.
    if (made.managed_payments?.enabled !== true) throw new Error("Stripe made a checkout without Managed Payments");
    if (!made.url) throw new Error("Stripe made a checkout without an address");
    return made.url;
  }

  async session(id: string): Promise<CheckoutSession> {
    return toSession(await this.call<RawSession>("GET", `/checkout/sessions/${encodeURIComponent(id)}`));
  }

  /** Whether this app opened a checkout, and this server. */
  ours(session: CheckoutSession): boolean {
    return session.app === APP && session.server === this.config.server;
  }

  /**
   * Where someone changes their card or cancels. Past invoices are off there: paying one leaves the failed card on the plan.
   * In English like our page, which names the buttons to press there.
   */
  async portal(customer: string): Promise<string> {
    const { url } = await this.call<{ url: string }>("POST", "/billing_portal/sessions", { customer, configuration: this.config.portal, locale: "en", return_url: `${this.config.server}/` });
    return url;
  }

  /**
   * What a webhook is about, "other" when it isn't for us, or null when it isn't from Stripe. Every
   * endpoint hears about every app's payments. An invoice or a refund can still turn out not to be ours.
   */
  async webhookNews(request: Request, body: string, now: number): Promise<News | "other" | null> {
    const parts = (request.headers.get("stripe-signature") ?? "").split(",").map((p) => p.trim().split("=") as [string, string?]);
    const at = parts.find(([k]) => k === "t")?.[1];
    if (!at || !/^\d+$/.test(at) || Math.abs(now - Number(at)) > MAX_WEBHOOK_AGE) return null;
    // More than one while a signing secret is being replaced.
    const checks = await Promise.all(parts.filter(([k]) => k === "v1").map(([, v]) => hexMacMatches(this.config.webhookSecret, `${at}.${body}`, v ?? "")));
    if (!checks.includes(true)) return null;
    const event = JSON.parse(body) as { type?: string; data?: { object?: RawEvent } };
    const about = event.data?.object;
    const idOf = (what: string | { id: string } | null | undefined) => (typeof what === "string" ? what : what?.id);
    if (event.type === "charge.refunded") {
      const customer = idOf(about?.customer);
      return customer && about?.id ? { refundedCharge: about.id, customer } : "other";
    }
    if (event.type === "invoice.paid") {
      const subscription = idOf(about?.parent?.subscription_details?.subscription);
      const app = about?.parent?.subscription_details?.metadata?.app;
      return subscription && (!app || app === APP) ? { subscription } : "other";
    }
    if (!["created", "updated", "deleted"].some((what) => event.type === `customer.subscription.${what}`)) return "other";
    return about?.id && about.metadata?.app === APP && about.metadata.server === this.config.server ? { subscription: about.id } : "other";
  }

  /** A subscription that this app and this server sold, and to whom. Null for any other. */
  async sold(id: string): Promise<(StripeSubscription & { userId: string }) | null> {
    try {
      const raw = await this.call<RawSubscription>("GET", `/subscriptions/${encodeURIComponent(id)}`);
      const { app, server, app_user_id: userId } = raw.metadata ?? {};
      return app === APP && server === this.config.server && userId ? { ...toSubscription(raw), userId } : null;
    } catch (err) {
      if (err instanceof StripeError && err.status === 404) return null;
      throw err;
    }
  }
}
