// The emails about a web subscription that EU and UK law asks for and Stripe isn't known to send.
// They go through Resend, to the address of the person's own sign-in.
import { priceText } from "../../../shared/src/prices";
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

/** After the first payment that follows a trial, and after each yearly renewal. */
export function daysEmail(s: Saved, until: number, site: string): Email {
  const plan = planOf(s.productId);
  const price = plan && (s.currency === "eur" || s.currency === "gbp" || s.currency === "usd") ? ` at ${priceText(s.currency, plan)} a ${plan === "yearly" ? "year" : "month"}` : "";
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
