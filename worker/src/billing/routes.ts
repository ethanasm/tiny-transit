// Payment routes, the pass that opens the live data, and the check for it. While payment is switched
// off all of this answers null, so the live data is open to everyone and nothing else exists.
import { type Currency, currencyIn, type Plan, PRICES } from "../../../shared/src/prices";
import { accountsConfig, type AccountsConfig } from "../accounts/config";
import { sha256 } from "../accounts/crypto";
import { bearer, cookie, json, PASS, passCookie, readText, reason, redirect, routeName, SESSION, sessionCookie } from "../accounts/http";
import type { Log } from "../axiom";
import type { AccountDeps } from "../accounts/routes";
import { AccountStore } from "../accounts/store";
import { Billing, CHECKOUT_SECONDS } from "./access";
import { appleSubscription } from "./apple";
import { type BillingEnv, billingConfig, planOf } from "./config";
import { makePass, PASS_SECONDS, passIsGood } from "./pass";
import { webhookCustomers } from "./revenuecat";
import type { Saved } from "./store";
import { isFailing, isGood } from "./stripe";
import { withdrawUntil } from "./withdrawal";

const MAX_BODY = 65_536;
const MAX_WEBHOOK = 1_048_576;
/** Passes a day for one App Store subscription: every hour on two devices, and some to spare. */
const APPLE_PASSES_A_DAY = 60;
const REFRESH_SECONDS = 5;
/** The free map's data. Until PUBLIC_MAP is "on" it needs a pass too. */
const PUBLIC = new Set(["/api/public/snapshot", "/api/public/sf-vehicles", "/api/public/service"]);
/**
 * These keep asking for a pass when the free map opens. Installed iPhone apps and open pages only ask for one
 * after a 402, so an answer without times here would leave their subscribers without times.
 */
const LIVE = new Set(["/api/snapshot", "/api/sf-vehicles", "/api/bart-trains", "/api/muni-spacing", ...PUBLIC]);

export interface BillingDeps {
  fetch: typeof fetch;
  now: () => number;
  /** Milliseconds, to tell which of two answers is newer. */
  clock: () => number;
  /** Takes no email, name, account or customer id, or anything else about a person. */
  log: Log;
  wait: (ms: number) => Promise<void>;
  /** Lets work finish after the person has closed the page. */
  waitUntil: (work: Promise<unknown>) => void;
  /** Apple's root certificate. Tests sign with their own. */
  appleRoot?: string;
}

export const defaults: BillingDeps = { fetch: (url, init) => fetch(url, init), now: () => Math.floor(Date.now() / 1000), clock: () => Date.now(), wait: (ms) => new Promise((done) => setTimeout(done, ms)), log: (line) => console.error(line), waitUntil: () => {} };

const fail = (log: Log, event: string, path: string, err: unknown) => {
  log(JSON.stringify({ event, path: routeName(path), error: reason(err) }));
  return json({ error: "payment unavailable" }, 503);
};

/** What this visitor pays in, by the country that Cloudflare names, or null where we don't sell. */
export const currencyFor = (request: Request, env: BillingEnv, accounts: AccountsConfig) =>
  currencyIn(request.headers.get("cf-ipcountry"), { live: accounts.mode === "live", emails: Boolean(env.RESEND_API_KEY) });

const describeOne = (b: Billing, s: Saved, now: number) => ({
  store: s.store, plan: planOf(s.productId), trial: s.isTrial, expiresAt: s.expiresAt, willRenew: s.willRenew, paymentProblem: b.failing(s, now),
  currency: s.currency, withdrawUntil: withdrawUntil(s, now),
});

