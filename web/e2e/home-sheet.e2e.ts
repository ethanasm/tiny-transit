// The list as a strip, so that a phone shows the map. By mouse in home.e2e.ts, and here with a finger.
import { type Page, expect, test } from "@playwright/test";
import { open, resize } from "./home-page";

test.use({ hasTouch: true, isMobile: true });
const title = (page: Page) => page.locator(".h-panel h1"), strip = (page: Page) => page.locator("#h-strip");
const sheet = async (page: Page) => (await page.locator(".h-sheet").boundingBox())!;
const at = (page: Page) => page.locator(".h-map").evaluate((e) => ({ ox: Number((e as HTMLElement).dataset.ox), oy: Number((e as HTMLElement).dataset.oy), scale: Number((e as HTMLElement).dataset.scale) }));
/** The same place at the same size, but for rounding. */
async function same(page: Page, was: Awaited<ReturnType<typeof at>>) {
  await page.waitForTimeout(200);
  const now = await at(page);
  for (const key of ["ox", "oy", "scale"] as const) expect(now[key]).toBeCloseTo(was[key], 4);
}
/** One finger, as the browser itself gets it, so that it can also take it for scrolling. */
async function swipe(page: Page, x: number, from: number, to: number) {
  const phone = await page.context().newCDPSession(page), send = (type: string, y?: number) =>
    phone.send("Input.dispatchTouchEvent", { type: type as "touchStart", touchPoints: y === undefined ? [] : [{ x, y }] });
  await send("touchStart", from);
  for (let n = 1; n <= 6; n++) await send("touchMove", from + (to - from) * n / 6);
  await send("touchEnd");
}

test("a finger pulls the list down to a strip from anywhere on it, and up again", async ({ page }) => {
  await resize(page, "phone");
  await open(page);
  const usual = await sheet(page), name = await title(page).locator(".h-narrow").innerText(), before = await at(page);
  const row = (await page.locator(".h-row").nth(1).boundingBox())!;
  await swipe(page, 150, row.y + 20, row.y + 140);
  await expect(strip(page)).toBeVisible();
  await expect(strip(page)).toHaveText(name);
  expect((await sheet(page)).height).toBeLessThan(90);
  // The press that the pull began on opened nothing, and the map hasn't moved under it.
  await same(page, before);
  await expect(page.locator(".h-map")).toHaveJSProperty("clientHeight", Math.round(844 - (await sheet(page)).height + 30));
  // The sources stay in sight.
  await expect(page.getByRole("link", { name: "Powered by 511.org" })).toBeInViewport();
  await expect(page.getByRole("link", { name: "© OpenStreetMap" })).toBeInViewport();
  await page.waitForTimeout(500);
  await expect(strip(page)).toHaveText(name);
  const low = await sheet(page);
  await swipe(page, 150, low.y + 30, low.y - 90);
  await expect(strip(page)).toBeHidden();
  expect((await sheet(page)).height).toBe(usual.height);
  await same(page, before);
  await expect(title(page)).toContainText("Nearby stops");
});

test("a list that is scrolled scrolls back before it can be pulled down", async ({ page }) => {
  await resize(page, "short");
  await open(page);
  const panel = page.locator(".h-panel"), row = (await page.locator(".h-row").nth(1).boundingBox())!;
  await panel.evaluate((e) => { e.scrollTop = 60; });
  await expect.poll(() => panel.evaluate((e) => e.scrollTop)).toBe(60);
  await swipe(page, 150, row.y, row.y + 150);
  await expect.poll(() => panel.evaluate((e) => e.scrollTop)).toBe(0);
  await expect(strip(page)).toBeHidden();
});

test("a stop gets out of the map's way too, and only its back button closes it", async ({ page }) => {
  await resize(page, "phone");
  await open(page);
  await page.locator(".h-stop").first().click();
  const name = await title(page).innerText(), head = (await page.locator(".h-head").boundingBox())!;
  await page.waitForTimeout(500);
  const before = await at(page);
  await swipe(page, 200, head.y + 20, head.y + 100);
  await expect(strip(page)).toHaveText(name);
  // No empty sky over the city, and the stop is in sight.
  expect((await at(page)).oy).toBeLessThanOrEqual(0.001);
  await expect(page.locator("#h-pin")).toBeInViewport();
  // Live times go on coming in behind it, and it stays so.
  await page.waitForTimeout(1500);
  await strip(page).click();
  await expect(title(page)).toHaveText(name);
  await expect(title(page)).toBeFocused();
  await same(page, before);
  await page.locator("#h-back").click();
  await expect(title(page)).toContainText("Nearby stops");
  await expect(strip(page)).toBeHidden();
});

