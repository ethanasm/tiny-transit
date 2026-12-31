import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { priceText, TRIAL_DAYS, WITHDRAWAL_DAYS } from "../../shared/src/prices";
import { PASS, PENDING, PENDING_SECONDS, SESSION } from "../../worker/src/accounts/http";
import { PASS_SECONDS } from "../../worker/src/billing/pass";
import { SESSION_SECONDS } from "../../worker/src/accounts/store";

const page = (name: string) => readFileSync(new URL(`../public/${name}.html`, import.meta.url), "utf8");

// These pages are plain files, so nothing else notices when the code moves away from what they promise.
describe("the terms, privacy, support and about pages", () => {
  it("name the cookies the server sets, and how long they last", () => {
    const privacy = page("privacy");
    expect(privacy).toContain(`<code>${SESSION}</code> keeps you signed in for up to ${SESSION_SECONDS / 86_400} days`);
    expect(privacy).toContain(`<code>${PENDING}</code> lasts up to ${PENDING_SECONDS / 60} minutes`);
    expect(privacy).toMatch(new RegExp(`<code>${PASS}</code>[^<]*lasts up to ${PASS_SECONDS / 3600} hour`));
    expect(new Set(privacy.match(/__Host-[a-z-]+/g))).toEqual(new Set([SESSION, PENDING, PASS]));
  });

  it("give the trial and the time to withdraw that the server gives", () => {
    const terms = page("terms");
    expect(terms).toContain(`It lasts ${TRIAL_DAYS} days`);
    expect(terms).toContain(`within ${WITHDRAWAL_DAYS} days of subscribing`);
  });

  it("are led to by both front pages, which share their foot and the app's prices", () => {
    const recorded = JSON.parse(readFileSync(new URL("../public/demo/sf.json", import.meta.url), "utf8")).frames[0].changed.length;
    const [closed, open] = [page("closed"), page("open")];
    const foot = (html: string) => /<!-- The same in[^]*<!-- end -->/.exec(html)?.[0];
    expect(foot(closed)).toBeTruthy();
    expect(foot(open)).toBe(foot(closed));
    for (const html of [closed, open]) {
      for (const to of ["about", "privacy", "terms", "support", "api/auth/google", "api/auth/apple"]) expect(html).toContain(`href="/${to}"`);
      // worker/src/front-door.ts puts how a sign-in went here.
      expect(html).toContain("<!-- said -->");
      // Signing in works without it.
      expect(html.match(/<script\b[^>]*>/gi)).toEqual(['<script src="/front/lights.js" defer>']);
      expect(html).toContain('href="https://511.org/">Powered by 511.org');
      expect(html).toContain('href="https://www.openstreetmap.org/copyright">Map data © OpenStreetMap contributors');
      expect(html).toContain(`<h1>${recorded} trains and&nbsp;buses`);
    }
    expect(open).toContain(`then ${priceText("usd", "monthly")} a month or ${priceText("usd", "yearly")} a year`);
    expect(open).toContain("Plus tax where it applies");
    expect(open).toContain(`${TRIAL_DAYS} days free,`);
    expect(closed).not.toMatch(/\$\d/);
  });

  it("link to each other", () => {
    const pages = ["terms", "privacy", "support"];
    for (const from of pages) for (const to of pages) if (from !== to) expect(page(from), `${from} to ${to}`).toContain(`href="/${to}"`);
  });

  // Google reads this page to check the app's name and use of sign-in data, and it may not run scripts.
  it("name the app on the about page, with its policies, without a script", () => {
    const about = page("about");
    expect(about).toContain("<h1>Tiny Transit</h1>");
    for (const to of ["privacy", "terms"]) expect(about).toContain(`href="/${to}"`);
    expect(about).toMatch(/<p>[^\n]*We use your Google or Apple ID and email address to run your account/);
    expect(about).not.toContain("<script");
  });
});
