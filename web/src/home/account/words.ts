// What the offer says about money, apart from the page so that it can be tested.
import { type Currency, type Plan, priceText, TRIAL_DAYS } from "../../../../shared/src/prices";
import { day, planTerms } from "../../ui/account-api";

export const EVERY: Record<Plan, string> = { yearly: "year", monthly: "month" };
/** "$19.99/year" */
export const rate = (currency: Currency, plan: Plan) => `${priceText(currency, plan)}/${EVERY[plan]}`;

/** What pressing the button under it agrees to. */
export function terms(plan: Plan, currency: Currency, trial: boolean, now = Date.now() / 1000): string[] {
  // EU and UK law wants more of them there.
  if (currency !== "usd") return planTerms(plan, currency, trial, now);
  const when = trial ? `on ${day(now + TRIAL_DAYS * 86_400)}` : "today";
  return [
    `We’ll charge your payment method ${priceText(currency, plan)}, plus tax where it applies, ${when}. Renews every ${EVERY[plan]} at ${rate(currency, plan)} until canceled. Cancel before renewal in your account.`,
    "Your statement will show LINK.COM.",
  ];
}

export const offerTitle = (currency: Currency, plan: Plan, trial: boolean) => `${trial ? `${TRIAL_DAYS} days free, then ` : ""}${rate(currency, plan)}`;
export const buyText = (currency: Currency, plan: Plan, trial: boolean) => `${trial ? "Start free trial, then" : "Subscribe and pay"} ${rate(currency, plan)}`;
