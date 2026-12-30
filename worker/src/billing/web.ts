// A web subscription as our row, from Stripe's own word. RevenueCat keeps listing one as healthy while
// Stripe retries a failed payment, so it can't say whether a web subscription is paid.
import { isFailing, isGood, type StripeSubscription } from "./stripe";
import type { Subscription } from "./store";

/**
 * Null for one whose first payment never went through. `was` is the row it replaces, and `refundedAt`
 * is when its payment was given back in full. A failed renewal ends access with the last day that was paid for.
 */
export function fromStripe(product: string, s: StripeSubscription, o: { sandbox: boolean; was: Subscription | undefined; refundedAt: number | null }, now: number): Subscription | null {
  if (s.status.startsWith("incomplete")) return null;
  const { was } = o;
  const over = s.status === "canceled";
  const refundedAt = o.refundedAt !== null && s.created <= o.refundedAt ? o.refundedAt : null;
  let { periodStart: periodStartedAt, periodEnd: expiresAt } = s;
  let isTrial = s.status === "trialing";
  if (isGood(s)) {
    if (s.cancelAt !== null) expiresAt = Math.min(expiresAt, s.cancelAt);
  } else if (over && !s.gaveUp) {
    expiresAt = Math.min(expiresAt, s.endedAt ?? now);
    isTrial = s.trialEnd !== null && expiresAt <= s.trialEnd;
  } else {
    // Stripe has moved on to the period that isn't paid. What came before it was, or was free.
    isTrial = s.trialEnd !== null && periodStartedAt <= s.trialEnd;
    expiresAt = isTrial ? s.trialEnd! : periodStartedAt;
    periodStartedAt = Math.min(was?.periodStartedAt ?? s.created, expiresAt);
  }
  return {
    store: "stripe", sandbox: o.sandbox, productId: product, isTrial, periodStartedAt,
    expiresAt: refundedAt === null ? expiresAt : Math.min(expiresAt, refundedAt),
    problemSince: isFailing(s) || s.status === "paused" ? was?.problemSince ?? now : null,
    willRenew: !over && s.cancelAt === null && refundedAt === null,
    refundedAt,
  };
}

/** The one of a product's subscriptions that counts: one that runs and wasn't refunded, or else the newest. */
export const current = (all: StripeSubscription[], product: string, refunded: Map<string, number>): StripeSubscription | undefined => {
  const mine = all.filter((s) => s.product === product && !s.status.startsWith("incomplete"));
  return mine.find((s) => isGood(s) && !refunded.has(s.id)) ?? mine[0];
};
