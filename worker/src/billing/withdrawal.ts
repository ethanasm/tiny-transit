// The 14 days in which someone in the EU or the UK can end a web subscription and get their money
// back. Apple handles its own.
import { canWithdraw, TRIAL_DAYS, WITHDRAWAL_DAYS } from "../../../shared/src/prices";
import { PRODUCTS } from "./config";
import { accessUntil, type Saved } from "./store";

const DAY = 86_400;
/** The first paid period starts when the trial ends, and the second a month later. */
const FIRST_PAYMENT_BY = (TRIAL_DAYS + 3) * DAY;

/** By address, or by the page they bought from: euros and pounds come with the promise. */
export const inEurope = (s: Saved) => canWithdraw(s.country) || s.currency === "eur" || s.currency === "gbp";

/**
 * Until when this subscription can be withdrawn from, or null. The days start with the subscription,
 * again with the first payment after a trial, and again with each yearly renewal. The first day
 * doesn't count and the last one counts whole, with one more in UTC so that it is over everywhere.
 */
export function withdrawUntil(s: Saved, now: number): number | null {
  if (s.store !== "stripe" || s.soldAt === null || accessUntil(s) <= now) return null;
  if (!inEurope(s)) return null;
  if (s.productId !== PRODUCTS.yearly && s.periodStartedAt > s.soldAt + FIRST_PAYMENT_BY) return null;
  const until = (Math.floor(s.periodStartedAt / DAY) + WITHDRAWAL_DAYS + 2) * DAY - 1;
  return until > now ? until : null;
}
