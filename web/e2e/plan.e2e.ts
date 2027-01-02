// Planning a trip on the new home: where to, the ways to go and one of them, on the recorded morning at Haight & Pierce.
import { type Page, expect, test } from "@playwright/test";
import { SIZES, type Setup, fits, open as home, recording, resize } from "./home-page";

/** With the time to leave by or to be there by, which is off for now. */
const open = (page: Page, setup: Setup = {}) => home(page, { url: "/?home=new&times=1", ...setup });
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
    await home(page);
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
    await expect(page.getByRole("button", { name: "Save commute" })).toBeVisible();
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
  await home(page);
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
  await home(page);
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

test("without the switch for it, offers now and the next half hour", async ({ page }) => {
  await home(page);
  await plan(page);
  await expect(page.locator("#h-p-when, #h-p-kind")).toHaveCount(0);
  await to(page, "embarcadero");
  await page.getByRole("button", { name: "9:00 AM" }).click();
  await expect(page.locator(".h-by")).toHaveText("Leave after 9:00 AM");
  await find(page);
  await expect(page.locator(".h-by")).toContainText("After 9:00 AM");
  await expect(ways(page).first()).toBeVisible();
  await expect(page.locator("#h-p-when, #h-p-kind")).toHaveCount(0);
  for (const text of await ways(page).locator("b").allInnerTexts()) expect(minutes(text.replace("~", ""))).toBeGreaterThanOrEqual(9 * 60);
  await page.getByRole("button", { name: "Reverse trip" }).click();
  await expect(title(page)).toHaveText("My location");
  await expect(page.locator(".h-by")).toHaveText("After 9:00 AM · From Embarcadero");
  await expect(ways(page).first()).toBeVisible();
});

test("puts a time away that was kept in the tab", async ({ page }) => {
  await open(page);
  // The address has no word of it from here on.
  await page.goto("/?home=new");
  await expect(page.locator(".h-row").first()).toBeVisible();
  await plan(page);
  await page.getByRole("button", { name: /^Trip time/ }).click();
  await expect(title(page)).toHaveText("Trip time");
  await page.goto("/?home=new&times=0");
  await expect(page.locator(".h-row").first()).toBeVisible();
  await page.goBack();
  await expect(page.locator(".h-row").first()).toBeVisible();
  await expect(title(page)).not.toHaveText("Trip time");
});

test.describe("without the switch, on a clock with 24 hours", () => {
  test.use({ locale: "de-DE" });
  test("times have AM and PM as everywhere else", async ({ page }) => {
    await home(page);
    await plan(page);
    await expect(page.locator(".h-by")).toHaveText(/^Leave now · \d+:\d\d AM$/);
  });
});

/** Opens the editor, and sets a time on the day after the recording. */
async function set(page: Page, mode: string, hour: string, minute: string, half: string) {
  await page.getByRole("button", { name: /^Trip time/ }).click();
  await expect(title(page)).toHaveText("Trip time");
  await page.getByRole("button", { name: mode, exact: true }).click();
  if (await page.locator(".h-day span").innerText() === "Today") await page.getByRole("button", { name: "Next day" }).click();
  await expect(page.locator(".h-day span")).toHaveText("Tomorrow");
  for (const [name, value] of [["Hour", hour], ["Minute", minute], ["AM or PM", half]] as const) await page.getByLabel(name, { exact: true }).selectOption({ label: value });
}
const apply = (page: Page) => page.getByRole("button", { name: "Apply" }).click();

