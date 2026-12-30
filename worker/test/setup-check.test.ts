import { describe, expect, it, vi } from "vitest";
import type { Database } from "../src/accounts/d1";
import { type Flags, setupCheck, setupCheckOnce } from "../src/setup-check";

const env = {
  ACCOUNTS: {} as Database, BILLING_SERVER: "https://tt.example", STRIPE_PORTAL_CONFIGURATION: "bpc_x", REVENUECAT_STRIPE_PUBLIC_KEY: "strp_x",
  BILLING_MODE: "live",
  ACCOUNTS_SECRET: "accounts-madeup-".repeat(2),
  STRIPE_SECRET_KEY: "rk_live_madeup", REVENUECAT_SECRET_KEY: "rc-madeup",
  STRIPE_WEBHOOK_SECRET: "whsec_madeup", REVENUECAT_WEBHOOK_AUTH: "auth-madeup", REVENUECAT_WEBHOOK_SIGNING_SECRET: "signing-madeup",
};
type Answer = [number, unknown];
const GOOD: Record<string, Answer> = {
  "api.stripe.com": [200, null], "api.revenuecat.com": [404, {}],
};
const answering = (answers: Record<string, Answer>) => vi.fn(async (url: string | URL | Request) => {
  const asked = new URL(String(url));
  let [status, body] = answers[asked.host]!;
  body ??= { data: [{ id: "price_x", currency: "usd", unit_amount: asked.search.includes("yearly") ? 1999 : 199, tax_behavior: "exclusive" }] };
  return Response.json(body, { status });
}) as unknown as typeof fetch;
const run = async (answers = GOOD, changes = {}) => Object.fromEntries(await setupCheck({ ...env, ...changes }, { fetch: answering(answers) }));
const UNPROVED = { ACCOUNTS_SECRET: "pass", STRIPE_WEBHOOK_SECRET: "unknown", REVENUECAT_WEBHOOK_AUTH: "unknown", REVENUECAT_WEBHOOK_SIGNING_SECRET: "unknown" };

const PRICED = { "price monthly": "pass", "price yearly": "pass" }, UNPRICED = { "price monthly": "unknown", "price yearly": "unknown" };

describe("the one-time setup check", () => {
  it("passes keys their owners accept, and can't tell for the webhook secrets", async () => {
    expect(await run()).toEqual({ ...PRICED, STRIPE_SECRET_KEY: "pass", REVENUECAT_SECRET_KEY: "pass", ...UNPROVED });
  });
  it("fails keys their owners refuse", async () => {
    expect(await run({ "api.stripe.com": [401, {}], "api.revenuecat.com": [401, {}] }))
      .toEqual({ ...UNPRICED, STRIPE_SECRET_KEY: "fail", REVENUECAT_SECRET_KEY: "fail", ...UNPROVED });
  });
  it("fails a live price that checkout would refuse", async () => {
    const price = (change: object): Answer => [200, { data: [{ id: "price_x", currency: "usd", unit_amount: 199, tax_behavior: "exclusive", ...change }] }];
    expect(await run({ ...GOOD, "api.stripe.com": price({}) })).toMatchObject({ "price monthly": "pass", "price yearly": "fail" });
    expect(await run({ ...GOOD, "api.stripe.com": price({ tax_behavior: "unspecified" }) })).toMatchObject({ "price monthly": "fail", STRIPE_SECRET_KEY: "pass" });
    expect(await run({ ...GOOD, "api.stripe.com": [200, { data: [] }] })).toMatchObject({ "price monthly": "fail" });
  });
  it("can't tell when they're down", async () => {
    const down: Answer = [503, {}];
    const result = await run({ "api.stripe.com": down, "api.revenuecat.com": down });
    expect(result).toEqual({ ...UNPRICED, STRIPE_SECRET_KEY: "unknown", REVENUECAT_SECRET_KEY: "unknown", ...UNPROVED });
  });
  it("fails a missing, spaced, test-mode or unreadable value", async () => {
    expect(await run(GOOD, { STRIPE_SECRET_KEY: "rk_test_x", REVENUECAT_SECRET_KEY: " x", ACCOUNTS_SECRET: "short", STRIPE_WEBHOOK_SECRET: "x", REVENUECAT_WEBHOOK_AUTH: "signing-madeup" }))
      .toEqual({ ...UNPRICED, STRIPE_SECRET_KEY: "fail", REVENUECAT_SECRET_KEY: "fail", ACCOUNTS_SECRET: "fail", STRIPE_WEBHOOK_SECRET: "fail", REVENUECAT_WEBHOOK_AUTH: "fail", REVENUECAT_WEBHOOK_SIGNING_SECRET: "unknown" });
  });

  it("allows a space inside the webhook's header, but not around it", async () => {
    expect((await run(GOOD, { REVENUECAT_WEBHOOK_AUTH: "Bearer abc" })).REVENUECAT_WEBHOOK_AUTH).toBe("unknown");
    expect((await run(GOOD, { REVENUECAT_WEBHOOK_AUTH: "Bearer abc " })).REVENUECAT_WEBHOOK_AUTH).toBe("fail");
  });

  const storage = (): Flags => {
    const kept = new Map<string, unknown>();
    return { get: async (key: string) => kept.get(key), put: async (key: string, value: unknown) => void kept.set(key, value) };
  };
  it("runs once, and logs names and results only", async () => {
    const lines: string[] = [], kept = storage(), fetch = answering(GOOD);
    const deps = { fetch, log: (line: string) => void lines.push(line) };
    await setupCheckOnce(env, kept, deps);
    await setupCheckOnce(env, kept, deps);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(lines).toHaveLength(8);
    for (const line of lines) {
      expect(Object.keys(JSON.parse(line))).toEqual(["event", "name", "result"]);
      expect(line).not.toContain("madeup");
    }
  });
  it("stays out of the test copy, and never throws", async () => {
    const fetch = answering(GOOD), log = vi.fn();
    for (const mode of ["test", undefined]) await setupCheckOnce({ ...env, BILLING_MODE: mode }, storage(), { fetch, log });
    expect(fetch).not.toHaveBeenCalled();
    const broken: Flags = { get: async () => { throw new Error("rk_live_madeup"); }, put: async () => {} };
    await expect(setupCheckOnce(env, broken, { fetch, log })).resolves.toBeUndefined();
    expect(log).not.toHaveBeenCalled();
  });
});
