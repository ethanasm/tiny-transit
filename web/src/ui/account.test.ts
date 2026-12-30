import { describe, expect, it, vi } from "vitest";

vi.mock("./account.css", () => ({}));
const { planTerms, signedInWith, subscriptionText, thanksText } = await import("./account");

const NOW = Date.UTC(2027, 0, 1, 20) / 1000;
const DAY = 86_400;
const sub = { store: "stripe" as const, plan: "monthly" as const, trial: false, expiresAt: NOW + 10 * DAY, willRenew: true, paymentProblem: false, currency: "usd" as const, withdrawUntil: null };

describe("what a plan costs", () => {
  it("gives the first charge and its day before a trial, and today's charge without one", () => {
    expect(planTerms("yearly", "usd", true, NOW)).toEqual([
      "Free until January 15, 2027. Your first charge of $19.99, plus tax where it applies, is on that day. Then it renews every year for the same price until you cancel.",
      "Cancel any time under Account, Manage subscription. Cancel before January 15, 2027 and you pay nothing. Your statement will show LINK.COM.",
    ]);
    expect(planTerms("monthly", "usd", false, NOW)[0]).toMatch(/^You pay \$1\.99 today, plus tax .*renews every month/);
  });
  it("adds the right to withdraw and the reminders in the EU and the UK, with VAT in the price", () => {
    expect(planTerms("yearly", "eur", true, NOW)).toEqual([
      "Free until January 15, 2027. Your first charge of €22.99, with VAT included, is on that day. Then it renews every year for the same price until you cancel.",
      expect.stringContaining("Cancel any time"),
      "You can withdraw within 14 days of subscribing, and again within 14 days of your first payment or of a yearly renewal, and get that payment back in full. There is a button for it under Account.",
      "You get a reminder by email before the trial ends, and before each yearly renewal.",
    ]);
    expect(planTerms("monthly", "gbp", false, NOW).slice(2)).toEqual([
      "You can withdraw within 14 days of paying, and get that payment back in full. There is a button for it under Account.",
      "You get a reminder by email about every 6 months.",
    ]);
    expect(planTerms("yearly", "gbp", true, NOW).at(-1)).toBe("We email you a reminder 10 days before the trial ends, and 35 days before each yearly renewal. A second one comes shortly before the trial ends, and 15 days before each renewal.");
    expect(planTerms("yearly", "gbp", false, NOW).at(-1)).toBe("We email you a reminder 35 days before each yearly renewal. A second one comes 15 days before each renewal.");
    expect(planTerms("monthly", "eur", false, NOW).join(" ")).not.toContain("plus tax");
  });
});

describe("where a subscription stands", () => {
  it.each([
    [{}, "$1.99 a month. Paid on this website. Renews January 11, 2027."],
    [{ plan: "yearly" as const, currency: "eur" as const }, "€22.99 a year. Paid on this website. Renews January 11, 2027."],
    [{ store: "app_store" as const, plan: "yearly" as const, currency: null }, "Yearly plan. Paid through Apple. Renews January 11, 2027."],
    [{ store: "app_store" as const, trial: true, currency: null }, "Free trial until January 11, 2027, then you pay every month. Paid through Apple. To avoid the charge, cancel at least 24 hours earlier."],
    [{ trial: true }, "Free trial until January 11, 2027, then $1.99 a month. Paid on this website."],
    [{ trial: true, willRenew: false }, "Free trial. Paid on this website. Cancelled, with access until January 11, 2027."],
    [{ willRenew: false }, "$1.99 a month. Paid on this website. Cancelled, with access until January 11, 2027."],
    [{ expiresAt: NOW - 3600 }, "$1.99 a month. Paid on this website. Renewing now."],
    [{ expiresAt: NOW - 2 * DAY }, "$1.99 a month. Paid on this website. Ended December 30, 2026."],
    [{ expiresAt: NOW - DAY, willRenew: false }, "$1.99 a month. Paid on this website. Ended December 31, 2026."],
    [{ expiresAt: NOW + DAY, paymentProblem: true }, "$1.99 a month. Paid on this website. Payment didn’t go through. Fix it by January 2, 2027 to keep access."],
    [{ expiresAt: NOW - DAY, paymentProblem: true }, "$1.99 a month. Paid on this website. The live map opens again as soon as your payment goes through."],
  ])("%o", (over, text) => expect(subscriptionText({ ...sub, ...over }, NOW)).toBe(text));
});

describe("what someone who has just subscribed is told", () => {
  const trial = { trial: true, willRenew: true, expiresAt: Date.UTC(2027, 0, 13, 20) / 1000 };

  it("gives Apple's deadline for a trial paid through Apple, and the trial's end for one paid here", () => {
    expect(thanksText({ ...trial, store: "app_store" })).toBe(
      "Your free trial has started. The first charge is on January 13, 2027. To avoid it, cancel at least 24 hours earlier.");
    expect(thanksText({ ...trial, store: "stripe" })).toBe(
      "Your free trial has started. The first charge is on January 13, 2027, unless you cancel before then.");
  });
});

describe("who is signed in", () => {
  it("shows an address once, with every way that leads to it, and different ones apart", () => {
    const google = { provider: "google" as const, email: "rider@example.com" };
    expect(signedInWith([google, { provider: "apple", email: "Rider@example.com" }])).toEqual([{ email: "rider@example.com", with: "Signed in with Google and Apple" }]);
    expect(signedInWith([google, { provider: "apple", email: "x@privaterelay.appleid.com" }])).toEqual([
      { email: "rider@example.com", with: "Signed in with Google" }, { email: "x@privaterelay.appleid.com", with: "Signed in with Apple" },
    ]);
    expect(signedInWith([{ provider: "apple", email: null }, { provider: "google", email: null }])).toEqual([{ email: null, with: "Signed in with Apple" }, { email: null, with: "Signed in with Google" }]);
  });
});
