import { describe, expect, it } from "vitest";
import { canWithdraw, currencyIn, priceText } from "./prices";

describe("where the website sells", () => {
  it.each([["US", "usd"], ["GB", "gbp"], ["DE", "eur"], ["FI", "eur"], ["SE", "sek"], ["CZ", "czk"], ["DK", "dkk"], ["HU", "huf"], ["PL", "pln"], ["RO", "ron"], ["RE", "eur"], ["AX", "eur"], [null, "usd"], ["CA", null], ["NO", null], ["CH", null], ["PR", null], ["XX", null], ["T1", null], ["", null]])("%s pays in %s", (country, currency) => {
    expect(currencyIn(country, { live: false, emails: false })).toBe(currency);
  });
  it("takes real money in the US only for now, whatever emails it can send", () => {
    const live = (emails: boolean) => ["US", "GB", "DE", "RE", "CA", null].map((c) => currencyIn(c, { live: true, emails }));
    for (const emails of [false, true]) expect(live(emails)).toEqual(["usd", null, null, null, null, null]);
  });
  it("lets the EU and the UK withdraw, by address", () => {
    expect(["GB", "FR", "MQ", "US", "NO", null].map(canWithdraw)).toEqual([true, true, true, false, false, false]);
  });
});

it("writes the prices as they are charged", () => {
  expect((["usd", "eur", "gbp", "czk", "dkk", "huf", "pln", "ron", "sek"] as const).map((c) => [priceText(c, "monthly"), priceText(c, "yearly")])).toEqual([["$1.99", "$19.99"], ["€2.49", "€22.99"], ["£1.99", "£19.99"], ["CZK 49", "CZK 499"], ["DKK 19", "DKK 179"], ["HUF 999", "HUF 8,990"], ["PLN 9.99", "PLN 99.99"], ["RON 9.99", "RON 99.99"], ["SEK 29", "SEK 249"]]);
});