test("home stays a strip, and what is opened from it has its usual size", async ({ page }) => {
  await resize(page, "phone");
  await open(page);
  const head = (await page.locator(".h-head").boundingBox())!;
  await swipe(page, 150, head.y + 10, head.y + 90);
  await expect(strip(page)).toBeVisible();
  await page.locator("#h-find").click();
  await expect(page.locator("#h-query")).toBeVisible();
  await expect(strip(page)).toBeHidden();
  await page.goBack();
  await expect(strip(page)).toHaveText("Nearby stops");
  await page.reload();
  await expect(strip(page)).toHaveText("Nearby stops");
  await strip(page).click();
  await expect(page.locator(".h-row").first()).toBeVisible();
});

test("the map menu does it too, where the list is over the map", async ({ page }) => {
  await resize(page, "phone");
  await open(page);
  await page.locator("#h-layers").click();
  await page.getByRole("button", { name: "Show more of the map" }).click();
  await expect(strip(page)).toBeVisible();
  await page.locator("#h-layers").click();
  await page.getByRole("button", { name: "Show the list", exact: true }).click();
  await expect(strip(page)).toBeHidden();
  await resize(page, "desktop");
  await page.locator("#h-layers").click();
  await expect(page.getByRole("button", { name: "Whole city" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Show more of the map" })).toHaveCount(0);
});

const less = async (page: Page) => {
  await page.locator("#h-layers").click();
  await page.getByRole("button", { name: "Show more of the map" }).click();
  await expect(strip(page)).toBeVisible();
};
const middleOf = async (page: Page, selector: string) => { const b = (await page.locator(selector).first().boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
const drag = async (page: Page, dx: number, dy: number) => {
  await page.mouse.move(150, 400);
  await page.mouse.down();
  await page.mouse.move(150 + dx, 400 + dy, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(300);
};

test("the rider is above the list when it comes back after the location button", async ({ page }) => {
  await resize(page, "phone");
  await open(page);
  await less(page);
  await drag(page, 60, -150);
  await page.locator("#h-locate").click();
  await page.waitForTimeout(300);
  // In the middle of what shows, or close to it.
  const low = (await middleOf(page, ".h-me")).y;
  expect(low).toBeGreaterThan(300);
  expect(low).toBeLessThan(520);
  await strip(page).click();
  await page.waitForTimeout(300);
  const up = (await middleOf(page, ".h-me")).y;
  expect(up).toBeGreaterThan(90);
  expect(up).toBeLessThan((await sheet(page)).y - 20);
  await expect(title(page)).toContainText("Nearby stops");
  // And it is still the rider's own list after the page is loaded again.
  await less(page);
  await page.reload();
  await expect(strip(page)).toHaveText("Nearby stops");
  await page.waitForTimeout(1500);
  await expect(strip(page)).toHaveText("Nearby stops");
});

test("the list is about the middle of a map that was moved behind the strip, which stays in the middle", async ({ page }) => {
  await resize(page, "phone");
  await open(page);
  await less(page);
  await drag(page, 0, -250);
  await expect(strip(page)).toHaveText(/^Near [A-Z0-9]/);
  const name = await strip(page).innerText(), was = await at(page), tall = (await sheet(page)).y + 30;
  const place = (tall / 2 + 60 - was.oy) / was.scale;
  await strip(page).click();
  await page.waitForTimeout(500);
  await expect(title(page).locator(".h-wide")).toHaveText(name);
  const now = await at(page), y = now.oy + place * now.scale;
  expect(y).toBeGreaterThan(150);
  expect(y).toBeLessThan((await sheet(page)).y - 50);
});

test("a tap brings the list back where it was scrolled", async ({ page }) => {
  await resize(page, "short");
  await open(page);
  const panel = page.locator(".h-panel");
  await panel.evaluate((e) => { e.scrollTop = 120; });
  await expect.poll(() => panel.evaluate((e) => e.scrollTop)).toBe(120);
  await less(page);
  await strip(page).click();
  await expect(title(page)).toBeFocused();
  expect(await panel.evaluate((e) => e.scrollTop)).toBe(120);
});

test("what is open as a strip comes back when it is asked for again", async ({ page }) => {
  await resize(page, "phone");
  await open(page);
  await page.locator("#h-find").click();
  await less(page);
  await page.locator("#h-find").click();
  await expect(page.locator("#h-query")).toBeFocused();
  await expect(strip(page)).toBeHidden();
  await page.goBack();
  for (const button of ["#h-account", "[data-plan]"]) {
    const press = async () => {
      if (button === "[data-plan]") await page.locator("#h-layers").click();
      await page.locator(button).click();
    };
    await press();
    await less(page);
    const pages = await page.evaluate(() => history.length);
    await press();
    await expect(strip(page)).toBeHidden();
    expect(await page.evaluate(() => history.length)).toBe(pages);
    await page.goBack();
    await expect(title(page)).toContainText("Nearby stops");
  }
  for (const n of [1, 2]) {
    await page.locator("#h-layers").click();
    await page.locator("[data-commutes]").click();
    await expect(title(page)).toHaveText("Saved commutes");
    if (n === 1) await less(page);
  }
});

test("what is opened from the strip leaves the rider where they were on the map", async ({ page }) => {
  await resize(page, "phone");
  await open(page);
  const before = await at(page), plan = async () => {
    await page.locator("#h-layers").click();
    await page.locator("[data-plan]").click();
    await expect(title(page)).toHaveText("Plan a trip");
    await page.waitForTimeout(300);
    return at(page);
  };
  const planning = await plan();
  await page.goBack();
  await same(page, before);
  await less(page);
  await page.locator("#h-find").click();
  await same(page, before);
  await page.goBack();
  await expect(strip(page)).toBeVisible();
  // Planning has a height of its own, so it is as from the usual list.
  await plan();
  await same(page, planning);
  await page.goBack();
  await strip(page).click();
  await same(page, before);
});

for (const moved of [0, 100]) test(`a vehicle that is pressed low on the map isn't behind its own list, on a map moved by ${moved}`, async ({ page }) => {
  await resize(page, "phone");
  await open(page);
  await less(page);
  await page.waitForTimeout(500);
  // A 24 is there in the recording, where the list's first rows will be.
  const x = 175, y = 535 + moved;
  if (moved) await drag(page, 0, moved);
  const was = await at(page);
  await page.mouse.click(x, y);
  await expect(page.locator(".h-sheet")).toHaveAttribute("data-view", "vehicle");
  await expect(strip(page)).toBeHidden();
  await expect(page.locator(".h-panel .h-badge").first()).toHaveText("24");
  await page.waitForTimeout(300);
  const now = await at(page), up = now.oy + (y - was.oy) / was.scale * now.scale;
  expect(up).toBeGreaterThan(80);
  expect(up).toBeLessThan((await sheet(page)).y - 15);
});

test("a moved map's list keeps its name after something else was made small", async ({ page }) => {
  await resize(page, "phone");
  await open(page);
  await page.mouse.move(150, 300);
  await page.mouse.down();
  await page.mouse.move(150, 120, { steps: 5 });
  await page.mouse.up();
  await less(page);
  await expect(strip(page)).toHaveText(/^Near [A-Z0-9]/);
  const name = await strip(page).innerText();
  await page.locator("#h-find").click();
  await less(page);
  await page.goBack();
  await page.waitForTimeout(700);
  await expect(strip(page)).toHaveText(name);
});

for (const [size, text] of [["phone", 100], ["narrow", 200], ["upright", 100]] as const) test(`the strip fits: ${size}, text at ${text}%`, async ({ page }) => {
  await resize(page, size);
  await open(page);
  await page.addStyleTag({ content: `:root { font-size: ${text}% !important; }` });
  await page.locator("#h-layers").click();
  await page.getByRole("button", { name: "Show more of the map" }).click();
  await expect(strip(page)).toBeVisible();
  const { width, height } = page.viewportSize()!, box = (await strip(page).boundingBox())!, credits = (await page.locator(".h-credits").boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.y + box.height).toBeLessThanOrEqual(height);
  expect(credits.x + credits.width).toBeLessThanOrEqual(width);
  expect(credits.y + credits.height).toBeLessThanOrEqual(box.y);
  for (const name of ["Powered by 511.org", "© OpenStreetMap"]) await expect(page.getByRole("link", { name })).toBeInViewport({ ratio: 1 });
});
