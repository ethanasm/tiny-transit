// The paid app's pages, against a stand-in for the Worker's account and payment routes. The routes
// themselves are tested in worker/test/billing.test.ts.
// The older page, which someone who has signed in gets at /?home=old. The new home's are in home-account.e2e.ts.
import type { Page } from "@playwright/test";
import { expect, showMap, test } from "./page.ts";

const DAY = 86_400;
const now = Math.floor(Date.now() / 1000);
const providers = ["google", "apple"];
const signedOut = { signedIn: false, providers, currency: "usd" };
const member = {
  signedIn: true, providers, currency: "usd", identities: [{ provider: "google", email: "rider@example.com" }], access: true, free: false, trialUsed: true, canSubscribe: true,
  subscriptions: [{ store: "stripe", plan: "monthly", trial: false, expiresAt: now + 9 * DAY, willRenew: true, paymentProblem: false, currency: "usd", withdrawUntil: null as number | null }],
};
const unpaid = { ...member, access: false, trialUsed: false, subscriptions: [] };

/** `account` null is the server with payment switched off. */
async function server(page: Page, account: object | null, extra: Record<string, { status?: number; json: object }> = {}) {
  const calls: string[] = [];
  let pass = false;
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    calls.push(`${request.method()} ${path}${request.postData() ?? ""}`);
    if (path === "/api/static") return route.fulfill({ status: 503, json: {} });
    if (extra[path]) return route.fulfill(extra[path]);
    const live = path === "/api/snapshot" || path === "/api/sf-vehicles";
    const has = account && "access" in account && account.access;
    if (path === "/api/pass" && account) {
      pass = !!has;
      return route.fulfill({ status: has ? 200 : "access" in account ? 402 : 401, json: {} });
    }
    if (live && account && !pass) return route.fulfill({ status: 402, json: {} });
    if (path === "/api/sf-vehicles") return route.fulfill({ json: { vehicles: [], upcoming: [] } });
    if (path === "/api/snapshot") return route.fulfill({ json: { generatedAt: now, vehicles: [], trips: [], stale: { muni: false, bart: false }, fetchedAt: { muniPositions: now, muniTrips: now, bart: now } } });
    if (path === "/api/account" && account) return route.fulfill({ json: account });
    return route.fulfill({ status: 404, json: {} });
  });
  return calls;
}
const bar = (page: Page) => page.getByRole("region", { name: "Subscribe" });
const dialog = (page: Page) => page.locator("dialog.acct");

test("while payment is switched off, the page is as it was", async ({ page }) => {
  const calls = await server(page, null);
  await page.goto("/?home=old");
  await expect.poll(() => calls).toContain("GET /api/sf-vehicles");
  await expect(page.locator(".sf-home")).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Account" })).toHaveCount(0);
  expect(calls.filter((c) => /account|pass|billing/.test(c))).toEqual([]);
  // Nor does the address get to say otherwise.
  for (const said of ["subscribe=checking", "subscribe=done", "signin=constructor"]) {
    calls.length = 0;
    await page.goto(`/?${said}`);
    await expect.poll(() => calls).toContain("GET /api/account");
    await expect(page).not.toHaveURL(/subscribe|signin/);
    await expect(dialog(page)).toHaveCount(0);
  }
});

test("someone signed out sees a labelled recording and can sign in", async ({ page }) => {
  await server(page, signedOut);
  await page.goto("/?from=powell&to=embarcadero");
  await expect(page.getByText("Recorded demo, not live", { exact: true })).toBeVisible();
  await expect(bar(page)).toContainText("14 days free, then $1.99 a month or $19.99 a year.");
  // Nothing here should pass for live times or a trip to take.
  for (const hidden of [".sf-home", ".sf-near", ".map-note"]) await expect(page.locator(hidden).filter({ visible: true })).toHaveCount(0);
  await bar(page).getByRole("button", { name: "Try it free" }).click();
  await expect(dialog(page).getByRole("link", { name: "Continue with Google" })).toHaveAttribute("href", /^\/api\/auth\/google\?return=/);
  await expect(dialog(page).getByRole("link", { name: "Continue with Apple" })).toHaveAttribute("href", /^\/api\/auth\/apple\?return=/);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();
});

for (const width of [320, 360, 390, 1280]) test(`the offer sits under the map's credit and buttons, and panels stop above it, ${width} wide`, async ({ page }) => {
  await page.setViewportSize({ width, height: 700 });
  await server(page, signedOut);
  await page.goto("/?home=old");
  await expect(bar(page)).toBeVisible();
  // Its words fit inside it.
  await expect.poll(() => bar(page).evaluate((b) => b.scrollHeight - b.clientHeight)).toBeLessThanOrEqual(0);
  const bottom = async (what: string) => {
    const b = (await page.locator(what).boundingBox())!;
    return b.y + b.height;
  };
  const offer = (await bar(page).boundingBox())!;
  expect(offer.y + offer.height).toBeCloseTo(700, 0);
  expect(await bottom(".attrib")).toBeLessThanOrEqual(offer.y);
  await page.locator(".float-menu").click();
  await expect(page.locator("#map-menu")).toBeVisible();
  await expect.poll(() => bottom("#map-menu")).toBeLessThanOrEqual(offer.y + 1);
  // There is no live data for Market Street here.
  await expect(page.locator(".menu-maps")).toBeHidden();
});

