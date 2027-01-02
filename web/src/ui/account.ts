// Signing in, subscribing and the account, and the bar under the recorded demo. Loaded only for
// people the server turned away or who have signed in here before (main.ts).
import "./account.css";
import { isClosed, wouldOpen } from "../data/access";
import { type Account, APPLE_SUBSCRIPTIONS, cost, day, FIX_PAYMENT, forget, lastAccount, LOGO, type Member, NAME, note, openingAccount, type Outcome, PAYING_KEY, planTerms, type Provider, readAccount, type Said, send, SIGN_IN_RESULT, signedInWith, type Subscription, subscriptionText, thanksText, toThank, unsoldText, whenLearned } from "./account-api";
import { type Currency, type Plan, moneyText, PRICES, priceText, TRIAL_DAYS } from "../../../shared/src/prices";

/** Under a plan's name. */
const billed = (currency: Currency, plan: Plan) => plan === "monthly" ? "Billed every month"
  : `Saves ${moneyText(currency, 12 * PRICES[currency].monthly - PRICES[currency].yearly)} over a year of monthly`;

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

let dialog: AccountDialog | undefined;
let bar: HTMLElement | undefined;
let page: HTMLElement;
const ready = () => (dialog ??= new AccountDialog(page));

whenLearned((account) => {
  if (bar) fillBar(bar, account);
  if (account.signedIn && account.access) addButton();
});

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
  const last = lastAccount();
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
  if ((!last || (last.signedIn && last.access)) && !outcome.signin && !outcome.subscribe) void openingAccount().catch(() => {});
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
  const last = lastAccount();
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
    account = await openingAccount({ signin, subscribe });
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
