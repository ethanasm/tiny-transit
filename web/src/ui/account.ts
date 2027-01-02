// Signing in, subscribing and the account, and the bar under the recorded demo. Loaded only for
// people the server turned away or who have signed in here before (main.ts).
import "./account.css";
import { isClosed, wouldOpen } from "../data/access";
import { ACCOUNT_KEY, forgetPlaces, putAway } from "./account-key";
import { type Currency, type Plan, LAST_REMINDER_DAYS, moneyText, PRICES, priceText, RENEWAL_REMINDER_DAYS, TRIAL_DAYS, TRIAL_REMINDER_DAYS, WITHDRAWAL_DAYS } from "../../../shared/src/prices";

type Provider = "google" | "apple";

interface Subscription {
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
interface Offer {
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

type Member = Extract<Account, { signedIn: true }>;

export interface Outcome {
  signin: string | null;
  subscribe: string | null;
}

const EVERY: Record<Plan, string> = { monthly: "month", yearly: "year" };
/** "$1.99 a month" */
const cost = (currency: Currency, plan: Plan) => `${priceText(currency, plan)} a ${EVERY[plan]}`;
/** Under a plan's name. */
const billed = (currency: Currency, plan: Plan) => plan === "monthly" ? "Billed every month"
  : `Saves ${moneyText(currency, 12 * PRICES[currency].monthly - PRICES[currency].yearly)} over a year of monthly`;
const unsoldText = (account: Offer) => account.selling === false ? "Subscriptions aren’t on sale here right now." : "Not sold on our website in your country yet.";
const NAME: Record<Provider, string> = { google: "Google", apple: "Apple" };
const LOGO: Record<Provider, string> = {
  google: '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>',
  apple: '<svg viewBox="0 0 814 1000" aria-hidden="true"><path fill="currentColor" d="M788 341c-6 4-108 62-108 190 0 149 130 201 134 202-1 3-21 72-69 142-43 62-87 123-155 123s-86-40-164-40c-76 0-103 41-165 41s-106-57-155-127C49 790 0 663 0 541c0-194 126-297 250-297 66 0 121 43 163 43 39 0 101-46 176-46 29 0 131 3 199 100zM554 160c31-37 53-88 53-139 0-7-1-14-2-20-51 2-111 34-147 76-28 32-55 83-55 135 0 8 1 16 2 18 3 1 8 1 14 1 45 0 102-30 135-71z"/></svg>',
};
const APPLE_SUBSCRIPTIONS = "https://apps.apple.com/account/subscriptions";

const day = (unix: number, timeZone?: string) => new Date(unix * 1000).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone });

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
const FIX_PAYMENT = "On the next page, press your plan’s name, then “Pay failed amount”. Choose a card that works and press “Pay and save”. Then use the link back to Tiny Transit.";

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
interface Said { text: string; error?: boolean }

const SIGN_IN_RESULT: Record<string, Said> = {
  // Their own choice, so nothing went wrong.
  cancelled: { text: "Sign-in was cancelled. You can try again whenever you like." },
  expired: { text: "That sign-in took too long. Please sign in again.", error: true },
  failed: { text: "We couldn’t sign you in. Please try again. If it keeps happening, contact support.", error: true },
  // Only in test mode, or while the website is closed.
  uninvited: { text: "That account can’t sign in here. Please use a different one.", error: true },
};

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = className;
  e.textContent = text;
  return e;
};
const press = (text: string, className: string, run: (b: HTMLButtonElement) => void) => {
  const b = el("button", className, text);
  b.type = "button";
  b.addEventListener("click", () => run(b));
  return b;
};
const link = (text: string, href: string, className = "") => {
  const a = el("a", className, text);
  a.href = href;
  return a;
};

const ERROR_MARK = `<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><circle cx="10" cy="10" r="10" fill="currentColor"/><path d="M10 4.8v6.4" stroke="var(--surface)" stroke-width="2.2" stroke-linecap="round"/><circle cx="10" cy="14.6" r="1.35" fill="var(--surface)"/></svg>`;

/** The red mark beside plain words. */
function problem(text: string, className = ""): HTMLElement {
  const box = el("div", `acct-problem ${className}`.trim());
  box.innerHTML = ERROR_MARK;
  box.append(el("p", "", text));
  return box;
}

