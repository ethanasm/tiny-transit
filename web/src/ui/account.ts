// Signing in, subscribing and the account, and the bar under the recorded demo. Loaded only for
// people the server turned away or who have signed in here before (main.ts).
import "./account.css";
import { isClosed, wouldOpen } from "../data/access";
import { ACCOUNT_KEY } from "./account-key";

type Plan = "monthly" | "yearly";
type Provider = "google" | "apple";

interface Subscription {
  store: "app_store" | "stripe";
  plan: Plan | null;
  trial: boolean;
  expiresAt: number;
  graceUntil: number | null;
  willRenew: boolean;
  paymentProblem: boolean;
}

export type Account =
  | { signedIn: false; providers: Provider[] }
  | {
    signedIn: true; providers: Provider[]; identities: { provider: Provider; email: string | null }[];
    access: boolean; free: boolean; subscriptions: Subscription[]; trialUsed: boolean; canSubscribe: boolean;
  };

export interface Outcome {
  signin: string | null;
  subscribe: string | null;
}

export const PRICE: Record<Plan, { amount: string; every: string }> = { monthly: { amount: "$1.99", every: "month" }, yearly: { amount: "$14.99", every: "year" } };
const TRIAL_DAYS = 14;
const NAME: Record<Provider, string> = { google: "Google", apple: "Apple" };
const LOGO: Record<Provider, string> = {
  google: '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>',
  apple: '<svg viewBox="0 0 814 1000" aria-hidden="true"><path fill="currentColor" d="M788 341c-6 4-108 62-108 190 0 149 130 201 134 202-1 3-21 72-69 142-43 62-87 123-155 123s-86-40-164-40c-76 0-103 41-165 41s-106-57-155-127C49 790 0 663 0 541c0-194 126-297 250-297 66 0 121 43 163 43 39 0 101-46 176-46 29 0 131 3 199 100zM554 160c31-37 53-88 53-139 0-7-1-14-2-20-51 2-111 34-147 76-28 32-55 83-55 135 0 8 1 16 2 18 3 1 8 1 14 1 45 0 102-30 135-71z"/></svg>',
};
const APPLE_SUBSCRIPTIONS = "https://apps.apple.com/account/subscriptions";

const day = (unix: number) => new Date(unix * 1000).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

/** What the server's account says about payment, in the person's words. */
export function subscriptionText(s: Subscription, now = Date.now() / 1000): string {
  const where = s.store === "app_store" ? "Paid through Apple" : "Paid on this website";
  const price = s.plan ? `${PRICE[s.plan].amount} a ${PRICE[s.plan].every}` : "Subscription";
  const until = Math.max(s.expiresAt, s.graceUntil ?? 0);
  if (s.paymentProblem) return until > now ? `${price}. ${where}. The last payment didn’t go through. Fix it by ${day(until)} to keep access.` : `${price}. ${where}. The last payment didn’t go through.`;
  // The server keeps them in while the store takes the next payment.
  if (until <= now && s.willRenew && now - until < 86_400) return `${price}. ${where}. Renewing now.`;
  if (until <= now) return `${price}. ${where}. Ended ${day(until)}.`;
  if (!s.willRenew) return `${s.trial ? "Free trial" : price}. ${where}. Cancelled, with access until ${day(until)}.`;
  return s.trial ? `Free trial until ${day(until)}, then ${price}. ${where}.` : `${price}. ${where}. Renews ${day(until)}.`;
}

/** The terms beside the button, which the person agrees to by pressing it. */
export function planTerms(plan: Plan, trial: boolean, now = Date.now() / 1000): string {
  const { amount, every } = PRICE[plan];
  const renews = `plus tax where it applies, and renews every ${every} until you cancel`;
  const cancel = "Cancel any time under Account, Manage subscription. Your statement will show LINK.COM.";
  return trial
    ? `Free until ${day(now + TRIAL_DAYS * 86_400)}. Your first charge of ${amount} is on that day, ${renews}. Cancel before then and you pay nothing. ${cancel}`
    : `You pay ${amount} today, ${renews}. ${cancel}`;
}

