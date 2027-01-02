// The account, sign-in and the offer in the new home: its pages in the sheet, and a dialog over the map for what
// must not move it. The server alone says who is signed in, what is for sale and who has access.
import { type Plan, PRICES } from "../../../../shared/src/prices";
import { isClosed, wouldOpen } from "../../data/access";
import {
  type Account, APPLE_SUBSCRIPTIONS, day, FIX_PAYMENT, forget, LOGO, type Member, NAME, note, PAYING_KEY, type Provider,
  readAccount, type Said, send, SIGN_IN_RESULT, signedInWith, type Subscription, subscriptionText, thanksText, toThank, unsoldText,
} from "../../ui/account-api";
import { sharedRides } from "../../data/ride-link";
import { ACCOUNT_KEY, MOTION_KEY, RECENTS_KEY } from "../../ui/account-key";
import { type Outcome, returnHere } from "../../ui/session";
import { type Icon, esc, icon, put } from "../html";
import type { OfferAsk } from "../offer";
import type { Page } from "../screens";
import { buyText, offerTitle, rate, terms } from "./words";
import "./account.css";

export type PageId = "account" | "login" | "link" | "manage" | "prefs" | "help";

type Act = Page["act"];
/** What the home does for these pages. */
interface Host {
  store: Storage | null;
  /** Draws the open page again, if one is open. */
  update(): void;
  /** Back to the map, with no step of its own in the history. */
  home(): void;
  credits(): void;
  layers(): void;
  notices(): void;
  /** This page is about to go, to sign in or to pay. */
  leaving(): void;
  /** The device asks for less motion. */
  calm(): boolean;
}

type Pop = "offer" | "signin" | "none" | "pending" | "cancelled" | "failed" | "thanks" | "out" | "switch" | "delete";
const TITLES: Record<Pop, string> = {
  offer: "Commuter Pro", signin: "Sign in", none: "Restore purchases", pending: "Purchase pending", cancelled: "Checkout canceled", failed: "Payment failed",
  thanks: "Thank you for subscribing", out: "Sign out?", switch: "Change rider?", delete: "Delete account?",
};

/** Kept while this tab is away to sign in: where to go on. */
const RESUME_KEY = "tt-resume";
interface Resume { at: "offer" | "account"; plan?: Plan; trial?: boolean }

const UNREACHED = "Couldn’t reach your account. Check your connection and try again.";
const para = (text: string) => `<p>${esc(text)}</p>`;
/** Said only while this browser has one open, so never while sharing is switched off. */
const linksEnd = () => {
  try { return sharedRides(localStorage, Date.now() / 1000).length ? " Active ride links will end." : ""; } catch { return ""; }
};
/** A text with a rate in it, which moves to the next line whole and breaks after its slash only where the line is too narrow for it. */
const breaks = (text: string) => esc(text).replace(/(\S+\/)(\S+)/, '<span class="a-rate">$1<wbr>$2</span>');
const row = (act: Act, id: string, label: string, mark: Icon, press: () => void, sub = "") =>
  `<button class="a-row" ${act(id, press)}>${icon(mark, 21)}<span>${esc(label)}${sub && `<small>${esc(sub)}</small>`}</span>${icon("chevron", 16, 2.4)}</button>`;
const away = (href: string, label: string, mark: Icon, sub = "", own = true) =>
  `<a class="a-row" href="${esc(href)}"${own ? ' target="_blank" rel="noopener"' : ""}>${icon(mark, 21)}<span>${esc(label)}${sub && `<small>${esc(sub)}</small>`}</span>${icon("chevron", 16, 2.4)}</a>`;
const saidBox = (said: Said | null) => said ? `<div class="a-said${said.error ? " wrong" : ""}" role="${said.error ? "alert" : "status"}">${icon(said.error ? "info" : "check", 20)}<p>${esc(said.text)}</p></div>` : "";

