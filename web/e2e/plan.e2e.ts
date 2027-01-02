// Planning a trip on the new home: where to, the ways to go and one of them, on the recorded morning at Haight & Pierce.
import { type Page, expect, test } from "@playwright/test";
import { SIZES, fits, open, recording, resize } from "./home-page";

const title = (page: Page) => page.locator(".h-panel h1");
const ways = (page: Page) => page.locator(".h-way-to");
async function plan(page: Page) {
  await page.getByRole("button", { name: "Map menu and layers" }).click();
  await page.getByRole("button", { name: "Plan a trip" }).click();
  await expect(title(page)).toHaveText("Plan a trip");
}
async function to(page: Page, place: string) {
  await page.getByLabel("To", { exact: true }).fill(place);
  await page.getByRole("group", { name: "Places to go" }).getByRole("button").first().click();
}
const find = (page: Page) => page.getByRole("button", { name: "Find trips" }).click();
const minutes = (clock: string) => {
  const [h, m] = clock.split(":").map((n) => parseInt(n, 10)) as [number, number];
  return h % 12 * 60 + m;
};

for (const size of ["phone", "desktop"] as const) {
  test(`goes from a place to one trip and back (${size})`, async ({ page }) => {
    await resize(page, size);
    await open(page);
    await plan(page);
    await expect(page.getByLabel("From")).toHaveValue("My location");
    await to(page, "embarcadero");
    await expect(page.getByRole("button", { name: "Find trips" })).toBeFocused();
    await find(page);
    await expect(title(page)).toHaveText("Embarcadero");
    await expect(title(page)).toBeFocused();
    await expect(page.locator(".h-by")).toHaveText("Leave now · From your location");
    await expect(ways(page).first()).toContainText(/\d+:\d\d – \d+:\d\d AM/);

    const way = ways(page).filter({ hasText: "1 transfer" }).first(), stop = (await way.locator("small").innerText()).replace("1 transfer · ", "");
    await way.click();
    await expect(page.locator(".h-by")).toHaveText("1 transfer · From your location");
    await expect(page.locator(".h-head .h-fresh")).toContainText("Live");
    await expect(page.locator(".h-leg")).toHaveCount(2);
    await expect(page.locator(".h-change")).toContainText(stop);
    await expect(page.locator(".h-change")).toContainText(/to spare\s*Allow \d+ min to walk/);
    await expect(page.locator(".h-marks .h-end", { hasText: "Embarcadero" })).toBeVisible();
    // Saving a commute is still to come.
    await expect(page.getByRole("button", { name: "Save commute" })).toHaveCount(0);
    await page.locator(".h-change").click();
    await expect(page.getByRole("dialog")).toContainText(/gets in at .* leaves .*to spare.*Step-free access hasn’t been checked/s);
    await page.keyboard.press("Escape");
    await page.locator(".h-leg").first().click();
    await expect(page.getByRole("dialog")).toContainText(/Get on at .*Get off at/s);
    await page.keyboard.press("Escape");

    // The trip is found again after a reload, and Back goes to what was pressed.
    await page.reload();
    await expect(page.locator(".h-change")).toContainText(stop);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(way).toBeFocused();
    await page.goBack();
    await expect(page.getByLabel("To", { exact: true })).toHaveValue("Embarcadero");
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect(title(page)).toContainText("Nearby stops");
  });
}

test("a safe change and a tight one have colours of their own", async ({ page }) => {
  await open(page);
  await plan(page);
  await to(page, "embarcadero");
  await find(page);
  await ways(page).first().waitFor();
  for (const [is, colour] of [["safe", "rgb(225, 245, 238)"], ["tight", "rgb(255, 240, 216)"]] as const) {
    await ways(page).filter({ hasText: "1 transfer", has: page.locator(`[data-is="${is}"]`) }).first().click();
    await expect(page.locator(`.h-change[data-is="${is}"]`)).toHaveCSS("background-color", colour);
    await page.goBack();
  }
});

test("starts the trip that is open, and Back returns to it", async ({ page }) => {
  await open(page);
  await plan(page);
  await to(page, "embarcadero");
  await find(page);
  const way = ways(page).filter({ hasText: "1 transfer" }).first();
  await way.click();
  await expect(page.getByRole("button", { name: "Start trip" })).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: "Start trip" }).click();
  await expect(title(page)).toHaveText("Embarcadero");
  await expect(page.locator(".h-identity")).toBeVisible();
  await expect(page.locator(".h-sheet")).toHaveAttribute("data-view", "ride");
  await page.goBack();
  await expect(page.locator(".h-change")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start trip" })).toBeFocused();
});

test("leaves later, and the other way round", async ({ page }) => {
  await open(page);
  await plan(page);
  await to(page, "embarcadero");
  await page.getByRole("button", { name: "9:00 AM" }).click();
  await expect(page.locator(".h-by")).toHaveText("Leave after 9:00 AM");
  await find(page);
  await expect(page.locator(".h-by")).toContainText("After 9:00 AM");
  await expect(ways(page).first()).toBeVisible();
  for (const text of await ways(page).locator("b").allInnerTexts()) expect(minutes(text.replace("~", ""))).toBeGreaterThanOrEqual(9 * 60);
  await page.getByRole("button", { name: "Reverse trip" }).click();
  await expect(title(page)).toHaveText("My location");
  await expect(page.locator(".h-by")).toHaveText("After 9:00 AM · From Embarcadero");
  await expect(ways(page).first()).toBeVisible();
});