/** What happened stands out from what to do about it. */
function saidBox({ text, error }: Said): HTMLElement {
  const box = error ? problem("", "acct-said") : el("div", "acct-said");
  const words = box.querySelector("p") ?? box.appendChild(el("p"));
  const [, first, rest] = /^(.*?[.!?])( .*)?$/s.exec(text) ?? [text, text];
  if (error && rest) words.append(el("strong", "", first), rest);
  else words.textContent = text;
  box.setAttribute("role", error ? "alert" : "status");
  return box;
}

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
const PAYING_KEY = "tt-paying";
/** In private browsing nothing is kept: the account button waits for the next sign-in, and nobody is thanked. */
function note(key: string, on: boolean): void {
  try {
    if (on) localStorage.setItem(key, "1");
    else localStorage.removeItem(key);
  } catch {
    // Nothing was kept.
  }
}

/** What to thank for: a subscription that runs, begun from this browser and not thanked for yet. */
function toThank(account: Account): Subscription | null {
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

/** `outcome` is said again if the page has to start over. */
async function readAccount(outcome?: Outcome): Promise<Account | null> {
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

const send = (path: string, method = "POST", body?: object) =>
  fetch(path, { method, signal: AbortSignal.timeout(30_000), ...(body ? { body: JSON.stringify(body) } : {}) });

class AccountDialog {
  private readonly dialog = el("dialog", "acct");
  private readonly body = el("div", "acct-body");
  private plan: Plan = "monthly";
  /** Something to say above the rest, once. */
  private said: Said | null = null;

  constructor(app: HTMLElement) {
    this.dialog.setAttribute("aria-labelledby", "acct-title");
    const close = press("", "d-icon acct-close", () => this.dialog.close());
    close.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>';
    close.setAttribute("aria-label", "Close");
    this.dialog.append(close, this.body);
    this.dialog.addEventListener("click", (e) => {
      if (e.target === this.dialog) this.dialog.close();
    });
    app.append(this.dialog);
  }

  /** `known` is an account read a moment ago. */
  async open(said: Said | null = null, known?: Account): Promise<void> {
    this.said = said;
    this.appear();
    if (known) {
      this.render(known);
      if (known.signedIn && known.access) await this.unlock();
      return;
    }
    this.show("Tiny Transit", el("p", "acct-note", "Loading…"));
    await this.load();
  }

  /** The title takes the focus, so that a screen reader starts there and not on the close button. */
  private appear(): void {
    if (this.dialog.open) return;
    if (!this.body.firstChild) this.show("Tiny Transit");
    this.dialog.showModal();
    this.body.querySelector("h2")!.focus();
  }

  private async load(): Promise<void> {
    try {
      const account = await readAccount();
      if (!account) return this.dialog.close();
      this.render(account);
      if (account.signedIn && account.access) await this.unlock();
    } catch {
      this.said = { text: "Couldn’t reach your account. Check your connection and try again.", error: true };
      this.show("Tiny Transit", press("Try again", "acct-main", () => {
        this.said = null;
        void this.load();
      }));
    }
  }

  /** Someone with access who still sees the demo gets the live map, or the reason why not. */
  private async unlock(): Promise<void> {
    if (!isClosed()) return;
    const open = await reopen().catch(() => "trouble" as const);
    if (open === "no cookie") this.say("You have access, but this browser isn’t letting the live map open. Allow cookies for this site, then reload the page.");
    else if (open !== "yes") this.say("You have access, but the live map isn’t available right now. Please reload the page in a few minutes.");
  }

  private show(title: string, ...parts: (HTMLElement | null)[]): void {
    const h = el("h2", "", title);
    h.id = "acct-title";
    h.tabIndex = -1;
    const held = this.body.contains(document.activeElement);
    this.body.replaceChildren(h, ...(this.said ? [saidBox(this.said)] : []), ...parts.filter((p) => p !== null));
    // The button that led here has gone, and the keyboard's place with it.
    if (held) h.focus();
  }

  /** Runs something that takes a moment, and says so when it fails. */
  private async busy(b: HTMLButtonElement, run: () => Promise<void>, failed: string): Promise<void> {
    // A browser takes the focus off a button that is switched off.
    const held = document.activeElement === b;
    // What the last try said is over.
    this.said = null;
    this.body.querySelector(".acct-said")?.remove();
    b.disabled = true;
    b.setAttribute("aria-busy", "true");
    try {
      await run();
    } catch {
      this.say(failed);
    }
    b.disabled = false;
    b.removeAttribute("aria-busy");
    if (held && document.activeElement === document.body) (b.isConnected ? b : this.body.querySelector("h2"))?.focus();
  }

  /** What went wrong, and what to do next. */
  private say(text: string): void {
    this.said = { text, error: true };
    this.body.querySelector(".acct-said")?.remove();
    const box = saidBox(this.said);
    this.body.querySelector("h2")!.after(box);
    // The button may be far below it.
    box.scrollIntoView({ block: "nearest" });
  }

  private signInLinks(providers: Provider[]): HTMLElement {
    const list = el("div", "acct-providers");
    const query = new URLSearchParams({ return: `/${location.search}` });
    for (const p of providers) {
      const a = link("", `/api/auth/${p}?${query}`, `acct-provider ${p}`);
      a.innerHTML = LOGO[p];
      a.append(`Continue with ${NAME[p]}`);
      list.append(a);
    }
    // An Apple account with a hidden address can't be matched with a Google one.
    if (providers.length > 1) list.append(el("p", "acct-note", "Use the same one as in the iPhone app. If you hid your email with Apple, use Apple here too."));
    return list;
  }

  private legal(): HTMLElement {
    const p = el("p", "acct-legal");
    p.append(link("Terms", "/terms"), " · ", link("Privacy policy", "/privacy"), " · ", link("Support", "/support"));
    return p;
  }

  private render(account: Account): void {
    if (!account.signedIn) {
      this.show(
        "See every train and bus, live",
        el("p", "", account.currency
          ? `Try it free for ${TRIAL_DAYS} days. After that it’s ${cost(account.currency, "monthly")} or ${cost(account.currency, "yearly")}, on iPhone and the web.`
          : unsoldText(account)),
        el("p", "", account.currency ? "Sign in to start, or to use the subscription you already have." : "Sign in to use the subscription you already have."),
        this.signInLinks(account.providers),
        this.legal(),
      );
    } else if (account.access) this.renderAccount(account);
    else this.renderPlans(account);
  }

  private renderPlans(account: Member): void {
    const trial = !account.trialUsed;
    const { currency } = account;
    // Its store is still trying to get paid, so there is a payment to fix and nothing to buy.
    const failing = account.subscriptions.filter((s) => s.paymentProblem);
    if (failing.length) return this.renderFailed(failing, account);
    const plans = el("fieldset", "acct-plans");
    plans.append(el("legend", "", "Choose a plan"));
    const terms = el("div", "acct-terms");
    const buy = press("", "acct-main", (b) => void this.busy(b, async () => {
      const res = await send("/api/billing/checkout", "POST", { plan: this.plan, trial, currency, amount: PRICES[currency!][this.plan] });
      if (res.status === 409 || res.status === 403) {
        this.said = { text: "Something changed since this opened. This is where your account stands now." };
        return this.load();
      }
      if (!res.ok) throw new Error(`checkout: HTTP ${res.status}`);
      const { url } = (await res.json()) as { url: string };
      // So that this browser thanks them once, whichever page they come back to.
      note(PAYING_KEY, true);
      location.assign(url);
    }, "Couldn’t open the payment page. Please try again."));
    const showTerms = () => {
      if (!currency) return;
      terms.replaceChildren(...planTerms(this.plan, currency, trial).map((t) => el("p", "", t)));
      buy.textContent = `${trial ? "Start free trial, then" : "Subscribe and pay"} ${cost(currency, this.plan)}`;
    };
    for (const plan of ["monthly", "yearly"] as const) {
      const label = el("label", "acct-plan");
      const radio = el("input");
      radio.type = "radio";
      radio.name = "plan";
      radio.value = plan;
      radio.checked = plan === this.plan;
      radio.addEventListener("change", () => {
        this.plan = plan;
        showTerms();
      });
      label.append(radio, el("strong", "", plan === "yearly" ? "Yearly" : "Monthly"), el("span", "", currency ? priceText(currency, plan) : ""), el("small", "", currency ? billed(currency, plan) : ""));
      plans.append(label);
    }
    showTerms();
    this.show(
      trial && currency ? `Try it free for ${TRIAL_DAYS} days` : "Subscribe to see it live",
      ...(!account.canSubscribe ? [el("p", "", "Subscriptions aren’t on sale here right now.")] : currency ? [plans, terms, buy] : [el("p", "", unsoldText(account))]),
      this.check("Check for a subscription bought on iPhone", "This account has no subscription. If you subscribed with another sign-in, sign out here and use that one. If you paid on iPhone, sign in to the app with the same Google or Apple account."),
      this.signedInAs(account),
      this.legal(),
    );
  }

  private renderFailed(failing: Subscription[], account: Member): void {
    this.show(
      "Payment didn’t go through",
      ...failing.flatMap((s) => [problem(subscriptionText(s)), this.manage(s, account)]),
      this.check("I’ve paid, check again", "The payment hasn’t gone through yet. After you change your card, it can take a few minutes."),
      this.signedInAs(account),
      this.legal(),
    );
  }

  /** Asks the stores again, and opens the map or says `none`. */
  private check(text: string, none: string): HTMLElement {
    return press(text, "acct-link", (b) => void this.busy(b, async () => {
      const res = await send("/api/billing/refresh");
      if (!res.ok) throw new Error(`refresh: HTTP ${res.status}`);
      if (((await res.json()) as { access: boolean }).access) return location.reload();
      this.say(none);
    }, "Couldn’t check. Please try again."));
  }

  private manage(s: Subscription, account: Member): HTMLElement {
    const look = s.paymentProblem ? "acct-main" : "acct-second";
    if (s.store === "app_store") {
      const a = link(s.paymentProblem ? "Fix payment with Apple" : "Manage with Apple", APPLE_SUBSCRIPTIONS, look);
      a.target = "_blank";
      a.rel = "noopener";
      return a;
    }
    const manage = press(s.paymentProblem ? "Fix payment" : "Manage subscription", look, (b) => void this.busy(b, async () => {
      const res = await send("/api/billing/portal");
      if (!res.ok) throw new Error(`portal: HTTP ${res.status}`);
      location.assign(((await res.json()) as { url: string }).url);
    }, "Couldn’t open the billing page. Please try again."));
    if (!s.withdrawUntil && !s.paymentProblem) return manage;
    const both = el("div", "acct-paid");
    both.append(manage);
    // Only paying from the plan's own page puts the new card on the plan, and Stripe's page sends nobody back.
    if (s.paymentProblem) both.append(el("p", "acct-note", FIX_PAYMENT));
    if (s.withdrawUntil) both.append(
      el("p", "acct-note", `Changed your mind? You can withdraw until ${day(s.withdrawUntil, "UTC")}${s.trial ? "." : " and get your last payment back."}`),
      press("Withdraw from contract here", "acct-second", () => this.renderWithdraw(s, account)),
    );
    return both;
  }

  /** The law sets the steps: a labelled button, one confirmation, and proof of the date and time. */
  private renderWithdraw(s: Subscription, account: Member): void {
    this.said = null;
    this.show(
      "Withdraw from your subscription?",
      el("p", "", `It ends right away, and the live map closes. ${s.trial ? "You haven’t been charged, and won’t be." : "You get your last payment back in full."}`),
      press("Confirm withdrawal", "acct-main danger", (b) => void this.busy(b, async () => {
        const res = await send("/api/billing/withdraw");
        if (res.status === 409) {
          this.said = { text: "There is nothing left to withdraw from. This is where your account stands now." };
          return this.load();
        }
        if (!res.ok) throw new Error(`withdraw: HTTP ${res.status}`);
        const { refunded, at, emailed } = (await res.json()) as { refunded: boolean; at: number; emailed: boolean };
        const when = new Date(at * 1000).toLocaleString("en-US", { dateStyle: "long", timeStyle: "short" });
        // However this is closed, the live map is over.
        this.dialog.addEventListener("close", () => location.replace("/"), { once: true });
        this.show(
          "You withdrew from your subscription",
          el("p", "", `The contract ended on ${when}. You won’t be charged again.`),
          el("p", "", refunded ? "Your last payment is on its way back in full, to the way you paid. Your bank can take up to 10 days to show it." : "You hadn’t been charged, so there is nothing to pay back."),
          emailed ? el("p", "", "We sent you an email that confirms this.") : null,
          press("Done", "acct-main", () => this.dialog.close()),
        );
      }, "The withdrawal didn’t finish. Please try again.")),
      press("Keep my subscription", "acct-second", () => this.render(account)),
    );
  }

  private renderAccount(account: Member): void {
    const paid = el("div", "acct-paid");
    if (account.free) paid.append(el("p", "", "This account is free. You don’t need a subscription."));
    for (const s of account.subscriptions) paid.append(s.paymentProblem ? problem(subscriptionText(s)) : el("p", "", subscriptionText(s)), this.manage(s, account));
    const board = account.board ? el("div", "acct-paid") : null;
    board?.append(link("Metro Board", "/?board", "acct-second"), link("Pair a display", "/?board=pair", "acct-second"));
    this.show("Your account", paid, board, this.signedInAs(account), this.legal());
  }

  private signedInAs(account: Member): HTMLElement {
    const box = el("div", "acct-who");
    for (const line of signedInWith(account.identities)) {
      const p = el("p", "acct-id");
      if (line.email) p.append(el("strong", "", line.email), " ");
      p.append(el("span", "", line.with));
      box.append(p);
    }
    const out = press("Sign out", "acct-link", (b) => void this.busy(b, async () => {
      const res = await send("/api/auth/sign-out");
      if (!res.ok) throw new Error(`sign-out: HTTP ${res.status}`);
      forget();
    }, "Couldn’t sign out. Please try again."));
    box.append(out, press("Delete account", "acct-link danger", () => this.renderDelete(account)));
    return box;
  }

  private renderDelete(account: Member): void {
    this.said = null;
    const active = (store: Subscription["store"]) => account.subscriptions.some((s) => s.store === store && (s.willRenew || s.expiresAt > Date.now() / 1000));
    const apple = problem("Apple keeps charging for your iPhone subscription until you cancel it with Apple. Do that first.");
    this.show(
      "Delete your account?",
      el("p", "", "This removes your sign-ins and your account. It can’t be undone."),
      active("stripe") ? problem("Your web subscription is cancelled at once, and you lose the time you have left.") : null,
      account.subscriptions.some((s) => s.withdrawUntil && !s.trial) ? problem("To get your last payment back, withdraw from the subscription first.") : null,
      active("app_store") ? apple : null,
      active("app_store") ? link("Cancel with Apple", APPLE_SUBSCRIPTIONS, "acct-second") : null,
      press("Delete account", "acct-main danger", (b) => void this.busy(b, async () => {
        const res = await send("/api/account", "DELETE").catch(() => null);
        if (res?.ok) return forget();
        // The answer can be lost after the work is done, and a web subscription is cancelled first.
        const left = await readAccount();
        if (left && !left.signedIn) return forget();
        this.said = { text: "Deleting your account didn’t finish. Your web subscription may already be cancelled. Please try again.", error: true };
        if (left) this.render(left);
      }, "Deleting your account may not have finished. Check your connection and try again.")),
      press("Keep my account", "acct-second", () => this.render(account)),
    );
  }

  async thank(s: Subscription): Promise<void> {
    // Only then, as the page may first have to load again for the live map.
    this.dialog.addEventListener("close", () => note(PAYING_KEY, false), { once: true });
    this.said = null;
    this.appear();
    this.show(
      "Thank you for subscribing",
      el("p", "", thanksText(s)),
      el("p", "", "One subscription covers the website and the iPhone app. You can see or cancel it any time under Account."),
      press("Done", "acct-main", () => this.dialog.close()),
    );
    await this.unlock();
  }

  /** After paying, when the purchase hasn't come through yet. */
  async wait(): Promise<void> {
    this.said = null;
    this.appear();
    this.show("Checking your payment", el("p", "acct-note", "This usually takes a few seconds. You can leave this open."));
    for (let i = 0; i < 10 && this.dialog.open; i++) {
      await new Promise((r) => setTimeout(r, 6000));
      const res = await send("/api/billing/refresh").catch(() => null);
      if (res?.ok && ((await res.json()) as { access: boolean }).access) return location.replace("/");
    }
    if (this.dialog.open) await this.open({ text: "If you paid, your subscription should appear within a few minutes. Don’t pay again. If it doesn’t appear, contact support." });
  }
}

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
function forget(closed = false, outcome?: Outcome): void {
  forgetPlaces();
  note(ACCOUNT_KEY, false);
  note(PAYING_KEY, false);
  const said = Object.entries(outcome ?? {}).filter((e): e is [string, string] => !!e[1]);
  const address = said.length ? `/?${new URLSearchParams(said)}` : "/";
  putAway();
  if (closed) void toFrontPage(address);
  else location.replace(address);
}

let dialog: AccountDialog | undefined;
let bar: HTMLElement | undefined;
let page: HTMLElement;
/** The server's last answer. It can come before the bar does. */
let last: Account | null = null;

const ready = () => (dialog ??= new AccountDialog(page));

function learned(account: Account): void {
  last = account;
  // Signed out or taken off the list since the page loaded. The server has another page for them.
  if (account.open === false && !(account.signedIn && account.access)) return void toFrontPage();
  if (bar) fillBar(bar, account);
  if (account.signedIn && account.access) addButton();
}

/** Back to the live map, for someone who got access after the demo began. */
async function reopen(): ReturnType<typeof wouldOpen> {
  const open = await wouldOpen();
  if (open === "yes") location.reload();
  return open;
}

/** For a page with its own button to sign in. */
export function openAccount(app: HTMLElement): void {
  page ??= app;
  void ready().open();
}

/** Beside the search on both maps. */
function addButton(): void {
  if (page.hasAttribute("data-account")) return;
  // All SF may not be built yet, so neither its button nor its listener is set here.
  page.toggleAttribute("data-account", true);
  page.addEventListener("click", (e) => {
    if ((e.target as Element).closest(".map-account")) void ready().open();
  });
}

function fillBar(at: HTMLElement, account: Account | null): void {
  const main = at.querySelector<HTMLButtonElement>(".demo-go")!;
  const trial = !account?.signedIn || !account.trialUsed;
  const currency = account?.currency;
  main.textContent = trial ? "Try it free" : "Subscribe";
  // Only a sign-in is left where nothing is for sale.
  main.hidden = currency === null;
  at.querySelector<HTMLElement>(".demo-in")!.textContent = account?.signedIn ? "Account" : "Sign in";
  // The price waits for the server, which knows what this visitor pays in.
  at.querySelector("p")!.textContent = account && currency === null ? unsoldText(account)
    : !currency ? `${TRIAL_DAYS} days free to start.`
    : `${trial ? `${TRIAL_DAYS} days free, then ` : ""}${cost(currency, "monthly")} or ${cost(currency, "yearly")}.`;
}

/** The label and the offer over the recorded demo, which plays while someone has no subscription. */
export function demo(app: HTMLElement, outcome: Outcome): void {
  if (bar) return;
  page = app;
  app.toggleAttribute("data-demo", true);
  const label = el("div", "demo-label", "Recorded demo, not live");
  bar = el("section", "demo-bar");
  bar.setAttribute("aria-label", "Subscribe");
  const text = el("div", "demo-text");
  text.append(el("strong", "", "See every train and bus, live"), el("p"));
  bar.append(text, press("", "demo-go", () => void ready().open()), press("", "demo-in", () => void ready().open()));
  fillBar(bar, last);
  app.append(label, bar);
  // As tall as its words need, and the map makes room for it.
  const offer = bar;
  new ResizeObserver(() => app.style.setProperty("--demo-h", `${Math.ceil(offer.getBoundingClientRect().height)}px`)).observe(offer);
  // Someone signed in without a subscription came here to get one. Someone who had the live map may be signed out.
  if ((!last || (last.signedIn && last.access)) && !outcome.signin && !outcome.subscribe) void readAccount().catch(() => {});
  // Their payment came through while the page was loading, too late for the pass.
  if (last?.signedIn && last.access) void reopen().catch(() => {});
  // They may have paid in another tab, or on their iPhone.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void reopen().catch(() => {});
  });
}

