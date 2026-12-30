// What payment needs, on top of accounts. The names are the same in all four of the owner's apps.
import type { AccountsConfig, AccountsEnv } from "../accounts/config";

/** The product ids, the same in Stripe and in App Store Connect. A new price is a new product. */
export const PRODUCTS = { monthly: "tinytransit_monthly", yearly: "tinytransit_yearly" } as const;
export type Plan = keyof typeof PRODUCTS;
export const isOurProduct = (id: string) => (Object.values(PRODUCTS) as string[]).includes(id);

/** This app's name in Stripe's metadata. One Stripe account sells four apps. */
export const APP = "tinytransit";
export const BUNDLE_ID = "me.ethanasm.tinytransit";
export const TRIAL_DAYS = 14;

export interface BillingEnv extends AccountsEnv {
  /**
   * A restricted key for this app: rk_test_… or rk_live_…, matching BILLING_MODE.
   */
  STRIPE_SECRET_KEY?: string;
  /**
   * This server's own address, such as https://tiny-transit.ethanasm.me, for coming back from Stripe
   * and to tell its checkouts from another server's. Servers with their own databases can share a
   * Stripe sandbox only if each has its own, or they would cancel each other's purchases: on a
   * developer's machine, use a name such as http://anna.localhost:8787. It can't be read from the
   * request, because `wrangler dev` gives every machine the public site's address there.
   */
  BILLING_SERVER?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  /** The customer portal's settings for this app (bpc_…). */
  STRIPE_PORTAL_CONFIGURATION?: string;
  REVENUECAT_SECRET_KEY?: string;
  REVENUECAT_STRIPE_PUBLIC_KEY?: string;
  REVENUECAT_WEBHOOK_AUTH?: string;
  REVENUECAT_WEBHOOK_SIGNING_SECRET?: string;
}

export interface RevenueCatConfig {
  secretKey: string;
  webhookAuth: string;
  webhookSecret: string;
}

export interface StripeConfig {
  secretKey: string;
  webhookSecret: string;
  portal: string;
  /** An origin, with no slash at the end. */
  server: string;
  /** For telling RevenueCat about a purchase made with Stripe. */
  revenueCatKey: string;
}

export interface BillingConfig {
  /** Null until RevenueCat is set up: nobody's payment can be looked up. */
  revenueCat: RevenueCatConfig | null;
  /** Null until Stripe is set up: the website can't sell. */
  stripe: StripeConfig | null;
}

export function billingConfig(env: BillingEnv, accounts: AccountsConfig): BillingConfig {
  const revenueCat = env.REVENUECAT_SECRET_KEY && env.REVENUECAT_WEBHOOK_AUTH && env.REVENUECAT_WEBHOOK_SIGNING_SECRET
    ? { secretKey: env.REVENUECAT_SECRET_KEY, webhookAuth: env.REVENUECAT_WEBHOOK_AUTH, webhookSecret: env.REVENUECAT_WEBHOOK_SIGNING_SECRET }
    : null;
  const key = env.STRIPE_SECRET_KEY;
  // Real charges in a test, or a free ride in production, would both be silent.
  if (key && !new RegExp(`^[rs]k_${accounts.mode}_`).test(key)) throw new Error("STRIPE_SECRET_KEY doesn't match BILLING_MODE");
  const server = env.BILLING_SERVER;
  if (server && !(URL.canParse(server) && new URL(server).origin === server)) throw new Error("BILLING_SERVER must be an address without a path");
  const stripe = revenueCat && key && server && env.STRIPE_WEBHOOK_SECRET && env.STRIPE_PORTAL_CONFIGURATION && env.REVENUECAT_STRIPE_PUBLIC_KEY
    ? { secretKey: key, webhookSecret: env.STRIPE_WEBHOOK_SECRET, portal: env.STRIPE_PORTAL_CONFIGURATION, server, revenueCatKey: env.REVENUECAT_STRIPE_PUBLIC_KEY }
    : null;
  return { revenueCat, stripe };
}
