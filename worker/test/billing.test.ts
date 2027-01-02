import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountStore } from "../src/accounts/store";
import { handleAccounts } from "../src/accounts/routes";
import { APPLE_ROOT } from "../src/billing/apple";
import type { BillingEnv } from "../src/billing/config";
import { runJobs } from "../src/billing/jobs";
import { accountHooks, handleBilling } from "../src/billing/routes";
import { frontDoor } from "../src/front-door";
import { BillingStore } from "../src/billing/store";
import { PRICES } from "../../shared/src/prices";
import { appStore } from "./apple-signing";
import { testD1 } from "./d1";

const ORIGIN = "https://tiny-transit.example";
/** Not the address in the request, which `wrangler dev` changes. */
const SERVER = "http://anna.localhost:8787";
const NOW = 1_800_000_000;
const HOUR = 3_600;
const DAY = 86_400;
const iso = (s: number) => new Date(s * 1000).toISOString();

type Purchase = Record<string, unknown>;
interface Sub { metadata?: Record<string, string>; id: string; status: string; created: number; product: string; customer: string; currency?: string; start?: number; end?: number; trialEnd?: number | null; cancelAt?: number | null; ended?: number; reason?: string }

let d1: ReturnType<typeof testD1>;
let env: BillingEnv;
let now: number;
/** Milliseconds, moving on a little at every look. */
let ticks: number;
let userId: string;
let token: string;
/** RevenueCat and Stripe, played by the test. */
let rc: { customers: Map<string, Record<string, Purchase>>; posted: { user: string; subscription: string }[]; down: boolean; busy: number; deleted: string[]; onPost: (user: string) => Promise<void> | void; onRead: (user: string) => Promise<void> | void; stripeName: string };
let stripe: { subs: Sub[]; sessions: Record<string, unknown>[]; expired: string[]; calls: { method: string; path: string; form: URLSearchParams; headers: Headers }[]; customers: number; gone: Set<string>; down: boolean; onExpire: () => Promise<void> | void; amounts: Record<string, object>; invoices: { subscription: string; created: number; amount_paid: number; pays: string }[]; refunds: string[]; stuck: string; charges: Record<string, { refunded: boolean; payment_intent: string }>; managed: "refused" | { enabled: boolean } | null };
let mail: { sent: { subject: string; text: string }[]; down: boolean; keys: Set<string> };
/** What the Worker finishes after its answer. */
const after: Promise<unknown>[] = [];

const paid = (over: Purchase = {}): Purchase => ({
  store: "stripe", is_sandbox: true, period_type: "normal", purchase_date: iso(now - DAY), expires_date: iso(now + 29 * DAY),
  billing_issues_detected_at: null, unsubscribe_detected_at: null, refunded_at: null, ...over,
});

/** What Stripe would say of a purchase that a test only gave to RevenueCat, which goes by the same dates. */
const stripeSays = (customer: string): Sub[] => {
  const user = d1.sqlite.prepare("SELECT id FROM users WHERE stripe_customer = ?").get(customer) as { id: string } | undefined;
  return Object.entries(rc.customers.get(user?.id ?? "") ?? {}).filter(([, p]) => p.store === "stripe").map(([key, p]) => {
    const [start, end] = [p.purchase_date, p.expires_date].map((at) => Date.parse(at as string) / 1000) as [number, number];
    const trial = p.period_type === "trial";
    const over = p.unsubscribe_detected_at && end <= now;
    return { id: `sub_${key}`, status: over ? "canceled" : trial ? "trialing" : "active", created: start, product: key.split(" ")[1]!, customer, start, end, trialEnd: trial ? end : null, cancelAt: p.unsubscribe_detected_at ? end : null, ...(over ? { ended: end } : {}) };
  });
};
const describeSub = (s: Sub) => {
  const like = stripeSays(s.customer).find((other) => other.product === s.product);
  const start = s.start ?? like?.start ?? s.created;
  const end = s.end ?? like?.end ?? start + 30 * DAY;
  const running = s.status === "trialing" || s.status === "active";
  const status = running && like && s.start === undefined ? like.status : s.status;
  return {
    id: s.id, status, created: s.created, metadata: s.metadata ?? { app: "tinytransit", app_user_id: userId, server: SERVER }, currency: s.currency ?? "usd", trial_end: s.trialEnd ?? (status === "trialing" ? end : null), cancel_at: s.cancelAt ?? (s.start === undefined ? like?.cancelAt : null) ?? null,
    ended_at: s.ended ?? null, cancellation_details: { reason: s.reason ?? null },
    items: { data: [{ current_period_start: start, current_period_end: end, price: { id: `price_${s.product}`, product: `prod_${s.product}`, lookup_key: s.product } }] },
  };
};

/** The pauses before asking RevenueCat again. */
const waited: number[] = [];
/** Requests to others, which Cloudflare limits. */
let asked = 0;
const fakeFetch = (async (input: string, init: RequestInit = {}) => {
  asked++;
  const url = new URL(String(input));
  const method = init.method ?? "GET";
  const headers = new Headers(init.headers);
  const path = url.pathname.replace("/v1", "");
  if (url.hostname === "api.revenuecat.com") {
    if (rc.down) return new Response("", { status: 503 });
    if (path === "/receipts") {
      expect(headers.get("x-platform")).toBe("stripe");
      expect(headers.get("authorization")).toBe("Bearer strp_public");
      const { app_user_id, fetch_token } = JSON.parse(String(init.body)) as { app_user_id: string; fetch_token: string };
      if (rc.busy > 0) {
        rc.busy--;
        return Response.json({ code: 7638 }, { status: 429 });
      }
      rc.posted.push({ user: app_user_id, subscription: fetch_token });
      await rc.onPost(app_user_id);
      return Response.json({});
    }
    const id = decodeURIComponent(path.replace("/subscribers/", ""));
    if (method === "DELETE") {
      rc.deleted.push(id);
      return Response.json({});
    }
    // Apple's purchases go by our product id, and Stripe's by an id that Stripe made up.
    const subscriptions = Object.fromEntries(Object.entries(rc.customers.get(id) ?? {}).map(([key, p]) => [p.store === "stripe" ? `${rc.stripeName}_${key.split(" ")[1]}` : key.split(" ")[1]!, p]));
    await rc.onRead(id);
    return Response.json({ subscriber: { subscriptions } });
  }
  if (url.hostname === "api.resend.com") {
    expect(headers.get("authorization")).toBe("Bearer re_1");
    const { from, to, subject, text } = JSON.parse(String(init.body)) as Record<string, string>;
    expect([from, String(to)]).toEqual(["Tiny Transit <tinytransit@ethanasm.me>", "rider@example.com"]);
    if (mail.down) return new Response("rider@example.com", { status: 500 });
    // Resend sends nothing for a key it has seen today.
    if (mail.keys.has(headers.get("idempotency-key")!)) return Response.json({ id: "1" });
    mail.keys.add(headers.get("idempotency-key")!);
    mail.sent.push({ subject: subject!, text: text! });
    return Response.json({ id: "1" });
  }
  expect(url.hostname).toBe("api.stripe.com");
  expect(headers.get("authorization")).toBe(`Bearer ${env.STRIPE_SECRET_KEY}`);
  if (stripe.down) return Response.json({ error: { type: "api_error" } }, { status: 500 });
  const form = method === "GET" ? url.searchParams : new URLSearchParams(String(init.body ?? ""));
  stripe.calls.push({ method, path, form, headers });
  if (method === "POST" && path === "/customers") return Response.json({ id: `cus_${++stripe.customers}` });
  if (path.startsWith("/customers/")) {
    const id = path.slice(11);
    return Response.json(stripe.gone.has(id) ? { id, deleted: true } : { id });
  }
  if (path === "/prices") {
    const keys = [...form].filter(([k]) => k.startsWith("lookup_keys[")).map(([, key]) => key);
    return Response.json({ data: keys.map((key) => {
      const plan = key === "tinytransit_yearly" ? "yearly" as const : "monthly" as const;
      const options = Object.fromEntries((Object.keys(PRICES) as (keyof typeof PRICES)[]).map((c) => [c, { unit_amount: PRICES[c][plan], tax_behavior: c === "usd" ? "exclusive" : "inclusive", ...stripe.amounts[c] }]));
      return { id: `price_${key}`, product: `prod_${key}`, lookup_key: key, currency: "usd", ...options.usd, ...(form.get("expand[]") === "data.currency_options" ? { currency_options: options } : {}) };
    }) });
  }
  if (path === "/invoices") {
    expect(form.get("expand[]")).toBe("data.payments");
    // Newest first.
    return Response.json({ data: stripe.invoices.filter((i) => i.subscription === form.get("subscription")).slice(0, 1).map((i) => ({
      created: i.created, amount_paid: i.amount_paid, payments: { data: i.amount_paid ? [{ status: "canceled", payment: { type: "payment_intent", payment_intent: "pi_failed" } }, { status: "paid", payment: { type: "payment_intent", payment_intent: i.pays } }] : [] },
    })) });
  }
  if (path === "/charges") return Response.json({ data: [{ status: "failed", refunded: false }, ...Object.values(stripe.charges).filter((c) => c.payment_intent === form.get("payment_intent")).map((c) => ({ status: "succeeded", ...c }))] });
  if (path.startsWith("/charges/")) return Response.json(stripe.charges[path.slice(9)]);
  if (path === "/refunds") {
    const id = form.get("payment_intent")!;
    if (stripe.refunds.includes(id)) return Response.json({ error: { code: "charge_already_refunded" } }, { status: 400 });
    stripe.refunds.push(id);
    return Response.json({});
  }
  if (path === "/subscriptions") {
    const all = form.get("status") === "all";
    const mine = stripe.subs.filter((s) => s.customer === form.get("customer") && (all || s.status !== "canceled"));
    return Response.json({ data: (mine.length || !all ? mine : stripeSays(form.get("customer")!)).map(describeSub) });
  }
  if (path.startsWith("/subscriptions/")) {
    const known = stripe.subs.find((s) => s.id === path.slice(15));
    if (method === "GET" && known) return Response.json(describeSub(known));
    const sub = known?.status === "canceled" ? undefined : known;
    if (!sub) return Response.json({ error: { code: "resource_missing" } }, { status: 404 });

    if (stripe.stuck === sub.id) return Response.json({ error: { type: "api_error" } }, { status: 500 });
    sub.status = "canceled";
    return Response.json({});
  }
  if (path.endsWith("/expire")) {
    await stripe.onExpire();
    stripe.expired.push(path.split("/")[3]!);
    return Response.json({});
  }
  if (path === "/checkout/sessions" && method === "GET") {
    const wanted = form.get("subscription");
    const found = stripe.sessions.filter((s) => (wanted ? s.subscription === wanted : s.status === "open"));
    // One that a test says nothing about has gone through.
    return Response.json({ data: wanted && !found.length ? [{ id: "cs_test_done", status: "complete", subscription: wanted }] : found });
  }
  if (path === "/checkout/sessions" && stripe.managed === "refused" && form.has("managed_payments[enabled]")) return Response.json({ error: { type: "invalid_request_error" } }, { status: 400 });
  if (path === "/checkout/sessions") return Response.json({ id: "cs_test_new", managed_payments: stripe.managed, url: "https://checkout.stripe.com/c/new", status: "open" });
  if (path === "/billing_portal/sessions") return Response.json({ url: "https://billing.stripe.com/p/1" });
  const session = stripe.sessions.find((s) => path === `/checkout/sessions/${s.id as string}`);
  return session ? Response.json(session) : Response.json({ error: { code: "resource_missing" } }, { status: 404 });
}) as unknown as typeof fetch;

async function send(path: string, init: RequestInit = {}, cookies = `__Host-tt-session=${token}`, appleRoot?: string): Promise<Response> {
  const headers = new Headers(init.headers);
  if (cookies) headers.set("cookie", cookies);
  const request = new Request(`${ORIGIN}${path}`, { ...init, headers });
  const deps = { waitUntil: (work: Promise<unknown>) => void after.push(work), wait: (ms: number) => new Promise<void>((done) => setTimeout(done, 1, waited.push(ms))), fetch: fakeFetch, now: () => now, clock: () => now * 1000 + ticks++, ...(appleRoot ? { appleRoot } : {}) };
  const res = (await handleAccounts(request, env, { ...deps, ...accountHooks(env, deps) })) ?? (await handleBilling(request, env, deps));
  await Promise.allSettled(after.splice(0));
  return res ?? new Response("open", { headers: { "x-open": "1" } });
}
/** What the cron trigger runs. */
const jobs = () => runJobs(env, { waitUntil: (work) => void after.push(work), wait: async () => {}, fetch: fakeFetch, now: () => now, clock: () => now * 1000 + ticks++ });
/** A checkout says the US price unless told otherwise, as our page would. */
const post = (path: string, body: { plan?: string; [k: string]: unknown } = {}, cookies?: string, country?: string) => {
  const shown = path === "/api/billing/checkout" ? { currency: "usd", amount: PRICES.usd[body.plan as "monthly"], ...body } : body;
  return send(path, { method: "POST", body: JSON.stringify(shown), headers: { origin: ORIGIN, ...(country ? { "cf-ipcountry": country } : {}) } }, cookies);
};
const passOf = (res: Response) => res.headers.getSetCookie().find((c) => c.startsWith("__Host-tt-pass="))?.split(";")[0];
const hasAccess = async () => ((await (await send("/api/account")).json()) as { access: boolean }).access;
const account = async () => (await (await send("/api/account")).json()) as { access: boolean; free: boolean; trialUsed: boolean; canSubscribe: boolean; subscriptions: Record<string, unknown>[] };
/** Asks RevenueCat again now, then says whether the account has access. */
const look = async () => {
  d1.sqlite.exec("UPDATE users SET refresh_at = NULL");
  expect((await post("/api/billing/refresh")).status).toBe(200);
  return hasAccess();
};
const setPurchase = (product: string, p: Purchase, user = userId) => {
  // Nobody buys on the website without being a customer of Stripe's.
  if (p.store === "stripe") d1.sqlite.prepare("UPDATE users SET stripe_customer = COALESCE(stripe_customer, ?1) WHERE id = ?1").run(user);
  rc.customers.set(user, { ...rc.customers.get(user), [`${p.store as string} ${product}`]: p });
};

async function person(subject: string, provider: "google" | "apple" = "google") {
  const store = new AccountStore(d1.db);
  const made = await store.signIn({ provider, subject, email: null, trustedEmail: null, appleToken: null }, null, now);
  return { id: made.userId, token: await store.startSession(made.userId, now) };
}

