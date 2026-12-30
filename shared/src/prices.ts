// What the website charges, where it sells, and until when a buyer in the EU or the UK can withdraw.
// The server checks these against Stripe before every checkout, so changing one means changing both.
export type Plan = "monthly" | "yearly";
export type Currency = "usd" | "eur" | "gbp";

/** In cents. Tax comes on top in dollars and is inside the others, as EU and UK law asks. */
export const PRICES: Record<Currency, Record<Plan, number>> = {
  usd: { monthly: 199, yearly: 1999 },
  eur: { monthly: 249, yearly: 2299 },
  gbp: { monthly: 199, yearly: 1999 },
};
export const TRIAL_DAYS = 14;
export const WITHDRAWAL_DAYS = 14;

/** The 27, then the parts of France and Finland that are in the EU under a country code of their own. */
const EU = new Set("AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK GF GP MF MQ RE YT AX".split(" "));
/**
 * Not for real money yet: the law there asks for emails that nothing sends so far. Everywhere here,
 * a withdrawal has to be confirmed by email. The UK also asks for a notice of each 14 days and a
 * confirmation of every cancellation.
 */
const NOT_YET_LIVE = new Set([...EU, "GB"]);

/** By billing address: whether the 14 days apply. */
export const canWithdraw = (country: string | null) => country === "GB" || (country !== null && EU.has(country));

/**
 * What someone in `country` pays in, or null where the website takes no new subscribers. All of the
 * EU pays in euros. Cloudflare names the country, with XX or T1 when it can't tell. Without
 * Cloudflare there is none, which only a developer's machine should see.
 */
export function currencyIn(country: string | null, live: boolean): Currency | null {
  if (country === null) return live ? null : "usd";
  if (live && NOT_YET_LIVE.has(country)) return null;
  return country === "US" ? "usd" : country === "GB" ? "gbp" : EU.has(country) ? "eur" : null;
}

const SIGN: Record<Currency, string> = { usd: "$", eur: "€", gbp: "£" };
/** "$1.99" */
export const priceText = (currency: Currency, plan: Plan) => `${SIGN[currency]}${(PRICES[currency][plan] / 100).toFixed(2)}`;
