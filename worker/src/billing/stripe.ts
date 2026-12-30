// Stripe, over its HTTP API. It sells on the website only; RevenueCat keeps the record of who paid.
import { hexMacMatches } from "../accounts/crypto";
import { APP, type Plan, PRODUCTS, type StripeConfig, TRIAL_DAYS } from "./config";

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
}

interface RawSession {
  id: string;
  url?: string | null;
  status?: string;
  metadata?: Record<string, string>;
  subscription?: string | { id: string } | null;
}

const toSession = (s: RawSession): CheckoutSession => ({
  id: s.id, url: s.url ?? null, status: s.status ?? "", app: s.metadata?.app, server: s.metadata?.server, userId: s.metadata?.app_user_id,
  subscription: typeof s.subscription === "string" ? s.subscription : s.subscription?.id ?? null,
});

interface RawSubscription {
  id: string;
  status: string;
  created: number;
  items?: { data?: { price?: { lookup_key?: string | null } }[] };
}

const toSubscription = (s: RawSubscription): StripeSubscription => ({ id: s.id, status: s.status, created: s.created, product: s.items?.data?.[0]?.price?.lookup_key ?? null });
const OVER = new Set(["canceled", "incomplete_expired"]);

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

  /**
   * Our product for each of Stripe's own ids. RevenueCat names a Stripe purchase by its product or
   * its price, and both are different in test and live. People keep paying a price after it is
   * archived, and Stripe leaves those out unless asked.
   */
  async catalog(): Promise<Map<string, string>> {
    const lists = await Promise.all(["true", "false"].map((active) => this.call<{ data: { id: string; product: string; lookup_key: string | null }[] }>(
      "GET", "/prices", { "lookup_keys[0]": PRODUCTS.monthly, "lookup_keys[1]": PRODUCTS.yearly, active, limit: "100" })));
    return new Map(lists.flatMap((l) => l.data).flatMap((p) => (p.lookup_key ? [[p.id, p.lookup_key], [p.product, p.lookup_key]] : [])));
  }

  /** One subscription, or null when it is over. */
  async running(id: string): Promise<StripeSubscription | null> {
    try {
      const s = toSubscription(await this.call<RawSubscription>("GET", `/subscriptions/${encodeURIComponent(id)}`));
      return OVER.has(s.status) ? null : s;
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
    return data.map(toSubscription).filter((s) => !OVER.has(s.status));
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

  async checkout(o: { userId: string; customer: string; plan: Plan; trial: boolean }): Promise<string> {
    const { data } = await this.call<{ data: { id: string }[] }>("GET", "/prices", { "lookup_keys[0]": PRODUCTS[o.plan], active: "true", limit: "1" });
    if (!data[0]) throw new Error(`no price for ${PRODUCTS[o.plan]}`);
    const session = toSession(await this.call<RawSession>("POST", "/checkout/sessions", {
      mode: "subscription",
      "managed_payments[enabled]": "true",
      "line_items[0][price]": data[0].id,
      "line_items[0][quantity]": "1",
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
    }));
    if (!session.url) throw new Error("Stripe made a checkout without an address");
    return session.url;
  }

  async session(id: string): Promise<CheckoutSession> {
    return toSession(await this.call<RawSession>("GET", `/checkout/sessions/${encodeURIComponent(id)}`));
  }

  /** Whether this app opened a checkout, and this server. */
  ours(session: CheckoutSession): boolean {
    return session.app === APP && session.server === this.config.server;
  }

  /** Where someone changes their card, reads invoices or cancels. */
  async portal(customer: string): Promise<string> {
    const { url } = await this.call<{ url: string }>("POST", "/billing_portal/sessions", { customer, configuration: this.config.portal, return_url: `${this.config.server}/` });
    return url;
  }

  /** The checkout a webhook is about, "other" when it isn't for us, or null when it isn't from Stripe. */
  async webhookSession(request: Request, body: string, now: number): Promise<CheckoutSession | "other" | null> {
    const parts = (request.headers.get("stripe-signature") ?? "").split(",").map((p) => p.trim().split("=") as [string, string?]);
    const at = parts.find(([k]) => k === "t")?.[1];
    if (!at || !/^\d+$/.test(at) || Math.abs(now - Number(at)) > MAX_WEBHOOK_AGE) return null;
    // More than one while a signing secret is being replaced.
    const checks = await Promise.all(parts.filter(([k]) => k === "v1").map(([, v]) => hexMacMatches(this.config.webhookSecret, `${at}.${body}`, v ?? "")));
    if (!checks.includes(true)) return null;
    const event = JSON.parse(body) as { type?: string; data?: { object?: RawSession } };
    if (event.type !== "checkout.session.completed" || !event.data?.object) return "other";
    const session = toSession(event.data.object);
    // Every endpoint hears about every checkout, from the other apps and from other test servers.
    return this.ours(session) ? session : "other";
  }
}
