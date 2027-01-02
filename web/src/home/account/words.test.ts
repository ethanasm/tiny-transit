import { describe, expect, it } from "vitest";
import { buyText, offerTitle, terms } from "./words";

const NOW = Date.UTC(2027, 0, 1, 12) / 1000;

describe("what the offer says about money", () => {
  it("puts the price, the day it is first charged and the renewal above the button", () => {
    expect(terms("yearly", "usd", true, NOW)[0]).toBe("We’ll charge your payment method $19.99, plus tax where it applies, on January 15, 2027. Renews every year at $19.99/year until canceled. Cancel before renewal in your account.");
    expect(terms("monthly", "usd", false, NOW)[0]).toBe("We’ll charge your payment method $1.99, plus tax where it applies, today. Renews every month at $1.99/month until canceled. Cancel before renewal in your account.");
  });
  it("names the free days only to someone who gets them, and the full price either way", () => {
    expect(offerTitle("usd", "yearly", true)).toBe("14 days free, then $19.99/year");
    expect(offerTitle("usd", "yearly", false)).toBe("$19.99/year");
    expect(buyText("usd", "monthly", true)).toBe("Start free trial, then $1.99/month");
    expect(buyText("usd", "monthly", false)).toBe("Subscribe and pay $1.99/month");
  });
  it("keeps what the EU and the UK ask for", () => {
    expect(terms("yearly", "eur", true, NOW).join(" ")).toMatch(/VAT included.*withdraw within 14 days/);
  });
});
