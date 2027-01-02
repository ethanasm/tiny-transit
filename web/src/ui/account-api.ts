// The account as the server tells it, and what is said about it in words: shared by the ordinary page's dialog
// (account.ts) and the new home's screens (home/account/).
import { type Currency, type Plan, LAST_REMINDER_DAYS, priceText, RENEWAL_REMINDER_DAYS, TRIAL_DAYS, TRIAL_REMINDER_DAYS, WITHDRAWAL_DAYS } from "../../../shared/src/prices";
import { ACCOUNT_KEY, forgetPlaces, putAway } from "./account-key";
import type { Outcome } from "./session";

export type Provider = "google" | "apple";

export interface Subscription {
  store: "app_store" | "stripe";
  plan: Plan | null;
  trial: boolean;
  expiresAt: number;
  willRenew: boolean;
  paymentProblem: boolean;
  /** What it was bought in on the website. Apple's prices are known only to Apple. */
  currency: Currency | null;
  /** Until when it can be withdrawn from, in the EU and the UK. */
  withdrawUntil: number | null;
}

/** What this visitor pays in, or null where the website doesn't sell. */
export interface Offer {
  currency: Currency | null;
  /** Until the website opens, the server shows this page only to people with access. */
  open?: false;
  /** While new subscriptions are stopped. There is no currency then either. */
  selling?: false;
}

export type Account = Offer & (
  | { signedIn: false; providers: Provider[] }
  | {
    signedIn: true; providers: Provider[]; identities: { provider: Provider; email: string | null }[];
    access: boolean; free: boolean; subscriptions: Subscription[]; trialUsed: boolean; canSubscribe: boolean;
    /** Once Metro Board is switched on. */
    board?: true;
  }
);

export type Member = Extract<Account, { signedIn: true }>;

export type { Outcome };

export const EVERY: Record<Plan, string> = { monthly: "month", yearly: "year" };
/** "$1.99 a month" */
export const cost = (currency: Currency, plan: Plan) => `${priceText(currency, plan)} a ${EVERY[plan]}`;
export const unsoldText = (account: Offer) => account.selling === false ? "Subscriptions aren’t on sale here right now." : "Not sold on our website in your country yet.";
export const NAME: Record<Provider, string> = { google: "Google", apple: "Apple" };
export const LOGO: Record<Provider, string> = {
  google: '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>',
  apple: '<svg viewBox="0 0 814 1000" aria-hidden="true"><path fill="currentColor" d="M788 341c-6 4-108 62-108 190 0 149 130 201 134 202-1 3-21 72-69 142-43 62-87 123-155 123s-86-40-164-40c-76 0-103 41-165 41s-106-57-155-127C49 790 0 663 0 541c0-194 126-297 250-297 66 0 121 43 163 43 39 0 101-46 176-46 29 0 131 3 199 100zM554 160c31-37 53-88 53-139 0-7-1-14-2-20-51 2-111 34-147 76-28 32-55 83-55 135 0 8 1 16 2 18 3 1 8 1 14 1 45 0 102-30 135-71z"/></svg>',
};
export const APPLE_SUBSCRIPTIONS = "https://apps.apple.com/account/subscriptions";

export const day = (unix: number, timeZone?: string) => new Date(unix * 1000).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone });

/** What the server's account says about payment, in the person's words. */
export function subscriptionText(s: Subscription, now = Date.now() / 1000): string {
  const where = s.store === "app_store" ? "Paid through Apple" : "Paid on this website";
  const known = s.plan && s.currency ? cost(s.currency, s.plan) : null;
  const price = known ?? (s.plan === "yearly" ? "Yearly plan" : s.plan ? "Monthly plan" : "Subscription");
  const until = s.expiresAt;
  // The days already paid for, or free, still count. After them it's closed until the payment succeeds.
  if (s.paymentProblem) return `${price}. ${where}. ${until > now ? `Payment didn’t go through. Fix it by ${day(until)} to keep access.` : "The live map opens again as soon as your payment goes through."}`;
  // The server keeps them in while the store takes the next payment.
  if (until <= now && s.willRenew && now - until < 86_400) return `${price}. ${where}. Renewing now.`;
  if (until <= now) return `${price}. ${where}. Ended ${day(until)}.`;
  if (!s.willRenew) return `${s.trial ? "Free trial" : price}. ${where}. Cancelled, with access until ${day(until)}.`;
  if (!s.trial) return `${price}. ${where}. Renews ${day(until)}.`;
  // Apple charges for a trial that is cancelled in its last day.
  const deadline = s.store === "app_store" ? " To avoid the charge, cancel at least 24 hours earlier." : "";
  return `Free trial until ${day(until)}, then ${known ?? (s.plan ? `you pay every ${EVERY[s.plan]}` : "you pay")}. ${where}.${deadline}`;
}