export class Access {
  /** Undefined until the server has answered, and null while accounts are switched off. */
  private account: Account | null | undefined;
  private loading: Promise<void> | undefined;
  private checking: Promise<boolean> | undefined;
  private trouble = false;
  private plan: Plan = "yearly";
  private pop: Pop | null = null;
  private ask: OfferAsk = {};
  private bought: Subscription | null = null;
  /** The button whose work is under way, and which work that is. */
  private busy = "";
  private job = 0;
  /** Counts what was opened and closed. An answer that comes after the next one has nothing left to change. */
  private turn = 0;
  /** Something to say above the rest, on the page or in the dialog. */
  private said: Said | null = null;
  private presses = new Map<string, () => void>();
  private readonly dialog = document.createElement("dialog");

  constructor(app: HTMLElement, private readonly page: Page, private readonly host: Host) {
    const { dialog } = this;
    dialog.className = "a-dialog";
    dialog.setAttribute("aria-labelledby", "a-heading");
    dialog.addEventListener("click", (e) => {
      const id = (e.target as Element).closest("button")?.id;
      if (e.target === dialog) dialog.close();
      else if (id) this.presses.get(id)?.();
    });
    dialog.addEventListener("close", () => this.closed());
    app.append(dialog);
    app.addEventListener("click", (e) => {
      if (!(e.target as Element).closest(".a-providers a")) return;
      this.keep(this.pop ? { at: "offer", plan: this.plan, trial: !this.member?.trialUsed } : { at: "account" });
      this.host.leaving();
    });
    addEventListener("pageshow", (e) => {
      // Back from the payment page, to this one as it was left.
      if (!e.persisted) return;
      this.busy = "";
      this.redraw();
    });
  }

  // ---------- for the home ----------
  /** Less motion, as the device or the rider here asks. */
  get still(): boolean {
    return this.host.calm() || this.host.store?.getItem(MOTION_KEY) === "1";
  }

  openAccount(): void {
    this.show("account", "h-account");
  }

  /** Closes the dialog along with the page under it, as its own close button does. */
  dismiss(): void {
    if (this.dialog.open) this.dialog.close();
  }

  openOffer(ask: OfferAsk = {}): void {
    this.ask = ask;
    this.plan = "yearly";
    this.open("offer");
    void this.fresh();
  }
  /** Reads the account again, and ends an offer that is not for this rider. */
  private async fresh(): Promise<void> {
    const { turn } = this;
    await this.load();
    if (turn !== this.turn || this.pop !== "offer") return;
    // Switched off, so there is nothing to offer.
    if (this.account === null) this.dialog.close();
    // Bought on the iPhone or in another tab.
    else if (this.member?.access) void this.passed();
  }

  /** Another view was opened, `own` when it is one of these pages. What the last one said and began is over. */
  entered(own: boolean): void {
    this.over();
    // The account may have changed since.
    if (own) void this.load();
  }

  /** How a sign-in or a payment went, for someone who has just come back from it. */
  async start({ signin, subscribe }: Outcome): Promise<void> {
    const resume = this.resume();
    if (signin || subscribe) {
      const url = new URL(location.href);
      url.searchParams.delete("signin");
      url.searchParams.delete("subscribe");
      history.replaceState(history.state, "", url.pathname + url.search);
    } else if (!this.host.store?.getItem(ACCOUNT_KEY)) return;
    try {
      this.account = await readAccount({ signin, subscribe });
    } catch {
      // It says so, and offers another try.
      if (signin || subscribe) this.show("account", "h-account");
      return;
    }
    // Switched off, whatever the address says.
    if (!this.account) return;
    const access = !!this.member?.access;
    if (subscribe === "cancelled") note(PAYING_KEY, false);
    this.bought = access ? toThank(this.account) : null;
    if (this.bought) {
      this.open("thanks");
      // The purchase came through after this page was turned away.
      if (isClosed()) this.ask = { onDismiss: () => location.reload() };
      return;
    }
    if (access && isClosed() && (signin || subscribe)) return this.passed(() => this.show("account", "h-account"));
    if (subscribe) {
      // The address can say anything, so only the server's answer decides what is said about money.
      if (access) return;
      if (!this.member) return this.openOffer();
      if (subscribe === "cancelled") return this.open("cancelled");
      return this.wait();
    }
    const wrong = signin && Object.hasOwn(SIGN_IN_RESULT, signin) ? SIGN_IN_RESULT[signin]! : null;
    if (signin === "switch" || wrong) {
      if (resume?.at === "offer") {
        this.plan = resume.plan ?? "yearly";
        this.open("signin", wrong);
      } else {
        this.show("login", "h-account");
        this.said = wrong;
        this.host.update();
      }
    } else if (signin && resume?.at === "account") this.openAccount();
    else if (signin && !access) {
      this.plan = resume?.plan ?? "yearly";
      // They were told of free days before it was known who they are.
      this.open("offer", resume?.trial && this.member?.trialUsed ? { text: "You’ve had your free trial, so a subscription starts with a payment today." } : null);
    }
  }