test("after signing in, a plan leads to the payment page", async ({ page }) => {
  const calls = await server(page, unpaid, { "/api/billing/checkout": { json: { url: "/?paid=1" } } });
  await page.goto("/?home=old&signin=new");
  await expect(dialog(page).getByRole("heading", { name: "Try it free for 14 days" })).toBeVisible();
  await expect(page).not.toHaveURL(/signin/);
  await expect(dialog(page)).toContainText("Your first charge of $1.99");
  await dialog(page).getByText("Yearly").click();
  await expect(dialog(page)).toContainText("Your first charge of $19.99");
  await dialog(page).getByRole("button", { name: "Start free trial, then $19.99 a year" }).click();
  await expect(page).toHaveURL(/paid=1/);
  expect(calls).toContain('POST /api/billing/checkout{"plan":"yearly","trial":true,"currency":"usd","amount":1999}');
});

test("in the EU everything the law wants is right above the button, in euros", async ({ page }) => {
  await server(page, { ...unpaid, currency: "eur" });
  await page.goto("/?home=old&signin=new");
  await dialog(page).getByText("Yearly").click();
  const terms = dialog(page).locator(".acct-terms");
  for (const said of ["€22.99, with VAT included", "renews every year", "Cancel any time", "withdraw within 14 days", "reminder by email"]) await expect(terms).toContainText(said);
  await expect(dialog(page)).not.toContainText("plus tax");
  await expect(dialog(page).locator(".acct-terms + button")).toHaveText("Start free trial, then €22.99 a year");
  await expect(bar(page)).toContainText("€2.49 a month or €22.99 a year.");
});

test("where the website doesn't sell, it says so without a price, and a subscriber can still sign in", async ({ page }) => {
  await server(page, { ...signedOut, currency: null });
  await page.goto("/?home=old");
  await expect(bar(page)).toContainText("Not sold on our website in your country yet.");
  await expect(bar(page).getByRole("button", { name: "Try it free" })).toBeHidden();
  await bar(page).getByRole("button", { name: "Sign in" }).click();
  await expect(dialog(page).getByRole("link", { name: "Continue with Google" })).toBeVisible();
  await server(page, { ...unpaid, currency: null });
  await page.goto("/?home=old&signin=ok");
  await expect(dialog(page)).toContainText("Not sold on our website in your country yet.");
  await expect(page.locator("body")).not.toContainText(/[$€£]\d/);
  await expect(dialog(page).getByRole("button", { name: /free trial|pay/ })).toHaveCount(0);
});

test("while sales are stopped it offers no trial or price, and a subscriber can still sign in", async ({ page }) => {
  const stopped = "Subscriptions aren’t on sale here right now.";
  await server(page, { ...signedOut, currency: null, selling: false });
  await page.goto("/?home=old");
  await expect(bar(page)).toContainText(stopped);
  await expect(bar(page).getByRole("button", { name: "Try it free" })).toBeHidden();
  await bar(page).getByRole("button", { name: "Sign in" }).click();
  await expect(dialog(page)).toContainText(stopped);
  await expect(dialog(page).getByRole("link", { name: "Continue with Google" })).toBeVisible();
  await server(page, { ...unpaid, currency: null, selling: false, canSubscribe: false });
  await page.goto("/?home=old&signin=ok");
  await expect(dialog(page)).toContainText(stopped);
  await expect(page.locator("body")).not.toContainText(/[$€£]\d|Try it free for|in your country/);
  await expect(dialog(page).getByRole("button", { name: /free trial|pay/ })).toHaveCount(0);
});

test("a failed payment leads to fixing it, and nothing is for sale", async ({ page }) => {
  const [paid] = member.subscriptions;
  const calls = await server(page, { ...member, access: false, subscriptions: [{ ...paid, expiresAt: now - DAY, paymentProblem: true }] }, {
    "/api/billing/portal": { json: { url: "/?fixing=1" } }, "/api/billing/refresh": { json: { access: false } },
  });
  await page.goto("/?home=old&signin=ok");
  await expect(dialog(page).getByRole("heading", { name: "Payment didn’t go through" })).toBeVisible();
  await expect(dialog(page).getByRole("radio")).toHaveCount(0);
  await expect(dialog(page).getByRole("button", { name: /Subscribe|free trial/ })).toHaveCount(0);
  await expect(dialog(page)).toContainText("then “Pay failed amount”. Choose a card that works and press “Pay and save”");
  await dialog(page).getByRole("button", { name: "I’ve paid, check again" }).click();
  await expect(dialog(page)).toContainText("The payment hasn’t gone through yet.");
  await dialog(page).getByRole("button", { name: "Fix payment" }).click();
  await expect(page).toHaveURL(/fixing=1/);
  expect(calls).toContain("POST /api/billing/portal");
});