/** What the account routes need to know about payment. */
export function accountHooks(env: BillingEnv, overrides: Partial<BillingDeps> = {}): Pick<AccountDeps, "describe" | "isFree" | "isTester" | "offer" | "beforeDelete" | "afterDelete"> {
  const deps = { ...defaults, ...overrides };
  const billing = () => {
    const accounts = accountsConfig(env);
    if (!accounts) throw new Error("switched off");
    return new Billing(accounts, billingConfig(env, accounts), deps);
  };
  let farewell = async () => {};
  return {
    async isTester(userId) {
      const testers = accountsConfig(env)?.testers;
      if (!testers) deps.log(JSON.stringify({ event: "sign_in_people_misconfigured" }));
      return billing().store.isListed(userId, testers ?? new Set());
    },
    async isFree(userId) {
      const free = await billing().isFree(userId);
      if (!free && !accountsConfig(env)?.freePeople) throw new Error("the free list can't be read");
      return free;
    },
    async beforeDelete(userId) {
      farewell = await billing().close(userId, deps.now());
    },
    afterDelete: async () => deps.waitUntil(farewell()),
    offer(request) {
      const accounts = accountsConfig(env);
      // Then nobody can buy, and only the log would show it.
      if (accounts?.mode === "live" && !request.headers.has("cf-ipcountry")) deps.log(JSON.stringify({ event: "no_visitor_country" }));
      const stopped = accounts?.open === true && !accounts.selling;
      return { currency: accounts && !stopped ? currencyFor(request, env, accounts) : null, ...(accounts?.open === false ? { open: false } : {}), ...(stopped ? { selling: false } : {}) };
    },
    async describe(userId) {
      const b = billing();
      const now = deps.now();
      const { selling, signInPeople } = accountsConfig(env)!;
      const { until, free, subscriptions } = await b.access(userId, now);
      return { access: until !== null, free, subscriptions: subscriptions.map((s) => describeOne(b, s, now)), trialUsed: await b.store.trialUsed(userId), canSubscribe: selling && b.stripe !== null,
        // Let in early, so the page doesn't send them back to the front page, and nothing is for sale to them there.
        ...(await b.store.isListed(userId, signInPeople ?? new Set()) ? { open: undefined, selling: false, currency: null } : {}) };
    },
  };
}

/** Whether the person with this browser's session has access, or may sign in before the website opens. */
export async function mayEnter(request: Request, env: BillingEnv, accounts: AccountsConfig, overrides: Partial<BillingDeps> = {}): Promise<boolean> {
  const deps = { ...defaults, ...overrides };
  const token = cookie(request, SESSION);
  const now = deps.now();
  // Not `session`, which extends it: the page's next request does that, and sends the longer cookie.
  const row = token ? await new AccountStore(accounts.db).sessionRow(await sha256(token), now) : null;
  if (!row) return false;
  const billing = new Billing(accounts, billingConfig(env, accounts), deps);
  return await billing.store.isListed(row.user_id, accounts.signInPeople ?? new Set()) || (await billing.access(row.user_id, now)).until !== null;
}

export async function handleBilling(request: Request, env: BillingEnv, overrides: Partial<BillingDeps> = {}): Promise<Response | null> {
  const url = new URL(request.url);
  const live = LIVE.has(url.pathname);
  if (PUBLIC.has(url.pathname) && env.PUBLIC_MAP === "on") return null;
  if (!live && url.pathname !== "/api/pass" && !url.pathname.startsWith("/api/billing/")) return null;
  const deps = { ...defaults, ...overrides };
  try {
    const accounts = accountsConfig(env);
    if (!accounts) return null;
    if (live) return await checkPass(request, accounts, deps.now());
    return await route(request, url, accounts, currencyFor(request, env, accounts), new Billing(accounts, billingConfig(env, accounts), deps), deps);
  } catch (err) {
    return fail(deps.log, "billing_failed", url.pathname, err);
  }
}

/** Null lets the request through to the live data. */
async function checkPass(request: Request, accounts: AccountsConfig, now: number): Promise<Response | null> {
  return (await goodPass(request, accounts, now)) ? null : noPass();
}

export const noPass = () => json({ error: "subscription needed" }, 402);

/** The pass that came with a request, if it is good. */
export async function goodPass(request: Request, accounts: AccountsConfig, now: number): Promise<string | null> {
  const pass = bearer(request) ?? cookie(request, PASS);
  return pass && (await passIsGood(accounts.secret, pass, now)) ? pass : null;
}

async function route(request: Request, url: URL, accounts: AccountsConfig, currency: Currency | null, billing: Billing, deps: BillingDeps): Promise<Response> {
  const path = url.pathname;
  const now = deps.now();
  if (path === "/api/billing/webhooks/stripe" && request.method === "POST") return stripeWebhook(request, billing, now);
  if (path === "/api/billing/webhooks/revenuecat" && request.method === "POST") return revenueCatWebhook(request, billing, now);

  // The iPhone app sends its session in a header, and Apple takes its payments.
  const app = bearer(request);
  if (app && path !== "/api/pass" && path !== "/api/billing/refresh") return json({ error: "not found" }, 404);
  const token = app ?? cookie(request, SESSION);
  const session = async () => (token ? await new AccountStore(accounts.db).session(token, now) : null);
  /** Reading a session can extend it, and then its cookie has to be extended too. */
  const extend = (res: Response, extended: boolean | undefined) => {
    if (extended && !app) res.headers.append("set-cookie", sessionCookie(token!));
    return res;
  };

  if (path === "/api/billing/return" && request.method === "GET") {
    const who = await session();
    return extend(await checkoutReturn(url, who?.userId ?? null, billing, deps.log, now), who?.extended);
  }
  if (request.method !== "POST" || !["/api/pass", "/api/billing/checkout", "/api/billing/portal", "/api/billing/refresh", "/api/billing/withdraw"].includes(path)) {
    return json({ error: "not found" }, 404);
  }

  const text = await readText(request, MAX_BODY);
  if (text === null) return json({ error: "too large" }, 413);
  let body: Record<string, unknown> = {};
  try {
    if (text) body = Object(JSON.parse(text)) as Record<string, unknown>;
  } catch {
    return json({ error: "bad request" }, 400);
  }
  // A purchase record stands on its own: no cookie is read, so where it comes from doesn't matter.
  if (path === "/api/pass" && typeof body.transaction === "string") return applePass(body.transaction, accounts, billing, deps, now);

  if (!app && request.headers.get("origin") !== url.origin) return json({ error: "wrong origin" }, 403);
  const who = await session();
  if (!who) return json({ error: "signed out" }, 401);
  return extend(await signedIn(path, body, who.userId, app !== null, currency, accounts, billing, now, deps.waitUntil), who.extended);
}