const SIGN_IN_RESULT: Record<string, string> = {
  cancelled: "Sign-in was cancelled.",
  expired: "That sign-in took too long. Please try again.",
  failed: "Sign-in didn’t work. Please try again.",
  connected: "Both sign-ins now open this account.",
  "two-accounts": "That sign-in already has its own subscription, so the two accounts can’t be joined.",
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

async function readAccount(): Promise<Account | null> {
  const res = await fetch("/api/account", { cache: "no-store", signal: AbortSignal.timeout(20_000) });
  // Switched off.
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`account: HTTP ${res.status}`);
  const account = (await res.json()) as Account;
  learned(account);
  try {
    if (account.signedIn) localStorage.setItem(ACCOUNT_KEY, "1");
    else localStorage.removeItem(ACCOUNT_KEY);
  } catch {
    // Private browsing: the account button waits for the next sign-in.
  }
  return account;
}

const send = (path: string, method = "POST", body?: object) =>
  fetch(path, { method, signal: AbortSignal.timeout(30_000), ...(body ? { body: JSON.stringify(body) } : {}) });

class AccountDialog {
  private readonly dialog = el("dialog", "acct");
  private readonly body = el("div", "acct-body");
  private plan: Plan = "monthly";
  /** Something to say above the rest, once. */
  private said = "";

  constructor(app: HTMLElement) {
    this.dialog.setAttribute("aria-labelledby", "acct-title");
    const close = press("×", "acct-close", () => this.dialog.close());
    close.setAttribute("aria-label", "Close");
    this.dialog.append(close, this.body);
    this.dialog.addEventListener("click", (e) => {
      if (e.target === this.dialog) this.dialog.close();
    });
    app.append(this.dialog);
  }

  /** `known` is an account read a moment ago. */
  async open(said = "", known?: Account): Promise<void> {
    this.said = said;
    if (!this.dialog.open) this.dialog.showModal();
    if (known) {
      this.render(known);
      if (known.signedIn && known.access) await this.unlock();
      return;
    }
    this.show("Tiny Transit", el("p", "acct-note", "Loading…"));
    await this.load();
  }

  private async load(): Promise<void> {
    try {
      const account = await readAccount();
      if (!account) return this.dialog.close();
      this.render(account);
      if (account.signedIn && account.access) await this.unlock();
    } catch {
      this.show("Tiny Transit", el("p", "acct-note", "Couldn’t reach your account. Check your connection."), press("Try again", "acct-main", () => void this.load()));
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
    const said = el("p", "acct-said", this.said);
    said.setAttribute("role", "status");
    said.hidden = !this.said;
    const held = this.body.contains(document.activeElement);
    this.body.replaceChildren(h, said, ...parts.filter((p) => p !== null));
    // The button that led here has gone, and the keyboard's place with it.
    if (held) h.focus();
  }

  /** Runs something that takes a moment, and says so when it fails. */
  private async busy(b: HTMLButtonElement, run: () => Promise<void>, failed: string): Promise<void> {
    // A browser takes the focus off a button that is switched off.
    const held = document.activeElement === b;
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

  private say(text: string): void {
    this.said = text;
    const said = this.body.querySelector<HTMLElement>(".acct-said")!;
    said.textContent = text;
    said.hidden = false;
  }

  private signInLinks(providers: Provider[], connect = false): HTMLElement {
    const list = el("div", "acct-providers");
    const query = new URLSearchParams({ return: `/${location.search}`, ...(connect ? { connect: "1" } : {}) });
    for (const p of providers) {
      const a = link("", `/api/auth/${p}?${query}`, `acct-provider ${p}`);
      a.innerHTML = LOGO[p];
      a.append(connect ? `Add ${NAME[p]} sign-in` : `Continue with ${NAME[p]}`);
      list.append(a);
    }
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
        el("p", "", `Try it free for ${TRIAL_DAYS} days. After that it’s ${PRICE.monthly.amount} a month or ${PRICE.yearly.amount} a year, on iPhone and the web.`),
        el("p", "", "Sign in to start, or to use the subscription you already have."),
        this.signInLinks(account.providers),
        this.legal(),
      );
    } else if (account.access) this.renderAccount(account);
    else this.renderPlans(account);
  }