test("says what is missing, without a search", async ({ page }) => {
  await open(page, { located: false, rows: false });
  await plan(page);
  const hint = page.locator(".h-hint");
  await find(page);
  await expect(hint).toHaveText("Choose where to start.");
  await page.getByLabel("From").fill("powell");
  await page.getByLabel("From").press("Enter");
  await expect(hint).toHaveText("Choose where to go.");
  await expect(page.getByLabel("From")).toHaveValue("Powell");
  await page.getByLabel("To", { exact: true }).fill("<b>zzzz");
  await find(page);
  await expect(hint).toHaveText("No place in San Francisco matches “<b>zzzz”.");
  await page.getByLabel("To", { exact: true }).fill("powell");
  await find(page);
  await expect(hint).toHaveText("Choose two different places.");
  await page.getByRole("button", { name: "Reverse" }).click();
  await page.getByLabel("To", { exact: true }).fill("ferry building");
  await page.getByLabel("To", { exact: true }).press("Enter");
  await expect(title(page)).toHaveText("Ferry Building");
  await expect(ways(page).first()).toBeVisible();
});

test("says that the search is offline, and tries again", async ({ page }) => {
  await open(page);
  await page.route("**/trip-worker*", (r) => r.abort());
  await plan(page);
  await to(page, "embarcadero");
  await find(page);
  await expect(page.locator(".h-offline")).toHaveText("Trip search offline");
  await page.unroute("**/trip-worker*");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(ways(page).first()).toBeVisible();
});

test("without live times, trips are the timetable's and their changes unconfirmed", async ({ page }) => {
  await open(page, { feed: false, rows: false });
  await plan(page);
  await to(page, "geneva & mission");
  await find(page);
  await expect(page.locator(".h-head .h-fresh")).toContainText("Live times unavailable");
  await expect(ways(page).first()).toBeVisible();
  await expect(ways(page).filter({ hasText: /\d min to spare|under 1 min/ })).toHaveCount(0);
  await ways(page).filter({ hasText: "1 transfer" }).first().click();
  await expect(page.locator(".h-change")).toContainText("Connection unconfirmed");
  await expect(page.locator(".h-leg").first()).toContainText(/Scheduled|No live time yet/);
});

test("an open trip that can't be made any more says so, and stays", async ({ page }) => {
  await open(page);
  await plan(page);
  await to(page, "embarcadero");
  await find(page);
  await ways(page).filter({ hasText: "J · No transfers" }).click();
  await expect(page.locator(".h-leg")).toHaveCount(1);
  const [frame] = recording.frames, still = (v: { line: string; next?: { line: string } }) => v.line !== "J" && v.next?.line !== "J";
  await page.route("**/api/sf-vehicles?buses=1", (r) => r.fulfill({ json: { vehicles: frame.changed.filter(still), upcoming: frame.upcoming.filter(still), stale: { muni: false, bart: false } } }));
  await expect(page.locator(".h-gone")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".h-leg")).toHaveCount(1);
});

test("a new size of page fits the trip again, unless the rider has zoomed", async ({ page }) => {
  await open(page);
  await plan(page);
  await to(page, "embarcadero");
  await find(page);
  await ways(page).filter({ hasText: "1 transfer" }).first().click();
  /** Pixels between the trip's two ends on the map. */
  const length = () => page.locator(".h-marks .h-end").evaluateAll((all) => {
    const [a, b] = [all[0]!, all.at(-1)!].map((e) => e.getBoundingClientRect()) as [DOMRect, DOMRect];
    return Math.round(Math.hypot(a.x - b.x, a.y - b.y));
  });
  await expect(page.locator(".h-marks .h-end")).toHaveCount(3);
  const fitted = await length();
  await page.setViewportSize({ width: 600, height: 844 });
  await expect.poll(length).toBeGreaterThan(fitted + 20);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(length).toBeLessThan(fitted + 5);
  await page.getByRole("button", { name: "Map menu and layers" }).click();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.keyboard.press("Escape");
  // The ends are out of sight now, and a page that fits the trip again brings them back.
  await expect(page.locator(".h-marks .h-end")).not.toHaveCount(3);
  const scale = () => page.locator(".h-map").evaluate((e) => Number(e.dataset.scale)), zoomed = await scale();
  await page.setViewportSize({ width: 600, height: 844 });
  await page.waitForTimeout(500);
  expect(await scale()).toBeCloseTo(zoomed, 4);
});

for (const size of Object.keys(SIZES) as (keyof typeof SIZES)[]) for (const text of [100, 200]) {
  test(`fits and can be pressed: ${size}, text at ${text}%`, async ({ page }) => {
    await resize(page, size);
    await open(page);
    await page.evaluate((t) => { document.documentElement.style.fontSize = `${t}%`; }, text);
    await plan(page);
    await page.getByLabel("To", { exact: true }).fill("embarcadero");
    await fits(page);
    await page.locator("#h-p-to-0").click();
    await fits(page);
    await find(page);
    await expect(ways(page).first()).toBeVisible();
    await fits(page);
    await ways(page).filter({ hasText: "1 transfer" }).first().click();
    await expect(page.locator(".h-change")).toBeVisible();
    await fits(page);
  });
}