test("withdrawing takes one confirmation, then gives the date and time", async ({ page }) => {
  const europe = { ...member, currency: "eur", subscriptions: [{ ...member.subscriptions[0], currency: "eur", withdrawUntil: Date.UTC(2027, 0, 14, 23, 59, 59) / 1000 }] };
  const calls = await server(page, europe, { "/api/billing/withdraw": { json: { refunded: true, at: Date.UTC(2027, 0, 5, 20) / 1000, emailed: true } } });
  await page.goto("/?home=old&signin=ok");
  await page.getByRole("button", { name: "Account" }).click();
  await expect(dialog(page)).toContainText("€2.49 a month. Paid on this website.");
  await expect(dialog(page)).toContainText("You can withdraw until January 14, 2027 and get your last payment back.");
  const withdraw = dialog(page).getByRole("button", { name: "Withdraw from contract here" });
  await withdraw.click();
  await dialog(page).getByRole("button", { name: "Keep my subscription" }).click();
  expect(calls).not.toContain("POST /api/billing/withdraw");
  await withdraw.click();
  await dialog(page).getByRole("button", { name: "Confirm withdrawal" }).click();
  await expect(dialog(page).getByRole("heading", { name: "You withdrew from your subscription" })).toBeVisible();
  await expect(dialog(page)).toContainText(/ended on January 5, 2027 at \d+:00/);
  await expect(dialog(page)).toContainText("on its way back in full");
  await expect(dialog(page)).toContainText("We sent you an email that confirms this.");
  calls.length = 0;
  await page.keyboard.press("Escape");
  // The page starts again, now without the live map.
  await expect.poll(() => calls).toContain("GET /api/sf-vehicles");
});

for (const [result, first, role] of [
  ["cancelled", "Sign-in was cancelled.", "status"], ["expired", "That sign-in took too long.", "alert"],
  ["failed", "We couldn’t sign you in.", "alert"], ["uninvited", "That account can’t sign in here", "alert"],
] as const) test(`a sign-in that ended with ${result} says what happened and what to do`, async ({ page }) => {
  await server(page, signedOut);
  await page.goto(`/?signin=${result}`);
  const said = dialog(page).getByRole(role);
  await expect(said).toContainText(first);
  // Only what went wrong gets the red mark.
  await expect(said.locator("svg")).toHaveCount(role === "alert" ? 1 : 0);
  await expect(dialog(page).getByRole("link", { name: "Continue with Google" })).toBeVisible();
  await expect(dialog(page).getByRole("heading")).toBeFocused();
});

test("an account that can't be read says so, and trying again clears it", async ({ page }) => {
  await server(page, signedOut, { "/api/account": { status: 500, json: {} } });
  await page.goto("/?home=old&signin=ok");
  await expect(dialog(page).getByRole("alert")).toHaveText("Couldn’t reach your account. Check your connection and try again.");
  await server(page, signedOut);
  await dialog(page).getByRole("button", { name: "Try again" }).click();
  await expect(dialog(page).getByRole("link", { name: "Continue with Google" })).toBeVisible();
  await expect(dialog(page).getByRole("alert")).toHaveCount(0);
});

test("one address with two ways in is shown once", async ({ page }) => {
  await server(page, { ...member, identities: [...member.identities, { provider: "apple", email: "rider@example.com" }] });
  await page.goto("/?home=old");
  await page.getByRole("button", { name: "Account" }).click();
  await expect(dialog(page).getByText("rider@example.com")).toHaveCount(1);
  await expect(dialog(page)).toContainText("Signed in with Google and Apple");
});

test("a withdrawal that works on the second try no longer shows the first one's error", async ({ page }) => {
  const paid = { ...member, subscriptions: [{ ...member.subscriptions[0], withdrawUntil: now + 9 * DAY }] };
  await server(page, paid, { "/api/billing/withdraw": { status: 500, json: {} } });
  await page.goto("/?home=old");
  await page.getByRole("button", { name: "Account" }).click();
  await dialog(page).getByRole("button", { name: "Withdraw from contract here" }).click();
  await dialog(page).getByRole("button", { name: "Confirm withdrawal" }).click();
  await expect(dialog(page).getByRole("alert")).toHaveText("The withdrawal didn’t finish. Please try again.");
  await server(page, paid, { "/api/billing/withdraw": { json: { refunded: true, at: now, emailed: false } } });
  await dialog(page).getByRole("button", { name: "Confirm withdrawal" }).click();
  await expect(dialog(page).getByRole("heading", { name: "You withdrew from your subscription" })).toBeVisible();
  await expect(dialog(page).getByRole("alert")).toHaveCount(0);
});