async function rcWebhook(event: object, o: { auth?: string; secret?: string; at?: number } = {}) {
  const body = JSON.stringify({ event });
  const at = o.at ?? now;
  const v1 = createHmac("sha256", o.secret ?? "rc-signing").update(`${at}.${body}`).digest("hex");
  return send("/api/billing/webhooks/revenuecat", { method: "POST", body, headers: { authorization: o.auth ?? "rc-auth", "x-revenuecat-webhook-signature": `t=${at},v1=${v1}` } }, "");
}
async function stripeWebhook(event: object, o: { secret?: string; at?: number } = {}) {
  const body = JSON.stringify(event);
  const at = o.at ?? now;
  const v1 = createHmac("sha256", o.secret ?? "whsec_1").update(`${at}.${body}`).digest("hex");
  return send("/api/billing/webhooks/stripe", { method: "POST", body, headers: { "stripe-signature": `t=${at},v1=${"0".repeat(64)},v1=${v1}` } }, "");
}
const bought = (over: Partial<Sub> = {}): Sub => ({ id: "sub_1", status: "trialing", created: now - DAY, product: "tinytransit_monthly", customer: "cus_1", ...over });
/** What Stripe sends when a subscription starts, changes or ends. */
const event = (over: object = {}, what = "created") => ({ type: `customer.subscription.${what}`, data: { object: { ...describeSub(stripe.subs[0] ?? bought()), ...over } } });
const session = (over: object = {}) => ({ id: "cs_test_1", status: "complete", subscription: "sub_1", metadata: { app: "tinytransit", app_user_id: userId, server: SERVER }, ...over });

beforeEach(async () => {
  d1 = testD1();
  now = NOW;
  env = {
    BILLING_MODE: "test", TEST_PEOPLE: "*", ACCOUNTS: d1.db, ACCOUNTS_SECRET: "s".repeat(32),
    STRIPE_SECRET_KEY: "rk_test_1", STRIPE_WEBHOOK_SECRET: "whsec_1", STRIPE_PORTAL_CONFIGURATION: "bpc_1", BILLING_SERVER: SERVER,
    REVENUECAT_SECRET_KEY: "sk_1", REVENUECAT_STRIPE_PUBLIC_KEY: "strp_public", REVENUECAT_WEBHOOK_AUTH: "rc-auth", REVENUECAT_WEBHOOK_SIGNING_SECRET: "rc-signing",
  };
  rc = { customers: new Map(), posted: [], down: false, busy: 0, deleted: [], onPost: () => {}, onRead: () => {}, stripeName: "prod" };
  ticks = 0;
  waited.length = 0;
  mail = { sent: [], down: false, keys: new Set() };
  stripe = { subs: [], sessions: [], expired: [], calls: [], customers: 0, gone: new Set(), down: false, onExpire: () => {}, amounts: {}, invoices: [], refunds: [], stuck: "", charges: {}, managed: { enabled: true } };
  vi.spyOn(console, "error").mockImplementation(() => {});
  ({ id: userId, token } = await person("g1"));
});
afterEach(() => vi.restoreAllMocks());

describe("switched off", () => {
  it("leaves the live data open and every payment route alone", async () => {
    for (const mode of [undefined, "", "off"]) {
      env.BILLING_MODE = mode;
      for (const path of ["/api/snapshot", "/api/sf-vehicles?buses=1", "/api/pass", "/api/billing/checkout", "/api/billing/webhooks/stripe"]) {
        expect((await send(path)).headers.get("x-open"), path).toBe("1");
      }
    }
    expect((await handleBilling(new Request(`${ORIGIN}/api/snapshot`), {}))).toBeNull();
  });
});

describe("the list of people who get in free", () => {
  const trust = (email: string | null) => d1.sqlite.prepare("UPDATE identities SET email = ?1, trusted_email = ?1 WHERE user_id = ?2").run(email, userId);
  it("opens everything for a verified address on it, and never sells to them", async () => {
    env.FREE_PEOPLE = "other@example.com, Rider@Example.com";
    trust("rider@example.com");
    expect(await account()).toMatchObject({ access: true, free: true, subscriptions: [], trialUsed: false });
    expect((await send("/api/snapshot", {}, passOf(await post("/api/pass"))!)).headers.get("x-open")).toBe("1");
    expect((await post("/api/billing/checkout", { plan: "monthly", trial: true })).status).toBe(409);
    expect(stripe.sessions).toEqual([]);
    env.FREE_PEOPLE = "other@example.com";
    expect(await account()).toMatchObject({ access: false, free: false });
    expect((await post("/api/pass")).status).toBe(402);
  });
  it("marks them in the count of sign-ins", async () => {
    const isFree = () => accountHooks(env, { fetch: fakeFetch, now: () => now }).isFree(userId);
    trust("rider@example.com");
    expect(await isFree()).toBe(false);
    env.FREE_PEOPLE = "rider@example.com";
    expect(await isFree()).toBe(true);
    // Then nobody can say, which isn't the same as no.
    env.FREE_PEOPLE = "not an address";
    await expect(isFree()).rejects.toThrow();
  });
  it("knows a test account before and after the website opens", async () => {
    const isTester = () => accountHooks(env, { fetch: fakeFetch, now: () => now }).isTester(userId);
    trust("rider@example.com");
    env.BILLING_MODE = "live";
    env.STRIPE_SECRET_KEY = "rk_live_1";
    expect(await isTester()).toBe(false);
    env.SIGN_IN_PEOPLE = "Rider@example.com";
    for (const open of [undefined, "on"]) {
      env.SITE_OPEN = open;
      expect(await isTester(), String(open)).toBe(true);
    }
    env.SIGN_IN_PEOPLE = "other@example.com";
    expect(await isTester()).toBe(false);
    expect(console.error).not.toHaveBeenCalled();
    // A list that can't be read says so, and counts them.
    env.SIGN_IN_PEOPLE = "not an address";
    expect(await isTester()).toBe(false);
    expect(vi.mocked(console.error).mock.calls).toEqual([['{"event":"sign_in_people_misconfigured"}']]);
  });
  it("counts for nobody else", async () => {
    env.FREE_PEOPLE = "rider@example.com";
    for (const email of ["x@privaterelay.appleid.com", "arider@example.com", null]) {
      trust(email);
      expect(await account(), String(email)).toMatchObject({ access: false, free: false });
    }
    // Shown to them, but not vouched for by the provider.
    d1.sqlite.prepare("UPDATE identities SET email = 'rider@example.com', trusted_email = NULL WHERE user_id = ?").run(userId);
    expect(await account()).toMatchObject({ access: false, free: false });
  });
  it("counts for nobody when it is broken, and says so without the addresses", async () => {
    trust("rider@example.com");
    for (const [list, broken] of [[undefined, false], ["rider@example.com other@example.com", true], ["rider@example.com,,", true], ["*", true]] as const) {
      env.FREE_PEOPLE = list;
      const log = vi.mocked(console.error);
      log.mockClear();
      expect(await account(), String(list)).toMatchObject({ access: false, free: false });
      const lines = log.mock.calls.map(([line]) => String(line));
      expect(lines.some((l) => l.includes("free_people_misconfigured")), String(list)).toBe(broken);
      expect(lines.join()).not.toContain("example.com");
    }
  });
});

describe("the live website's front page", () => {
  const files: string[] = [];
  const assets = { fetch: async (r: Request) => {
    const path = new URL(r.url).pathname;
    files.push(path);
    return new Response(path === "/closed" ? "<h1>Not open yet</h1><!-- said -->" : path === "/open" ? "<html><!-- said -->Not sold on our website in your country yet. $1.99 $19.99 Plus tax where it applies" : `file ${path}`, { headers: { etag: "x", "content-type": "text/html" } });
  } };
  const get = async (path: string, cookie = `__Host-tt-session=${token}`, method = "GET", country = "US") => {
    const deps = { fetch: fakeFetch, now: () => now, clock: () => now * 1000 + ticks++, wait: async () => {}, waitUntil: () => {} };
    return await frontDoor(new Request(ORIGIN + path, { method, headers: { "cf-ipcountry": country, ...(cookie ? { cookie } : {}) } }), { ...env, ASSETS: assets }, (line) => console.error(line), deps);
  };
  beforeEach(() => {
    files.length = 0;
    env.BILLING_MODE = "live";
    env.STRIPE_SECRET_KEY = "rk_live_1";
    env.FREE_PEOPLE = "rider@example.com";
    d1.sqlite.exec("UPDATE identities SET trusted_email = 'rider@example.com'");
  });
  it("shows the map's page only to someone with access", async () => {
    expect(await get("/?from=castro")).toBeNull();
    for (const cookie of ["", "__Host-tt-session=made-up"]) {
      const res = (await get("/?from=castro", cookie))!;
      expect(await res.text()).toBe("<h1>Not open yet</h1>");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.has("etag")).toBe(false);
    }
    // Taken off the list.
    env.FREE_PEOPLE = "other@example.com";
    expect(await (await get("/"))!.text()).toContain("Not open yet");
  });
  it("closes the live data and the checkout to everyone else, and tells the page", async () => {
    expect((await send("/api/snapshot", {}, "")).status).toBe(402);
    expect((await send("/api/sf-vehicles?buses=1", {}, "")).status).toBe(402);
    expect(await account()).toMatchObject({ open: false, access: true, free: true, canSubscribe: false });
    env.FREE_PEOPLE = "";
    expect((await post("/api/pass")).status).toBe(402);
    expect((await post("/api/billing/checkout", { plan: "yearly", trial: true }, undefined, "US")).status).toBe(403);
    expect(stripe.calls).toEqual([]);
  });
  it("shows someone who can only sign in the plans page, with nothing free and nothing for sale", async () => {
    env.FREE_PEOPLE = "other@example.com";
    env.SIGN_IN_PEOPLE = "Rider@example.com";
    expect(await get("/")).toBeNull();
    const said = await account();
    expect(said).toMatchObject({ access: false, free: false, canSubscribe: false, selling: false, currency: null });
    // Or the page would go back to the front page.
    expect(said).not.toHaveProperty("open");
    expect((await post("/api/pass")).status).toBe(402);
    expect((await send("/api/snapshot")).status).toBe(402);
    expect((await post("/api/billing/checkout", { plan: "yearly", trial: true }, undefined, "US")).status).toBe(403);
    expect(stripe.calls).toEqual([]);
    // Apple's test money, spent in TestFlight.
    setPurchase("tinytransit_yearly", paid({ store: "app_store", is_sandbox: true }));
    now += DAY + 1;
    await post("/api/billing/refresh");
    expect(await account()).toMatchObject({ access: false, free: false, subscriptions: [{ store: "app_store" }] });
    expect((await post("/api/pass")).status).toBe(402);
    // Taken off both lists, and with nothing bought.
    rc.customers.clear();
    d1.sqlite.exec("DELETE FROM subscriptions");
    env.SIGN_IN_PEOPLE = "other@example.com";
    expect(await (await get("/"))!.text()).toContain("Not open yet");
    expect(await account()).toMatchObject({ open: false, access: false });
  });
  it("stays closed when the accounts can't be read", async () => {
    env.ACCOUNTS = undefined;
    expect(await (await get("/"))!.text()).toContain("Not open yet");
  });
  it("says how the sign-in went, in its own words", async () => {
    expect(await (await get("/?signin=uninvited", ""))!.text()).toContain("isn’t on the invited list");
    for (const said of ["constructor", "<script>", "new"]) expect(await (await get(`/?signin=${encodeURIComponent(said)}`, ""))!.text()).toBe("<h1>Not open yet</h1>");
  });
  it("replaces the service worker, which would keep showing the old page", async () => {
    expect(await (await get("/sw.js", ""))!.text()).toBe("file /closed-sw.js");
    expect(await (await get("/sw.js"))!.text()).toBe("file /closed-sw.js");
  });
  it("keeps the open site's front page to /, so nobody finds it early", async () => {
    for (const open of [undefined, "on"]) {
      env.SITE_OPEN = open;
      for (const path of ["/open", "/open.html"]) expect((await get(path, ""))!.headers.get("location")).toBe(`${ORIGIN}/`);
    }
    expect(files).toEqual([]);
  });
  it("offers a stranger to sign in once the site is open, at the price where they are", async () => {
    env.SITE_OPEN = "on";
    const from = async (path: string, country: string) => await (await get(path, "", "GET", country))!.text();
    expect(await from("/", "US")).toBe("<html>Not sold on our website in your country yet. $1.99 $19.99 Plus tax where it applies");
    expect(await from("/", "JP")).toContain("<html data-unsold>");
    expect(await from("/?signin=expired", "US")).toContain("took too long");
    env.WEB_SALES = "off";
    expect(await from("/", "US")).toContain("<html data-unsold>");
    expect(await from("/", "US")).toContain("aren’t on sale here right now");
    expect(await from("/", "US")).not.toContain("in your country");
    // What it replaces has to be on the real page.
    expect(readFileSync(new URL("../../web/public/open.html", import.meta.url), "utf8")).toContain('class="unsold">Not sold on our website in your country yet.');
    env.WEB_SALES = "on";
    env.BILLING_MODE = "test";
    env.STRIPE_SECRET_KEY = "rk_test_1";
    expect(await from("/", "DE")).toBe("<html>Not sold on our website in your country yet. €2.49 €22.99 VAT included");
    expect(await from("/?signin=uninvited", "US")).toContain("can’t sign in here");
  });
  it("gives a Metro Board screen its page only while that is on, closed or open", async () => {
    expect(await get("/?board", "")).not.toBeNull();
    env.METRO_BOARD = "on";
    for (const site of [undefined, "on"]) {
      env.SITE_OPEN = site;
      for (const path of ["/?board", "/?board=pair"]) expect(await get(path, "")).toBeNull();
      expect(await get("/", "")).not.toBeNull();
    }
    env.SITE_OPEN = undefined;
    expect(await get("/sw.js?board", "")).not.toBeNull();
  });
  it("leaves other files alone, and steps aside once the site is open", async () => {
    for (const path of ["/about", "/privacy", "/terms", "/support", "/sf/manifest.json"]) expect(await get(path, "")).toBeNull();
    expect(await get("/", "", "POST")).toBeNull();
    expect(await (await get("/", "", "HEAD"))!.text()).toBe("");
    env.SITE_OPEN = "on";
    for (const path of ["/sw.js", "/?demo", "/?from=castro"]) expect(await get(path, "")).toBeNull();
    // Someone who is signed in has the map's page show them their plan or the map.
    for (const path of ["/", "/?signin=ok"]) expect(await get(path)).toBeNull();
    env = { ...env, SITE_OPEN: undefined, BILLING_MODE: undefined };
    for (const path of ["/", "/sw.js"]) expect(await get(path, "")).toBeNull();
  });
});