/** What to press on Stripe's page, in the words its buttons have. */
export const FIX_PAYMENT = "On the next page, press your plan’s name, then “Pay failed amount”. Choose a card that works and press “Pay and save”. Then use the link back to Tiny Transit.";

/**
 * The terms above the button, which the person agrees to by pressing it. EU and UK law wants all of
 * them there: the price, the dates, that it renews, how to cancel, the right to withdraw and the reminders.
 */
export function planTerms(plan: Plan, currency: Currency, trial: boolean, now = Date.now() / 1000): string[] {
  const amount = priceText(currency, plan);
  const europe = currency !== "usd";
  const tax = europe ? "with VAT included" : "plus tax where it applies";
  const renews = `Then it renews every ${EVERY[plan]} for the same price until you cancel.`;
  const first = day(now + TRIAL_DAYS * 86_400);
  const terms = [
    trial ? `Free until ${first}. Your first charge of ${amount}, ${tax}, is on that day. ${renews}` : `You pay ${amount} today, ${tax}. ${renews}`,
    `Cancel any time under Account, Manage subscription.${trial ? ` Cancel before ${first} and you pay nothing.` : ""} Your statement will show LINK.COM.`,
  ];
  if (!europe) return terms;
  const yearly = plan === "yearly";
  const from = trial ? `subscribing, and again within ${WITHDRAWAL_DAYS} days of your first payment` : "paying";
  const often = yearly ? "before each yearly renewal" : currency === "gbp" ? "about every 6 months" : "at least once a year";
  return [
    ...terms,
    `You can withdraw within ${WITHDRAWAL_DAYS} days of ${from}${yearly ? ` or of a yearly renewal` : ""}, and get that payment back in full. There is a button for it under Account.`,
    yearly && currency === "gbp"
      ? `We email you a reminder ${trial ? `${TRIAL_REMINDER_DAYS} days before the trial ends, and ` : ""}${RENEWAL_REMINDER_DAYS} days before each yearly renewal. A second one comes ${trial ? "shortly before the trial ends, and " : ""}${LAST_REMINDER_DAYS} days before each renewal.`
      : `You get a reminder by email ${trial ? "before the trial ends, and " : ""}${often}.`,
  ];
}

/** Something to say above the rest of a page. An error gets the red mark. */
export interface Said { text: string; error?: boolean }

export const SIGN_IN_RESULT: Record<string, Said> = {
  // Their own choice, so nothing went wrong.
  cancelled: { text: "Sign-in was cancelled. You can try again whenever you like." },
  expired: { text: "That sign-in took too long. Please sign in again.", error: true },
  failed: { text: "We couldn’t sign you in. Please try again. If it keeps happening, contact support.", error: true },
  // Only in test mode, or while the website is closed.
  uninvited: { text: "That account can’t sign in here. Please use a different one.", error: true },
};

/** One line for each address, however many ways lead to it. */
export function signedInWith(identities: { provider: Provider; email: string | null }[]): { email: string | null; with: string }[] {
  const lines: { email: string | null; names: string[] }[] = [];
  for (const { provider, email } of identities) {
    const same = email && lines.find((l) => l.email?.toLowerCase() === email.toLowerCase());
    if (same) same.names.push(NAME[provider]);
    else lines.push({ email, names: [NAME[provider]] });
  }
  return lines.map(({ email, names }) => ({ email, with: `Signed in with ${names.join(" and ")}` }));
}

/** Kept from the payment page until they have been thanked. */
export const PAYING_KEY = "tt-paying";
/** In private browsing nothing is kept: the account button waits for the next sign-in, and nobody is thanked. */
export function note(key: string, on: boolean): void {
  try {
    if (on) localStorage.setItem(key, "1");
    else localStorage.removeItem(key);
  } catch {
    // Nothing was kept.
  }
}

