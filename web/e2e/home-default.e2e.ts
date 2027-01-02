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
  await page.evaluate(signedIn);
  await page.goto("/?demo");
  await expect(page.locator(OLD)).toBeVisible();
  await expect(page.locator(NEW)).toHaveCount(0);
});

test("a subscription that is over ends at the demo, once, at the plain address", async ({ page }) => {
  await page.addInitScript(signedIn);
  let loads = 0;
  page.on("load", () => loads++);
  await page.route("**/api/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    return path === "/api/account" ? r.fulfill({ json: { signedIn: true, access: false, providers: ["google"], currency: "usd", identities: [], free: false, trialUsed: true, canSubscribe: true, subscriptions: [] } })
      : r.fulfill({ status: 402, json: {} });
  });
  await page.goto("/");
  await expect(page.locator(".demo-label")).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await page.waitForTimeout(1000);
  expect(loads).toBeLessThanOrEqual(2);
});
