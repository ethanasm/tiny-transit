import { describe, expect, it, vi } from "vitest";

vi.mock("./account.css", () => ({}));
const { planTerms, subscriptionText } = await import("./account");

const NOW = Date.UTC(2027, 0, 1, 20) / 1000;
const DAY = 86_400;
const sub = { store: "stripe" as const, plan: "monthly" as const, trial: false, expiresAt: NOW + 10 * DAY, graceUntil: null, willRenew: true, paymentProblem: false };

describe("what a plan costs", () => {
  it("gives the first charge and its day before a trial, and today's charge without one", () => {
    expect(planTerms("yearly", true, NOW)).toMatch(/^Free until January 15, 2027\. Your first charge of \$14\.99 is on that day, plus tax .*renews every year/);
    expect(planTerms("monthly", false, NOW)).toMatch(/^You pay \$1\.99 today, plus tax .*renews every month/);
    expect(planTerms("monthly", false, NOW)).toContain("LINK.COM");
  });
});

describe("where a subscription stands", () => {
  it.each([
    [{}, "$1.99 a month. Paid on this website. Renews January 11, 2027."],
    [{ store: "app_store" as const, plan: "yearly" as const }, "$14.99 a year. Paid through Apple. Renews January 11, 2027."],
    [{ trial: true }, "Free trial until January 11, 2027, then $1.99 a month. Paid on this website."],
    [{ trial: true, willRenew: false }, "Free trial. Paid on this website. Cancelled, with access until January 11, 2027."],
    [{ willRenew: false }, "$1.99 a month. Paid on this website. Cancelled, with access until January 11, 2027."],
    [{ expiresAt: NOW - 3600 }, "$1.99 a month. Paid on this website. Renewing now."],
    [{ expiresAt: NOW - 2 * DAY }, "$1.99 a month. Paid on this website. Ended December 30, 2026."],
    [{ expiresAt: NOW - DAY, willRenew: false }, "$1.99 a month. Paid on this website. Ended December 31, 2026."],
    [{ expiresAt: NOW - DAY, graceUntil: NOW + DAY, paymentProblem: true }, "$1.99 a month. Paid on this website. The last payment didn’t go through. Fix it by January 2, 2027 to keep access."],
    [{ expiresAt: NOW - DAY, paymentProblem: true }, "$1.99 a month. Paid on this website. The last payment didn’t go through."],
  ])("%o", (over, text) => expect(subscriptionText({ ...sub, ...over }, NOW)).toBe(text));
});