  private renderPlans(account: Extract<Account, { signedIn: true }>): void {
    const trial = !account.trialUsed;
    const problem = account.subscriptions.find((s) => s.paymentProblem);
    const plans = el("fieldset", "acct-plans");
    plans.append(el("legend", "", "Choose a plan"));
    const terms = el("p", "acct-terms");
    const showTerms = () => { terms.textContent = planTerms(this.plan, trial); };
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
      label.append(radio, el("strong", "", plan === "yearly" ? "Yearly" : "Monthly"), el("span", "", `${PRICE[plan].amount} a ${PRICE[plan].every}`));
      plans.append(label);
    }
    showTerms();
    const buy = press(trial ? `Start ${TRIAL_DAYS}-day free trial` : "Subscribe", "acct-main", (b) => void this.busy(b, async () => {
      const res = await send("/api/billing/checkout", "POST", { plan: this.plan, trial });
      if (res.status === 409) {
        this.said = "Something changed since this opened. This is where your account stands now.";
        return this.load();
      }
      if (!res.ok) throw new Error(`checkout: HTTP ${res.status}`);
      location.assign(((await res.json()) as { url: string }).url);
    }, "Couldn’t open the payment page. Please try again."));
    this.show(
      trial ? `Try it free for ${TRIAL_DAYS} days` : "Subscribe to see it live",
      problem ? el("p", "acct-problem", subscriptionText(problem)) : null,
      problem ? this.manage(problem) : null,
      ...(account.canSubscribe ? [plans, terms, buy] : [el("p", "", "Subscriptions aren’t on sale here right now.")]),
      press("Check for a subscription bought on iPhone", "acct-link", (b) => void this.busy(b, async () => {
        const res = await send("/api/billing/refresh");
        if (!res.ok) throw new Error(`refresh: HTTP ${res.status}`);
        if (((await res.json()) as { access: boolean }).access) return location.reload();
        this.say("This account has no subscription. On iPhone, sign in to the app with the same Google or Apple account.");
      }, "Couldn’t check. Please try again.")),
      this.signedInAs(account),
      this.legal(),
    );
  }

  private manage(s: Subscription): HTMLElement {
    if (s.store === "app_store") {
      const a = link("Manage with Apple", APPLE_SUBSCRIPTIONS, "acct-second");
      a.target = "_blank";
      a.rel = "noopener";
      return a;
    }
    return press("Manage subscription", "acct-second", (b) => void this.busy(b, async () => {
      const res = await send("/api/billing/portal");
      if (!res.ok) throw new Error(`portal: HTTP ${res.status}`);
      location.assign(((await res.json()) as { url: string }).url);
    }, "Couldn’t open the billing page. Please try again."));
  }

  private renderAccount(account: Extract<Account, { signedIn: true }>): void {
    const paid = el("div", "acct-paid");
    if (account.free) paid.append(el("p", "", "This account is free. You don’t need a subscription."));
    for (const s of account.subscriptions) paid.append(el("p", s.paymentProblem ? "acct-problem" : "", subscriptionText(s)), this.manage(s));
    this.show("Your account", paid, this.signedInAs(account), this.legal());
  }

  private signedInAs(account: Extract<Account, { signedIn: true }>): HTMLElement {
    const box = el("div", "acct-who");
    for (const i of account.identities) box.append(el("p", "", i.email ? `Signed in with ${NAME[i.provider]}: ${i.email}` : `Signed in with ${NAME[i.provider]}`));
    const missing = account.providers.filter((p) => !account.identities.some((i) => i.provider === p));
    if (missing.length) {
      box.append(el("p", "acct-note", "Use another sign-in on your iPhone? Add it, so both open this account."), this.signInLinks(missing, true));
    }
    const out = press("Sign out", "acct-link", (b) => void this.busy(b, async () => {
      const res = await send("/api/auth/sign-out");
      if (!res.ok) throw new Error(`sign-out: HTTP ${res.status}`);
      forget();
    }, "Couldn’t sign out. Please try again."));
    box.append(out, press("Delete account", "acct-link danger", () => this.renderDelete(account)));
    return box;
  }

  private renderDelete(account: Extract<Account, { signedIn: true }>): void {
    this.said = "";
    const active = (store: Subscription["store"]) => account.subscriptions.some((s) => s.store === store && (s.willRenew || Math.max(s.expiresAt, s.graceUntil ?? 0) > Date.now() / 1000));
    const apple = el("p", "acct-problem", "Apple keeps charging for your iPhone subscription until you cancel it with Apple. Do that first.");
    this.show(
      "Delete your account?",
      el("p", "", "This removes your sign-ins and your account. It can’t be undone."),
      active("stripe") ? el("p", "acct-problem", "Your web subscription is cancelled at once, and you lose the time you have left.") : null,
      active("app_store") ? apple : null,
      active("app_store") ? link("Cancel with Apple", APPLE_SUBSCRIPTIONS, "acct-second") : null,
      press("Delete account", "acct-main danger", (b) => void this.busy(b, async () => {
        const res = await send("/api/account", "DELETE").catch(() => null);
        if (res?.ok) return forget();
        // The answer can be lost after the work is done, and a web subscription is cancelled first.
        const left = await readAccount();
        if (left && !left.signedIn) return forget();
        this.said = "Deleting your account didn’t finish. Your web subscription may already be cancelled. Please try again.";
        if (left) this.render(left);
      }, "Deleting your account may not have finished. Check your connection and try again.")),
      press("Keep my account", "acct-second", () => this.render(account)),
    );
  }

  /** After paying, when the purchase hasn't come through yet. */
  async wait(): Promise<void> {
    if (!this.dialog.open) this.dialog.showModal();
    this.said = "";
    this.show("Checking your payment", el("p", "acct-note", "This usually takes a few seconds. You can leave this open."));
    for (let i = 0; i < 10 && this.dialog.open; i++) {
      await new Promise((r) => setTimeout(r, 6000));
      const res = await send("/api/billing/refresh").catch(() => null);
      if (res?.ok && ((await res.json()) as { access: boolean }).access) return location.replace("/");
    }
    if (this.dialog.open) await this.open("If you paid, your subscription should appear within a few minutes. Don’t pay again. If it doesn’t appear, contact support.");
  }
}

