// RevenueCat holds the one record of who has paid, in either store. It is asked for the whole
// customer every time; its webhooks only say when to ask.
import { hexMacMatches, sha256 } from "../accounts/crypto";
import { TRIAL_DAYS } from "../../../shared/src/prices";
import type { RevenueCatConfig, StripeConfig } from "./config";
import type { Store, Subscription } from "./store";

const API = "https://api.revenuecat.com/v1";
const TIMEOUT_MS = 8_000;
/** How long a failed renewal keeps its access, the same as Apple's longest grace period. */
const GRACE_SECONDS = 16 * 86_400;
/** How long after a trial ends its first charge can fail. Later than this, an earlier one went through. */
const TRIAL_CHARGE_SECONDS = 3 * 86_400;
const MAX_WEBHOOK_AGE = 300;

export interface Purchase {
  expires_date?: string | null;
  purchase_date?: string | null;
  grace_period_expires_date?: string | null;
  billing_issues_detected_at?: string | null;
  unsubscribe_detected_at?: string | null;
  refunded_at?: string | null;
  period_type?: string;
  store?: string;
  is_sandbox?: boolean;
}

const seconds = (date: string | null | undefined): number | null => {
  const ms = date ? Date.parse(date) : NaN;
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
};

/**
 * Whether a purchase can count at all. App Review and TestFlight buy in Apple's sandbox, so that
 * counts even in live. Stripe's never does.
 */
export const counts = (p: Purchase, mode: "test" | "live"): p is Purchase & { store: Store } =>
  p.store === "app_store" || (p.store === "stripe" && !(mode === "live" && p.is_sandbox === true));

/** One purchase of our product as our row. `was` is the row it replaces. */
export function toSubscription(product: string, p: Purchase & { store: Store }, was: Subscription | undefined): Subscription | null {
  const { store } = p;
  const sandbox = p.is_sandbox === true;
  let expiresAt = seconds(p.expires_date);
  const periodStartedAt = seconds(p.purchase_date);
  if (expiresAt === null || periodStartedAt === null) return null;
  const problemSince = seconds(p.billing_issues_detected_at);
  let graceUntil = seconds(p.grace_period_expires_date);
  let isTrial = p.period_type === "trial";
  if (problemSince !== null) {
    // The first charge after a trial failed: nothing was ever paid, so there is no grace.
    const unpaid = isTrial || (was?.isTrial === true && problemSince <= was.expiresAt + TRIAL_CHARGE_SECONDS);
    if (unpaid) {
      // The promised days stay. RevenueCat may have stretched them over Stripe's retries, or moved on
      // to the period that wasn't paid, so the end comes from the trial itself.
      expiresAt = Math.min(expiresAt, was?.isTrial ? was.expiresAt : periodStartedAt + TRIAL_DAYS * 86_400);
      isTrial = true;
      graceUntil = null;
    } else if (store === "stripe") {
      // RevenueCat stretches the expiry over Stripe's retries instead of giving a grace date.
      expiresAt = Math.min(expiresAt, problemSince + GRACE_SECONDS);
    }
  }
  const refundedAt = seconds(p.refunded_at);
  if (refundedAt !== null) {
    expiresAt = Math.min(expiresAt, refundedAt);
    graceUntil = null;
  }
  return {
    store, sandbox, productId: product, isTrial, periodStartedAt, expiresAt, graceUntil, problemSince,
    willRenew: !p.unsubscribe_detected_at && refundedAt === null, refundedAt,
  };
}

async function call(path: string, key: string, init: RequestInit, fetchImpl: typeof fetch): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${key}`);
  return fetchImpl(`${API}${path}`, { ...init, headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
}

/** Everything RevenueCat knows this account has bought. */
export async function purchasesOf(rc: RevenueCatConfig, userId: string, fetchImpl: typeof fetch): Promise<Record<string, Purchase>> {
  const res = await call(`/subscribers/${encodeURIComponent(userId)}`, rc.secretKey, {}, fetchImpl);
  if (!res.ok) throw new Error(`RevenueCat answered ${res.status}`);
  const body = (await res.json()) as { subscriber?: { subscriptions?: Record<string, Purchase> } };
  if (!body.subscriber) throw new Error("RevenueCat answered without a subscriber");
  return body.subscriber.subscriptions ?? {};
}

/** Tells RevenueCat about a Stripe subscription. It ignores the ones nobody posts, which keeps the four apps apart. */
export async function postStripePurchase(stripe: StripeConfig, userId: string, subscriptionId: string, fetchImpl: typeof fetch): Promise<void> {
  const res = await call("/receipts", stripe.revenueCatKey, {
    method: "POST",
    headers: { "content-type": "application/json", "x-platform": "stripe" },
    body: JSON.stringify({ app_user_id: userId, fetch_token: subscriptionId }),
  }, fetchImpl);
  if (!res.ok) throw new Error(`RevenueCat refused a Stripe purchase: ${res.status}`);
}

export async function deleteCustomer(rc: RevenueCatConfig, userId: string, fetchImpl: typeof fetch): Promise<void> {
  const res = await call(`/subscribers/${encodeURIComponent(userId)}`, rc.secretKey, { method: "DELETE" }, fetchImpl);
  if (!res.ok && res.status !== 404) throw new Error(`RevenueCat didn't delete a customer: ${res.status}`);
}

/** Whose record changed, and whose purchases moved away. Null when the call isn't really from RevenueCat. */
export async function webhookCustomers(rc: RevenueCatConfig, request: Request, body: string, now: number): Promise<{ ids: string[]; movedFrom: string[] } | null> {
  // Both hashed first, so the comparison takes the same time however much of it is right.
  if (await sha256(request.headers.get("authorization") ?? "") !== await sha256(rc.webhookAuth)) return null;
  const signed = /^t=(\d+),v1=([0-9a-f]+)$/i.exec(request.headers.get("x-revenuecat-webhook-signature") ?? "");
  if (!signed || Math.abs(now - Number(signed[1])) > MAX_WEBHOOK_AGE) return null;
  if (!(await hexMacMatches(rc.webhookSecret, `${signed[1]}.${body}`, signed[2]!))) return null;
  const { event } = JSON.parse(body) as { event?: Record<string, unknown> };
  const names = (...found: unknown[]) => [...new Set(found.flat().filter((id): id is string => typeof id === "string" && id !== ""))];
  return {
    ids: names(event?.app_user_id, event?.original_app_user_id, event?.aliases, event?.transferred_from, event?.transferred_to),
    movedFrom: event?.type === "TRANSFER" ? names(event.transferred_from) : [],
  };
}