  private show(page: PageId, origin: string): void {
    this.page.go({ is: "account", page }, origin);
  }

  // ---------- state ----------
  private get member(): Member | null {
    return this.account?.signedIn ? this.account : null;
  }

  private redraw(): void {
    this.draw();
    this.host.update();
  }

  /** What was said and under way belongs to what was open before. */
  private over(): void {
    this.turn++;
    this.job++;
    this.busy = "";
    this.said = null;
  }

  private load(): Promise<void> {
    return this.loading ??= this.read().finally(() => {
      this.loading = undefined;
      this.redraw();
    });
  }
  private async read(): Promise<void> {
    this.trouble = false;
    try {
      this.account = await readAccount();
    } catch {
      this.trouble = true;
    }
  }
  /** After something changed: an answer that was already on its way may not know of it. */
  private async reload(): Promise<void> {
    await this.loading;
    await this.load();
  }

  private say(text: string, error = true): void {
    this.said = { text, error };
    this.redraw();
    if (this.dialog.open) this.dialog.scrollTop = 0;
  }

  /** Runs something that takes a moment, one at a time, and says so when it fails. */
  private async run(id: string, work: () => Promise<void>, failed: string): Promise<void> {
    if (this.busy) return;
    const job = ++this.job;
    this.busy = id;
    this.said = null;
    this.redraw();
    try {
      await work();
    } catch {
      if (job === this.job) this.said = { text: failed, error: true };
    }
    if (job !== this.job) return;
    this.busy = "";
    this.redraw();
  }

  private keep(resume: Resume): void {
    try {
      sessionStorage.setItem(RESUME_KEY, JSON.stringify(resume));
    } catch {
      // They find the plans again from the map.
    }
  }
  private resume(): Resume | null {
    try {
      const kept = sessionStorage.getItem(RESUME_KEY);
      sessionStorage.removeItem(RESUME_KEY);
      const { at, plan, trial } = JSON.parse(kept ?? "{}") as Resume;
      return at === "offer" || at === "account" ? { at, plan: plan === "monthly" ? "monthly" : "yearly", trial: trial === true } : null;
    } catch {
      return null;
    }
  }

  // ---------- what the buttons do ----------
  private buy(): void {
    const { account, member, plan } = this;
    if (!account?.currency) return;
    if (!member) return this.open("signin");
    const { currency } = account, trial = !member.trialUsed, { turn } = this;
    void this.run("a-buy", async () => {
      const res = await send("/api/billing/checkout", "POST", { plan, trial, currency, amount: PRICES[currency][plan] }).catch(() => null);
      // Closed since. Nobody who did that is sent to pay.
      if (turn !== this.turn) return;
      if (res?.status === 409 || res?.status === 403) {
        await this.reload();
        if (turn !== this.turn) return;
        if (this.member?.access) return this.passed();
        this.said = { text: "Something changed since this opened. This is where your account stands now." };
        return;
      }
      const url = res?.ok ? ((await res.json()) as { url: string }).url : null;
      if (turn !== this.turn) return;
      if (!url) return void this.open("failed");
      // So that this browser thanks them once, whichever page they come back to.
      note(PAYING_KEY, true);
      returnHere();
      this.host.leaving();
      location.assign(url);
      // The button stays busy while the payment page loads.
      await new Promise((done) => setTimeout(done, 10_000));
    }, "Couldn’t open the payment page. Please try again.");
  }

