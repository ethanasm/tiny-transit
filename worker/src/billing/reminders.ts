// The reminders before a yearly payment that UK law wants and Link, which sells for us, doesn't send.
// Link sends the second one before the trial ends and before the first renewal. Whether it goes on
// doing so in later years is unknown, so from then on that one is ours too.
import { LAST_REMINDER_DAYS, RENEWAL_REMINDER_DAYS, TRIAL_REMINDER_DAYS } from "../../../shared/src/prices";
import { PRODUCTS } from "./config";
import type { Saved } from "./store";

const DAY = 86_400;
/** The first paid year starts within days of subscribing, and the second a year later. */
const SECOND_YEAR = 200 * DAY;

/** By address, or by the page they bought from. */
const inUk = (s: Saved) => s.country === "GB" || s.currency === "gbp";

/** Which reminders of the next payment should have gone by now. One that is late still goes. */
export function remindersDue(s: Saved, now: number): string[] {
  if (s.store !== "stripe" || s.productId !== PRODUCTS.yearly || !s.willRenew || s.problemSince !== null || s.soldAt === null || !inUk(s)) return [];
  const left = s.expiresAt - now;
  if (left <= 0) return [];
  const due: string[] = [];
  if (left <= (s.isTrial ? TRIAL_REMINDER_DAYS : RENEWAL_REMINDER_DAYS) * DAY) due.push("reminder");
  if (!s.isTrial && s.periodStartedAt > s.soldAt + SECOND_YEAR && left <= LAST_REMINDER_DAYS * DAY) due.push("last_reminder");
  return due;
}
