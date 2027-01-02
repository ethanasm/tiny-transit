// Who gets the new home at the plain address, and who gets the older page.
import { expect, test } from "@playwright/test";
import { open } from "./home-page";

const signedIn = () => localStorage.setItem("tt-account", "1");
const NEW = ".h-panel h1", OLD = ".sf-home";

test("someone who has signed in gets the new home, and /?home=old is the older one", async ({ page }) => {
  await page.addInitScript(signedIn);
  await open(page, { url: "/" });
  await expect(page.locator(NEW)).toContainText("Nearby stops");
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/?home=old");
  await expect(page.locator(OLD)).toBeVisible();
  await expect(page.locator(NEW)).toHaveCount(0);
});

test("someone who has just signed in gets it at once", async ({ page }) => {
  await open(page, { url: "/?signin=ok" });
  await expect(page.locator(NEW)).toContainText("Nearby stops");
  await expect(page).toHaveURL(/\/$/);
});

test("the demo and everyone who hasn't signed in get the older page", async ({ page }) => {
  await open(page, { url: "/", rows: false });
  await expect(page.locator(OLD)).toBeVisible();
  // The account's own answer says so too.
  await page.route("**/api/account", (r) => r.fulfill({ json: { signedIn: false } }));
  await page.reload();
  await expect(page.locator(OLD)).toBeVisible();
  await expect(page.locator(NEW)).toHaveCount(0);
  await page.evaluate(signedIn);
  await page.goto("/?demo");
  await expect(page.locator(OLD)).toBeVisible();
  await expect(page.locator(NEW)).toHaveCount(0);
});

for (const [who, url, pass, signedIn, slow, failedRail] of [
  ["a subscription that is over", "/", 402, true],
  ["a subscription that is over when the home map fails", "/", 402, true, false, true],
  ["a pass that has run out", "/", 401, true],
  ["a session that has run out", "/", 401, false],
  ["a session that has run out with a slow account check", "/", 401, false, true],
  ["a browser that refuses the cookie", "/?signin=ok", 200, true],
] as const) test(`${who} ends at the demo, once, at the plain address`, async ({ page }) => {
  if (url === "/") await page.addInitScript(() => {
    if (sessionStorage.getItem("begun")) return;
    sessionStorage.setItem("begun", "1");
    localStorage.setItem("tt-account", "1");
    localStorage.setItem("tiny-transit:recent-places", "[]");
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const documents: string[] = [];
  page.on("request", (r) => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) documents.push(new URL(r.url()).pathname);
  });
  // Only the initial home request fails. The demo loads its own copy.
  if (failedRail) await page.route("**/sf/rail.json", (r) => r.abort(), { times: 1 });
  let release!: () => void;
  const assets = new Promise<void>((done) => { release = done; });
  let reply: Promise<void> | undefined;
  await page.route("**/api/**", async (r) => {
    const path = new URL(r.request().url()).pathname;
    // A stalled map must never postpone clearing the previous rider’s places.
    if (slow && path === "/api/static") await assets;
    if (slow && path === "/api/account") {
      // Keep the account unknown past the old three-second redirect, including any retries.
      reply ??= new Promise<void>((done) => setTimeout(done, 4000));
      await reply;
    }
    return path === "/api/account" ? r.fulfill({ json: { signedIn, access: pass === 200, providers: ["google"], currency: "usd", identities: [], free: false, trialUsed: true, canSubscribe: true, subscriptions: [] } })
      : r.fulfill({ status: path === "/api/pass" ? pass : 402, json: {} });
  });
  await page.goto(url);
  try {
    if (!signedIn) await page.waitForFunction(() =>
      localStorage.getItem("tt-account") === null && localStorage.getItem("tiny-transit:recent-places") === null,
      undefined, { timeout: 15000 });
  } finally {
    release();
  }
  await expect(page.locator(".demo-label")).toBeVisible({ timeout: 10000 });
  await expect(page).toHaveURL(/\/$/);
  await page.waitForTimeout(1000);
  await expect(page.locator(".sf-map")).toBeVisible();
  await expect(page.locator("#failed")).toBeHidden();
  if (pass === 402) expect(documents).toEqual(["/"]);
  else expect(documents.length).toBeLessThanOrEqual(2);
  // The map draws behind the demo's label too.
  expect(errors).toEqual([]);
});