  /** Asks the stores, once however many want to know. */
  private refresh(): Promise<boolean> {
    return this.checking ??= send("/api/billing/refresh").then(async (res) => {
      if (!res.ok) throw new Error(`refresh: HTTP ${res.status}`);
      return ((await res.json()) as { access: boolean }).access;
    }).finally(() => {
      this.checking = undefined;
    });
  }

  private restore(id: string): void {
    if (!this.member) return this.open("signin", { text: "Sign in with the account you subscribed with. You won’t be charged again." });
    const { turn } = this;
    void this.run(id, async () => {
      const found = await this.refresh();
      if (turn !== this.turn) return;
      if (!found) return void this.open("none");
      const had = this.member?.access;
      await this.reload();
      if (turn !== this.turn) return;
      if (this.pop || !had) return this.passed();
      this.said = { text: "Your subscription is active. Nothing new was charged." };
    }, "Couldn’t check. Please try again.");
  }

  private portal(id: string): void {
    const { turn } = this;
    void this.run(id, async () => {
      const res = await send("/api/billing/portal");
      if (!res.ok) throw new Error(`portal: HTTP ${res.status}`);
      const { url } = (await res.json()) as { url: string };
      if (turn === this.turn) location.assign(url);
    }, "Couldn’t open the billing page. Please try again.");
  }

  /** They have access: the live times open, or else the reason why not, on what is open or what `refused` opens. */
  private async passed(refused?: () => void): Promise<void> {
    const { turn } = this;
    const open = await wouldOpen().catch(() => "trouble" as const);
    if (turn !== this.turn) return;
    if (open !== "yes") {
      refused?.();
      return this.say(open === "no cookie" ? "You have access, but this browser isn’t letting live times open. Allow cookies for this site, then reload the page."
        : "You have access, but live times aren’t available right now. Please reload the page in a few minutes.");
    }
    const { onPass } = this.ask;
    this.ask = {};
    this.dialog.close();
    if (onPass) onPass();
    else location.reload();
  }

  /** After paying, when the purchase hasn't come through yet. */
  private async wait(): Promise<void> {
    this.open("pending");
    const { turn } = this;
    for (let i = 0; i < 10; i++) {
      await new Promise((done) => setTimeout(done, 6000));
      if (turn !== this.turn) return;
      if (await this.refresh().catch(() => false)) return this.arrived(turn);
    }
    if (turn === this.turn) this.say("If you paid, your subscription should appear within a few minutes. Don’t pay again. If it doesn’t appear, contact support.", false);
  }
  /** The first to hear of it thanks them: two may have asked. */
  private async arrived(turn: number): Promise<void> {
    await this.reload();
    if (turn !== this.turn) return;
    this.bought = this.account ? toThank(this.account) : null;
    if (!this.bought) return this.passed();
    this.open("thanks");
    // The page that is open was loaded without live times.
    this.ask = { onDismiss: () => location.reload() };
  }

  /** Work that goes on when its dialog is closed, so a failure brings the dialog back to say so. */
  private sure(pop: Pop, work: () => Promise<void>, failed: string): void {
    void this.run("a-sure", () => work().catch(() => this.open(pop, { text: failed, error: true })), failed);
  }
  private leave(what: "out" | "switch"): void {
    this.sure(what, async () => {
      const res = await send("/api/auth/sign-out");
      if (!res.ok) throw new Error(`sign-out: HTTP ${res.status}`);
      forget(false, what === "switch" ? { signin: "switch", subscribe: null } : undefined);
    }, "Couldn’t sign out. Please try again.");
  }
  private remove(): void {
    this.sure("delete", async () => {
      const res = await send("/api/account", "DELETE").catch(() => null);
      if (res?.ok) return forget();
      // The answer can be lost after the work is done, and a web subscription is cancelled first.
      const left = await readAccount();
      if (left && !left.signedIn) return forget();
      this.account = left;
      this.open("delete", { text: "Deleting your account didn’t finish. Your web subscription may already be canceled. Please try again.", error: true });
    }, "Deleting your account may not have finished. Check your connection and try again.");
  }