async function signedIn(path: string, body: Record<string, unknown>, userId: string, app: boolean, currency: Currency | null, accounts: AccountsConfig, billing: Billing, now: number, waitUntil: BillingDeps["waitUntil"]): Promise<Response> {
  if (path === "/api/billing/refresh") {
    // RevenueCat's limit is shared by everyone, so nobody gets to ask in a loop.
    if (await billing.store.takeTurn(userId, "refresh_at", REFRESH_SECONDS, now)) await billing.refresh(userId, now);
    return json({ access: (await billing.access(userId, now)).until !== null });
  }
  if (path === "/api/pass") {
    const { until } = await billing.access(userId, now);
    if (until === null) return json({ error: "subscription needed" }, 402, app ? [] : [passCookie("", 0)]);
    const { pass, expiresAt } = await makePass(accounts.secret, until, now);
    if (app) return json({ pass, expiresAt });
    return json({ expiresAt }, 200, [passCookie(pass, expiresAt - now)]);
  }
  if (!billing.stripe) return json({ error: "not for sale here" }, 503);
  if (path === "/api/billing/portal") {
    const customer = await billing.store.stripeCustomer(userId);
    return customer ? json({ url: await billing.stripe.portal(customer) }) : json({ error: "no web subscription" }, 404);
  }
  const plan = body.plan;
  const withdrawing = path === "/api/billing/withdraw";
  if (!withdrawing && plan !== "monthly" && plan !== "yearly") return json({ error: "bad request" }, 400);
  // Before anything is asked of Stripe: before the website opens, or once sales are stopped, nobody can buy there.
  if (!withdrawing && !accounts.selling) return json({ error: "not on sale" }, 403);
  // One at a time, or two taps could leave two pages open that can both be paid.
  if (!(await billing.store.takeTurn(userId, "checkout_at", CHECKOUT_SECONDS, now))) return json({ error: "already opening" }, 429);
  try {
    if (withdrawing) {
      const work = billing.withdraw(userId, now);
      waitUntil(work.catch(() => {}));
      const done = await work;
      return done ? json(done, 200, [passCookie("", 0)]) : json({ error: "nothing to withdraw from" }, 409);
    }
    return await checkout(userId, plan as Plan, currency, { trial: body.trial === true, currency: body.currency, amount: body.amount }, billing, billing.stripe, now);
  } finally {
    await billing.store.endTurn(userId, "checkout_at", now);
  }
}

async function applePass(transaction: string, accounts: AccountsConfig, billing: Billing, deps: BillingDeps, now: number): Promise<Response> {
  let subscription;
  try {
    subscription = await appleSubscription(transaction, now, deps.appleRoot);
  } catch {
    return json({ error: "not a purchase record" }, 400);
  }
  if (!subscription) return json({ error: "subscription needed" }, 402);
  // A copied record works for anyone who has it, so there is a limit to how many it can serve.
  if ((await billing.store.countApplePass(subscription.originalTransactionId, now)) > APPLE_PASSES_A_DAY) return json({ error: "too many devices" }, 429);
  return json(await makePass(accounts.secret, subscription.accessUntil, now));
}