/** What to thank for: a subscription that runs, begun from this browser and not thanked for yet. */
export function toThank(account: Account): Subscription | null {
  try {
    if (!account.signedIn || !localStorage.getItem(PAYING_KEY)) return null;
  } catch {
    return null;
  }
  return account.subscriptions.find((s) => !s.paymentProblem && s.expiresAt > Date.now() / 1000) ?? null;
}

/** The thank-you's first sentence. */
export function thanksText(s: Pick<Subscription, "store" | "trial" | "willRenew" | "expiresAt">): string {
  if (!s.willRenew) return `You have access until ${day(s.expiresAt)}.`;
  if (s.trial) {
    // Apple charges for a trial that is cancelled in its last day.
    const until = s.store === "app_store" ? ". To avoid it, cancel at least 24 hours earlier." : ", unless you cancel before then.";
    return `Your free trial has started. The first charge is on ${day(s.expiresAt)}${until}`;
  }
  return `Your subscription is running and renews on ${day(s.expiresAt)}.`;
}

// The home and the demo can open in the same document. Share only the in-flight
// startup check. User actions and later refreshes always ask for a fresh answer.
let opening: Promise<Account | null> | undefined;
export function openingAccount(outcome?: Outcome): Promise<Account | null> {
  return opening ??= readAccount(outcome).finally(() => { opening = undefined; });
}

/** `outcome` is said again if the page has to start over. */
export async function readAccount(outcome?: Outcome): Promise<Account | null> {
  const res = await fetch("/api/account", { cache: "no-store", signal: AbortSignal.timeout(20_000) });
  // Switched off.
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`account: HTTP ${res.status}`);
  const account = (await res.json()) as Account;
  // Their session ended elsewhere, or ran out. What they left on the page is theirs too, so nothing goes on here.
  if (!account.signedIn && (last?.signedIn || wasSignedIn())) {
    forget(account.open === false, outcome);
    return new Promise(() => {});
  }
  learned(account);
  note(ACCOUNT_KEY, account.signedIn);
  // Whoever signs in next is thanked for their own subscription.
  if (!account.signedIn) note(PAYING_KEY, false);
  return account;
}

export const send = (path: string, method = "POST", body?: object) =>
  fetch(path, { method, signal: AbortSignal.timeout(30_000), ...(body ? { body: JSON.stringify(body) } : {}) });

/** The service worker would answer with this page again, for ever. */
async function toFrontPage(address = "/"): Promise<void> {
  const workers = await navigator.serviceWorker?.getRegistrations().catch(() => []) ?? [];
  await Promise.all(workers.map((w) => w.unregister().catch(() => false)));
  const kept = (await globalThis.caches?.keys().catch(() => []) ?? []).filter((name) => name.startsWith("tt-"));
  await Promise.all(kept.map((name) => caches.delete(name).catch(() => false)));
  location.replace(address);
}

const wasSignedIn = () => {
  try {
    return localStorage.getItem(ACCOUNT_KEY) !== null;
  } catch {
    return false;
  }
};
/** Back to the page as a stranger sees it, with nothing of the last rider's trip, search or map. */
export function forget(closed = false, outcome?: Outcome): void {
  forgetPlaces();
  note(ACCOUNT_KEY, false);
  note(PAYING_KEY, false);
  const said = Object.entries(outcome ?? {}).filter((e): e is [string, string] => !!e[1]);
  // Whoever asked for the new home gets it again.
  if (new URLSearchParams(location.search).get("home") === "new") said.unshift(["home", "new"]);
  const address = said.length ? `/?${new URLSearchParams(said)}` : "/";
  putAway();
  if (closed) void toFrontPage(address);
  else location.replace(address);
}

let last: Account | null = null;
/** The server's last answer. */
export const lastAccount = () => last;
const listeners = new Set<(account: Account) => void>();
/** Runs with every answer, but not with the one that sends the person to another page. */
export const whenLearned = (run: (account: Account) => void) => void listeners.add(run);

function learned(account: Account): void {
  last = account;
  // Signed out or taken off the list since the page loaded. The server has another page for them.
  if (account.open === false && !(account.signedIn && account.access)) return void toFrontPage();
  for (const run of listeners) run(account);
}