/** For someone who has signed in here, or has just come back from signing in or paying. */
export async function start(app: HTMLElement, { signin, subscribe }: Outcome): Promise<void> {
  page = app;
  if (signin || subscribe) {
    const url = new URL(location.href);
    url.searchParams.delete("signin");
    url.searchParams.delete("subscribe");
    history.replaceState(history.state, "", url.pathname + url.search);
  }
  // Already known, and there is nothing to say.
  if (last && !signin && !subscribe && !toThank(last)) return;
  let account: Account | null;
  try {
    account = await readAccount({ signin, subscribe });
  } catch {
    // It says so, and offers another try.
    if (signin || subscribe) void ready().open();
    return;
  }
  // Switched off, whatever the address says.
  if (!account) return;
  const access = account.signedIn && account.access;
  const bought = access ? toThank(account) : null;
  if (subscribe === "cancelled") note(PAYING_KEY, false);
  else if (bought) return ready().thank(bought);
  if (subscribe) {
    // The address can say anything, so only the server's answer decides what is said about money.
    if (access) void ready().open(subscribe === "cancelled" ? null : { text: "You’re subscribed. Close this to see the live map." }, account);
    else if (account.signedIn && subscribe !== "cancelled") void ready().wait();
    else void ready().open(account.signedIn ? { text: "You haven’t been charged." } : null, account);
  } else if (signin && Object.hasOwn(SIGN_IN_RESULT, signin)) void ready().open(SIGN_IN_RESULT[signin], account);
  // They have just signed in, and what they need next is a plan.
  else if (signin && !access) void ready().open(null, account);
}