  // ---------- pages in the sheet ----------
  html(page: PageId): string {
    const { act } = this.page;
    // A page for members says the same as signing in does to everyone else.
    const now = (page === "manage" || page === "link") && this.account !== undefined && !this.member ? "login"
      : page === "login" && this.member ? "account" : page;
    const head = (title: string, sub = "") => this.page.head(title, sub && `<span class="h-sub">${esc(sub)}</span>`) + (this.pop ? "" : saidBox(this.said));
    return `<div class="a-page">${{
      account: () => this.accountPage(act, head), login: () => head("Sign in", "Keep the same subscription on web and iOS.") + para("Commutes stay on this device.") + this.providers() + this.retry(act),
      link: () => this.linkPage(act, head), manage: () => this.managePage(act, head), prefs: () => this.prefsPage(act, head), help: () => this.helpPage(act, head),
    }[now]()}</div>`;
  }

  /** Nothing is known yet, or nothing could be read. */
  private retry(act: Act): string {
    return this.trouble ? `${para(UNREACHED)}<button class="a-main" ${act("h-a-retry", () => {
      void this.fresh();
      this.redraw();
    })}>Try again</button>` : this.account === undefined ? para("Loading…") : "";
  }

  private accountPage(act: Act, head: (title: string, sub?: string) => string): string {
    const { account, member } = this;
    const go = (id: PageId) => () => this.show(id, `h-a-${id}`);
    const who = member && signedInWith(member.identities).map((l) => l.email ?? l.with.replace("Signed in with ", "")).join(", ");
    const pro = !member ? null : member.free ? "This account is free" : member.subscriptions.some((s) => s.paymentProblem) ? "Payment didn’t go through"
      : member.access ? "Manage subscription" : member.subscriptions.length ? "Your subscription has ended" : null;
    return head("Account & settings", who ? `Signed in · ${who}` : account || account === null ? "Exploring without sign-in" : "")
      + this.retry(act)
      + (account ? [
        member ? row(act, "h-a-link", "Link web and iOS", "phone", go("link")) : row(act, "h-a-login", "Sign in", "person", go("login"), "Link purchases across devices"),
        pro ? row(act, "h-a-manage", "Commuter Pro", member?.access ? "check" : "info", go("manage"), pro)
          : row(act, "h-a-offer", "Commuter Pro", "clock", () => this.openOffer(), "See plans or restore"),
      ].join("") : "")
      + (member?.board ? away("/?board", "Metro Board", "phone", "", false) + away("/?board=pair", "Pair a display", "phone", "", false) : "")
      + row(act, "h-a-prefs", "Privacy & settings", "layers", go("prefs"))
      + row(act, "h-a-help", "Help & support", "info", go("help"))
      + row(act, "h-a-credits", "Credits", "info", () => this.host.credits())
      + (member ? [
        row(act, "h-a-switch", "Switch rider", "change", () => this.open("switch")),
        row(act, "h-a-out", "Sign out", "person", () => this.open("out")),
        row(act, "h-a-delete", "Delete account", "minus", () => this.open("delete")),
      ].join("") : "");
  }

  private linkPage(act: Act, head: (title: string, sub?: string) => string): string {
    const { member } = this;
    if (!member) return head("Link web and iOS") + this.retry(act);
    const [who] = signedInWith(member.identities);
    return head("Link web and iOS", "Use the same Tiny Transit account on both.")
      + para(`In the iPhone app, open Account and sign in${who ? ` ${who.with.replace("Signed in ", "")}${who.email ? ` as ${who.email}` : ""}` : ""}. Your subscription then works on both devices, and you won’t be charged again.`)
      + para("Commutes are saved separately on each device.")
      + `<button class="a-main" ${act("h-a-done", () => this.page.back())}>Done</button>`;
  }