test("a payment page that won't open says so and can be tried again", async ({ page }) => {
  await server(page, { ...unpaid, trialUsed: true }, { "/api/billing/checkout": { status: 503, json: {} } });
  await page.goto("/?home=old&signin=ok");
  const buy = dialog(page).getByRole("button", { name: "Subscribe and pay $1.99 a month" });
  await expect(dialog(page)).toContainText("You pay $1.99 today");
  await buy.click();
  await expect(dialog(page).getByRole("alert")).toHaveText("Couldn’t open the payment page. Please try again.");
  await expect(buy).toBeEnabled();
});

test("a subscriber sees the live map, and an account to manage", async ({ page }) => {
  const calls = await server(page, member, { "/api/billing/portal": { json: { url: "/?portal=1" } } });
  await page.goto("/?home=old&subscribe=done");
  await expect(dialog(page)).toContainText("You’re subscribed.");
  await expect(dialog(page)).toContainText("$1.99 a month. Paid on this website. Renews");
  await expect(bar(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect.poll(() => calls.filter((c) => c === "GET /api/sf-vehicles").length).toBeGreaterThan(1);
  // Next visit, without coming from a payment.
  await page.goto("/?home=old");
  await page.getByRole("button", { name: "Account" }).click();
  await dialog(page).getByRole("button", { name: "Manage subscription" }).click();
  await expect(page).toHaveURL(/portal=1/);
});

/** The page forgets the payment on the dialog's close event, which can come a moment after the dialog has gone. */
const thanked = (page: Page) => expect.poll(() => page.evaluate(() => localStorage.getItem("tt-paying"))).toBeNull();

test("an account that's free sees the live map and nothing to buy or manage", async ({ page }) => {
  await server(page, { ...member, free: true, open: false, canSubscribe: false, subscriptions: [] });
  await page.goto("/?home=old");
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await expect(dialog(page)).toContainText("This account is free. You don’t need a subscription.");
  await expect(dialog(page).getByRole("button", { name: /subscri|plan|billing|trial/i })).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);
});

test("before the website opens, a kept copy of the map gives way to the front page", async ({ page }) => {
  await server(page, { ...signedOut, open: false });
  let front = false;
  await page.route((url) => url.pathname === "/" && !url.search, (route) => (front = true, route.fulfill({ contentType: "text/html", body: "<h1>Not open yet</h1>" })));
  await page.goto("/?from=home");
  await expect(page.getByRole("heading", { name: "Not open yet" })).toBeVisible();
  expect(front).toBe(true);
});

test("someone who has just subscribed is thanked once, with the day of the first charge", async ({ page }) => {
  const trial = { ...member.subscriptions[0], trial: true };
  const account = { ...unpaid };
  // Stripe's page sends them back before the news is through.
  await server(page, account, { "/api/billing/checkout": { json: { url: "/?paying=1" } } });
  await page.goto("/?home=old&signin=ok");
  await dialog(page).getByRole("button", { name: /^Start free trial/ }).click();
  await expect(page).toHaveURL(/paying=1/);
  Object.assign(account, { access: true, subscriptions: [trial] });
  await page.goto("/?home=old&subscribe=done");
  const title = dialog(page).getByRole("heading", { name: "Thank you for subscribing" });
  await expect(title).toBeVisible();
  await expect(dialog(page)).toContainText(/The first charge is on .+, unless you cancel before then\./);
  await dialog(page).getByRole("button", { name: "Done" }).click();
  await expect(dialog(page)).toBeHidden();
  await thanked(page);
  await page.goto("/?home=old&subscribe=done");
  await expect(dialog(page)).toContainText("You’re subscribed.");
  await expect(title).toHaveCount(0);
});

/** This browser went to the payment page earlier. */
const onPaymentPage = (page: Page) => page.addInitScript(() => {
  if (sessionStorage.getItem("been")) return;
  sessionStorage.setItem("been", "1");
  localStorage.setItem("tt-paying", "1");
});

test("the thank-you survives the page loading again for the live map", async ({ page }) => {
  await server(page, { ...member, subscriptions: [{ ...member.subscriptions[0], trial: true }] });
  let asked = 0;
  // The pass is refused once, so the page starts with the demo.
  await page.route("**/api/pass", (r) => (asked++ ? r.fallback() : r.fulfill({ status: 402, json: {} })));
  await onPaymentPage(page);
  await page.goto("/?home=old&subscribe=done");
  await expect.poll(() => asked).toBeGreaterThan(1);
  await expect(bar(page)).toHaveCount(0);
  await expect(dialog(page).getByRole("heading", { name: "Thank you for subscribing" })).toBeVisible();
  await dialog(page).getByRole("button", { name: "Done" }).click();
  await thanked(page);
});

test("someone who turned back from paying isn't thanked later", async ({ page }) => {
  await server(page, unpaid);
  await onPaymentPage(page);
  await page.goto("/?home=old&subscribe=cancelled");
  await expect(dialog(page)).toContainText("You haven’t been charged.");
  expect(await page.evaluate(() => localStorage.getItem("tt-paying"))).toBeNull();
});

const PLACES = "tiny-transit:recent-places";
const visited = [{ name: "555 Market St", detail: "Address", x: 1010, y: 400 }, "powell"];
const kept = (page: Page) => page.evaluate((key) => localStorage.getItem(key), PLACES);
const recent = (page: Page) => page.getByRole("button", { name: /555 Market St/ });

test("signing out takes the recent places with it, here and in another tab, once it has worked", async ({ page, context }) => {
  const leave = { status: 503, json: {} };
  const extra = { "/api/auth/sign-out": leave };
  await server(page, member, extra);
  await page.goto("/?home=old&signin=ok");
  await expect(page.getByRole("button", { name: "Account", exact: true })).toBeVisible();
  await page.evaluate(([key, value]) => localStorage.setItem(key!, value!), [PLACES, JSON.stringify(visited)]);
  await page.goto("/?home=old");
  await expect(recent(page).first()).toBeVisible();
  const other = await context.newPage();
  await server(other, member);
  await other.goto("/?home=old");
  await expect(recent(other).first()).toBeVisible();

  await page.getByRole("button", { name: "Account", exact: true }).click();
  await dialog(page).getByRole("button", { name: "Sign out" }).click();
  await expect(dialog(page)).toContainText("Couldn’t sign out.");
  // Still theirs, also after a normal reload.
  await other.reload();
  await expect(recent(other).first()).toBeVisible();

  leave.status = 200;
  await dialog(page).getByRole("button", { name: "Sign out" }).click();
  await expect.poll(() => kept(page).catch(() => "loading")).toBeNull();
  await expect(recent(page)).toHaveCount(0);
  await expect(recent(other)).toHaveCount(0);
  // Nor does the next person see them.
  await page.goto("/?home=old&signin=ok");
  await expect(page.getByRole("button", { name: "Account", exact: true })).toBeVisible();
  await expect(recent(page)).toHaveCount(0);
});

test("a session that ended by itself takes the recent places too, and someone never signed in keeps theirs", async ({ page }) => {
  await server(page, signedOut);
  await page.goto("/?home=old");
  const set = (key: string, value: string) => page.evaluate(([k, v]) => localStorage.setItem(k!, v!), [key, value]);
  await set(PLACES, JSON.stringify(visited));
  await page.goto("/?home=old&signin=cancelled");
  await expect(dialog(page)).toContainText("cancelled");
  expect(await kept(page)).not.toBeNull();
  await set("tt-account", "1");
  await page.goto("/?from=powell&to=castro");
  await expect.poll(() => kept(page).catch(() => "loading")).toBeNull();
  await expect(recent(page)).toHaveCount(0);
  // Nor does signing in lead back to their trip.
  await bar(page).getByRole("button", { name: "Sign in" }).click();
  await expect(dialog(page).getByRole("link", { name: "Continue with Google" })).toHaveAttribute("href", "/api/auth/google?return=%2F");
});

test("a session found over while the search is open takes the places out of it, and it doesn't put them back", async ({ page }) => {
  await server(page, null);
  await page.goto("/?home=old");
  await page.evaluate(([key, value]) => {
    localStorage.setItem(key!, value!);
    localStorage.setItem("tt-account", "1");
  }, [PLACES, JSON.stringify(visited)]);
  let answer = () => {};
  const asked = new Promise<void>((resolve) => answer = resolve);
  await page.route("**/api/account", async (route) => {
    await asked;
    await route.fulfill({ json: signedOut });
  });
  await page.goto("/?home=old");
  await expect(recent(page)).toHaveCount(1);
  await page.getByRole("button", { name: "Where to?" }).click();
  const search = page.locator(".picker");
  await expect(search.getByRole("button", { name: /555 Market St/ })).toBeVisible();
  answer();
  // Neither the search nor the map behind it shows them.
  await expect(search).toHaveCount(0);
  await expect(recent(page)).toHaveCount(0);
  expect(await kept(page)).toBeNull();
  await page.getByRole("button", { name: "Where to?" }).click();
  for (const [field, name] of [["From", "Ferry Building"], ["To", "Castro"]] as const) {
    await search.getByLabel(field, { exact: true }).fill(name);
    await search.locator(".pk-place").first().click();
  }
  await expect(search).toHaveCount(0);
  expect(await kept(page)).not.toBeNull();
  expect(await kept(page)).not.toContain("555 Market St");
});

/** Plans Oracle Park to 555 Market St on All SF and leaves its options on screen. */
async function openTrip(page: Page) {
  await page.locator(".sf-where:visible").click();
  const search = page.locator(".picker");
  for (const [field, name] of [["To", "555 Market"], ["From", "Oracle Park"]] as const) {
    await search.getByLabel(field, { exact: true }).fill(name);
    await search.locator(".pk-sec.search .pk-place").first().click();
  }
  await expect(openedTrip(page)).toHaveAttribute("aria-label", /Oracle Park.*555 Market St/);
}
const openedTrip = (page: Page) => page.locator(".sf-from");
/** All SF as it opens, with nobody's trip on it. */
async function startsClean(page: Page) {
  await expect(openedTrip(page)).toHaveCount(0);
  await expect(page.locator(".sf-where:visible")).toBeVisible();
  await expect(page.locator("body")).not.toContainText(/555 Market|Oracle Park/);
}

for (const width of [390, 1280]) test(`an open trip goes when someone else signs in in another tab, ${width} wide`, async ({ page, context }) => {
  await page.setViewportSize({ width, height: 844 });
  await server(page, member);
  await page.goto("/?home=old&signin=ok");
  await expect(page.getByRole("button", { name: "Account", exact: true })).toBeVisible();
  await openTrip(page);
  // Not every trip leaves a recent place behind to take away.
  await page.evaluate((key) => localStorage.removeItem(key), PLACES);
  const other = await context.newPage();
  await server(other, { ...member, identities: [{ provider: "google", email: "next@example.com" }] });
  await other.goto("/?home=old");
  // Another tab of the same rider leaves it alone.
  await expect(other.getByRole("button", { name: "Account", exact: true })).toBeVisible();
  await expect(openedTrip(page)).toBeVisible();
  await other.goto("/?home=old&signin=ok");
  // At the plain address, where whoever signed in has the new home.
  await expect(page.locator(".h-panel h1")).toBeVisible();
  await expect(openedTrip(page)).toHaveCount(0);
  expect(await page.evaluate((key) => localStorage.getItem(key), PLACES)).toBeNull();
});

for (const width of [390, 1280]) test(`an open trip goes when the session turns out to be over, ${width} wide`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await server(page, null);
  await page.goto("/?home=old");
  await page.evaluate(() => localStorage.setItem("tt-account", "1"));
  let answer = () => {};
  const asked = new Promise<void>((resolve) => answer = resolve);
  await page.route("**/api/account", async (route) => {
    await asked;
    await route.fulfill({ json: signedOut });
  });
  await page.goto("/?home=old");
  await openTrip(page);
  answer();
  await startsClean(page);
  expect(await kept(page)).toBeNull();
});

