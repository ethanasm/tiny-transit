// The emails about a web subscription that EU and UK law asks for and Stripe isn't known to send.
// They go through Resend, to the address of the person's own sign-in.
import { type Currency, PRICES, priceText } from "../../../shared/src/prices";
import { planOf } from "./config";
import type { Saved } from "./store";

const FROM = "Tiny Transit <tinytransit@ethanasm.me>";
const TIMEOUT_MS = 8_000;

export interface Email {
  subject: string;
  text: string;
}

const day = (at: number) => new Date(at * 1000).toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" });
const letter = (...parts: string[]) => [...parts, "Tiny Transit"].join("\n\n");

/** Proof of a withdrawal, with its date and time. */
export const withdrawnEmail = (at: number, refunded: boolean): Email => ({
  subject: "You withdrew from your Tiny Transit subscription",
  text: letter(
    `We received your withdrawal from the contract for your Tiny Transit subscription on ${new Date(at * 1000).toLocaleString("en-US", { dateStyle: "long", timeStyle: "short", timeZone: "UTC" })} UTC. The contract has ended and you won't be charged again.`,
    refunded ? "We sent your last payment back in full, to the way you paid. Your bank can take up to 10 days to show it." : "You hadn't been charged, so there is nothing to pay back.",
    "Keep this email as proof. If you didn't do this, reply to it.",
  ),
});

const DAY = 86_400;
const cost = (s: Saved) => {
  const plan = planOf(s.productId);
  return plan && s.currency !== null && s.currency in PRICES ? { text: priceText(s.currency as Currency, plan), plan } : null;
};

/** The same day a year later, or February 28 for the 29th, as Stripe does. */
function yearAfter(at: number): number {
  const date = new Date(at * 1000);
  const month = date.getUTCMonth();
  date.setUTCFullYear(date.getUTCFullYear() + 1);
  if (date.getUTCMonth() !== month) date.setUTCDate(0);
  return date.getTime() / 1000;
}

/**
 * Before a yearly payment. UK law lists what it has to say, all of it together and first: the
 * payment and its day, how it compares with the last one, what is owed in all, the payment after it,
 * and how and until when to stop it.
 */
export function reminderEmail(s: Saved, site: string, now: number): Email {
  const price = cost(s)?.text ?? "the yearly price";
  const tax = s.currency === "usd" ? "plus tax" : "with VAT included";
  const on = day(s.expiresAt);
  const next = day(yearAfter(s.expiresAt));
  // One that is very late comes on the day of the payment itself.
  const by = Math.floor(now / DAY) < Math.floor(s.expiresAt / DAY) ? `Do it by the end of ${day(s.expiresAt - DAY)}.` : "Do it right away, because the payment is today.";
  return {
    subject: `You’ll be charged ${price} for Tiny Transit on ${on} unless you cancel`,
    text: letter(
      `${s.isTrial ? "Your free trial of Tiny Transit ends" : "Your yearly Tiny Transit subscription renews"} on ${on}. You will be charged ${price}, ${tax}, on that day unless you cancel before it.`,
      s.isTrial ? "This is your first payment. You haven't been charged anything so far." : `Your last payment was also ${price}, ${tax}. The price hasn't gone up.`,
      `It pays for the year until ${next}, and it is all you will owe for that year. The payment after it is on ${next}, unless you cancel before then.`,
      `To cancel, open ${site}, then Account, then Manage subscription. ${by} You can use Tiny Transit until ${on} either way.`,
    ),
  };
}

/** After the first payment that follows a trial, and after each yearly renewal. */
export function daysEmail(s: Saved, until: number, site: string): Email {
  const known = cost(s);
  const price = known ? ` at ${known.text} a ${known.plan === "yearly" ? "year" : "month"}` : "";
  return {
    subject: "You have 14 days to withdraw from your Tiny Transit subscription",
    text: letter(
      `A new paid period of your Tiny Transit subscription started on ${day(s.periodStartedAt)}${price}.`,
      `You can withdraw from the contract until ${day(until)} and get that payment back in full. Open ${site}, then Account, then "Withdraw from contract here".`,
      `${s.willRenew ? `Otherwise it renews on ${day(s.expiresAt)}. You can cancel any time before then` : `It ends on ${day(s.expiresAt)}. You can see it`} under Account, Manage subscription.`,
    ),
  };
}

export const cancelledEmail = (s: Saved, site: string): Email => ({
  subject: "Your Tiny Transit subscription is cancelled",
  text: letter(
    `You cancelled your Tiny Transit ${s.isTrial ? "free trial" : "subscription"}. It ends on ${day(s.expiresAt)}, and you can use Tiny Transit until then. ${s.isTrial ? "You won't be charged." : s.problemSince === null ? "You won't be charged again." : "Your last payment didn't go through, so it may still be tried until then."}`,
    `If you change your mind before that day, open ${site}, then Account, then Manage subscription.`,
  ),
});

export const deletedEmail = (at: number): Email => ({
  subject: "Your Tiny Transit subscription has ended",
  text: letter(`You deleted your Tiny Transit account on ${day(at)}, so your subscription was cancelled and ended that day. You won't be charged again.`),
});

/** `key` stops a second copy when the first try worked and only its answer was lost. */
export async function sendEmail(apiKey: string, to: string, email: Email, key: string, fetchImpl: typeof fetch): Promise<void> {
  const res = await fetchImpl("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({ from: FROM, to: [to], ...email }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  // Its answer can quote the address, so only the number is kept.
  if (!res.ok) throw new Error(`Resend answered ${res.status}`);
}