  private managePage(act: Act, head: (title: string, sub?: string) => string): string {
    const { member } = this;
    if (!member) return head("Commuter Pro") + this.retry(act);
    const more = row(act, "h-a-restore", this.busy === "h-a-restore" ? "Checking…" : "Restore purchases", "refresh", () => this.restore("h-a-restore")) + row(act, "h-a-link", "Link another device", "phone", () => this.show("link", "h-a-link"));
    const failing = member.subscriptions.filter((s) => s.paymentProblem);
    if (!member.access && !failing.length) {
      return head("Commuter Pro", "Your free map is still available.") + para("Renew to use live departures and trip planning.")
        + `<button class="a-main" ${act("h-a-offer", () => this.openOffer())}>See plans</button>`
        + row(act, "h-a-notices", "Public notices", "info", () => this.host.notices()) + more;
    }
    const [first] = member.subscriptions;
    const price = failing.length ? "Payment didn’t go through" : first?.plan && first.currency ? rate(first.currency, first.plan).replace(/\/.*/, ` ${first.plan}`) : first ? "Paid through Apple" : "";
    return head("Commuter Pro", price) + (member.free ? para("This account is free. You don’t need a subscription.") : "")
      + member.subscriptions.map((s, i) => this.subscription(s, act, `h-a-sub${i}`)).join("") + more;
  }

  private subscription(s: Subscription, act: Act, id: string): string {
    const words = s.paymentProblem ? saidBox({ text: subscriptionText(s), error: true }) : para(subscriptionText(s));
    const look = s.paymentProblem ? "a-main" : "a-soft";
    if (s.store === "app_store") return `${words}<a class="${look}" href="${APPLE_SUBSCRIPTIONS}" target="_blank" rel="noopener">${s.paymentProblem ? "Fix payment with Apple" : "Manage with Apple"}</a>`;
    const open = (own: string, label: string) => this.button(act, `${id}${own}`, label, () => this.portal(`${id}${own}`), look);
    if (s.paymentProblem) return words + para(FIX_PAYMENT) + open("-fix", "Fix payment");
    if (!s.willRenew && s.expiresAt <= Date.now() / 1000) return words;
    // The older page has the steps that the law asks for.
    const withdraw = s.withdrawUntil ? para(`Changed your mind? You can withdraw until ${day(s.withdrawUntil, "UTC")}${s.trial ? "." : " and get your last payment back."} The button is under Account on the page that opens.`)
      + '<a class="a-soft" href="/?home=old">Withdraw from contract here</a>' : "";
    return words + withdraw + open("-renew", s.willRenew ? "Cancel renewal" : "Resume renewal") + row(act, `${id}-card`, "Payment method and receipts", "card", () => this.portal(`${id}-card`));
  }

  private prefsPage(act: Act, head: (title: string, sub?: string) => string): string {
    const system = this.host.calm();
    return head("Privacy & settings", "On this device")
      + `<button class="a-row" role="switch" aria-checked="${this.still}" ${system ? 'aria-disabled="true"' : ""} ${act("h-a-motion", () => {
        if (system) return;
        try {
          if (this.still) this.host.store?.removeItem(MOTION_KEY);
          else this.host.store?.setItem(MOTION_KEY, "1");
        } catch {
          // The browser keeps nothing for us.
        }
        this.host.update();
      })}><span>Reduce motion<small>${system ? "Your device asks for this." : "Vehicles and pages move without animation."}</small></span><i></i></button>`
      + row(act, "h-a-recents", "Clear recent searches", "minus", () => {
        this.host.store?.removeItem(RECENTS_KEY);
        this.say("Recent searches cleared. Saved commutes are unchanged.", false);
      })
      + away("/privacy", "Privacy policy", "info") + away("/terms", "Subscription terms", "info")
      + row(act, "h-a-layers", "Map appearance", "layers", () => this.host.layers());
  }