const someoneElse = (page: Page) => page.evaluate((key) => {
  localStorage.removeItem(key);
  localStorage.setItem("tt-forgotten", "later");
}, PLACES);
/** A page without the map. */
async function elsewhere(page: Page) {
  await page.evaluate(() => location.assign("/terms.html"));
  await page.waitForURL("**/terms.html");
}
const street = (page: Page) => page.locator(".top").getByText("Castro", { exact: false });

test("Back doesn't bring up the last rider's trip on Market Street, and a link still opens one", async ({ page }) => {
  await server(page, null);
  await page.goto("/?from=powell&to=castro");
  await expect(street(page).first()).toBeVisible();
  // The same rider finds it again.
  await elsewhere(page);
  await page.goBack();
  await expect(street(page).first()).toBeVisible();
  await elsewhere(page);
  await someoneElse(page);
  await page.goBack();
  await startsClean(page);
  expect(new URL(page.url()).search).toBe("");
  await page.goto("/?from=powell&to=castro");
  await expect(street(page).first()).toBeVisible();
});

for (const [name, target] of [["pageshow", "window"], ["visibilitychange", "document"]] as const) test(`a page that missed the change starts over on ${name}`, async ({ page }) => {
  await server(page, null);
  await page.goto("/?home=old");
  await openTrip(page);
  // Within the page that makes it, a change to storage sends nothing.
  await someoneElse(page);
  await expect(openedTrip(page)).toBeVisible();
  await page.evaluate(([event, on]) => (on === "window" ? window : document).dispatchEvent(new Event(event!)), [name, target]);
  await startsClean(page);
});

