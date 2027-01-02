// The account and the offer in the new home (/?home=new), against a stand-in for the Worker's account and payment routes.
import { readFileSync } from "node:fs";
import { type Page, expect, test } from "@playwright/test";

const recording = JSON.parse(readFileSync(new URL("../public/demo/sf.json", import.meta.url), "utf8")), [frame] = recording.frames;
const DAY = 86_400, now = Math.floor(Date.now() / 1000);
const providers = ["google", "apple"];
const guest = { signedIn: false, providers, currency: "usd" };
const yearly = { store: "stripe", plan: "yearly", trial: false, expiresAt: now + 90 * DAY, willRenew: true, paymentProblem: false, currency: "usd", withdrawUntil: null };
const member = { signedIn: true, providers, currency: "usd", identities: [{ provider: "google", email: "rider@example.com" }], access: true, free: false, trialUsed: true, canSubscribe: true, subscriptions: [yearly] };
const unpaid = { ...member, access: false, trialUsed: false, subscriptions: [] };

type Answers = Record<string, { status?: number; json: object }>;
/** The map has its data whoever asks, as the free map will. `state` is read with every request. */
async function open(page: Page, account: object | null, { url = "/?home=new", answers = {} as Answers, before = {} as Record<string, string> } = {}) {
  const state = { account, answers, calls: [] as string[] };
  // Only the first page finds it: what a later one has is for the page to say.
  await page.addInitScript((kept) => {
    if (sessionStorage.getItem("began")) return;
    sessionStorage.setItem("began", "1");
    for (const [key, value] of Object.entries(kept)) localStorage.setItem(key, value);
  }, before);
  await page.route("**/api/**", (route) => {
    const request = route.request(), path = new URL(request.url()).pathname, call = `${request.method()} ${path}`;
    state.calls.push(call + (request.postData() ?? ""));
    const own = state.answers[call] ?? state.answers[path];
    if (own) return route.fulfill(own);
    if (path === "/api/sf-vehicles") return route.fulfill({ json: { vehicles: frame.changed, upcoming: frame.upcoming, stale: { muni: false, bart: false } } });
    if (path === "/api/account" && state.account) return route.fulfill({ json: state.account });
    if (path === "/api/pass" || path === "/api/snapshot" || path === "/api/auth/sign-out") return route.fulfill({ json: {} });
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(url);
  await expect(page.locator(".h-panel h1")).toBeVisible();
  return state;
}
const title = (page: Page) => page.locator(".h-panel h1");
const dialog = (page: Page) => page.locator(".a-dialog");
const heading = (page: Page) => dialog(page).getByRole("heading", { level: 2 });
const press = (at: ReturnType<typeof dialog> | Page, name: string) => at.getByRole("button", { name }).click();
const account = (page: Page) => page.getByRole("button", { name: "Account", exact: true }).click();

test("the offer starts on yearly, says what each plan costs and goes to the payment page", async ({ page }) => {
  const state = await open(page, unpaid, { answers: { "/api/billing/checkout": { json: { url: "/?subscribe=cancelled" } } } });
  await account(page);
  await press(page, "Commuter Pro");
  await expect(heading(page)).toBeFocused();
  await expect(dialog(page).getByRole("heading", { level: 3 })).toHaveText("14 days free, then $19.99/year");
  await expect(dialog(page).getByRole("button", { name: "Yearly" })).toHaveAttribute("aria-pressed", "true");
  await press(dialog(page), "Monthly");
  await expect(dialog(page)).toContainText(/We’ll charge your payment method \$1\.99, plus tax where it applies, on \w+ \d+, \d{4}\. Renews every month/);
  await expect(dialog(page)).not.toContainText(/%|save/i);
  await press(dialog(page), "Start free trial, then $1.99/month");
  // Back from the payment page, on the home they left.
  await expect(heading(page)).toHaveText("Checkout canceled");
  await expect(page).toHaveURL(/\/\?home=new$/);
  expect(state.calls).toContain('POST /api/billing/checkout{"plan":"monthly","trial":true,"currency":"usd","amount":199}');
  await press(dialog(page), "Back to map");
  await expect(dialog(page)).toBeHidden();
});

test("a guest signs in first, and finds the plan they chose", async ({ page }) => {
  const state = await open(page, guest);
  await account(page);
  await expect(page.locator(".h-panel")).toContainText("Exploring without sign-in");
  await expect(page.getByRole("button", { name: /Sign out|Delete account|Switch rider/ })).toHaveCount(0);
  await press(page, "Commuter Pro");
  await press(dialog(page), "Monthly");
  await press(dialog(page), "Start free trial");
  await expect(heading(page)).toHaveText("Sign in");
  expect(state.calls.join()).not.toContain("checkout");
  const google = dialog(page).getByRole("link", { name: "Continue with Google" });
  await expect(google).toHaveAttribute("href", "/api/auth/google?return=%2F%3Fhome%3Dnew");
  await page.route("**/api/auth/google*", (r) => r.fulfill({ status: 302, headers: { location: "/?home=new&signin=new" } }));
  state.account = { ...unpaid, trialUsed: true };
  await google.click();
  await expect(heading(page)).toHaveText("Commuter Pro");
  await expect(page).toHaveURL(/\/\?home=new$/);
  await expect(dialog(page)).toContainText("You’ve had your free trial");
  await expect(dialog(page).getByRole("button", { name: "Subscribe and pay $1.99/month" })).toBeVisible();
});

test("closing the offer leaves the page, its place and the focus as they were", async ({ page }) => {
  await open(page, unpaid);
  await account(page);
  const row = page.getByRole("button", { name: "Commuter Pro" });
  await row.click();
  await expect(dialog(page).getByRole("button", { name: "Yearly" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
  await expect(title(page)).toHaveText("Account & settings");
  await page.goBack();
  await expect(title(page)).toContainText("Nearby stops");
  await expect(page.getByRole("button", { name: "Account", exact: true })).toBeFocused();
});

test("restoring finds a subscription, or says there is none", async ({ page }) => {
  const state = await open(page, unpaid, { answers: { "/api/billing/refresh": { json: { access: false } } } });
  await account(page);
  await press(page, "Commuter Pro");
  await press(dialog(page), "Restore purchases");
  await expect(heading(page)).toHaveText("Restore purchases");
  await expect(dialog(page)).toContainText("No purchase found for this account.");
  await press(dialog(page), "Check another account");
  await expect(heading(page)).toHaveText("Sign in");
  await page.keyboard.press("Escape");
  await press(page, "Commuter Pro");
  state.answers = { "/api/billing/refresh": { json: { access: true } } };
  state.account = member;
  await Promise.all([page.waitForEvent("load"), press(dialog(page), "Restore purchases")]);
  expect(state.calls).toContain("POST /api/pass");
});

test("a payment page that won't open charges nothing and can be tried again", async ({ page }) => {
  const state = await open(page, unpaid, { answers: { "/api/billing/checkout": { status: 503, json: {} } } });
  await account(page);
  await press(page, "Commuter Pro");
  await press(dialog(page), "Monthly");
  await press(dialog(page), "Start free trial");
  await expect(heading(page)).toHaveText("Payment failed");
  await expect(dialog(page)).toContainText("Nothing was charged.");
  await press(dialog(page), "Try again");
  await expect(dialog(page).getByRole("button", { name: "Monthly" })).toHaveAttribute("aria-pressed", "true");
  // The price or the trial changed since.
  state.answers = { "/api/billing/checkout": { status: 409, json: {} } };
  state.account = { ...unpaid, trialUsed: true };
  await press(dialog(page), "Start free trial");
  await expect(dialog(page)).toContainText("Something changed since this opened.");
  await expect(dialog(page).getByRole("button", { name: "Subscribe and pay $1.99/month" })).toBeVisible();
});

test("a payment that is still on its way is not one to make again", async ({ page }) => {
  const state = await open(page, unpaid, { url: "/?home=new&subscribe=checking", answers: { "/api/billing/refresh": { json: { access: false } } }, before: { "tt-paying": "1" } });
  await expect(heading(page)).toHaveText("Purchase pending");
  await press(dialog(page), "Check purchase");
  await expect(dialog(page)).toContainText("Don’t pay again.");
  state.answers = { "/api/billing/refresh": { json: { access: true } } };
  state.account = { ...member, subscriptions: [{ ...yearly, trial: true }] };
  await press(dialog(page), "Check purchase");
  await expect(heading(page)).toHaveText("Thank you for subscribing");
  await expect(dialog(page)).toContainText("Your free trial has started.");
  await Promise.all([page.waitForEvent("load"), press(dialog(page), "Done")]);
  expect(await page.evaluate(() => localStorage.getItem("tt-paying"))).toBeNull();
});

test("a payment that two checks find at once is thanked for once", async ({ page }) => {
  const state = await open(page, unpaid, { url: "/?home=new&subscribe=checking", before: { "tt-paying": "1" } });
  await expect(heading(page)).toHaveText("Purchase pending");
  let asked = 0;
  await page.route("**/api/billing/refresh", async (r) => {
    asked++;
    await new Promise((done) => setTimeout(done, 7000));
    await r.fulfill({ json: { access: true } });
  });
  state.account = member;
  // The page asks by itself after six seconds, while this is on its way.
  await press(dialog(page), "Check purchase");
  await expect(heading(page)).toHaveText("Thank you for subscribing", { timeout: 15_000 });
  await page.waitForTimeout(1500);
  await expect(heading(page)).toHaveText("Thank you for subscribing");
  expect(asked).toBe(1);
  expect(await page.evaluate(() => localStorage.getItem("tt-paying"))).toBe("1");
});

test("closing the offer while the payment page opens keeps the rider here", async ({ page }) => {
  await open(page, unpaid);
  await page.route("**/api/billing/checkout", async (r) => {
    await new Promise((done) => setTimeout(done, 800));
    await r.fulfill({ json: { url: "/?paid=1" } });
  });
  await account(page);
  await press(page, "Commuter Pro");
  const answered = page.waitForResponse("**/api/billing/checkout");
  await press(dialog(page), "Start free trial");
  // The plan that is being bought stays the one that shows.
  await press(dialog(page), "Monthly");
  await expect(dialog(page).getByRole("button", { name: "Yearly" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await answered;
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(/home=new$/);
  await expect(dialog(page)).toBeHidden();
  await press(page, "Commuter Pro");
  await expect(dialog(page).getByRole("button", { name: "Start free trial" })).not.toHaveAttribute("aria-busy");
});

test("the browser's Back closes a dialog with the page under it, and the map is one step away", async ({ page }) => {
  await open(page, member);
  await account(page);
  await press(page, "Delete account");
  await page.goBack();
  await expect(dialog(page)).toBeHidden();
  await expect(title(page)).toContainText("Nearby stops");
  await account(page);
  await press(page, "Help & support");
  await press(page, "Open the map");
  await expect(title(page)).toContainText("Nearby stops");
  await page.keyboard.press("Escape");
  await expect(title(page)).toContainText("Nearby stops");
});

test("leaving the account for the map leaves the billing page closed", async ({ page }) => {
  await open(page, member);
  let answer = () => {};
  const asked = new Promise<void>((resolve) => void page.route("**/api/billing/portal", async (route) => {
    resolve();
    await new Promise<void>((go) => (answer = go));
    await route.fulfill({ json: { url: "/?billing" } });
  }));
  await account(page);
  await press(page, "Commuter Pro");
  await press(page, "Cancel renewal");
  await asked;
  await page.goBack();
  await page.goBack();
  await expect(title(page)).toContainText("Nearby stops");
  const answered = page.waitForResponse("**/api/billing/portal");
  answer();
  await answered;
  await page.waitForTimeout(300);
  await expect(page).toHaveURL(/\/\?home=new$/);
});

test("a deletion that fails after its dialog was closed still says so", async ({ page }) => {
  await open(page, member);
  let answer = () => {};
  const asked = new Promise<void>((resolve) => void page.route("**/api/account", async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    resolve();
    await new Promise<void>((go) => (answer = go));
    await route.fulfill({ status: 500, json: {} });
  }));
  await account(page);
  await press(page, "Delete account");
  await press(dialog(page), "Delete permanently");
  await asked;
  await press(dialog(page), "Close");
  await expect(dialog(page)).toBeHidden();
  answer();
  await expect(heading(page)).toHaveText("Delete account?");
  await expect(dialog(page).getByRole("alert").first()).toContainText("Deleting your account didn’t finish.");
});

test("an offer that couldn't be read sells nothing to someone who has access", async ({ page }) => {
  const state = await open(page, member);
  state.account = { ...member, access: false, subscriptions: [] };
  await account(page);
  await expect(page.getByRole("button", { name: "Commuter Pro" })).toContainText("See plans");
  state.answers = { "/api/billing/checkout": { status: 502, json: {} } };
  await press(page, "Commuter Pro");
  await press(dialog(page), "Subscribe");
  await expect(heading(page)).toHaveText("Payment failed");
  state.account = member;
  const again = page.waitForEvent("load");
  await press(dialog(page), "Try again");
  await again;
  await expect(dialog(page)).toBeHidden();
  expect(state.calls.filter((c) => c.includes("checkout"))).toHaveLength(1);
});

test("someone who signs in from the account comes back to it, and has no second sign-in page", async ({ page }) => {
  const state = await open(page, guest);
  await account(page);
  await press(page, "Sign in");
  await expect(title(page)).toHaveText("Sign in");
  await page.route("**/api/auth/apple*", (r) => r.fulfill({ status: 302, headers: { location: "/?home=new&signin=ok" } }));
  state.account = unpaid;
  await page.getByRole("link", { name: "Continue with Apple" }).click();
  await expect(title(page)).toHaveText("Account & settings");
  await expect(page.locator(".h-panel")).toContainText("Signed in · rider@example.com");
  await expect(dialog(page)).toBeHidden();
});

test("the subscription can be managed, whoever sold it", async ({ page }) => {
  const state = await open(page, member, { answers: { "/api/billing/portal": { status: 503, json: {} } } });
  await account(page);
  await expect(page.locator(".h-panel")).toContainText("Signed in · rider@example.com");
  await press(page, "Commuter Pro");
  await expect(title(page)).toHaveText("Commuter Pro");
  await expect(page.locator(".h-title")).toContainText("$19.99 yearly");
  await press(page, "Cancel renewal");
  await expect(page.getByRole("alert")).toContainText("Couldn’t open the billing page.");
  state.account = { ...member, subscriptions: [{ ...yearly, store: "app_store", currency: null }] };
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await press(page, "Commuter Pro");
  await expect(page.getByRole("link", { name: "Manage with Apple" })).toHaveAttribute("href", /apps\.apple\.com/);
  await expect(page.getByRole("button", { name: "Cancel renewal" })).toHaveCount(0);
});

test("Metro Board's pages are in the account only once it is switched on", async ({ page }) => {
  const state = await open(page, member);
  await account(page);
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Board|display/ })).toHaveCount(0);
  state.account = { ...member, board: true };
  await page.reload();
  await expect(page.getByRole("link", { name: "Metro Board" })).toHaveAttribute("href", "/?board");
  await expect(page.getByRole("link", { name: "Pair a display" })).toHaveAttribute("href", "/?board=pair");
});

test("a failed renewal is fixed and not bought again, and one that ended can be renewed", async ({ page }) => {
  const state = await open(page, { ...member, access: false, subscriptions: [{ ...yearly, paymentProblem: true, expiresAt: now - DAY }] });
  await account(page);
  await press(page, "Commuter Pro");
  await expect(page.getByRole("button", { name: "Fix payment" })).toBeVisible();
  await expect(page.getByRole("button", { name: "See plans" })).toHaveCount(0);
  state.account = { ...member, access: false, subscriptions: [{ ...yearly, willRenew: false, expiresAt: now - DAY }] };
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await press(page, "Commuter Pro");
  await expect(page.locator(".h-panel")).toContainText("Renew to use live departures and trip planning.");
  await press(page, "See plans");
  await expect(dialog(page).getByRole("button", { name: "Subscribe and pay $19.99/year" })).toBeVisible();
});

for (const [button, call, after] of [["Sign out", "POST /api/auth/sign-out", "Nearby stops"], ["Switch rider", "POST /api/auth/sign-out", "Sign in"], ["Delete account", "DELETE /api/account", "Nearby stops"]] as const) {
  test(`${button.toLowerCase()} asks first, then leaves nothing of the rider here`, async ({ page }) => {
    const state = await open(page, member, { answers: { "DELETE /api/account": { json: { deleted: true } } } });
    await page.evaluate(() => localStorage.setItem("tiny-transit:commutes", "[1]"));
    await account(page);
    await press(page, button);
    if (button === "Delete account") await expect(dialog(page)).toContainText("Your web subscription is canceled at once");
    await expect(dialog(page)).not.toContainText("ride links");
    await press(dialog(page), "Keep account");
    await expect(page.getByRole("button", { name: button })).toBeFocused();
    expect(state.calls).not.toContain(call);
    // A ride that they shared from here ends with it.
    await page.evaluate((expiresAt) => localStorage.setItem("tiny-transit:shared-rides", JSON.stringify([{ link: "l".repeat(22), key: "k".repeat(22), expiresAt, line: "N", stop: "Powell", leg: "1" }])), Math.floor(Date.now() / 1000) + 7200);
    await press(page, button);
    await expect(dialog(page)).toContainText("Active ride links will end.");
    state.account = guest;
    await Promise.all([page.waitForEvent("load"), press(dialog(page), button === "Delete account" ? "Delete permanently" : "Continue")]);
    expect(state.calls).toContain(call);
    await expect(title(page)).toContainText(after);
    await expect(page).toHaveURL(/\/\?home=new$/);
    expect(await page.evaluate(() => localStorage.getItem("tiny-transit:commutes"))).toBeNull();
  });
}

test("a sign-in that went wrong says so where they can try again", async ({ page }) => {
  await open(page, guest, { url: "/?home=new&signin=failed" });
  await expect(title(page)).toHaveText("Sign in");
  await expect(page.getByRole("alert")).toContainText("We couldn’t sign you in.");
  await expect(page.getByRole("link", { name: "Continue with Apple" })).toBeVisible();
});

test("someone whose plan has ended still reads the agencies' notices, and comes back to their account", async ({ page }) => {
  const at = Date.now() / 1000, known = { time: at, known: true, items: [] };
  await open(page, { ...member, access: false, subscriptions: [{ ...yearly, willRenew: false, expiresAt: now - DAY }] }, { answers: { "/api/public/service": { json: {
    generatedAt: at, notices: { muni: { ...known, items: [{ id: "1", header: "No buses on Market Street", about: [] }, { id: "2", header: "Only the 7", about: [{ line: "7" }] }] }, bart: known }, elevators: { time: at, known: true, text: "", stations: [] },
  } } } });
  await account(page);
  await press(page, "Commuter Pro");
  await press(page, "Public notices");
  await expect(title(page)).toHaveText("Service & accessibility");
  // Nothing says where they are, so only what is about every line.
  await expect(page.locator(".h-facts .h-card b")).toHaveText(["No buses on Market Street", "No lines to check"]);
  await page.goBack();
  await expect(title(page)).toHaveText("Commuter Pro");
  await expect(page.getByRole("button", { name: "Public notices" })).toBeFocused();
});

test("settings are kept on this device", async ({ page }) => {
  await open(page, member, { before: { "tiny-transit:recent-places": "[1]" } });
  await account(page);
  await press(page, "Privacy & settings");
  const motion = page.getByRole("switch", { name: /Reduce motion/ });
  await expect(motion).toHaveAttribute("aria-checked", "false");
  await motion.click();
  await expect(motion).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("#app")).toHaveAttribute("data-still", "");
  await press(page, "Clear recent searches");
  await expect(page.getByRole("status").filter({ hasText: "Recent searches cleared." })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("tiny-transit:recent-places"))).toBeNull();
});

test("without an answer from the server it offers another try, and nothing for sale", async ({ page }) => {
  const state = await open(page, null, { answers: { "/api/account": { status: 503, json: {} } } });
  await account(page);
  await expect(page.locator(".h-panel")).toContainText("Couldn’t reach your account.");
  await expect(page.getByRole("button", { name: "Commuter Pro" })).toHaveCount(0);
  state.answers = {};
  state.account = member;
  await press(page, "Try again");
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
});

test("where nothing is for sale there is no price, and a subscriber can still sign in", async ({ page }) => {
  await open(page, { ...guest, currency: null });
  await account(page);
  await press(page, "Commuter Pro");
  await expect(dialog(page)).toContainText("Not sold on our website in your country yet.");
  await expect(dialog(page)).not.toContainText(/[$€£]\d/);
  await press(dialog(page), "Sign in");
  await expect(dialog(page).getByRole("link", { name: "Continue with Apple" })).toBeVisible();
});

for (const [width, size] of [[390, 100], [320, 100], [390, 200], [320, 200]] as const) {
  test(`a plan's price stays with its period at ${width} wide, text at ${size}%`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await open(page, unpaid);
    await page.addStyleTag({ content: `html { font-size: ${size}%; }` });
    await account(page);
    await press(page, "Commuter Pro");
    for (const plan of ["Monthly", "Yearly"]) {
      await press(dialog(page), plan);
      // The heading, both plans and the button. One may break only where the whole line is too narrow for it.
      const rates = await dialog(page).locator(".a-rate").evaluateAll((all) => (all as HTMLElement[]).map((rate) => {
        const range = document.createRange(), text = rate.textContent;
        range.selectNodeContents(rate);
        const broken = new Set([...range.getClientRects()].filter((r) => r.width).map((r) => Math.round(r.top))).size > 1;
        const line = rate.closest("h3, button")!, style = getComputedStyle(line), alone = line.appendChild(document.createElement("span"));
        // Without the place to break, which counts under nowrap too.
        alone.textContent = text;
        alone.style.cssText = `position: absolute; white-space: nowrap; font-weight: ${getComputedStyle(rate).fontWeight}`;
        const fits = alone.getBoundingClientRect().width <= line.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        alone.remove();
        return { text, wrong: broken && fits, broken };
      }));
      expect(rates).toHaveLength(4);
      expect(rates.filter((rate) => rate.wrong || (size === 100 && rate.broken))).toEqual([]);
    }
  });
}

for (const [width, height, size] of [[390, 844, 100], [320, 690, 200], [1440, 900, 200], [820, 1180, 100]] as const) {
  test(`everything fits, ${width}x${height} with text at ${size}%`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page, unpaid);
    await page.addStyleTag({ content: `html { font-size: ${size}%; }` });
    const fits = (what: string) => expect.poll(() => page.locator(what).evaluate((root) => [root, ...root.querySelectorAll("*")]
      .filter((e) => !e.closest("svg") && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline").map((e) => e.className || e.tagName))).toEqual([]);
    const reach = (what: string) => expect.poll(() => page.locator(`${what} :is(button, a)`).evaluateAll((all) => all.filter((e) => (e as HTMLElement).offsetWidth && Math.min(e.getBoundingClientRect().width, e.getBoundingClientRect().height) < 43.9).map((e) => e.textContent))).toEqual([]);
    await account(page);
    await expect(page.getByRole("button", { name: "Delete account" })).toBeAttached();
    await fits(".h-panel");
    await reach(".h-panel");
    await press(page, "Commuter Pro");
    await expect(dialog(page).getByRole("button", { name: "Yearly" })).toBeVisible();
    await fits(".a-dialog");
    await reach(".a-dialog");
    await dialog(page).getByRole("button", { name: "Restore purchases" }).scrollIntoViewIfNeeded();
    await expect(dialog(page).getByRole("button", { name: "Restore purchases" })).toBeInViewport();
  });
}

test("someone who can still withdraw finds the button, which the older page has", async ({ page }) => {
  await open(page, { ...member, subscriptions: [{ ...yearly, currency: "eur", withdrawUntil: now + 9 * DAY }] });
  await account(page);
  await press(page, "Commuter Pro");
  await expect(page.locator(".h-panel")).toContainText("You can withdraw until");
  await expect(page.getByRole("link", { name: "Withdraw from contract here" })).toHaveAttribute("href", "/?home=old");
});