  private helpPage(act: Act, head: (title: string, sub?: string) => string): string {
    return head("Help & support", "Tiny Transit · San Francisco")
      + para("Check the update age first. If an estimate disappears, use the station display or the agency timetable. For an account issue, include your device type and app version. Never send a password.")
      + away("/support", "Contact support", "mail") + row(act, "h-a-credits", "Sources & licenses", "info", () => this.host.credits())
      + `<button class="a-main" ${act("h-a-map", () => this.host.home())}>Open the map</button>`;
  }

  // ---------- the dialog over the map ----------
  private open(pop: Pop, said: Said | null = null): void {
    this.over();
    this.pop = pop;
    this.said = said;
    this.dialog.textContent = "";
    this.draw();
    if (!this.dialog.open) this.dialog.showModal();
    this.dialog.scrollTop = 0;
    // A screen reader starts at the title, and not at the close button.
    this.dialog.querySelector("h2")!.focus();
    this.host.update();
  }

  private closed(): void {
    // Opened again before this was heard.
    if (this.dialog.open) return;
    const { onDismiss } = this.ask;
    if (this.pop === "thanks") note(PAYING_KEY, false);
    this.pop = null;
    this.ask = {};
    this.over();
    this.host.update();
    onDismiss?.();
  }

  private button(act: Act, id: string, label: string, press: () => void, look = "a-main"): string {
    const busy = this.busy === id;
    // It keeps the focus while it is busy, which a disabled button would lose.
    return `<button class="${look}" ${act(id, press)}${busy ? ' aria-busy="true"' : ""}${this.busy && id !== "a-dismiss" ? ' aria-disabled="true"' : ""}><span>${breaks(label)}</span></button>`;
  }

  private providers(): string {
    const { account } = this;
    if (!account) return "";
    const query = new URLSearchParams(location.search);
    for (const key of ["signin", "subscribe"]) query.delete(key);
    const back = new URLSearchParams({ return: `/?${query}` });
    return `<div class="a-providers">${(["apple", "google"] as Provider[]).filter((p) => account.providers.includes(p)).map((p) => `<a class="a-main" href="/api/auth/${p}?${esc(String(back))}">${LOGO[p]}<span>Continue with ${NAME[p]}</span></a>`).join("")}</div>`
      // An Apple account with a hidden address can't be matched with a Google one.
      + (account.providers.length > 1 ? para("Use the same one as in the iPhone app. If you hid your email with Apple, use Apple here too.") : "");
  }

  private draw(): void {
    const { pop } = this;
    if (!pop) return;
    this.presses = new Map();
    const act: Act = (id, press) => {
      this.presses.set(id, press);
      return `id="${esc(id)}" type="button"`;
    };
    const mark = pop === "offer" ? `<img alt="" src="${import.meta.env.BASE_URL}front/mark.svg">` : "";
    put(this.dialog, `<header><h2 id="a-heading" tabindex="-1">${mark}${TITLES[pop]}</h2><button class="h-round" ${act("a-close", () => this.dialog.close())} aria-label="Close">${icon("close")}</button></header>${saidBox(this.said)}${this.inside(pop, act)}`);
  }

