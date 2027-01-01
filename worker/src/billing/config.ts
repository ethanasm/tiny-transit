// What payment needs, on top of accounts. The names are the same in all four of the owner's apps.
import type { Plan } from "../../../shared/src/prices";
import type { AccountsConfig, AccountsEnv } from "../accounts/config";

/** The product ids, the same in Stripe and in App Store Connect. A new price is a new product. */
export const PRODUCTS = { monthly: "tinytransit_monthly", yearly: "tinytransit_yearly" } as const satisfies Record<Plan, string>;
export const planOf = (productId: string) => (Object.keys(PRODUCTS) as Plan[]).find((p) => PRODUCTS[p] === productId) ?? null;
export const isOurProduct = (id: string) => (Object.values(PRODUCTS) as string[]).includes(id);

/** This app's name in Stripe's metadata. One Stripe account sells four apps. */
export const APP = "tinytransit";

export interface BillingEnv extends AccountsEnv {
  /** The commit that is running, short. deploy.yml sets it. */
  REVISION?: string;
  /**
   * "on" gives the free map's data (/api/public/…, which has no arrival times) to anyone. Anything else
   * keeps it for people with access. It opens nothing else: the page itself goes by SITE_OPEN.
   */
  PUBLIC_MAP?: string;
  /**
   * "on" lets people with access share a ride (share.ts). Anything else and its address doesn't exist.
   * It needs migration 0008 in the database first.
   */
  RIDE_LINKS?: string;
  /**
   * "on" lets subscribers pair a screen at home (board.ts). Anything else and its addresses don't exist.
   * It needs migration 0009 in the database first.
   */
  METRO_BOARD?: string;
  /**
   * "on" lets subscribers have updates sent to the Lock Screen of an iPhone with a trip under way (trip-push.ts). Anything else, or
   * without the two below, and its address doesn't exist.
   */
  TRIP_UPDATES?: string;
  /** A key from the Apple developer account with Apple Push Notifications service: its id, and the .p8 file. */
  APNS_KEY_ID?: string;
  APNS_PRIVATE_KEY?: string;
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
  /**
   * Of this server's own endpoint at Stripe, which needs these events and no others:
   * customer.subscription.created, customer.subscription.updated, customer.subscription.deleted,
   * invoice.paid and charge.refunded.
   */
  STRIPE_WEBHOOK_SECRET?: string;
  /** The customer portal's settings for this app (bpc_…). */
  STRIPE_PORTAL_CONFIGURATION?: string;
  REVENUECAT_SECRET_KEY?: string;
  REVENUECAT_STRIPE_PUBLIC_KEY?: string;
  REVENUECAT_WEBHOOK_AUTH?: string;
  REVENUECAT_WEBHOOK_SIGNING_SECRET?: string;
  /**
   * Can only send. Without it the website doesn't sell in the EU and the UK for real money, so set it
   * in live only once a withdrawal email has arrived in a test. It needs ethanasm.me verified in
   * Resend, and tinytransit@ethanasm.me as an email source for Sign in with Apple in the developer
   * account: Apple turns away mail to its hidden addresses from anyone else.
   */
  RESEND_API_KEY?: string;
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
  /** Resend's key, or null when no email can be sent. */
  emailKey: string | null;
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
  return { revenueCat, stripe, emailKey: env.RESEND_API_KEY || null };
}