test("leaves by a time and gets there by another, edited from the trips and the other way round", async ({ page }) => {
  await open(page);
  await plan(page);
  await to(page, "embarcadero");
  await set(page, "Leave by", "8", "17", "AM");
  await apply(page);
  // With both ends there, the trips come at once.
  await expect(title(page)).toHaveText("Embarcadero");
  await expect(page.getByRole("button", { name: "Trip time, Leave by 8:17 AM, Tomorrow, San Francisco time" })).toBeVisible();
  const starts = async () => (await ways(page).locator("b").allInnerTexts()).map(minutes), ends = async () => (await ways(page).locator("b").allInnerTexts()).map((t) => minutes(t.split("– ")[1]!));
  await expect(ways(page).first()).toContainText(/Leave (on time|\d+ min earlier)/);
  const first = await starts();
  for (const t of first) expect(t).toBeLessThanOrEqual(8 * 60 + 17);
  await set(page, "Leave by", "8", "23", "AM");
  await apply(page);
  await expect(page.getByRole("button", { name: /^Trip time, Leave by 8:23 AM/ })).toBeFocused();
  await expect(ways(page).first()).toBeVisible();
  expect(Math.max(...await starts())).toBeGreaterThan(Math.max(...first));

  await set(page, "Arrive at", "5", "43", "PM");
  await apply(page);
  await expect(ways(page).first()).toContainText(/Arrive (on time|\d+ min early)/);
  for (const t of await ends()) expect(t).toBeLessThanOrEqual(5 * 60 + 43);
  await page.getByRole("combobox", { name: "Routes" }).selectOption("Direct only");
  await expect(ways(page).filter({ hasText: "1 transfer" })).toHaveCount(0);
  await expect(ways(page).first()).toBeVisible();
  await page.getByRole("button", { name: "Reverse trip" }).click();
  await expect(title(page)).toHaveText("My location");
  await expect(page.locator(".h-by")).toHaveText("From Embarcadero");
  await expect(page.getByRole("button", { name: /^Trip time, Arrive at 5:43 PM/ })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Routes" })).toHaveValue("direct");
  await expect(ways(page).first()).toBeVisible();
});

test("a trip for tomorrow has its steps, survives a reload and can't be started", async ({ page }) => {
  await open(page);
  await plan(page);
  await to(page, "embarcadero");
  await set(page, "Arrive at", "5", "43", "PM");
  await apply(page);
  const way = ways(page).filter({ hasText: "1 transfer" }).first(), when = await way.locator("b").innerText();
  await way.click();
  await expect(title(page)).toHaveText("Trip details");
  await expect(page.locator(".h-by")).toHaveText("Scheduled · Arrive at 5:43 PM · Tomorrow");
  await expect(page.locator(".h-steps li")).toHaveCount(6);
  await page.reload();
  expect(minutes(await page.locator(".h-steps strong").first().innerText())).toBe(minutes(when));
  await expect(page.getByRole("button", { name: "Start trip" })).toHaveCount(0);
  await page.getByRole("button", { name: "Check before starting" }).click();
  await expect(page.getByRole("dialog")).toContainText(/Leave tomorrow at .*Tracking hasn’t started/s);
  await page.getByRole("button", { name: "Find trips leaving now" }).click();
  await expect(page.getByRole("button", { name: "Trip time, Leave now" })).toBeVisible();
  await expect(ways(page).first()).toBeVisible();
  await page.goBack();
  await expect(title(page)).toHaveText("Trip details");
  await page.goBack();
  await expect(page.getByRole("button", { name: /^Trip time, Arrive at 5:43 PM/ })).toBeVisible();
  await expect(way).toContainText(when);
});

test("names an elevator that is out at a station on the trip, and Back returns to it", async ({ page }) => {
  await home(page, { service: { elevators: { time: recording.recordedAt, known: true, text: "There is 1 elevator out of service at this time: GLEN: Street", stations: ["GLEN"] } } });
  await plan(page);
  await to(page, "glen park");
  await find(page);
  await ways(page).first().click();
  const trip = await page.locator(".h-legs").innerText();
  await page.locator(".h-notice").click();
  await expect(page.locator(".h-card", { hasText: "Elevator out of service" })).toContainText("Glen Park");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.locator(".h-legs")).toContainText(trip.split("\n")[0]!);
  await expect(page.locator(".h-notice")).toBeFocused();
});

test("keeps what was typed while the time is set", async ({ page }) => {
  await open(page);
  await plan(page);
  const field = page.getByLabel("To", { exact: true });
  await field.fill("qqqq");
  await set(page, "Leave by", "8", "17", "AM");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(field).toHaveValue("qqqq");
  await field.fill("embarcadero");
  await set(page, "Leave by", "8", "17", "AM");
  await apply(page);
  await expect(title(page)).toHaveText("Embarcadero");
  await expect(ways(page).first()).toBeVisible();
});