describe("live data", () => {
  it("is closed without a pass and open with one, and the bundled data stays open", async () => {
    expect((await send("/api/snapshot")).status).toBe(402);
    expect((await send("/api/sf-vehicles?buses=1")).status).toBe(402);
    for (const path of ["/api/static", "/", "/lidar/tile.webp"]) expect((await send(path)).headers.get("x-open")).toBe("1");
    setPurchase("tinytransit_monthly", paid());
    await look();
    const cookie = passOf(await post("/api/pass"))!;
    expect((await send("/api/snapshot", {}, cookie)).headers.get("x-open")).toBe("1");
    const bearer = { headers: { authorization: `Bearer ${cookie.split("=")[1]}` } };
    expect((await send("/api/sf-vehicles", bearer, "")).headers.get("x-open")).toBe("1");
    now += HOUR;
    expect((await send("/api/snapshot", {}, cookie)).status).toBe(402);
  });
  it("keeps the free map's data behind the pass until it is switched on, and then opens that alone", async () => {
    const free = ["/api/public/snapshot", "/api/public/sf-vehicles?buses=1", "/api/public/service"], paid = ["/api/snapshot", "/api/sf-vehicles?buses=1", "/api/bart-trains", "/api/muni-spacing", "/api/city-context"];
    for (const value of [undefined, "off", "true", "ON"]) {
      env.PUBLIC_MAP = value;
      for (const path of [...free, ...paid]) expect((await send(path)).status, `${path} ${value}`).toBe(402);
    }
    env.PUBLIC_MAP = "on";
    for (const path of free) expect((await send(path)).headers.get("x-open"), path).toBe("1");
    for (const path of paid) expect((await send(path)).status, path).toBe(402);
  });
  it("opens the free map's data to a pass while it is switched off", async () => {
    setPurchase("tinytransit_monthly", paid());
    await look();
    const cookie = passOf(await post("/api/pass"))!;
    expect((await send("/api/public/service", {}, cookie)).headers.get("x-open")).toBe("1");
  });
  it("refuses a pass that was changed", async () => {
    setPurchase("tinytransit_monthly", paid());
    await look();
    const [until, mac] = passOf(await post("/api/pass"))!.split("=")[1]!.split(".");
    for (const pass of [`${Number(until) + 1}.${mac}`, `${until}.`, `${until}`, `${until}.${mac}.x`, "x.y", `${until}.!!`]) {
      expect((await send("/api/snapshot", {}, `__Host-tt-pass=${pass}`)).status, pass).toBe(402);
    }
  });
  it("answers 503, not open, when switched on without its settings", async () => {
    env.ACCOUNTS = undefined;
    expect((await send("/api/snapshot")).status).toBe(503);
  });
  it("won't run with a key for the other mode", async () => {
    env.STRIPE_SECRET_KEY = "rk_live_1";
    expect((await post("/api/pass")).status).toBe(503);
  });
  it("never lasts past the subscription", async () => {
    setPurchase("tinytransit_monthly", paid({ expires_date: iso(now + 600), unsubscribe_detected_at: iso(now - 5) }));
    await look();
    expect(await (await post("/api/pass")).json()).toEqual({ expiresAt: now + 600 });
  });
  it("gives no pass to someone signed out, unpaid or on another site", async () => {
    expect((await post("/api/pass", {}, "")).status).toBe(401);
    expect((await post("/api/pass")).status).toBe(402);
    expect((await send("/api/pass", { method: "POST", headers: { origin: "https://pinpoints.example" } })).status).toBe(403);
    expect((await send("/api/pass", { method: "POST" })).status).toBe(403);
  });
  it("extends the session's cookie along with the session", async () => {
    d1.sqlite.exec("UPDATE users SET free = 1");
    now += 2 * DAY;
    expect((await post("/api/pass")).headers.getSetCookie().some((c) => c.startsWith(`__Host-tt-session=${token};`))).toBe(true);
    expect((await post("/api/pass")).headers.getSetCookie().some((c) => c.startsWith("__Host-tt-session="))).toBe(false);
  });
  it("gives the iPhone app its pass in the answer, for the session in its header", async () => {
    const app = { method: "POST", headers: { authorization: `Bearer ${token}` } };
    expect((await send("/api/pass", app, "")).status).toBe(402);
    setPurchase("tinytransit_monthly", paid({ store: "app_store" }));
    expect(await (await send("/api/billing/refresh", app, "")).json()).toEqual({ access: true });
    const res = await send("/api/pass", app, "");
    expect(res.headers.getSetCookie()).toEqual([]);
    const { pass, expiresAt } = (await res.json()) as { pass: string; expiresAt: number };
    expect(expiresAt).toBe(now + HOUR);
    expect((await send("/api/snapshot", { headers: { authorization: `Bearer ${pass}` } }, "")).headers.get("x-open")).toBe("1");
    // A wrong header isn't made good by a cookie, and the app can't open Stripe's pages.
    expect((await send("/api/pass", { ...app, headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    for (const path of ["checkout", "portal"]) expect((await send(`/api/billing/${path}`, app)).status).toBe(404);
  });
  it("drops the pass on signing out", async () => {
    expect(passOf(await post("/api/auth/sign-out"))).toBe("__Host-tt-pass=");
  });
  it("is open to an account marked free", async () => {
    d1.sqlite.exec("UPDATE users SET free = 1");
    expect((await post("/api/pass")).status).toBe(200);
    expect((await account()).free).toBe(true);
  });
});

describe("what RevenueCat says", () => {
  const see = async (p: Purchase, product = "tinytransit_monthly") => {
    rc.customers.delete(userId);
    setPurchase(product, p);
    return look();
  };
  it("counts only this app's products", async () => {
    expect(await see(paid(), "showbook_monthly")).toBe(false);
    expect(await see(paid(), "tinytransit_yearly")).toBe(true);
  });
  it("knows Stripe's purchases by product or price id", async () => {
    for (const name of ["price", "prod"]) {
      rc.stripeName = name;
      expect(await see(paid({ expires_date: iso(now + 60) }))).toBe(true);
    }
    rc.stripeName = "unknown";
    d1.sqlite.exec("DELETE FROM subscriptions");
    expect(await see(paid())).toBe(false);
  });
  it("keeps an iPhone subscription missing from the answer until its own end, and not past it", async () => {
    expect(await see(paid({ store: "app_store", unsubscribe_detected_at: iso(now) }))).toBe(true);
    rc.customers.set(userId, {});
    expect(await look()).toBe(true);
    now += 29 * DAY;
    expect(await look()).toBe(false);
  });
  it("keeps a missing one that lasts longer than another in the same store", async () => {
    await see(paid({ store: "app_store", expires_date: iso(now + 300 * DAY) }), "tinytransit_yearly");
    await see(paid({ store: "app_store" }));
    expect((await account()).subscriptions.map((s) => s.plan)).toEqual(["yearly"]);
  });
  it("doesn't open an account for test purchases in live, but lists Apple's", async () => {
    env.BILLING_MODE = "live";
    env.STRIPE_SECRET_KEY = "rk_live_1";
    expect(await see(paid({ store: "stripe" }))).toBe(false);
    expect(await see(paid({ store: "stripe", is_sandbox: false }))).toBe(true);
    d1.sqlite.exec("DELETE FROM subscriptions");
    expect(await see(paid({ store: "app_store", expires_date: iso(now + 900 * DAY) }))).toBe(false);
    expect((await account()).subscriptions).toMatchObject([{ store: "app_store", plan: "monthly" }]);
    expect((await post("/api/pass")).status).toBe(402);
    // Nor is there a payment to fix when Apple's test renewal fails, or a checkout to refuse.
    env.SITE_OPEN = "on";
    const failed = { store: "app_store", purchase_date: iso(now - 30 * DAY), expires_date: iso(now - HOUR), billing_issues_detected_at: iso(now - HOUR) };
    for (const [sandbox, status] of [[true, 200], [false, 409]] as const) {
      d1.sqlite.exec("DELETE FROM subscriptions");
      expect(await see(paid({ ...failed, is_sandbox: sandbox }))).toBe(false);
      expect((await account()).subscriptions).toMatchObject([{ paymentProblem: !sandbox }]);
      expect((await post("/api/billing/checkout", { plan: "yearly" }, undefined, "US")).status).toBe(status);
    }
    expect(await see(paid({ store: "app_store", is_sandbox: false }))).toBe(true);
    // A test one that ends later changes nothing for a real one.
    d1.sqlite.exec("DELETE FROM subscriptions");
    setPurchase("tinytransit_yearly", paid({ store: "app_store" }));
    expect(await see(paid({ is_sandbox: false }))).toBe(true);
  });
  it("ends access at a refund", async () => {
    expect(await see(paid({ store: "app_store", refunded_at: iso(now - 60) }))).toBe(false);
  });
  describe("a failed payment", () => {
    const start = NOW - 30 * DAY;
    /** RevenueCat goes on listing a web subscription as healthy, with Stripe's retries added to its end. */
    const web = async (over: Partial<Sub>, listed: Purchase = {}, product = "tinytransit_monthly") => {
      stripe.subs = [bought({ customer: userId, created: start, status: "active", start, end: NOW, product, ...over })];
      return see(paid({ purchase_date: iso(start), expires_date: iso(NOW + 60 * DAY), ...listed }), product);
    };
    const failed = { status: "past_due", start: NOW, end: NOW + 30 * DAY };
    const row = async () => (await account()).subscriptions[0];

    it("ends access at a failed renewal on the web, whatever RevenueCat says, and opens again once a try succeeds", async () => {
      now = NOW - DAY;
      expect(await web({})).toBe(true);
      now = NOW + 2 * HOUR;
      expect(await web(failed)).toBe(false);
      expect(await row()).toMatchObject({ expiresAt: NOW, paymentProblem: true, willRenew: true, trial: false });
      expect((await post("/api/pass")).status).toBe(402);
      expect(await web({ ...failed, status: "unpaid" })).toBe(false);
      expect(await web({ ...failed, status: "active" })).toBe(true);
      expect(await row()).toMatchObject({ expiresAt: NOW + 30 * DAY, paymentProblem: false });
    });
    it("says it ended, and no longer that a payment is failing, once Stripe has given up", async () => {
      now = NOW + 14 * DAY;
      expect(await web({ ...failed, status: "canceled", ended: now, reason: "payment_failed" })).toBe(false);
      expect(await row()).toMatchObject({ expiresAt: NOW, paymentProblem: false, willRenew: false });
    });
    it("keeps the promised trial, and nothing after it, when the first charge fails on the web", async () => {
      const trialEnd = NOW;
      now = NOW - HOUR;
      expect(await web({ status: "trialing", trialEnd }, { period_type: "trial" })).toBe(true);
      expect(await row()).toMatchObject({ trial: true, expiresAt: trialEnd, paymentProblem: false });
      now = NOW + 2 * HOUR;
      expect(await web({ ...failed, trialEnd })).toBe(false);
      expect(await row()).toMatchObject({ trial: true, expiresAt: trialEnd, paymentProblem: true });
      expect(await web({ ...failed, status: "active", trialEnd })).toBe(true);
      expect(await row()).toMatchObject({ trial: false, paymentProblem: false });
    });
    it("never opens for a first payment that didn't go through", async () => {
      expect(await web({ status: "incomplete" })).toBe(false);
      expect((await account()).subscriptions).toEqual([]);
    });
    it("counts a subscription that Stripe doesn't know as over", async () => {
      now = NOW - DAY;
      expect(await web({})).toBe(true);
      stripe.subs = [bought({ customer: userId, product: "showbook_monthly" })];
      expect(await look()).toBe(false);
    });
    it("keeps a paying subscriber in when our price has lost its name at Stripe, and says so", async () => {
      expect(await web({})).toBe(true);
      const said = vi.spyOn(console, "error").mockImplementation(() => {});
      stripe.subs = [bought({ customer: userId, product: null as unknown as string })];
      expect(await look()).toBe(true);
      expect(said.mock.calls.join()).toContain("unknown_product");
    });
    it("keeps the last answer for a day when Stripe can't be reached, and no longer", async () => {
      now = NOW - HOUR;
      expect(await web({})).toBe(true);
      stripe.down = true;
      now = NOW + 23 * HOUR;
      expect(await hasAccess()).toBe(true);
      now = NOW + 25 * HOUR;
      expect(await hasAccess()).toBe(false);
    });
    it("lets an App Store subscriber in while Stripe is down", async () => {
      stripe.down = true;
      expect(await see(paid({ store: "app_store" }))).toBe(true);
    });
    it("saves an App Store purchase while Stripe is down, also for someone who once paid on the website", async () => {
      now = NOW - DAY;
      await web({ status: "canceled", ended: now });
      now = NOW + 40 * DAY;
      stripe.down = true;
      setPurchase("tinytransit_yearly", paid({ store: "app_store", purchase_date: iso(now), expires_date: iso(now + 300 * DAY) }));
      expect((await rcWebhook({ type: "INITIAL_PURCHASE", app_user_id: userId })).status).toBe(503);
      expect(await hasAccess()).toBe(true);
    });
    it("ends access at a failed renewal on iPhone, with Apple's grace period too, and opens again once paid", async () => {
      const apple = { store: "app_store", expires_date: iso(now - HOUR), billing_issues_detected_at: iso(now - HOUR) };
      expect(await see(paid({ ...apple, grace_period_expires_date: iso(now + 16 * DAY) }))).toBe(false);
      expect(await row()).toMatchObject({ expiresAt: now - HOUR, paymentProblem: true });
      // Tried early: the days that were paid for stay.
      expect(await see(paid({ ...apple, expires_date: iso(now + HOUR) }))).toBe(true);
      expect(await see(paid({ store: "app_store" }))).toBe(true);
      expect(await row()).toMatchObject({ paymentProblem: false });
    });
    it("keeps the promised trial when Apple's first charge fails", async () => {
      const end = now + 14 * DAY;
      const trial = { store: "app_store", period_type: "trial", purchase_date: iso(now), expires_date: iso(end) };
      expect(await see(paid(trial))).toBe(true);
      // Apple tries in the last 24 hours.
      now = end - 12 * HOUR;
      expect(await see(paid({ ...trial, billing_issues_detected_at: iso(now) }))).toBe(true);
      expect(await row()).toMatchObject({ trial: true, expiresAt: end, paymentProblem: true });
      now = end + 2 * HOUR;
      expect(await hasAccess()).toBe(false);
      // The news names the period that wasn't paid, or a plan switched to unnoticed.
      const next = { store: "app_store", purchase_date: iso(end), expires_date: iso(end + 30 * DAY), billing_issues_detected_at: iso(end + HOUR) };
      for (const product of ["tinytransit_monthly", "tinytransit_yearly"]) expect(await see(paid(next), product)).toBe(false);
      expect(await see(paid({ ...next, billing_issues_detected_at: null }))).toBe(true);
    });
    it("sends them to the payment to fix, and never opens a second checkout beside it", async () => {
      now = NOW + 2 * HOUR;
      await web(failed);
      const pay = () => post("/api/billing/checkout", { plan: "monthly" });
      expect((await pay()).status).toBe(409);
      expect((await post("/api/billing/portal")).status).toBe(200);
      expect(stripe.subs[0]!.status).toBe("past_due");
      // They don't want it any more: then it ends, and a new one can start.
      await web({ ...failed, cancelAt: NOW + 30 * DAY });
      expect((await pay()).status).toBe(200);
      expect(stripe.subs[0]!.status).toBe("canceled");
    });
    it("sells nothing on the web while Apple is still trying", async () => {
      await see(paid({ store: "app_store", expires_date: iso(now - DAY), billing_issues_detected_at: iso(now - DAY) }));
      expect((await post("/api/billing/checkout", { plan: "monthly" })).status).toBe(409);
      now += 60 * DAY;
      token = await new AccountStore(d1.db).startSession(userId, now);
      expect((await post("/api/billing/checkout", { plan: "monthly" })).status).toBe(200);
    });
    it("hears of it from Stripe, and of the payment that succeeds", async () => {
      now = NOW - DAY;
      await web({});
      now = NOW + 2 * HOUR;
      for (const [status, open] of [["past_due", false], ["active", true], ["canceled", false]] as const) {
        stripe.subs = [bought({ customer: userId, created: start, start: NOW, end: NOW + 30 * DAY, status, ...(status === "canceled" ? { ended: now } : {}) })];
        rc.customers.clear();
        expect((await stripeWebhook(event({}, status === "canceled" ? "deleted" : "updated"))).status).toBe(status === "active" ? 503 : 200);
        expect(await hasAccess()).toBe(open);
        if (status === "past_due") expect(rc.posted).toEqual([]);
      }
    });
  });
  it("keeps both stores' subscriptions, and opens while either lasts", async () => {
    setPurchase("tinytransit_monthly", paid());
    setPurchase("tinytransit_yearly", paid({ store: "app_store", expires_date: iso(now + 300 * DAY) }));
    await look();
    expect((await account()).subscriptions.map((s) => [s.store, s.plan])).toEqual([["app_store", "yearly"], ["stripe", "monthly"]]);
  });
  it("keeps the same plan bought in both stores as two", async () => {
    setPurchase("tinytransit_monthly", paid());
    setPurchase("tinytransit_monthly", paid({ store: "app_store" }));
    await look();
    expect((await account()).subscriptions.map((s) => s.store).sort()).toEqual(["app_store", "stripe"]);
    setPurchase("tinytransit_monthly", paid({ store: "app_store", refunded_at: iso(now) }));
    expect(await look()).toBe(true);
  });
  it("takes the longer of two in one store", async () => {
    setPurchase("tinytransit_yearly", paid({ expires_date: iso(now + 300 * DAY) }));
    setPurchase("tinytransit_monthly", paid());
    await look();
    expect((await account()).subscriptions.map((s) => s.plan)).toEqual(["yearly"]);
  });
  it("doesn't let an older answer replace a newer one, however close together", async () => {
    setPurchase("tinytransit_monthly", paid({ expires_date: iso(now - DAY), unsubscribe_detected_at: iso(now - 2 * DAY) }));
    // While the first answer is on its way, the purchase happens and a webhook reads and saves it.
    let first = true;
    rc.onRead = async () => {
      if (!first) return;
      first = false;
      setPurchase("tinytransit_monthly", paid());
      expect((await rcWebhook({ type: "RENEWAL", app_user_id: userId })).status).toBe(200);
    };
    expect(await look()).toBe(true);
  });
  it("saves the answer read last, even from a request that began first", async () => {
    d1.sqlite.prepare("UPDATE users SET stripe_customer = 'cus_1' WHERE id = ?").run(userId);
    stripe.subs = [bought({ status: "active", start: now - DAY, end: now + 60, cancelAt: now + 60 })];
    rc.onPost = async () => {
      now += 1;
      await rcWebhook({ type: "TEST", app_user_id: userId });
      now -= 1;
      ticks += 5000;
      stripe.subs = [bought({ status: "active", start: now - DAY, end: now + 29 * DAY })];
      setPurchase("tinytransit_monthly", paid());
    };
    expect((await stripeWebhook(event())).status).toBe(200);
    now += 20 * DAY;
    expect((await account()).subscriptions).toMatchObject([{ expiresAt: NOW + 29 * DAY }]);
  });
  it("lets nobody ask in a loop", async () => {
    let reads = 0;
    rc.onRead = () => void reads++;
    for (let i = 0; i < 5; i++) expect((await post("/api/billing/refresh")).status).toBe(200);
    expect(reads).toBe(1);
  });
});

describe("keeping up without being told", () => {
  beforeEach(async () => {
    setPurchase("tinytransit_monthly", paid({ expires_date: iso(now + DAY / 2) }));
    await look();
  });
  it("asks again once the period has ended", async () => {
    setPurchase("tinytransit_monthly", paid({ expires_date: iso(now + 30 * DAY) }));
    now += DAY / 2 + 1;
    expect(await hasAccess()).toBe(true);
    now += 20 * DAY;
    expect(await hasAccess()).toBe(true);
  });
  it("notices a subscription that ended early within a day", async () => {
    setPurchase("tinytransit_monthly", paid({ expires_date: iso(now + 30 * DAY) }));
    await look();
    setPurchase("tinytransit_monthly", paid({ expires_date: iso(now + 60), unsubscribe_detected_at: iso(now + 60) }));
    now += DAY + 1;
    expect(await hasAccess()).toBe(false);
  });
  it("allows a day for a renewal to arrive, and none once cancelled", async () => {
    now += DAY / 2 + 23 * HOUR;
    expect(await hasAccess()).toBe(true);
    now += 2 * HOUR;
    expect(await hasAccess()).toBe(false);
    setPurchase("tinytransit_monthly", paid({ expires_date: iso(now - 60), unsubscribe_detected_at: iso(now - DAY) }));
    await look();
    expect(await hasAccess()).toBe(false);
  });
  it("keeps a subscriber in for a day when RevenueCat is down", async () => {
    rc.down = true;
    now += DAY / 2 + 23 * HOUR;
    expect(await hasAccess()).toBe(true);
    now += 2 * HOUR;
    expect(await hasAccess()).toBe(false);
  });
});

describe("App Store records, for people who never sign in", () => {
  const apple = appStore();
  const record = (over: object = {}) => ({
    bundleId: "me.ethanasm.tinytransit", productId: "tinytransit_yearly", originalTransactionId: "2000001", environment: "Sandbox",
    signedDate: now * 1000, expiresDate: (now + 10 * DAY) * 1000, ...over,
  });
  const ask = (transaction: string, renewal?: string, root = apple.root) =>
    send("/api/pass", { method: "POST", body: JSON.stringify({ transaction, ...(renewal ? { renewal } : {}) }) }, "", root);

  it("gives an hour's pass, in live too", async () => {
    for (const mode of ["test", "live"]) {
      env.BILLING_MODE = mode;
      env.STRIPE_SECRET_KEY = `rk_${mode}_1`;
      const res = await ask(apple.sign(record()));
      expect(res.status).toBe(200);
      const { pass, expiresAt } = (await res.json()) as { pass: string; expiresAt: number };
      expect(expiresAt).toBe(now + HOUR);
      expect((await send("/api/snapshot", { headers: { authorization: `Bearer ${pass}` } }, "")).headers.get("x-open")).toBe("1");
    }
  });
  it("keeps the app open for a reviewer or tester who buys and then signs in, in live", async () => {
    env.BILLING_MODE = "live";
    env.STRIPE_SECRET_KEY = "rk_live_1";
    setPurchase("tinytransit_yearly", paid({ store: "app_store" }));
    const session = { authorization: `Bearer ${token}` };
    expect((await send("/api/billing/refresh", { method: "POST", headers: session }, "")).status).toBe(200);
    // What the app does each hour: it asks with its session, and then with Apple's record.
    expect((await send("/api/pass", { method: "POST", headers: session }, "")).status).toBe(402);
    const res = await ask(apple.sign(record()));
    expect(res.status).toBe(200);
    const { pass } = (await res.json()) as { pass: string };
    for (const path of ["/api/snapshot", "/api/sf-vehicles"]) expect((await send(path, { headers: { authorization: `Bearer ${pass}` } }, "")).headers.get("x-open")).toBe("1");
  });
  it("refuses what isn't a current subscription to this app", async () => {
    for (const over of [
      { bundleId: "me.example.other" }, { productId: "showbook_monthly" }, { environment: "Xcode" }, { environment: "LocalTesting" },
      { expiresDate: now * 1000 }, { expiresDate: undefined }, { revocationDate: now * 1000 },
    ]) expect((await ask(apple.sign(record(over)))).status, JSON.stringify(over)).toBe(402);
  });
  it("gives no days after a failed renewal, whatever comes with the record", async () => {
    const renewal = apple.sign({ originalTransactionId: "2000001", environment: "Sandbox", signedDate: now * 1000, gracePeriodExpiresDate: (now + DAY) * 1000 });
    expect((await ask(apple.sign(record({ expiresDate: (now - 60) * 1000 })), renewal)).status).toBe(402);
    expect((await ask(apple.sign(record()), "not a record")).status).toBe(200);
  });
  it("refuses anything the App Store didn't sign", async () => {
    const good = apple.sign(record());
    const [head, , signature] = good.split(".");
    const forged = `${head}.${Buffer.from(JSON.stringify(record({ expiresDate: (now + 900 * DAY) * 1000 }))).toString("base64url")}.${signature}`;
    const bad: [string, string, string?][] = [
      ["changed", forged], ["not a record", "abc"], ["alg none", apple.sign(record(), { alg: "none" })],
      ["short chain", apple.sign(record(), { x5c: [] })], ["signed in the future", apple.sign(record({ signedDate: (now + DAY) * 1000 }))],
      // Its own root comes along, and isn't trusted.
      ["another root", appStore().sign(record())], ["the real root", good, APPLE_ROOT],
    ];
    for (const [what, change] of Object.entries({
      "unmarked leaf": { leaf: { mark: undefined } }, "unmarked intermediate": { intermediate: { mark: undefined } }, "intermediate that isn't an authority": { intermediate: { ca: false } },
      "expired leaf": { leaf: { to: (now - DAY) * 1000 } }, "leaf not valid yet": { leaf: { from: (now + DAY) * 1000 } }, "expired intermediate": { intermediate: { to: (now - DAY) * 1000 } },
    })) {
      const signer = appStore(change);
      bad.push([what, signer.sign(record()), signer.root]);
    }
    for (const [what, jws, root] of bad) expect((await ask(jws, undefined, root)).status, what).toBe(400);
  });
  it("trusts Apple's real root, by its published fingerprint", async () => {
    const { X509Certificate } = await import("node:crypto");
    expect(new X509Certificate(Buffer.from(APPLE_ROOT, "base64")).fingerprint256)
      .toBe("63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:7C:4F:5C:75:6F:30:17:B3:A8:C4:88:C3:65:3E:91:79");
  });
  it("stops one subscription from serving a crowd, and starts again the next day", async () => {
    const jws = apple.sign(record());
    for (let i = 0; i < 60; i++) expect((await ask(jws)).status).toBe(200);
    expect((await ask(jws)).status).toBe(429);
    expect((await ask(apple.sign(record({ originalTransactionId: "2000002" })))).status).toBe(200);
    now += DAY;
    expect((await ask(jws)).status).toBe(200);
    // Old counts go when a new one comes in.
    now += 2 * DAY;
    await ask(jws);
    expect(d1.sqlite.prepare("SELECT COUNT(*) AS n FROM apple_passes").get()).toEqual({ n: 1 });
  });
});

describe("paying on the website", () => {
  const created = () => stripe.calls.find((c) => c.method === "POST" && c.path === "/checkout/sessions");
  it("opens a checkout with the settings the four apps share", async () => {
    const res = await post("/api/billing/checkout", { plan: "yearly" });
    expect(await res.json()).toEqual({ url: "https://checkout.stripe.com/c/new" });
    expect(created()!.headers.get("stripe-version")).toBe("2026-12-16.endive");
    expect(Object.fromEntries(created()!.form)).toMatchObject({
      mode: "subscription", "managed_payments[enabled]": "true", "line_items[0][price]": "price_tinytransit_yearly", "line_items[0][quantity]": "1",
      customer: "cus_1", client_reference_id: userId, payment_method_collection: "always", "subscription_data[trial_period_days]": "14",
      "metadata[app]": "tinytransit", "metadata[app_user_id]": userId, "metadata[server]": SERVER, "subscription_data[metadata][server]": SERVER, "subscription_data[metadata][app]": "tinytransit", "subscription_data[metadata][app_user_id]": userId,
      success_url: `${SERVER}/api/billing/return?session_id={CHECKOUT_SESSION_ID}`,
    });
    await post("/api/billing/checkout", { plan: "monthly" });
    expect(stripe.customers).toBe(1);
  });
  it.each(["refused" as const, { enabled: false }, null])("sells nothing without Managed Payments, when Stripe says %j", async (managed) => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    stripe.managed = managed;
    const res = await post("/api/billing/checkout", { plan: "yearly" });
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("checkout.stripe.com");
    // Never asked again without it.
    expect(stripe.calls.filter((c) => c.method === "POST" && c.path === "/checkout/sessions").map((c) => c.form.get("managed_payments[enabled]"))).toEqual(["true"]);
    expect(said).toHaveBeenCalled();
  });
  it("won't open a page that charges today for someone told the first days are free", async () => {
    expect((await post("/api/billing/checkout", { plan: "monthly", trial: true })).status).toBe(200);
    setPurchase("tinytransit_monthly", paid({ store: "app_store", period_type: "trial", expires_date: iso(now + 60), unsubscribe_detected_at: iso(now) }));
    await post("/api/billing/refresh");
    now += 120;
    stripe.calls.length = 0;
    expect((await post("/api/billing/checkout", { plan: "monthly", trial: true })).status).toBe(409);
    expect(created()).toBeUndefined();
    expect((await post("/api/billing/checkout", { plan: "monthly", trial: false })).status).toBe(200);
  });
  it("refuses someone who already has access, even when only RevenueCat knows", async () => {
    setPurchase("tinytransit_monthly", paid({ store: "app_store" }));
    expect((await post("/api/billing/checkout", { plan: "monthly" })).status).toBe(409);
    expect(created()).toBeUndefined();
  });
  it("needs a real plan, a session and our own page", async () => {
    expect((await post("/api/billing/checkout", { plan: "free" })).status).toBe(400);
    expect((await post("/api/billing/checkout", { plan: "monthly" }, "")).status).toBe(401);
    expect((await send("/api/billing/checkout", { method: "POST", body: "{}", headers: { origin: "https://x.example" } })).status).toBe(403);
    expect((await send("/api/billing/checkout")).status).toBe(404);
  });
  it("opens one payment page at a time", async () => {
    const both = await Promise.all([post("/api/billing/checkout", { plan: "monthly" }), post("/api/billing/checkout", { plan: "yearly" })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 429]);
    expect(stripe.calls.filter((c) => c.method === "POST" && c.path === "/checkout/sessions")).toHaveLength(1);
    expect((await post("/api/billing/checkout", { plan: "yearly" })).status).toBe(200);
  });
  it("lets go of its turn after a failure", async () => {
    stripe.down = true;
    expect((await post("/api/billing/checkout", { plan: "monthly" })).status).toBe(503);
    stripe.down = false;
    expect((await post("/api/billing/checkout", { plan: "monthly" })).status).toBe(200);
  });
  it("closes the other payment pages once one is paid", async () => {
    await post("/api/billing/checkout", { plan: "monthly" });
    stripe.sessions = [session(), { id: "cs_test_other", status: "open" }];
    // Even while RevenueCat is slow to list what was paid.
    stripe.subs = [bought()];
    await send("/api/billing/return?session_id=cs_test_1");
    expect(stripe.expired).toEqual(["cs_test_other"]);
  });
  it("closes other open payment pages, and ends a subscription that was never paid for", async () => {
    await post("/api/billing/checkout", { plan: "monthly" });
    stripe.sessions = [{ id: "cs_test_old", status: "open" }];
    stripe.subs = [{ id: "sub_old", status: "incomplete", created: now, product: "tinytransit_monthly", customer: "cus_1" }];
    expect((await post("/api/billing/checkout", { plan: "monthly" })).status).toBe(200);
    expect(stripe.expired).toEqual(["cs_test_old"]);
    expect(stripe.subs[0]!.status).toBe("canceled");
  });
  it("finishes a purchase we never heard about instead of selling a second", async () => {
    await post("/api/billing/checkout", { plan: "monthly" });
    stripe.calls = [];
    stripe.subs = [bought()];
    rc.onPost = () => setPurchase("tinytransit_monthly", paid({ period_type: "trial" }));
    expect((await post("/api/billing/checkout", { plan: "monthly" })).status).toBe(409);
    expect(created()).toBeUndefined();
    expect(await hasAccess()).toBe(true);
  });
  it("makes a new customer when Stripe has deleted the old one", async () => {
    await post("/api/billing/checkout", { plan: "monthly" });
    stripe.gone.add("cus_1");
    stripe.calls = [];
    await post("/api/billing/checkout", { plan: "monthly" });
    expect(created()!.form.get("customer")).toBe("cus_2");
    expect(stripe.calls.find((c) => c.method === "POST" && c.path === "/customers")!.headers.get("idempotency-key")).toContain("cus_1");
  });
  it("opens the app when someone comes back from paying", async () => {
    d1.sqlite.prepare("UPDATE users SET stripe_customer = 'cus_1' WHERE id = ?").run(userId);
    stripe.sessions = [session()];
    stripe.subs = [bought()];
    rc.onPost = () => setPurchase("tinytransit_monthly", paid({ period_type: "trial" }));
    const res = await send("/api/billing/return?session_id=cs_test_1");
    expect([res.status, res.headers.get("location")]).toEqual([303, "/?subscribe=done"]);
    expect(rc.posted).toEqual([{ user: userId, subscription: "sub_1" }]);
    expect(await hasAccess()).toBe(true);
  });
  it("does nothing on return for an unpaid, foreign or someone else's checkout", async () => {
    for (const s of [session({ status: "open" }), session({ metadata: { app: "showbook", app_user_id: userId, server: SERVER } }), session({ metadata: { app: "tinytransit", app_user_id: "someone", server: SERVER } })]) {
      stripe.sessions = [s];
      expect((await send("/api/billing/return?session_id=cs_test_1")).headers.get("location")).toBe("/?subscribe=checking");
    }
    expect((await send("/api/billing/return?session_id=../customers/cus_1")).headers.get("location")).toBe("/?subscribe=checking");
    stripe.down = true;
    expect((await send("/api/billing/return?session_id=cs_test_1")).headers.get("location")).toBe("/?subscribe=checking");
    expect(rc.posted).toEqual([]);
  });
  it("opens the billing page only for someone with one", async () => {
    expect((await post("/api/billing/portal")).status).toBe(404);
    await post("/api/billing/checkout", { plan: "monthly" });
    expect(await (await post("/api/billing/portal")).json()).toEqual({ url: "https://billing.stripe.com/p/1" });
    expect(Object.fromEntries(stripe.calls.at(-1)!.form)).toMatchObject({ configuration: "bpc_1", locale: "en" });
  });
  it("can stop selling without shutting anyone out", async () => {
    await post("/api/billing/checkout", { plan: "monthly" });
    expect((await (await send("/api/account", {}, "")).json())).not.toHaveProperty("selling");
    for (const typed of ["off", "OFF", "false"]) {
      env.WEB_SALES = typed;
      expect(await account()).toMatchObject({ canSubscribe: false, selling: false, currency: null });
      expect(await (await send("/api/account", {}, "")).json()).toMatchObject({ signedIn: false, selling: false, currency: null });
    }
    const asked = stripe.calls.length;
    expect((await post("/api/billing/checkout", { plan: "monthly" })).status).toBe(403);
    expect(stripe.calls).toHaveLength(asked);
    expect((await post("/api/billing/portal")).status).toBe(200);
    // Whoever was already on the payment page can finish, and gets what they paid for.
    stripe.sessions = [session()];
    stripe.subs = [bought()];
    rc.onPost = () => setPurchase("tinytransit_monthly", paid({ period_type: "trial" }));
    await send("/api/billing/return?session_id=cs_test_1");
    expect((await post("/api/pass")).status).toBe(200);
  });
  it("sells nothing until Stripe is set up", async () => {
    env.STRIPE_PORTAL_CONFIGURATION = undefined;
    expect((await account()).canSubscribe).toBe(false);
    expect((await post("/api/billing/checkout", { plan: "monthly" })).status).toBe(503);
  });
});

describe("prices by country", () => {
  const opened = () => stripe.calls.find((c) => c.method === "POST" && c.path === "/checkout/sessions")?.form;
  const buy = (country: string | undefined, currency: keyof typeof PRICES | null) =>
    post("/api/billing/checkout", { plan: "yearly", currency, amount: currency && PRICES[currency].yearly }, undefined, country);
  it.each([["US", "usd"], ["DE", "eur"], ["GB", "gbp"], ["SE", "sek"], ["HU", "huf"], [undefined, "usd"]] as const)("sells in %s in %s, and tells Stripe so", async (country, currency) => {
    expect((await buy(country, currency)).status).toBe(200);
    expect(opened()!.get("currency")).toBe(currency);
  });
  it("tells the page, signed in or not, and refuses a checkout from anywhere else", async () => {
    for (const [country, currency] of [["FR", "eur"], ["CA", null], ["T1", null]]) {
      for (const cookies of [undefined, ""]) expect(await (await send("/api/account", { headers: { "cf-ipcountry": country! } }, cookies)).json()).toMatchObject({ currency });
    }
    expect((await buy("CA", "usd")).status).toBe(403);
    expect((await buy("XX", null)).status).toBe(403);
    expect(stripe.customers).toBe(0);
  });
  it("lets in someone abroad who has paid already, and sends someone who still owes to that", async () => {
    await post("/api/billing/checkout", { plan: "monthly" });
    stripe.subs = [bought({ status: "past_due" })];
    expect((await buy("CA", null)).status).toBe(409);
    expect(stripe.subs[0]!.status).toBe("past_due");
    stripe.subs = [bought()];
    rc.onPost = () => setPurchase("tinytransit_monthly", paid({ period_type: "trial" }));
    expect((await buy("CA", null)).status).toBe(409);
    expect(await hasAccess()).toBe(true);
  });
  it("refuses when the page showed another price", async () => {
    expect((await buy("DE", "usd")).status).toBe(409);
    expect((await post("/api/billing/checkout", { plan: "yearly", amount: 1499 })).status).toBe(409);
    expect(opened()).toBeUndefined();
  });
  it.each([["eur", { unit_amount: 2199 }], ["eur", { tax_behavior: "exclusive" }], ["huf", { unit_amount: 8990 }], ["gbp", { tax_behavior: "unspecified" }], ["usd", { tax_behavior: "inclusive" }]] as const)("refuses when Stripe's %s price has %o", async (currency, over) => {
    stripe.amounts = { [currency]: over };
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await buy({ eur: "IE", gbp: "GB", huf: "HU", usd: "US" }[currency], currency)).status).toBe(503);
    expect(said.mock.calls.join()).toContain(`Stripe's ${currency} price for tinytransit_yearly isn't ours`);
    expect(opened()).toBeUndefined();
  });
  it("sells for real money in the US only for now", async () => {
    env.BILLING_MODE = "live";
    env.STRIPE_SECRET_KEY = "rk_live_1";
    expect((await buy("US", "usd")).status).toBe(403);
    expect(stripe.calls).toEqual([]);
    env.SITE_OPEN = "on";
    expect((await buy("DE", "eur")).status).toBe(403);
    expect((await buy(undefined, "usd")).status).toBe(403);
    expect((await buy("US", "usd")).status).toBe(200);
    env.RESEND_API_KEY = "re_1";
    expect((await buy("DE", "eur")).status).toBe(403);
    expect((await buy("GB", "gbp")).status).toBe(403);
  });
});

describe("withdrawing in the EU and the UK", () => {
  const until = async () => (await account()).subscriptions[0]?.withdrawUntil;
  /** Pays for a plan on the website, as `country`'s billing address. */
  const subscribe = async (o: { plan?: "monthly" | "yearly"; trial?: boolean; currency?: string; country?: string | null } = {}) => {
    const { plan = "monthly", trial = true, currency = "eur", country = "DE" } = o;
    await post("/api/billing/checkout", { plan });
    stripe.subs = [bought({ created: now, currency, product: `tinytransit_${plan}`, status: trial ? "trialing" : "active" })];
    stripe.sessions = [session({ customer_details: { address: { country } } })];
    stripe.invoices = [{ subscription: "sub_1", created: now, amount_paid: trial ? 0 : 249, pays: "pi_1" }];
    period(plan, now, trial);
    await send("/api/billing/return?session_id=cs_test_1");
  };
  const period = (plan: string, start: number, trial = false) => setPurchase(`tinytransit_${plan}`, paid({
    period_type: trial ? "trial" : "normal", purchase_date: iso(start), expires_date: iso(start + (trial ? 14 : plan === "yearly" ? 365 : 30) * DAY) }));
  const lastDay = (start: number) => (Math.floor(start / DAY) + 16) * DAY - 1;

  it("is open for 14 days from subscribing, and 14 more from the first payment, but not from a monthly renewal", async () => {
    await subscribe();
    expect(await until()).toBe(lastDay(NOW));
    now += 14 * DAY + HOUR;
    period("monthly", now);
    await look();
    expect(await until()).toBe(lastDay(now));
    now += 16 * DAY;
    expect(await until()).toBeNull();
    now += 15 * DAY;
    period("monthly", now);
    await look();
    expect(await until()).toBeNull();
  });
  it("opens again with each yearly renewal", async () => {
    await subscribe({ plan: "yearly", trial: false });
    now += 200 * DAY;
    // The first session has run out by now.
    token = await new AccountStore(d1.db).startSession(userId, now);
    expect(await until()).toBeNull();
    now += 165 * DAY;
    token = await new AccountStore(d1.db).startSession(userId, now);
    period("yearly", now);
    await look();
    expect(await until()).toBe(lastDay(now));
  });
  it.each([[{ currency: "usd", country: "FR" }, true], [{ currency: "gbp", country: null }, true], [{ currency: "sek", country: null }, true], [{ currency: "usd", country: "US" }, false], [{ currency: "usd", country: null }, false]])("goes by address or currency: %o is %s", async (o, open) => {
    await subscribe(o);
    expect((await until()) !== null).toBe(open);
    expect((await post("/api/billing/withdraw")).status).toBe(open ? 200 : 409);
    expect(stripe.subs[0]!.status).toBe(open ? "canceled" : "trialing");
  });
  it("isn't for a subscription bought on iPhone", async () => {
    setPurchase("tinytransit_monthly", paid({ store: "app_store" }));
    await look();
    expect(await until()).toBeNull();
    expect((await post("/api/billing/withdraw")).status).toBe(409);
  });
  it("ends a trial with nothing to pay back, and the trial stays used", async () => {
    await subscribe();
    const res = await post("/api/billing/withdraw");
    expect(await res.json()).toEqual({ refunded: false, at: now, emailed: false });
    expect(passOf(res)).toBe("__Host-tt-pass=");
    expect(stripe.refunds).toEqual([]);
    expect(await account()).toMatchObject({ access: false, trialUsed: true });
  });
  it("pays the last charge back before it cancels, and stays over while RevenueCat is behind", async () => {
    await subscribe({ trial: false });
    stripe.calls = [];
    expect(await (await post("/api/billing/withdraw")).json()).toEqual({ refunded: true, at: now, emailed: false });
    expect(stripe.refunds).toEqual(["pi_1"]);
    expect(stripe.calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`)).toEqual(["POST /refunds", "DELETE /subscriptions/sub_1"]);
    expect(await look()).toBe(false);
    // Pressed again, it gives the same date and takes nothing more.
    now += HOUR;
    expect(await (await post("/api/billing/withdraw")).json()).toEqual({ refunded: true, at: now - HOUR, emailed: false });
    expect(stripe.refunds).toEqual(["pi_1"]);
    // A new purchase counts again.
    now += HOUR;
    await subscribe({ trial: false });
    expect(await hasAccess()).toBe(true);
    expect(await until()).toBe(lastDay(now));
  });
  it("can be tried again when Stripe fails halfway, without paying back twice", async () => {
    await subscribe({ trial: false });
    stripe.stuck = "sub_1";
    expect((await post("/api/billing/withdraw")).status).toBe(503);
    expect([stripe.refunds, await hasAccess()]).toEqual([["pi_1"], true]);
    stripe.stuck = "";
    expect((await post("/api/billing/withdraw")).status).toBe(200);
    expect([stripe.refunds, stripe.subs[0]!.status, await hasAccess()]).toEqual([["pi_1"], "canceled", false]);
  });
  it("opens the app for another plan bought since, though RevenueCat still lists the first", async () => {
    await subscribe({ plan: "yearly", trial: false });
    await post("/api/billing/withdraw");
    now += HOUR;
    await subscribe({ plan: "monthly", trial: false });
    expect(await account()).toMatchObject({ access: true, subscriptions: [{ plan: "monthly" }] });
  });
  it("leaves an older charge of a second subscription alone, and ends both", async () => {
    await subscribe({ trial: false });
    stripe.subs.push(bought({ id: "sub_old", status: "active", created: now - 20 * DAY }));
    stripe.invoices.push({ subscription: "sub_old", created: now - 20 * DAY, amount_paid: 249, pays: "pi_old" });
    expect((await post("/api/billing/withdraw")).status).toBe(200);
    expect([stripe.refunds, stripe.subs.map((s) => s.status)]).toEqual([["pi_1"], ["canceled", "canceled"]]);
  });
  it("cancels nothing when the payment can't be found", async () => {
    await subscribe({ trial: false });
    stripe.invoices = [];
    expect((await post("/api/billing/withdraw")).status).toBe(503);
    expect([stripe.subs[0]!.status, await hasAccess()]).toEqual(["active", true]);
  });
  it("says where someone lives who bought from where we don't sell", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    await subscribe({ currency: "usd", country: "CA" });
    expect(said.mock.calls.join()).toContain('{"event":"sold_outside","country":"CA"}');
  });
  describe("telling RevenueCat", () => {
    const posts = () => rc.posted.length;
    it("has it look again once the money and the subscription are done", async () => {
      await subscribe({ trial: false });
      const before = posts();
      rc.onPost = () => {
        expect([stripe.refunds, stripe.subs[0]!.status]).toEqual([["pi_1"], "canceled"]);
      };
      await post("/api/billing/withdraw");
      expect(rc.posted.slice(before)).toEqual([{ user: userId, subscription: "sub_1" }]);
      await jobs();
      expect(posts()).toBe(before + 1);
    });
    it("lets the withdrawal stand when that fails, says so, and tries again", async () => {
      await subscribe({ trial: false });
      const before = posts();
      const said = vi.spyOn(console, "error").mockImplementation(() => {});
      rc.down = true;
      expect(await (await post("/api/billing/withdraw")).json()).toMatchObject({ refunded: true });
      expect(await hasAccess()).toBe(false);
      await jobs();
      expect(said.mock.calls.join().match(/withdrawal_report_failed/g)).toHaveLength(2);
      expect(said.mock.calls.join()).not.toContain(userId);
      rc.down = false;
      await jobs();
      await jobs();
      expect(posts()).toBe(before + 1);
    });
    it("reports the others too when RevenueCat won't take one", async () => {
      await subscribe({ trial: false });
      const before = posts();
      vi.spyOn(console, "error").mockImplementation(() => {});
      d1.sqlite.prepare("INSERT INTO web_purchases (id, user_id, report_since) VALUES ('sub_0', ?, ?)").run(userId, now);
      rc.busy = 3;
      await post("/api/billing/withdraw");
      expect(posts()).toBe(before + 1);
    });
    it("gives up after three days, when RevenueCat has noticed by itself", async () => {
      await subscribe({ trial: false });
      rc.down = true;
      await post("/api/billing/withdraw");
      rc.down = false;
      const before = posts();
      now += 3 * DAY;
      await jobs();
      expect(posts()).toBe(before);
    });
    it("tries again on another press", async () => {
      await subscribe({ trial: false });
      const before = posts();
      rc.down = true;
      await post("/api/billing/withdraw");
      rc.down = false;
      await post("/api/billing/withdraw");
      expect(posts()).toBe(before + 1);
    });
    it("leaves no record of an account deleted meanwhile", async () => {
      await subscribe({ trial: false });
      rc.onPost = (user) => void d1.sqlite.prepare("DELETE FROM users WHERE id = ?").run(user);
      await post("/api/billing/withdraw");
      expect(rc.deleted).toEqual([userId]);
    });
  });
  describe("the UK's reminders of a yearly payment", () => {
    const uk = { plan: "yearly", currency: "gbp", country: "GB" } as const;
    beforeEach(() => {
      env.RESEND_API_KEY = "re_1";
      d1.sqlite.prepare("UPDATE identities SET email = 'rider@example.com' WHERE user_id = ?").run(userId);
    });
    /** Runs the job at `at`, twice, and gives what was sent. */
    const at = async (time: number) => {
      now = time;
      mail.sent = [];
      await jobs();
      await jobs();
      return mail.sent;
    };
    it("comes 10 days before the trial ends, once, with all that the law lists", async () => {
      await subscribe(uk);
      expect(await at(NOW + 4 * DAY - 1)).toEqual([]);
      const [sent, ...more] = await at(NOW + 4 * DAY);
      expect(more).toEqual([]);
      expect(sent!.subject).toBe("You’ll be charged £19.99 for Tiny Transit on January 29, 2027 unless you cancel");
      expect(sent!.text).toBe([
        "Your free trial of Tiny Transit ends on January 29, 2027. You will be charged £19.99, with VAT included, on that day unless you cancel before it.",
        "This is your first payment. You haven't been charged anything so far.",
        "It pays for the year until January 29, 2028, and it is all you will owe for that year. The payment after it is on January 29, 2028, unless you cancel before then.",
        `To cancel, open ${SERVER}, then Account, then Manage subscription. Do it by the end of January 28, 2027. You can use Tiny Transit until January 29, 2027 either way.`,
        "Tiny Transit",
      ].join("\n\n"));
    });
    it("comes 35 days before each renewal, and again 15 days before", async () => {
      await subscribe({ ...uk, trial: false });
      const first = NOW + 365 * DAY;
      expect(await at(first - 35 * DAY - 1)).toEqual([]);
      const [sent] = await at(first - 35 * DAY);
      expect(sent!.text).toContain("Your last payment was also £19.99, with VAT included. The price hasn't gone up.");
      expect(await at(first - 15 * DAY - 1)).toEqual([]);
      expect(await at(first - 15 * DAY)).toHaveLength(1);
      period("yearly", first);
      now = first;
      await rcWebhook({ type: "RENEWAL", app_user_id: userId });
      const second = first + 365 * DAY;
      expect(await at(second - 36 * DAY)).toEqual([]);
      expect(await at(second - 35 * DAY)).toHaveLength(1);
      expect(await at(second - 16 * DAY)).toEqual([]);
      expect(await at(second - 15 * DAY)).toHaveLength(1);
    });
    it.each([["monthly", { ...uk, plan: "monthly" as const }], ["in the EU", { ...uk, currency: "eur", country: "DE" }], ["in the US", { ...uk, currency: "usd", country: "US" }]])("doesn't come when %s", async (_, o) => {
      await subscribe(o);
      expect(await at(NOW + 5 * DAY)).toEqual([]);
    });
    it("comes to a UK address that pays in dollars, with that price", async () => {
      await subscribe({ ...uk, currency: "usd" });
      expect((await at(NOW + 5 * DAY))[0]!.text).toContain("You will be charged $19.99, plus tax, on that day");
    });
    it("doesn't come to someone who cancelled, even if that news was missed", async () => {
      await subscribe(uk);
      setPurchase("tinytransit_yearly", { ...rc.customers.get(userId)!["stripe tinytransit_yearly"], unsubscribe_detected_at: iso(now) });
      expect((await at(NOW + 5 * DAY)).map((m) => m.subject)).toEqual(["Your Tiny Transit subscription is cancelled"]);
    });
    it("comes the next time when the email fails", async () => {
      await subscribe(uk);
      mail.down = true;
      expect(await at(NOW + 5 * DAY)).toEqual([]);
      mail.down = false;
      expect(await at(NOW + 5 * DAY + HOUR)).toHaveLength(1);
    });
    it("comes once when both are due, and says what is still possible on the day itself", async () => {
      await subscribe({ ...uk, trial: false });
      const [sent, ...more] = await at(NOW + 365 * DAY - HOUR);
      expect(more).toEqual([]);
      expect(sent!.text).toContain("Do it right away, because the payment is today. You can use");
    });
    it("tries someone without an email address once a day, and says so", async () => {
      await subscribe(uk);
      d1.sqlite.prepare("UPDATE identities SET email = NULL WHERE user_id = ?").run(userId);
      const said = vi.spyOn(console, "error").mockImplementation(() => {});
      now = NOW + 4 * DAY;
      for (let hour = 0; hour < 24; hour++, now += HOUR) await jobs();
      expect(said.mock.calls.join().match(/notice_not_emailed/g)).toHaveLength(1);
      d1.sqlite.prepare("UPDATE identities SET email = 'rider@example.com' WHERE user_id = ?").run(userId);
      expect(await at(NOW + 5 * DAY)).toHaveLength(1);
    });
    it("reminds nobody without an email key, and says so", async () => {
      await subscribe(uk);
      delete env.RESEND_API_KEY;
      const said = vi.spyOn(console, "error").mockImplementation(() => {});
      await at(NOW + DAY / 2);
      expect(said.mock.calls.join()).not.toContain("reminders_off");
      await at(NOW + 5 * DAY);
      expect(said.mock.calls.join().match(/reminders_off/g)).toEqual(["reminders_off", "reminders_off"]);
    });
    it("comes the year after a renewal that nobody told us of", async () => {
      await subscribe({ ...uk, trial: false });
      const renewal = NOW + 365 * DAY;
      period("yearly", renewal);
      expect((await at(renewal + HOUR)).map((m) => m.subject)).toEqual(["You have 14 days to withdraw from your Tiny Transit subscription"]);
      expect(await at(renewal + 330 * DAY)).toHaveLength(1);
    });
    it("asks others no more than Cloudflare's Free plan lets one run", async () => {
      const people = [];
      for (let i = 0; i < 12; i++) {
        const p = await person(`uk${i}`);
        people.push(p.id);
        d1.sqlite.prepare("UPDATE identities SET email = 'rider@example.com' WHERE user_id = ?").run(p.id);
        d1.sqlite.prepare(`INSERT INTO subscriptions (user_id, store, sandbox, product_id, is_trial, period_started_at, expires_at, will_renew, checked_at, read_at, sold_at, currency, country)
          VALUES (?, 'stripe', 1, 'tinytransit_yearly', 0, ?, ?, 1, 0, 0, ?, 'gbp', 'GB')`).run(p.id, NOW - 351 * DAY, NOW + 14 * DAY, NOW - 351 * DAY);
        d1.sqlite.prepare("INSERT INTO web_purchases (id, user_id, report_since) VALUES (?, ?, ?)").run(`sub_${i}`, p.id, NOW);
        setPurchase("tinytransit_yearly", paid({ purchase_date: iso(NOW - 351 * DAY), expires_date: iso(NOW + 14 * DAY) }), p.id);
      }
      asked = 0;
      await jobs();
      expect(asked).toBeLessThanOrEqual(50);
      expect(asked).toBeGreaterThan(20);
      for (let i = 0; i < 3; i++) await jobs();
      expect(mail.sent).toHaveLength(people.length);
    });
    it("does nothing while payment is off", async () => {
      await subscribe(uk);
      env.BILLING_MODE = "";
      expect(await at(NOW + 5 * DAY)).toEqual([]);
    });
  });
  describe("by email", () => {
    const changed = () => rcWebhook({ type: "RENEWAL", app_user_id: userId });
    beforeEach(() => {
      env.RESEND_API_KEY = "re_1";
      d1.sqlite.prepare("UPDATE identities SET email = 'rider@example.com' WHERE user_id = ?").run(userId);
    });
    it("confirms a withdrawal with its date and time, once", async () => {
      await subscribe({ trial: false });
      expect(await (await post("/api/billing/withdraw")).json()).toMatchObject({ emailed: true });
      expect(await (await post("/api/billing/withdraw")).json()).toMatchObject({ emailed: true });
      expect(mail.sent).toHaveLength(1);
      expect(mail.sent[0]!.text).toMatch(/on January 15, 2027 at 8:00.AM UTC\. The contract has ended.*\n\nWe sent your last payment back in full/);
      await changed();
      expect(mail.sent).toHaveLength(1);
    });
    it("lets a withdrawal stand when the email fails, says so, and sends it on another press", async () => {
      await subscribe({ trial: false });
      mail.down = true;
      const said = vi.spyOn(console, "error").mockImplementation(() => {});
      expect(await (await post("/api/billing/withdraw")).json()).toMatchObject({ refunded: true, emailed: false });
      expect(said.mock.calls.join()).toContain("withdrawal_not_emailed");
      expect(said.mock.calls.join()).not.toContain("rider@");
      mail.down = false;
      expect(await (await post("/api/billing/withdraw")).json()).toMatchObject({ refunded: true, emailed: true });
    });
    it("tells of the new 14 days after the first payment and each yearly renewal, once each", async () => {
      await subscribe({ plan: "yearly" });
      await changed();
      expect(mail.sent).toEqual([]);
      for (const wait of [14, 365]) {
        now += wait * DAY;
        period("yearly", now);
        mail.down = true;
        // RevenueCat is asked to say it again.
        expect((await changed()).status).toBe(503);
        mail.down = false;
        mail.sent = [];
        expect([(await changed()).status, (await changed()).status]).toEqual([200, 200]);
        expect(mail.sent.map((m) => m.subject)).toEqual(["You have 14 days to withdraw from your Tiny Transit subscription"]);
      }
      expect(mail.sent[0]!.text).toContain("started on January 29, 2028 at €22.99 a year.");
    });
    it("says nothing of a monthly renewal, or to someone in the US", async () => {
      for (const o of [{}, { currency: "usd", country: "US" }]) {
        await subscribe(o);
        now += (o.currency ? 14 : 45) * DAY;
        period("monthly", now);
        await changed();
      }
      expect(mail.sent).toEqual([]);
    });
    it("confirms a cancellation with the day it ends, and again after a change of mind", async () => {
      await subscribe({ trial: false });
      const cancel = (at: string | null) => setPurchase("tinytransit_monthly", { ...rc.customers.get(userId)!["stripe tinytransit_monthly"], unsubscribe_detected_at: at });
      for (const at of [iso(now), iso(now), null, iso(now)]) {
        cancel(at);
        now += HOUR;
        await changed();
      }
      expect(mail.sent.map((m) => m.subject)).toEqual(Array(2).fill("Your Tiny Transit subscription is cancelled"));
      expect(mail.sent[0]!.text).toContain("It ends on February 14, 2027");
    });
    it("confirms the end that deleting the account brings, and deletes it even if that fails", async () => {
      await subscribe({ trial: false });
      mail.down = true;
      const said = vi.spyOn(console, "error").mockImplementation(() => {});
      expect((await send("/api/account", { method: "DELETE", headers: { origin: ORIGIN } })).status).toBe(200);
      expect(said.mock.calls.join()).toContain("email_failed");
      ({ id: userId, token } = await person("g9"));
      d1.sqlite.prepare("UPDATE identities SET email = 'rider@example.com' WHERE user_id = ?").run(userId);
      mail.down = false;
      stripe.customers = 0;
      await subscribe({ trial: false });
      await send("/api/account", { method: "DELETE", headers: { origin: ORIGIN } });
      expect(mail.sent.map((m) => m.subject)).toEqual(["Your Tiny Transit subscription has ended"]);
    });
    it("says nothing of a deletion that didn't happen", async () => {
      await subscribe({ trial: false });
      d1.sqlite.exec("CREATE TRIGGER stay BEFORE DELETE ON users BEGIN SELECT RAISE(ABORT, 'no'); END");
      vi.spyOn(console, "error").mockImplementation(() => {});
      expect((await send("/api/account", { method: "DELETE", headers: { origin: ORIGIN } })).status).toBe(503);
      expect(mail.sent).toEqual([]);
    });
    it("sends one that an earlier request claimed and never sent, but not while that may still happen", async () => {
      await subscribe({ trial: false });
      const store = new BillingStore(d1.db, "s".repeat(32), "test");
      expect(await store.claimEmail(userId, "withdrawn", now, now)).toBe("mine");
      vi.spyOn(console, "error").mockImplementation(() => {});
      expect(await (await post("/api/billing/withdraw")).json()).toMatchObject({ refunded: true, emailed: false });
      now += 61;
      expect(await (await post("/api/billing/withdraw")).json()).toMatchObject({ emailed: true });
      expect(mail.sent).toHaveLength(1);
    });
    it("updates everyone a webhook names before any email, and says when there is no address", async () => {
      await subscribe({ trial: false });
      setPurchase("tinytransit_monthly", { ...rc.customers.get(userId)!["stripe tinytransit_monthly"], unsubscribe_detected_at: iso(now) });
      const other = await person("g2");
      setPurchase("tinytransit_monthly", paid({ store: "app_store" }), other.id);
      mail.down = true;
      const said = vi.spyOn(console, "error").mockImplementation(() => {});
      const move = () => rcWebhook({ type: "TRANSFER", transferred_from: [userId], transferred_to: [other.id] });
      expect((await move()).status).toBe(503);
      expect(await new BillingStore(d1.db, "s".repeat(32), "test").subscriptions(other.id)).toHaveLength(1);
      d1.sqlite.exec("UPDATE identities SET email = NULL");
      expect((await move()).status).toBe(200);
      expect(said.mock.calls.join()).toContain('{"event":"notice_not_emailed","kind":"cancelled"}');
    });
  });
  it("is refused to other sites and strangers", async () => {
    await subscribe();
    expect((await post("/api/billing/withdraw", {}, "")).status).toBe(401);
    expect((await send("/api/billing/withdraw", { method: "POST", headers: { origin: "https://x.example" } })).status).toBe(403);
    expect((await send("/api/billing/withdraw")).status).toBe(404);
  });
  it("keeps what the newest checkout said when an old one is sent again", async () => {
    await subscribe({ trial: false });
    const store = new BillingStore(d1.db, "s".repeat(32), "test");
    await store.keepSale(userId, { at: NOW - 40 * DAY, currency: "usd", country: "US" });
    await store.keepSale(userId, { at: NOW, currency: "eur", country: null });
    expect((await store.subscriptions(userId))[0]).toMatchObject({ soldAt: NOW, currency: "eur", country: "DE" });
  });
});

describe("free trials", () => {
  const trialOffered = async () => {
    stripe.calls = [];
    await post("/api/billing/checkout", { plan: "monthly" });
    return stripe.calls.find((c) => c.method === "POST" && c.path === "/checkout/sessions")!.form.has("subscription_data[trial_period_days]");
  };
  const hadTrial = async () => {
    setPurchase("tinytransit_monthly", paid({ store: "app_store", period_type: "trial", expires_date: iso(now + 60), unsubscribe_detected_at: iso(now) }));
    await look();
    now += 120;
  };
  it("come once, whichever store it was", async () => {
    expect(await trialOffered()).toBe(true);
    await hadTrial();
    expect((await account()).trialUsed).toBe(true);
    expect(await trialOffered()).toBe(false);
  });
  it("stay used after the account is deleted, for every sign-in it had", async () => {
    await hadTrial();
    d1.sqlite.prepare("INSERT INTO identities (provider, subject, user_id, created_at) VALUES ('apple', 'a1', ?, ?)").run(userId, now);
    expect((await send("/api/account", { method: "DELETE", headers: { origin: ORIGIN } })).status).toBe(200);
    ({ id: userId, token } = await person("a1", "apple"));
    expect(await trialOffered()).toBe(false);
    ({ id: userId, token } = await person("g1"));
    expect(await trialOffered()).toBe(false);
    ({ id: userId, token } = await person("g2"));
    expect(await trialOffered()).toBe(true);
    const kept = JSON.stringify(d1.sqlite.prepare("SELECT * FROM used_trials").all());
    expect(kept).not.toMatch(/g1|a1/);
  });
});

describe("webhooks", () => {
  it("reads both accounts when a purchase moves, and ignores ids that aren't accounts", async () => {
    const other = await person("g2");
    setPurchase("tinytransit_monthly", paid({ store: "app_store" }));
    await rcWebhook({ type: "INITIAL_PURCHASE", app_user_id: userId });
    expect(await hasAccess()).toBe(true);
    rc.customers.set(other.id, rc.customers.get(userId)!);
    rc.customers.set(userId, {});
    expect((await rcWebhook({ type: "TRANSFER", transferred_from: [userId, "$RCAnonymousID:1"], transferred_to: [other.id] })).status).toBe(200);
    expect(await hasAccess()).toBe(false);
    token = other.token;
    expect(await hasAccess()).toBe(true);
  });
  it("doesn't bring a moved purchase back from an answer read before the move, listed or not", async () => {
    for (const listed of [true, false]) {
      d1.sqlite.exec("DELETE FROM subscriptions");
      setPurchase("tinytransit_yearly", paid({ store: "app_store", expires_date: iso(now + 360 * DAY) }));
      expect(await look()).toBe(true);
      if (!listed) rc.customers.set(userId, {});
      let first = true;
      rc.onRead = async () => {
        if (!first) return;
        first = false;
        rc.customers.set(userId, {});
        await rcWebhook({ type: "TRANSFER", transferred_from: [userId], transferred_to: ["$RCAnonymousID:1"] });
      };
      expect(await look()).toBe(false);
      rc.onRead = () => {};
      expect(await look()).toBe(false);
    }
  });
  it("ends a moved purchase even if someone asks later and is answered first", async () => {
    setPurchase("tinytransit_yearly", paid({ store: "app_store", expires_date: iso(now + 360 * DAY) }));
    expect(await look()).toBe(true);
    rc.customers.set(userId, {});
    let first = true;
    rc.onRead = async () => {
      if (!first) return;
      first = false;
      expect(await look()).toBe(true);
    };
    await rcWebhook({ type: "TRANSFER", transferred_from: [userId], transferred_to: ["$RCAnonymousID:1"] });
    expect(await hasAccess()).toBe(false);
  });
  it("refuses RevenueCat calls that are forged or old, and asks for a repeat when saving failed", async () => {
    const event = { type: "RENEWAL", app_user_id: userId };
    expect((await rcWebhook(event, { auth: "wrong" })).status).toBe(400);
    expect((await rcWebhook(event, { secret: "wrong" })).status).toBe(400);
    expect((await rcWebhook(event, { at: now - 301 })).status).toBe(400);
    rc.down = true;
    expect((await rcWebhook(event)).status).toBe(503);
  });
  it("isn't done with a checkout until RevenueCat lists what it bought", async () => {
    const said = event();
    stripe.subs = [bought({ created: now })];
    expect((await stripeWebhook(said)).status).toBe(503);
    // An earlier purchase of the same plan isn't this one.
    setPurchase("tinytransit_monthly", paid({ purchase_date: iso(now - 90 * DAY), expires_date: iso(now - 60 * DAY), unsubscribe_detected_at: iso(now - 70 * DAY) }));
    expect((await stripeWebhook(said)).status).toBe(503);
    stripe.sessions = [session()];
    expect((await send("/api/billing/return?session_id=cs_test_1")).headers.get("location")).toBe("/?subscribe=checking");
    setPurchase("tinytransit_monthly", paid({ purchase_date: iso(now) }));
    expect((await stripeWebhook(said)).status).toBe(200);
    // Sent again long after it ended.
    stripe.subs[0]!.status = "canceled";
    rc.customers.clear();
    expect((await stripeWebhook(said)).status).toBe(200);
  });
  it("cancels what was bought when the account goes while it is being saved", async () => {
    stripe.subs = [bought()];
    setPurchase("tinytransit_monthly", paid());
    rc.onRead = () => void d1.sqlite.prepare("DELETE FROM users WHERE id = ?").run(userId);
    expect((await stripeWebhook(event())).status).toBe(200);
    expect(stripe.subs[0]!.status).toBe("canceled");
    // Posting the purchase made this customer again.
    expect(rc.deleted).toEqual([userId]);
  });
  it("leaves the checkouts of other servers in the same sandbox alone", async () => {
    stripe.subs = [bought()];
    for (const server of ["http://ben.localhost:8787", ORIGIN, undefined]) {
      expect((await stripeWebhook(event({ metadata: { app: "tinytransit", app_user_id: "gone", server } }))).status).toBe(200);
    }
    expect(stripe.subs[0]!.status).toBe("trialing");
  });
  it("logs no customer, and nothing that somebody typed", async () => {
    const lines = vi.mocked(console.error).mock.calls;
    d1.sqlite.prepare("UPDATE users SET stripe_customer = 'cus_1'").run();
    stripe.subs = [bought(), bought({ id: "sub_2" })];
    setPurchase("tinytransit_monthly", paid());
    expect((await stripeWebhook(event())).status).toBe(200);
    expect(lines.flat()).toEqual([JSON.stringify({ event: "duplicate_subscription", subscriptions: 2 })]);
    env.STRIPE_SECRET_KEY = "rk_live_1";
    await post("/api/billing/someone@example.com");
    env.ACCOUNTS_SECRET = "short";
    await send("/api/auth/someone@example.com");
    expect(lines.flat().map((l) => JSON.parse(l as string) as object)).toMatchObject([{}, { event: "billing_failed", path: "unmatched" }, { event: "accounts_misconfigured" }]);
    expect(JSON.stringify(lines)).not.toMatch(/example\.com|cus_|sub_/);
  });
  it("finishes a Stripe checkout even if the browser never came back, and any number of times", async () => {
    stripe.subs = [bought()];
    rc.onPost = () => setPurchase("tinytransit_monthly", paid());
    const said = event();
    expect((await stripeWebhook(said)).status).toBe(200);
    expect((await stripeWebhook(said)).status).toBe(200);
    expect(await hasAccess()).toBe(true);
    expect((await account()).subscriptions).toHaveLength(1);
  });
  it("accepts and ignores other apps' checkouts and other events", async () => {
    expect((await stripeWebhook(event({ metadata: { app: "showbook", app_user_id: userId, server: SERVER } }))).status).toBe(200);
    expect((await stripeWebhook({ type: "invoice.paid", data: { object: {} } })).status).toBe(200);
    expect(rc.posted).toEqual([]);
  });
  it("refuses Stripe calls that are forged or old, and asks for a repeat when it couldn't finish", async () => {
    const said = event();
    expect((await stripeWebhook(said, { secret: "wrong" })).status).toBe(400);
    expect((await stripeWebhook(said, { at: now - 301 })).status).toBe(400);
    expect((await send("/api/billing/webhooks/stripe", { method: "POST", body: "{}" }, "")).status).toBe(400);
    rc.down = true;
    stripe.subs = [{ ...bought(), customer: "cus_1" }];
    d1.sqlite.prepare("UPDATE users SET stripe_customer = 'cus_1' WHERE id = ?").run(userId);
    expect((await stripeWebhook(said)).status).toBe(503);
    // It is paid for, so it opens the app while RevenueCat is still to be told.
    expect(await hasAccess()).toBe(true);
    rc.down = false;
    rc.onPost = () => setPurchase("tinytransit_monthly", paid());
    expect((await stripeWebhook(said)).status).toBe(200);
    expect(rc.posted).toHaveLength(1);
  });
  it("cancels what was bought for an account deleted in the meantime", async () => {
    stripe.subs = [{ id: "sub_1", status: "trialing", created: now, product: "tinytransit_monthly", customer: "cus_9", metadata: { app: "tinytransit", app_user_id: "gone", server: SERVER } }];
    expect((await stripeWebhook(event())).status).toBe(200);
    expect(stripe.subs[0]!.status).toBe("canceled");
    expect(rc.posted).toEqual([]);
  });
  it("hears of a paid invoice, of our own subscriptions only", async () => {
    const invoice = (subscription: string) => ({ type: "invoice.paid", data: { object: { id: "in_1", parent: { subscription_details: { subscription, metadata: null } } } } });
    stripe.subs = [bought(), { ...bought(), id: "sub_other", metadata: { app: "showbook", app_user_id: userId, server: SERVER } }];
    rc.onPost = () => setPurchase("tinytransit_monthly", paid());
    expect((await stripeWebhook(invoice("sub_other"))).status).toBe(200);
    expect((await stripeWebhook(invoice("sub_gone"))).status).toBe(200);
    expect(rc.posted).toEqual([]);
    expect((await stripeWebhook(invoice("sub_1"))).status).toBe(200);
    expect(rc.posted).toHaveLength(1);
    expect(await hasAccess()).toBe(true);
  });
  it("asks for a repeat while the checkout is still open, leaves its page alone, and then learns the country", async () => {
    d1.sqlite.prepare("UPDATE users SET stripe_customer = 'cus_1' WHERE id = ?").run(userId);
    stripe.subs = [{ ...bought(), created: now, customer: "cus_1" }];
    stripe.sessions = [{ id: "cs_test_1", status: "open", subscription: "sub_1" }];
    rc.onPost = () => setPurchase("tinytransit_monthly", paid({ purchase_date: iso(now) }));
    expect((await stripeWebhook(event())).status).toBe(503);
    expect(await hasAccess()).toBe(true);
    expect(stripe.calls.some((c) => c.path.endsWith("/expire"))).toBe(false);
    stripe.sessions = [{ id: "cs_test_1", status: "complete", subscription: "sub_1", customer_details: { address: { country: "DE" } } }];
    expect((await stripeWebhook(event())).status).toBe(200);
    expect(d1.sqlite.prepare("SELECT country FROM subscriptions WHERE user_id = ?").get(userId)).toEqual({ country: "DE" });
  });
  describe("a refund made at Stripe", () => {
    const refund = (id = "ch_1", customer = "cus_1") => ({ type: "charge.refunded", data: { object: { id, customer } } });
    beforeEach(async () => {
      stripe.subs = [bought({ status: "active", start: now - DAY, end: now + 29 * DAY })];
      stripe.invoices = [{ subscription: "sub_1", created: now - DAY, amount_paid: 199, pays: "pi_1" }];
      stripe.charges = { ch_1: { refunded: true, payment_intent: "pi_1" } };
      d1.sqlite.prepare("UPDATE users SET stripe_customer = 'cus_1' WHERE id = ?").run(userId);
      rc.onPost = () => setPurchase("tinytransit_monthly", paid());
      expect((await stripeWebhook(event())).status).toBe(200);
      expect(await hasAccess()).toBe(true);
      rc.posted = [];
      vi.spyOn(console, "error").mockImplementation(() => {});
    });
    const said = () => vi.mocked(console.error).mock.calls.join();

    it("ends access and the subscription, and then tells RevenueCat, any number of times", async () => {
      expect((await stripeWebhook(refund("ch_1", "cus_someone_else"))).status).toBe(200);
      expect(rc.posted).toEqual([]);
      for (let i = 0; i < 2; i++) expect((await stripeWebhook(refund())).status).toBe(200);
      expect([stripe.subs[0]!.status, await hasAccess()]).toEqual(["canceled", false]);
      expect(rc.posted).toEqual(Array(2).fill({ user: userId, subscription: "sub_1" }));
    });
    it("ends access while RevenueCat is busy or down, and nothing it says later brings it back", async () => {
      rc.busy = 99;
      expect((await stripeWebhook(refund())).status).toBe(503);
      expect(waited.splice(0)).toEqual([1_000, 3_000]);
      expect(said()).toContain("RevenueCat refused a Stripe purchase: 429 7638");
      expect([stripe.subs[0]!.status, await hasAccess()]).toEqual(["canceled", false]);
      stripe.subs[0]!.status = "active";
      await rcWebhook({ type: "RENEWAL", app_user_id: userId });
      expect((await stripeWebhook({ type: "invoice.paid", data: { object: { parent: { subscription_details: { subscription: "sub_1" } } } } })).status).toBe(503);
      expect(await hasAccess()).toBe(false);
      rc.busy = 0;
      await jobs();
      expect(rc.posted).toEqual([{ user: userId, subscription: "sub_1" }]);
      await jobs();
      expect(rc.posted).toHaveLength(1);
      rc.down = true;
      expect((await stripeWebhook(refund())).status).toBe(503);
      expect(await hasAccess()).toBe(false);
    });
    it("goes through when RevenueCat is busy for a moment", async () => {
      rc.busy = 2;
      expect((await stripeWebhook(refund())).status).toBe(200);
      expect(waited.splice(0)).toEqual([1_000, 3_000]);
      expect(rc.posted).toHaveLength(1);
    });
    it("ends access when Stripe can't cancel, and cancels on its next try", async () => {
      stripe.stuck = "sub_1";
      expect((await stripeWebhook(refund())).status).toBe(503);
      expect([stripe.subs[0]!.status, await hasAccess()]).toEqual(["active", false]);
      stripe.stuck = "";
      expect((await stripeWebhook(refund())).status).toBe(200);
      expect(stripe.subs[0]!.status).toBe("canceled");
    });
    it("leaves access alone for a part of a payment, or an earlier one", async () => {
      stripe.charges.ch_1!.refunded = false;
      stripe.charges.ch_0 = { refunded: true, payment_intent: "pi_0" };
      expect((await stripeWebhook(refund())).status).toBe(200);
      expect((await stripeWebhook(refund("ch_0"))).status).toBe(200);
      // The last payment there was, but for the period before this one.
      stripe.charges.ch_1!.refunded = true;
      stripe.invoices[0]!.created = now - 31 * DAY;
      expect((await stripeWebhook(refund())).status).toBe(200);
      expect(said().match(/"why":"\w+"/g)).toEqual(['"why":"partial"', '"why":"earlier"', '"why":"earlier"']);
      expect([stripe.subs[0]!.status, await hasAccess(), rc.posted]).toEqual(["active", true, []]);
    });
    it("asks Stripe when RevenueCat knows of a refund first, and goes by its answer", async () => {
      setPurchase("tinytransit_monthly", paid({ refunded_at: iso(now) }));
      stripe.charges.ch_1!.refunded = false;
      await rcWebhook({ type: "CANCELLATION", app_user_id: userId });
      expect([stripe.subs[0]!.status, await hasAccess()]).toEqual(["active", true]);
      stripe.charges.ch_1!.refunded = true;
      await rcWebhook({ type: "CANCELLATION", app_user_id: userId });
      expect([stripe.subs[0]!.status, await hasAccess()]).toEqual(["canceled", false]);
    });
    it("cancels later when that failed for a refund it found by itself", async () => {
      setPurchase("tinytransit_monthly", paid({ refunded_at: iso(now) }));
      stripe.stuck = "sub_1";
      expect((await rcWebhook({ type: "CANCELLATION", app_user_id: userId })).status).toBe(503);
      await jobs();
      expect([stripe.subs[0]!.status, await hasAccess(), rc.posted]).toEqual(["active", false, []]);
      stripe.stuck = "";
      await jobs();
      expect(stripe.subs[0]!.status).toBe("canceled");
      expect(rc.posted).toHaveLength(1);
    });
    it("cancels one whose sale was never saved", async () => {
      d1.sqlite.exec("DELETE FROM subscriptions");
      rc.customers.clear();
      rc.onPost = () => {};
      expect((await stripeWebhook(refund())).status).toBe(200);
      expect([stripe.subs[0]!.status, await hasAccess()]).toEqual(["canceled", false]);
    });
    it("stays closed against an answer read before the refund, even when Stripe goes down", async () => {
      rc.onRead = async () => {
        rc.onRead = () => {};
        d1.sqlite.exec("UPDATE subscriptions SET read_at = 0");
        await new BillingStore(d1.db, env.ACCOUNTS_SECRET!, "test").refund(userId, "sub_1", true, now, now * 1000 + ticks + 100);
        d1.sqlite.exec("UPDATE web_purchases SET refunded_at = NULL");
      };
      await rcWebhook({ type: "TEST", app_user_id: userId });
      expect(await hasAccess()).toBe(false);
    });
    it("keeps news that comes while RevenueCat is being told", async () => {
      const store = new BillingStore(d1.db, env.ACCOUNTS_SECRET!, "test");
      const first = await store.startPost(userId, "sub_1", now, 1, 10);
      expect(await store.startPost(userId, "sub_1", now, 2, 11)).toBeNull();
      await store.endPost("sub_1", 10, first!.news);
      expect(await store.toReport(userId)).toEqual(["sub_1"]);
      const second = await store.startPost(userId, "sub_1", now, 3, 12);
      await store.endPost("sub_1", 12, second!.news);
      expect(await store.toReport(userId)).toEqual([]);
    });
    it("tries the others when RevenueCat won't take one", async () => {
      d1.sqlite.prepare("INSERT INTO web_purchases (id, user_id, report_since) VALUES ('sub_0', ?, ?), ('sub_9', ?, ?)").run(userId, now, userId, now);
      rc.busy = 3;
      await jobs();
      expect(rc.posted).toHaveLength(1);
    });
    it("gives a refund days of its own to be passed on", async () => {
      d1.sqlite.prepare("UPDATE web_purchases SET report_since = ? WHERE id = 'sub_1'").run(now - 10 * DAY);
      stripe.stuck = "sub_1";
      await stripeWebhook(refund());
      stripe.stuck = "";
      await jobs();
      expect(stripe.subs[0]!.status).toBe("canceled");
    });
    it("stays within the limit when one account has many to report", async () => {
      rc.busy = 99;
      for (let i = 0; i < 20; i++) {
        stripe.subs.push(bought({ id: `sub_many${i}`, status: "active" }));
        d1.sqlite.prepare("INSERT INTO web_purchases (id, user_id, report_since, refunded_at) VALUES (?, ?, ?, ?)").run(`sub_many${i}`, userId, now, now);
      }
      asked = 0;
      await jobs();
      expect(asked).toBeLessThanOrEqual(20);
    });
    it("leaves one bought since alone", async () => {
      stripe.subs.push(bought({ id: "sub_2", status: "active", created: now + 60, start: now + 60, end: now + 30 * DAY }));
      expect((await stripeWebhook(refund())).status).toBe(200);
      expect(stripe.subs.map((s) => s.status)).toEqual(["canceled", "active"]);
      expect(await hasAccess()).toBe(true);
    });
  });
  it("lets someone in who comes back from paying while RevenueCat is busy", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    d1.sqlite.prepare("UPDATE users SET stripe_customer = 'cus_1' WHERE id = ?").run(userId);
    stripe.subs = [bought({ status: "active" })];
    stripe.sessions = [session()];
    rc.busy = 3;
    expect((await send("/api/billing/return?session_id=cs_test_1")).headers.get("location")).toBe("/?subscribe=done");
    expect(said.mock.calls.join()).toContain("sale_check_failed");
    await jobs();
    expect(rc.posted).toEqual([{ user: userId, subscription: "sub_1" }]);
  });
  it("tells RevenueCat one thing at a time about a subscription", async () => {
    stripe.subs = [bought({ status: "active", customer: "cus_1" })];
    rc.onPost = () => setPurchase("tinytransit_monthly", paid());
    await stripeWebhook(event());
    let [open, most] = [0, 0];
    rc.onPost = async () => {
      most = Math.max(most, ++open);
      await new Promise((done) => setTimeout(done, 3));
      open--;
    };
    const both = await Promise.all([stripeWebhook(event({}, "updated")), stripeWebhook({ type: "invoice.paid", data: { object: { parent: { subscription_details: { subscription: "sub_1" } } } } })]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect([most, rc.posted.length]).toEqual([1, 3]);
    expect(waited.splice(0).every((ms) => ms === 1_000)).toBe(true);
    // One that never finished lets go by itself.
    d1.sqlite.prepare("UPDATE web_purchases SET posting_until = ?").run((now + 30) * 1000);
    expect((await stripeWebhook(event({}, "updated"))).status).toBe(503);
    now += 31;
    expect((await stripeWebhook(event({}, "updated"))).status).toBe(200);
  });
});

describe("the hourly totals", () => {
  const joined = (id: string, at: number) => d1.sqlite.prepare("INSERT INTO users (id, created_at) VALUES (?, ?)").run(id, at);
  const row = (user: string, { store = "stripe", sandbox = 0, trial = 0, started = now - DAY, expires = now + DAY, renews = 1, problem = null as number | null, withdrawn = null as number | null } = {}) =>
    d1.sqlite.prepare(`INSERT INTO subscriptions (user_id, store, sandbox, product_id, is_trial, period_started_at, expires_at, problem_since, will_renew, checked_at, read_at, withdrawn_at)
      VALUES (?, ?, ?, 'tinytransit_monthly', ?, ?, ?, ?, ?, ?, ?, ?)`).run(user, store, sandbox, trial, started, expires, problem, renews, now, now * 1000, withdrawn);
  const logged = async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    await jobs();
    const lines = said.mock.calls.map(([line]) => String(line)).filter((line) => line.includes("users.stats"));
    said.mockRestore();
    expect(lines).toHaveLength(1);
    return JSON.parse(lines[0]!) as Record<string, unknown>;
  };
  beforeEach(() => {
    env.BILLING_MODE = "live";
    env.STRIPE_SECRET_KEY = "rk_live_1";
    d1.sqlite.prepare("DELETE FROM users").run();
  });
  it("counts accounts by UTC day, and nothing but counts", async () => {
    expect(await logged()).toEqual({ event: "users.stats", total: 0, new_1d: 0, new_7d: 0, trialing: 0, paying: 0 });
    const today = now - (now % DAY);
    for (const [i, at] of [today, today - 1, today - 6 * DAY, today - 6 * DAY - 1].entries()) joined(`u${i}`, at);
    expect(await logged()).toEqual({ event: "users.stats", total: 4, new_1d: 1, new_7d: 3, trialing: 0, paying: 0 });
    env.REVISION = "abc12345";
    expect(await logged()).toMatchObject({ event: "users.stats", revision: "abc12345", total: 4 });
  });
  it("counts each person once, and only those whose subscription is open and real", async () => {
    for (const id of ["trial", "paid", "both", "renewing", "failing", "over", "tester", "withdrawn"]) joined(id, 0);
    row("trial", { trial: 1 });
    row("paid", { store: "app_store" });
    row("both", { trial: 1 });
    row("both", { store: "app_store" });
    row("renewing", { expires: now - 60 });
    row("failing", { expires: now - 60, problem: now - 60 });
    row("over", { expires: now - 60, renews: 0 });
    row("tester", { store: "app_store", sandbox: 1 });
    row("withdrawn", { withdrawn: now });
    expect(await logged()).toMatchObject({ total: 8, trialing: 1, paying: 3 });
  });
  it("doesn't hold up the other jobs when it fails", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    joined("u", 0);
    row("u", { store: "app_store", expires: now + 9 * DAY });
    d1.sqlite.prepare("UPDATE subscriptions SET checked_at = ?").run(now - 2 * DAY);
    const db = env.ACCOUNTS!;
    env.ACCOUNTS = { ...db, prepare: (sql: string) => {
      if (sql.includes("new_7d")) throw new Error("no such table");
      return db.prepare(sql);
    }, batch: (s: Parameters<typeof db.batch>[0]) => db.batch(s) } as typeof db;
    asked = 0;
    await jobs();
    expect(said.mock.calls.join()).toContain("user_stats_failed");
    expect(asked).toBeGreaterThan(0);
  });
});
describe("the daily look at every subscription", () => {
  /** Rows that nobody has asked about since `checked`. */
  const rows = async (n: number, checked: number, over: Purchase = {}) => {
    const people: string[] = [];
    for (let i = 0; i < n; i++) {
      const { id } = await person(`p${checked}-${i}`);
      people.push(id);
      d1.sqlite.prepare(`INSERT INTO subscriptions (user_id, store, sandbox, product_id, is_trial, period_started_at, expires_at, will_renew, checked_at, read_at)
        VALUES (?, 'stripe', 1, 'tinytransit_monthly', 0, ?, ?, 1, ?, 0)`).run(id, NOW - 10 * DAY, NOW + 20 * DAY, checked);
      setPurchase("tinytransit_monthly", paid({ purchase_date: iso(NOW - 10 * DAY), expires_date: iso(NOW + 20 * DAY), ...over }), id);
    }
    return people;
  };
  const checkedNow = () => (d1.sqlite.prepare("SELECT user_id AS id FROM subscriptions WHERE checked_at = ?").all(now) as { id: string }[]).map((r) => r.id);

  it("takes 20 a run, the longest unchecked first, and asks no more than one run may", async () => {
    const recent = await rows(3, NOW - HOUR);
    const late = await rows(5, NOW - 2 * DAY);
    const later = await rows(18, NOW - 3 * DAY);
    asked = 0;
    await jobs();
    expect(asked).toBeLessThanOrEqual(50);
    const first = checkedNow();
    expect(first).toHaveLength(20);
    for (const id of later) expect(first).toContain(id);
    await jobs();
    expect(checkedNow().sort()).toEqual([...late, ...later].sort());
    expect(checkedNow()).not.toContain(recent[0]);
  });
  it("ends one whose failed payment nobody told us of", async () => {
    const [id] = await rows(1, NOW - 2 * DAY);
    stripe.subs = [bought({ customer: id!, created: NOW - 40 * DAY, status: "past_due", start: NOW - DAY, end: NOW + 29 * DAY })];
    await jobs();
    expect(d1.sqlite.prepare("SELECT expires_at, problem_since FROM subscriptions WHERE user_id = ?").get(id!)).toEqual({ expires_at: NOW - DAY, problem_since: NOW });
  });
  it("doesn't let ones that keep failing hold up the rest", async () => {
    await rows(20, NOW - 5 * DAY);
    const fine = await rows(1, NOW - 2 * DAY);
    rc.onRead = (id) => {
      if (id !== fine[0]) throw new Error("trouble");
    };
    await jobs();
    now += HOUR;
    await jobs();
    expect(checkedNow()).toContain(fine[0]);
  });
});

describe("deleting an account", () => {
  const remove = () => send("/api/account", { method: "DELETE", headers: { origin: ORIGIN } });
  beforeEach(async () => {
    await post("/api/billing/checkout", { plan: "monthly" });
    stripe.subs = [{ id: "sub_1", status: "active", created: now, product: "tinytransit_monthly", customer: "cus_1" }];
    stripe.sessions = [{ id: "cs_test_open", status: "open" }];
    setPurchase("tinytransit_monthly", paid());
    await look();
  });
  it("cancels with Stripe, closes open payment pages and tells RevenueCat first", async () => {
    expect((await remove()).status).toBe(200);
    expect(stripe.subs[0]!.status).toBe("canceled");
    expect(stripe.expired).toContain("cs_test_open");
    expect(rc.deleted).toEqual([userId]);
    expect(d1.sqlite.prepare("SELECT COUNT(*) AS n FROM subscriptions").get()).toEqual({ n: 0 });
  });
  it("lets no payment page open meanwhile", async () => {
    setPurchase("tinytransit_monthly", paid({ expires_date: iso(now - DAY), unsubscribe_detected_at: iso(now - DAY) }));
    await look();
    const during: number[] = [];
    stripe.onExpire = async () => void during.push((await post("/api/billing/checkout", { plan: "monthly" })).status);
    expect((await remove()).status).toBe(200);
    expect(during).toEqual([429]);
  });
  it("keeps the account when Stripe or RevenueCat can't be told, so it can be tried again", async () => {
    stripe.down = true;
    expect((await remove()).status).toBe(503);
    stripe.down = false;
    rc.down = true;
    expect((await remove()).status).toBe(503);
    expect((await (await send("/api/account")).json())).toMatchObject({ signedIn: true });
    rc.down = false;
    expect((await remove()).status).toBe(200);
  });
});

describe("a turn at opening a payment page", () => {
  it("leaves a turn alone that someone else has taken since", async () => {
    const store = new BillingStore(d1.db, "s".repeat(32), "test");
    expect(await store.takeTurn(userId, "checkout_at", 60, now)).toBe(true);
    expect(await store.takeTurn(userId, "checkout_at", 60, now + 60)).toBe(true);
    await store.endTurn(userId, "checkout_at", now);
    expect(await store.takeTurn(userId, "checkout_at", 60, now + 61)).toBe(false);
  });
});