test("while the page starts over, it shows nothing and takes no more places", async ({ page, context }) => {
  await server(page, null);
  await page.goto("/?home=old");
  await page.evaluate(([key, value]) => localStorage.setItem(key!, value!), [PLACES, JSON.stringify(visited)]);
  await page.goto("/?home=old");
  await page.getByRole("button", { name: "Where to?" }).click();
  const places = page.locator(".picker .pk-place");
  await expect(places.first()).toBeVisible();
  // The next page never comes, so this one stays.
  await page.route((url) => url.pathname === "/", (route) => route.fulfill({ status: 204 }));
  const other = await context.newPage();
  await server(other, member);
  await other.goto("/terms.html");
  await someoneElse(other);
  await expect(places.first()).toBeHidden();
  await expect(recent(page).first()).toBeHidden();
  expect(await page.evaluate(() => document.body.inert)).toBe(true);
  expect(await kept(page)).toBeNull();
});

test("before the website opens, a session that ran out leads to the front page, with what went wrong", async ({ page }) => {
  await server(page, { ...signedOut, open: false });
  let front = false;
  await page.route((url) => url.pathname === "/" && front, (route) => route.fulfill({ contentType: "text/html", body: "<h1>Not open yet</h1>" }));
  await page.route("**/api/account", (route) => {
    front = true;
    return route.fallback();
  });
  await page.addInitScript(() => localStorage.setItem("tt-account", "1"));
  await page.goto("/?home=old&signin=failed").catch(() => {});
  await expect(page.getByRole("heading", { name: "Not open yet" })).toBeVisible();
  expect(new URL(page.url()).search).toBe("?signin=failed");
});

