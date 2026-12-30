// The reminders before a yearly payment that UK law wants. Link, which sells for us, sends one of its
// own shortly before the trial ends. Whether it does so before a renewal hasn't been seen, so both of
// those are ours.
import { LAST_REMINDER_DAYS, RENEWAL_REMINDER_DAYS, TRIAL_REMINDER_DAYS } from "../../../shared/src/prices";
import { PRODUCTS } from "./config";
import type { Saved } from "./store";

const DAY = 86_400;

/** By address, or by the page they bought from. */
const inUk = (s: Saved) => s.country === "GB" || s.currency === "gbp";

/**
 * Which reminder of the next payment should have gone by now. One that is late still goes, unless it
 * is time for the next one, which says the same.
 */
export function reminderDue(s: Saved, now: number): "reminder" | "last_reminder" | null {
  if (s.store !== "stripe" || s.productId !== PRODUCTS.yearly || !s.willRenew || s.problemSince !== null || s.soldAt === null || !inUk(s)) return null;
  const left = s.expiresAt - now;
  if (left <= 0) return null;
  if (s.isTrial) return left <= TRIAL_REMINDER_DAYS * DAY ? "reminder" : null;
  return left <= LAST_REMINDER_DAYS * DAY ? "last_reminder" : left <= RENEWAL_REMINDER_DAYS * DAY ? "reminder" : null;
}