test("a year with a digit too many can be put right, also after a reload", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await open(page);
  await plan(page);
  await set(page, "Leave by", "8", "17", "AM");
  await page.getByLabel("Travel date").evaluate((e: HTMLInputElement) => {
    e.value = "20275-01-13";
    e.dispatchEvent(new Event("input", { bubbles: true }));
    e.dispatchEvent(new Event("change", { bubbles: true }));
  });
  for (let i = 0; i < 2; i++) {
    await expect(page.locator(".h-day span")).toHaveText("Choose a date");
    await expect(page.getByRole("button", { name: "Apply" })).toBeDisabled();
    await page.reload();
  }
  await page.getByRole("button", { name: "Next day" }).click();
  await expect(page.locator(".h-day span")).toHaveText("Tomorrow");
  await expect(page.getByRole("button", { name: "Apply" })).toBeEnabled();
  expect(errors).toEqual([]);
});

test("a time that is cancelled changes nothing, and one that has passed can't be applied", async ({ page }) => {
  await open(page);
  await plan(page);
  await to(page, "embarcadero");
  await set(page, "Leave by", "8", "17", "AM");
  await page.getByRole("button", { name: "Previous day" }).click();
  await expect(page.getByRole("alert")).toHaveText("That time has passed. Choose a later one.");
  await expect(page.getByRole("button", { name: "Apply" })).toBeDisabled();
  await page.getByLabel("Travel date").fill("2027-03-14");
  await page.getByLabel("Hour").selectOption("2");
  await expect(page.getByRole("alert")).toContainText("The clocks skip this time");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(title(page)).toHaveText("Plan a trip");
  await expect(page.getByRole("button", { name: "Trip time, Leave now" })).toBeFocused();
  // Far from any timetable, it says what is missing.
  await page.getByRole("button", { name: /^Trip time/ }).click();
  await page.getByRole("button", { name: "Arrive at" }).click();
  await page.getByLabel("Travel date").fill("2030-06-05");
  await apply(page);
  await expect(page.locator(".h-told")).toContainText("Timetable unavailable");
  await expect(page.getByRole("button", { name: "Change time" })).toBeVisible();
});

test.describe("elsewhere, on a clock with 24 hours", () => {
  test.use({ locale: "de-DE", timezoneId: "Asia/Tokyo" });
  test("the time is San Francisco's, without AM or PM", async ({ page }) => {
    await open(page);
    await plan(page);
    await to(page, "embarcadero");
    await page.getByRole("button", { name: /^Trip time/ }).click();
    await page.getByRole("button", { name: "Arrive at" }).click();
    await expect(page.locator(".h-day span")).toHaveText("Today");
    await expect(page.getByLabel("AM or PM")).toHaveCount(0);
    await page.getByRole("button", { name: "Next day" }).click();
    await page.getByLabel("Hour").selectOption("17");
    await page.getByLabel("Minute").selectOption("43");
    await apply(page);
    await expect(page.getByRole("button", { name: "Trip time, Arrive at 17:43, Tomorrow, San Francisco time" })).toBeVisible();
    await expect(ways(page).first()).toContainText(/17:\d\d – 17:\d\d/);
  });
});

test("says what is missing, without a search", async ({ page }) => {
  await home(page, { located: false, rows: false });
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
  await home(page);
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
  await home(page, { feed: false, rows: false });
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
  await home(page);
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
  await home(page);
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
    await page.goBack();
    await set(page, "Arrive at", "5", "43", "PM");
    await fits(page);
    await apply(page);
    await expect(ways(page).first()).toContainText("Arrive");
    await fits(page);
    await ways(page).filter({ hasText: "1 transfer" }).first().click();
    await expect(page.locator(".h-steps")).toBeVisible();
    await fits(page);
  });
}

for (const size of ["phone", "narrow", "desktop"] as const) test(`fits and can be pressed without the switch: ${size}, text at 200%`, async ({ page }) => {
  await resize(page, size);
  await home(page);
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await plan(page);
  await to(page, "embarcadero");
  await fits(page);
  await find(page);
  await expect(ways(page).first()).toBeVisible();
  await fits(page);
  await ways(page).filter({ hasText: "1 transfer" }).first().click();
  await expect(page.locator(".h-change")).toBeVisible();
  await fits(page);
});