/** Back to the page as a stranger sees it. */
function forget(): void {
  try {
    localStorage.removeItem(ACCOUNT_KEY);
  } catch {
    // Nothing was kept.
  }
  location.replace("/");
}

let dialog: AccountDialog | undefined;
let button: HTMLButtonElement | undefined;
let bar: HTMLElement | undefined;
let page: HTMLElement;
/** The server's last answer. It can come before the bar does. */
let last: Account | null = null;

const ready = () => (dialog ??= new AccountDialog(page));

function learned(account: Account): void {
  last = account;
  if (bar) fillBar(bar, account);
  if (account.signedIn && account.access) addButton();
}

/** Back to the live map, for someone who got access after the demo began. */
async function reopen(): ReturnType<typeof wouldOpen> {
  const open = await wouldOpen();
  if (open === "yes") location.reload();
  return open;
}

/** Beside Credits, on both maps. */
function addButton(): void {
  if (button) return;
  const dot = el("span", "attrib-dot", "·");
  dot.setAttribute("aria-hidden", "true");
  button = press("Account", "attrib-btn attrib-account", () => void ready().open());
  page.querySelector(".attrib-line")!.append(dot, button);
}

function fillBar(at: HTMLElement, account: Account | null): void {
  const main = at.querySelector<HTMLButtonElement>(".demo-go")!;
  const trial = !account?.signedIn || !account.trialUsed;
  main.textContent = trial ? "Try it free" : "Subscribe";
  at.querySelector<HTMLElement>(".demo-in")!.textContent = account?.signedIn ? "Account" : "Sign in";
  at.querySelector("p")!.textContent = `${trial ? `${TRIAL_DAYS} days free, then ` : ""}${PRICE.monthly.amount} a month or ${PRICE.yearly.amount} a year.`;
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
  new ResizeObserver(() => app.style.setProperty("--demo-h", `${offer.offsetHeight}px`)).observe(offer);
  // Someone signed in without a subscription came here to get one.
  if (!last && !outcome.signin && !outcome.subscribe) void readAccount().catch(() => {});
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
    history.replaceState(null, "", url.pathname + url.search);
  }
  // Already known, and there is nothing to say.
  if (last && !signin && !subscribe) return;
  let account: Account | null;
  try {
    account = await readAccount();
  } catch {
    // It says so, and offers another try.
    if (signin || subscribe) void ready().open();
    return;
  }
  // Switched off, whatever the address says.
  if (!account) return;
  const access = account.signedIn && account.access;
  if (subscribe) {
    // The address can say anything, so only the server's answer decides what is said about money.
    if (access) void ready().open(subscribe === "cancelled" ? "" : "You’re subscribed. Close this to see the live map.", account);
    else if (account.signedIn && subscribe !== "cancelled") void ready().wait();
    else void ready().open(account.signedIn ? "You haven’t been charged." : "", account);
  } else if (signin && Object.hasOwn(SIGN_IN_RESULT, signin)) void ready().open(SIGN_IN_RESULT[signin], account);
  // They have just signed in, and what they need next is a plan.
  else if (signin && !access) void ready().open("", account);
}