test("a sign-in that failed after the session ran out is still explained once the page has started over", async ({ page }) => {
  await server(page, signedOut);
  await page.goto("/?home=old");
  await page.evaluate(([key, value]) => {
    localStorage.setItem(key!, value!);
    localStorage.setItem("tt-account", "1");
  }, [PLACES, JSON.stringify(visited)]);
  await page.goto("/?home=old&signin=failed");
  await expect.poll(() => kept(page).catch(() => "loading")).toBeNull();
  await expect(dialog(page)).toContainText("We couldn’t sign you in.");
  await expect(recent(page)).toHaveCount(0);
});

test("a session that ends while the map is open takes the places when the live map closes", async ({ page }) => {
  const account: Record<string, unknown> = { ...member };
  await server(page, account);
  await page.goto("/?home=old&signin=ok");
  await expect(page.getByRole("button", { name: "Account", exact: true })).toBeVisible();
  await page.evaluate(([key, value]) => localStorage.setItem(key!, value!), [PLACES, JSON.stringify(visited)]);
  await page.goto("/?home=old");
  await expect(recent(page).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Account", exact: true })).toBeVisible();
  for (const key of Object.keys(account)) delete account[key];
  Object.assign(account, signedOut);
  await page.route(/\/api\/(snapshot|sf-vehicles)/, (route) => route.fulfill({ status: 402, json: {} }));
  // The next time it asks for live data.
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(bar(page)).toBeVisible();
  await expect.poll(() => kept(page).catch(() => "loading")).toBeNull();
});

test("signing in where an earlier session had run out doesn't bring back the last person's places", async ({ page, context }) => {
  await server(page, member);
  await page.goto("/?home=old");
  // The front page of the closed site can't tell, so both are still there when the next person signs in.
  await page.evaluate(([key, value]) => {
    localStorage.setItem(key!, value!);
    localStorage.setItem("tt-account", "1");
  }, [PLACES, JSON.stringify(visited)]);
  await page.goto("/?home=old&signin=cancelled");
  await expect(recent(page).first()).toBeVisible();
  const other = await context.newPage();
  await server(other, member);
  await other.goto("/?home=old");
  await expect(recent(other).first()).toBeVisible();
  await page.goto("/?home=old&signin=ok");
  await expect(page.getByRole("button", { name: "Account", exact: true })).toBeVisible();
  await expect(recent(page)).toHaveCount(0);
  expect(await kept(page)).toBeNull();
  await expect(recent(other)).toHaveCount(0);
});

test("deleting an account takes a second step and says what is lost", async ({ page }) => {
  const apple = { ...member.subscriptions[0], store: "app_store" };
  const calls = await server(page, { ...member, subscriptions: [...member.subscriptions, apple] });
  await page.goto("/?home=old&signin=ok");
  await page.getByRole("button", { name: "Account" }).click();
  await dialog(page).getByRole("button", { name: "Delete account" }).click();
  await expect(dialog(page)).toContainText("cancelled at once");
  await expect(dialog(page).getByRole("link", { name: "Cancel with Apple" })).toBeVisible();
  expect(calls).not.toContain("DELETE /api/account");
  await dialog(page).getByRole("button", { name: "Keep my account" }).click();
  await expect(dialog(page).getByRole("heading", { name: "Your account" })).toBeVisible();
  await dialog(page).getByRole("button", { name: "Delete account" }).click();
  await page.evaluate(() => ["tiny-transit:recent-places", "tiny-transit:commutes"].forEach((key) => localStorage.setItem(key, "[\"powell\"]")));
  await dialog(page).getByRole("button", { name: "Delete account" }).click();
  await expect.poll(() => calls).toContain("DELETE /api/account");
  await expect.poll(() => kept(page).catch(() => "loading")).toBeNull();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("tiny-transit:commutes")).catch(() => "loading")).toBeNull();
});

