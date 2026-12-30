// Temporary: whether the live payment keys were pasted right, asked once from the Worker that holds them,
// while the website is still closed and nobody can buy, and whether the live prices are the ones checkout
// will accept. Signing in proves Google's and Apple's keys. It logs each value's name and "pass", "fail" or
// "unknown", and nothing else. It charges, sells and creates nothing. Remove it, and its call in index.ts,
// once the result has been read.
import { accountsConfig, type AccountsEnv } from "./accounts/config";
import type { Log } from "./axiom";
import { billingConfig, type BillingEnv } from "./billing/config";
import { PriceError, Stripe } from "./billing/stripe";

type Result = "pass" | "fail" | "unknown";
type Env = AccountsEnv & BillingEnv;
/** The Durable Object's own storage. */
export interface Flags { get(key: string): Promise<unknown>; put(key: string, value: unknown): Promise<void> }
interface Deps { fetch: typeof fetch; log: Log }

const TIMEOUT_MS = 10_000;

const DONE = "setup-check-1";
/**
 * Saved before asking, so that a restart can't repeat it. If a restart cut it short there are no lines:
 * change the name and deploy again. Runs once for each `DONE` name, and only on the live site.
 */
export async function setupCheckOnce(env: Env, storage: Flags, deps: Deps): Promise<void> {
  try {
    if (env.BILLING_MODE !== "live" || await storage.get(DONE)) return;
    await storage.put(DONE, true);
    for (const [name, result] of await setupCheck(env, deps)) deps.log(JSON.stringify({ event: "setup_check", name, result }));
  } catch {
    // The site goes on without it. No reason is logged, as it could hold a value.
  }
}

export async function setupCheck(env: Env, { fetch }: Pick<Deps, "fetch">): Promise<[string, Result][]> {
  const ask = (url: string, init: RequestInit = {}) => fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const byStatus = ({ status, body }: Response, good: number[]): Result => {
    void body?.cancel().catch(() => {});
    return good.includes(status) ? "pass" : status === 401 || status === 403 ? "fail" : "unknown";
  };

  const asked: [string, string | undefined, (value: string) => Promise<Result>][] = [
    ["STRIPE_SECRET_KEY", env.STRIPE_SECRET_KEY, async (key) =>
      !/^[rs]k_live_/.test(key) ? "fail" : byStatus(await ask("https://api.stripe.com/v1/prices?limit=1", { headers: { authorization: `Bearer ${key}` } }), [200])],
    // Looking up a customer would create one, so this deletes one that never was.
    ["REVENUECAT_SECRET_KEY", env.REVENUECAT_SECRET_KEY, async (key) =>
      byStatus(await ask(`https://api.revenuecat.com/v1/subscribers/${crypto.randomUUID()}`, { method: "DELETE", headers: { authorization: `Bearer ${key}` } }), [200, 404])],
    ["ACCOUNTS_SECRET", env.ACCOUNTS_SECRET, async (secret) => secret.length >= 32 ? "pass" : "fail"],
    // Only a signed event from the sender proves these. Their shape can still give a wrong paste away.
    ["STRIPE_WEBHOOK_SECRET", env.STRIPE_WEBHOOK_SECRET, async (secret) => secret.startsWith("whsec_") ? "unknown" : "fail"],
    ["REVENUECAT_WEBHOOK_AUTH", env.REVENUECAT_WEBHOOK_AUTH, async (auth) => auth === env.REVENUECAT_WEBHOOK_SIGNING_SECRET ? "fail" : "unknown"],
    ["REVENUECAT_WEBHOOK_SIGNING_SECRET", env.REVENUECAT_WEBHOOK_SIGNING_SECRET, async () => "unknown"],
  ];
  /** Checkout's own check of the price. */
  const price = async (plan: "monthly" | "yearly"): Promise<Result> => {
    try {
      const accounts = accountsConfig(env);
      const stripe = accounts && billingConfig(env, accounts).stripe;
      if (!stripe) return "fail";
      await new Stripe(stripe, fetch).price(plan, "usd");
      return "pass";
    } catch (err) {
      return err instanceof PriceError ? "fail" : "unknown";
    }
  };
  // One at a time: Cloudflare allows only a few open connections, and the feeds need them.
  const results: [string, Result][] = [];
  for (const plan of ["monthly", "yearly"] as const) results.push([`price ${plan}`, await price(plan)]);
  for (const [name, value, check] of asked) {
    // A space at either end came along by accident.
    const spaced = name !== "ACCOUNTS_SECRET" && value !== value?.trim();
    results.push([name, !value || spaced ? "fail" : await check(value).catch(() => "unknown" as const)]);
  }
  return results;
}