/** `promised` is what the page said: whether the first days are free, and the price. */
async function checkout(userId: string, plan: Plan, currency: Currency | null, promised: { trial: boolean; currency: unknown; amount: unknown }, billing: Billing, stripe: NonNullable<Billing["stripe"]>, now: number): Promise<Response> {
  // Asked fresh, so a purchase made on iPhone a moment ago isn't paid for twice.
  await billing.refresh(userId, now);
  const taken = async () => (await billing.access(userId, now)).until !== null;
  if (await taken()) return json({ error: "already subscribed" }, 409);
  // Its store is still trying to get paid, so a second one could be charged beside it. The page sends
  // them to the payment to fix.
  if ((await billing.store.subscriptions(userId)).some((s) => billing.failing(s, now))) return json({ error: "a payment is failing" }, 409);

  const known = await billing.store.stripeCustomer(userId);
  let customer = known !== null && (await stripe.customerExists(known)) ? known : null;
  let unpaid: string[] = [];
  if (customer) {
    await stripe.expireOpenSessions(customer);
    const found = await stripe.subscriptions(customer);
    const paid = found.find(isGood);
    if (paid) {
      // Paid for, but the news never reached us.
      await billing.complete(userId, paid.id, now);
      if (await taken()) return json({ error: "already subscribed" }, 409);
      throw new Error("Stripe has a subscription that RevenueCat doesn't");
    }
    if (found.some((s) => isFailing(s) && s.cancelAt === null)) return json({ error: "a payment is failing" }, 409);
    unpaid = found.map((s) => s.id);
  }
  // Only now, so that someone who has paid gets in from anywhere.
  if (!currency) return json({ error: "not sold here" }, 403);
  if (promised.currency !== currency || promised.amount !== PRICES[currency][plan]) return json({ error: "the price is different" }, 409);
  const trial = !(await billing.store.trialUsed(userId));
  // Used since the page was drawn, perhaps on an iPhone: nobody who was told "free" gets a page that charges today.
  if (promised.trial && !trial) return json({ error: "trial already used" }, 409);
  // One they have cancelled, or never finished paying for, could otherwise still be charged beside the new one.
  for (const id of unpaid) await stripe.cancel(id);
  if (!customer) {
    customer = await stripe.createCustomer(userId, known);
    await billing.store.keepStripeCustomer(userId, customer);
  }
  const page = await stripe.checkout({ userId, customer, plan, currency, trial });
  if (!(await billing.store.exists(userId))) {
    // Deleted or joined to another account while this was opening: nobody could use what it sells.
    await stripe.expireOpenSessions(customer);
    return json({ error: "signed out" }, 401);
  }
  return json({ url: page });
}

/** Where Stripe sends people after paying. The webhook does the same work if this doesn't get to. */
async function checkoutReturn(url: URL, userId: string | null, billing: Billing, log: Log, now: number): Promise<Response> {
  let result = "checking";
  try {
    const id = url.searchParams.get("session_id") ?? "";
    if (billing.stripe && userId && /^cs_\w{1,250}$/.test(id)) {
      const session = await billing.stripe.session(id);
      if (billing.stripe.ours(session) && session.userId === userId && session.status === "complete" && session.subscription) {
        await billing.complete(userId, session.subscription, now, session.country);
      }
    }
  } catch (err) {
    fail(log, "checkout_return_failed", url.pathname, err);
  }
  // Whatever went wrong above, the webhook may already have done it.
  if (userId && (await billing.access(userId, now)).until !== null) result = "done";
  return redirect(`/?subscribe=${result}`);
}

async function stripeWebhook(request: Request, billing: Billing, now: number): Promise<Response> {
  if (!billing.stripe) return json({ error: "not set up" }, 503);
  const body = await readText(request, MAX_WEBHOOK);
  const news = body === null ? null : await billing.stripe.webhookNews(request, body, now);
  if (!news) return json({ error: "not from Stripe" }, 400);
  // Anything that fails is a 503, and Stripe sends it again.
  if (news !== "other") await billing.hear(news, now);
  return json({ received: true });
}

async function revenueCatWebhook(request: Request, billing: Billing, now: number): Promise<Response> {
  const { revenueCat } = billing.config;
  if (!revenueCat) return json({ error: "not set up" }, 503);
  const body = await readText(request, MAX_WEBHOOK);
  const changed = body === null ? null : await webhookCustomers(revenueCat, request, body, now);
  if (!changed) return json({ error: "not from RevenueCat" }, 400);
  // Ids that aren't accounts belong to iPhones nobody has signed in on, or to deleted accounts.
  const accounts: string[] = [];
  for (const id of changed.ids) if (await billing.store.exists(id)) accounts.push(id);
  for (const id of accounts) await billing.refresh(id, now, { movedAway: changed.movedFrom.includes(id) });
  // Last, as an email that fails must not keep anyone from their subscription.
  const told = await Promise.allSettled(accounts.map((id) => billing.notify(id, now)));
  for (const t of told) if (t.status === "rejected") throw t.reason;
  return json({ received: true });
}