test("someone who pays elsewhere gets the live map on coming back", async ({ page }) => {
  const account = { ...unpaid };
  const calls = await server(page, account);
  await page.goto("/?home=old");
  await expect(bar(page)).toBeVisible();
  account.access = true;
  calls.length = 0;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(bar(page)).toHaveCount(0);
  await expect.poll(() => calls.filter((c) => c === "GET /api/sf-vehicles").length).toBeGreaterThan(0);
  // And a way to their account, though this browser had kept no note of them.
  await expect(page.getByRole("button", { name: "Account" })).toBeVisible();
});

test("a used trial isn't offered again, however late the demo starts", async ({ page }) => {
  await server(page, { ...unpaid, trialUsed: true });
  await page.route("**/api/pass", async (r) => {
    await new Promise((done) => setTimeout(done, 1500));
    await r.fulfill({ status: 402, json: {} });
  });
  await page.goto("/?home=old&subscribe=cancelled");
  await expect(dialog(page)).toContainText("You haven’t been charged.");
  await expect(bar(page)).toContainText("Subscribe");
  await expect(bar(page)).not.toContainText(/free/i);
});

test("the terms are shown again when a trial was used since", async ({ page }) => {
  const account = { ...unpaid };
  await server(page, account, { "/api/billing/checkout": { status: 409, json: {} } });
  await page.goto("/?home=old&signin=ok");
  const start = dialog(page).getByRole("button", { name: "Start free trial, then $1.99 a month" });
  await expect(start).toBeVisible();
  account.trialUsed = true;
  await start.click();
  await expect(dialog(page)).toContainText("Something changed since this opened.");
  await expect(dialog(page)).toContainText("You pay $1.99 today");
});

test("a deletion that didn't finish doesn't claim nothing happened", async ({ page }) => {
  await server(page, member);
  await page.route("**/api/account", (r) => r.request().method() === "DELETE" ? r.fulfill({ status: 503, json: {} }) : r.fallback());
  await page.goto("/?home=old&signin=ok");
  await page.getByRole("button", { name: "Account" }).click();
  await dialog(page).getByRole("button", { name: "Delete account" }).press("Enter");
  // The keyboard's place moves on with the page.
  await expect(dialog(page).getByRole("heading", { name: "Delete your account?" })).toBeFocused();
  await dialog(page).getByRole("button", { name: "Delete account" }).press("Enter");
  await expect(dialog(page).getByRole("alert")).toContainText("may already be cancelled");
  await expect(dialog(page).getByRole("heading", { name: "Your account" })).toBeFocused();
});

test("a payment that comes through while the page loads opens the live map by itself", async ({ page }) => {
  const calls = await server(page, member);
  let asked = 0;
  // The pass is refused once, and the account already knows better.
  await page.route("**/api/pass", (r) => (asked++ ? r.fallback() : r.fulfill({ status: 402, json: {} })));
  await page.goto("/?home=old&subscribe=done");
  await expect.poll(() => calls.filter((c) => c === "GET /api/sf-vehicles").length).toBeGreaterThan(1);
  await expect(page.getByRole("button", { name: "Account" })).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
});

test("server trouble isn't blamed on cookies", async ({ page }) => {
  await server(page, member);
  await page.route("**/api/pass", (r) => r.fulfill({ status: 402, json: {} }));
  await page.goto("/?home=old");
  await expect(bar(page)).toBeVisible();
  await page.route("**/api/pass", (r) => r.fulfill({ status: 503, json: {} }));
  await bar(page).getByRole("button", { name: "Account" }).click();
  await expect(dialog(page)).toContainText("isn’t available right now");
  await expect(dialog(page).getByRole("button", { name: "Manage subscription" })).toBeVisible();
  // A pass that the browser didn't keep.
  await page.keyboard.press("Escape");
  await page.route("**/api/pass", (r) => r.fulfill({ json: {} }));
  await page.route("**/api/snapshot", (r) => r.fulfill({ status: 402, json: {} }));
  await bar(page).getByRole("button", { name: "Account" }).click();
  await expect(dialog(page)).toContainText("Allow cookies");
});

test("the demo says what didn't load, clear of its label, and offers to try again", async ({ page }) => {
  await server(page, signedOut);
  let broken = true;
  await page.route("**/sf/rail.json", (route) => (broken ? route.abort() : route.continue()));
  await page.goto("/?home=old");
  const status = page.locator(".sf-status");
  await expect(status).toContainText("Couldn’t load rail routes");
  const [said, label] = [(await status.boundingBox())!, (await page.locator(".demo-label").boundingBox())!];
  expect(said.y).toBeGreaterThanOrEqual(label.y + label.height);
  // Nothing here goes by where the visitor is.
  await expect(page.getByRole("button", { name: "Show my location" })).toHaveCount(0);
  broken = false;
  await status.getByRole("button").click();
  await expect(status).toBeHidden();
});

test("a subscriber has Account on both maps, whichever opened first", async ({ page }) => {
  await server(page, member);
  await page.goto("/?from=powell&to=embarcadero");
  await showMap(page, "All of San Francisco");
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await expect(dialog(page)).toBeVisible();
});