  private inside(pop: Pop, act: Act): string {
    const { member } = this;
    const close = (label: string) => this.button(act, "a-dismiss", label, () => this.dialog.close(), "a-soft");
    switch (pop) {
      case "offer": return this.offer(act);
      case "signin": return para("Keep the same subscription on web and iOS. Commutes stay on this device.") + (this.account ? this.providers() : this.retry(act));
      case "none": return para("No purchase found for this account. If you paid on iPhone, sign in to the app with the same Google or Apple account, then check again here.") + this.button(act, "a-other", "Check another account", () => this.open("signin")) + close("Back to map");
      case "pending": return para("Waiting for your payment to be confirmed. Your plan hasn’t changed.") + this.button(act, "a-check", "Check purchase", () => void this.run("a-check", async () => {
        const { turn } = this;
        const found = await this.refresh();
        if (turn !== this.turn) return;
        if (found) return this.arrived(turn);
        this.said = { text: "It hasn’t come through yet. This can take a few minutes. Don’t pay again." };
      }, "Couldn’t check. Please try again.")) + close("Back to map");
      case "cancelled":
      case "failed": return para(`${pop === "failed" ? "The payment page didn’t open. " : ""}Nothing was charged. Your selection is still here.`) + this.button(act, "a-again", "Try again", () => {
        this.open("offer");
        void this.fresh();
      }) + close("Back to map");
      case "thanks": return para(thanksText(this.bought!)) + para("One subscription covers the website and the iPhone app. You can see or cancel it any time under Account.") + this.button(act, "a-dismiss", "Done", () => this.dialog.close());
      case "out":
      case "switch": return para(`Clears this device’s recent places, saved commutes and trip.${linksEnd()}`) + this.button(act, "a-sure", "Continue", () => this.leave(pop)) + close("Keep account");
      case "delete": {
        const active = (store: Subscription["store"]) => member?.subscriptions.some((s) => s.store === store && (s.willRenew || s.expiresAt > Date.now() / 1000));
        return para(`Clears this device’s recent places, saved commutes and trip.${linksEnd()} This permanently deletes the account.`)
          + (active("stripe") ? saidBox({ text: "Your web subscription is canceled at once, and you lose the time you have left.", error: true }) : "")
          + (active("app_store") ? `${saidBox({ text: "Apple keeps charging for your iPhone subscription until you cancel it with Apple. Do that first.", error: true })}<a class="a-soft" href="${APPLE_SUBSCRIPTIONS}" target="_blank" rel="noopener">Cancel with Apple</a>` : "")
          + this.button(act, "a-sure", "Delete permanently", () => this.remove(), "a-main a-danger") + close("Keep account");
      }
    }
  }

  private offer(act: Act): string {
    const { account, member, plan } = this;
    if (!account) return this.retry(act);
    const failing = member?.subscriptions.filter((s) => s.paymentProblem) ?? [];
    // Its store is still trying to get paid, so there is a payment to fix and nothing to buy.
    if (failing.length) return failing.map((s, i) => this.subscription(s, act, `a-sub${i}`)).join("") + this.button(act, "a-restore", "I’ve paid, check again", () => this.restore("a-restore"), "a-soft");
    const { currency } = account, trial = !member?.trialUsed;
    const sells = currency && (!member || member.canSubscribe);
    const pick = (to: Plan, name: string) => `<button class="a-plan" ${act(`a-${to}`, () => {
      // The payment page is opening with the other one.
      if (this.busy) return;
      this.plan = to;
      this.draw();
    })} aria-pressed="${to === plan}"><b>${name}</b><span>${breaks(rate(currency!, to))}</span></button>`;
    return (sells ? `<h3>${breaks(offerTitle(currency, plan, trial))}</h3>${para("Live departures, transfer guidance and Metro Board.")}
      <div role="group" aria-label="Plan">${pick("yearly", "Yearly")}${pick("monthly", "Monthly")}</div>
      <div class="a-terms" aria-live="polite">${terms(plan, currency, trial).map(para).join("")}</div>
      ${this.button(act, "a-buy", buyText(currency, plan, trial), () => this.buy())}` : para(currency ? "Subscriptions aren’t on sale here right now." : unsoldText(account)))
      + this.button(act, "a-restore", "Restore purchases", () => this.restore("a-restore"), "a-soft")
      + `<div class="a-legal">${member ? "" : `<button ${act("a-signin", () => this.open("signin"))}>Sign in</button>`}<a href="/terms" target="_blank" rel="noopener">Terms</a><a href="/privacy" target="_blank" rel="noopener">Privacy</a></div>`;
  }
}
