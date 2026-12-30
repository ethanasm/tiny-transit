// What the website charges, where it sells, and until when a buyer in the EU or the UK can withdraw.
// The server checks these against Stripe before every checkout, so changing one means changing both.
export type Plan = "monthly" | "yearly";
export type Currency = "usd" | "eur" | "gbp" | "czk" | "dkk" | "huf" | "pln" | "ron" | "sek";

/** In hundredths, as Stripe counts, forints too. Tax comes on top in dollars and is inside the others, as EU and UK law asks. */
export const PRICES: Record<Currency, Record<Plan, number>> = {
  usd: { monthly: 199, yearly: 1999 },
  eur: { monthly: 249, yearly: 2299 },
  gbp: { monthly: 199, yearly: 1999 },
  czk: { monthly: 4900, yearly: 49900 },
  dkk: { monthly: 1900, yearly: 17900 },
  huf: { monthly: 99900, yearly: 899000 },
  pln: { monthly: 999, yearly: 9999 },
  ron: { monthly: 999, yearly: 9999 },
  sek: { monthly: 2900, yearly: 24900 },
};
export const TRIAL_DAYS = 14;
export const WITHDRAWAL_DAYS = 14;
/** How long before a yearly payment in the UK our reminders go, and the last one before a renewal. */
export const TRIAL_REMINDER_DAYS = 10;
export const RENEWAL_REMINDER_DAYS = 35;
export const LAST_REMINDER_DAYS = 15;

/** The 27, then the parts of France and Finland that are in the EU under a country code of their own. */
const EU = new Set("AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK GF GP MF MQ RE YT AX".split(" "));
/** The EU countries without the euro. In euros, Stripe's page would offer them its own conversion at another amount. */
const LOCAL: Record<string, Currency> = { CZ: "czk", DK: "dkk", HU: "huf", PL: "pln", RO: "ron", SE: "sek" };
/** Where real money is taken. The launch is US only: the EU and the UK are built, and stay closed until they are added here. */
const LIVE = new Set(["US"]);
/**
 * Not yet, even once it is in LIVE. In the UK the page has to say how many days before a payment each reminder
 * comes, and Link's before the end of a trial hasn't been seen yet.
 */
const NOT_YET_LIVE = new Set(["GB"]);

/** By billing address: whether the 14 days apply. */
export const canWithdraw = (country: string | null) => country === "GB" || (country !== null && EU.has(country));

/**
 * What someone in `country` pays in, or null where the website takes no new subscribers. Cloudflare names the country, with XX or T1 when it can't tell. Without
 * Cloudflare there is none, which only a developer's machine should see. For real money, the EU and
 * the UK need a server that can send the emails the law asks for (`emails`).
 */
export function currencyIn(country: string | null, { live, emails }: { live: boolean; emails: boolean }): Currency | null {
  if (country === null) return live ? null : "usd";
  if (live && (!LIVE.has(country) || NOT_YET_LIVE.has(country) || (canWithdraw(country) && !emails))) return null;
  return country === "US" ? "usd" : country === "GB" ? "gbp" : (LOCAL[country] ?? (EU.has(country) ? "eur" : null));
}

/** A crown is "kr" in two of them, so the others go by their codes. */
const SIGN: Partial<Record<Currency, string>> = { usd: "$", eur: "€", gbp: "£" };
/** "$1.99", "SEK 29" */
export const priceText = (currency: Currency, plan: Plan): string => moneyText(currency, PRICES[currency][plan]);

/** The same for any amount in hundredths. */
export function moneyText(currency: Currency, hundredths: number): string {
  const amount = hundredths / 100;
  const digits = Number.isInteger(amount) ? 0 : 2;
  return `${SIGN[currency] ?? `${currency.toUpperCase()} `}${amount.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}
