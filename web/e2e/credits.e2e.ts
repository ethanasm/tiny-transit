import type { Locator, Page } from "@playwright/test";
import { expect, openMapMenu, test } from "./page.ts";

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

async function box(l: Locator) {
  return (await l.boundingBox())!;
}

const overlaps = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** What the licences want seen without a tap, and that nothing lies over it. */
async function expectCornerSeen(page: Page) {
  const corner = page.locator(".attrib");
  for (const [name, href] of [["Powered by 511.org", "https://511.org"], ["© OpenStreetMap", "https://www.openstreetmap.org/copyright"]] as const) {
    const link = corner.getByRole("link", { name, exact: true });
    await expect(link).toHaveAttribute("href", href);
    await expect(link).toBeInViewport({ ratio: 1 });
    // Its panel may still be on its way.
    await link.click({ trial: true });
  }
  return corner;
}

async function openCredits(page: Page) {
  const menu = await openMapMenu(page);
  const button = menu.getByRole("button", { name: "Map and data credits" });
  await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  return page.locator("#credits");
}

/** Every credit link and notice can be brought into view with nothing over it. */
async function expectAllReachable(page: Page) {
  const items = await page.locator("#credits").locator("a[href], .credits-foot").all();
  expect(items.length).toBeGreaterThanOrEqual(8);
  for (const item of items) {
    await item.scrollIntoViewIfNeeded();
    await item.click({ trial: true });
  }
}

test("the map's credits stay clear of the slider, the buttons and the panel, at each height of it", async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto("/?fixture=sample&from=powell&to=embarcadero");
  const sheet = page.locator(".sheet");
  await expect(sheet).toBeVisible();
  for (let i = 0; i < 3; i++) {
    const corner = await expectCornerSeen(page);
    await expect.poll(async () => (await box(corner)).y + (await box(corner)).height).toBeLessThanOrEqual((await box(sheet)).y);
    for (const other of await page.locator(".scrub, .float").filter({ visible: true }).all()) expect(overlaps(await box(corner), await box(other))).toBe(false);
    await sheet.locator(".panel-grab").click();
    await page.waitForTimeout(350);
  }
  expect(errors).toEqual([]);
});

test("on a small phone, on its side and on All SF, the map's credits are in sight", async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({ status: 503, json: {} }));
  await page.goto("/");
  // With a font wider than ours, which decides how long the line is.
  await page.addStyleTag({ content: ".attrib { font-family: monospace !important; }" });
  const phone = await page.context().newCDPSession(page);
  for (const size of [{ width: 320, height: 568 }, { width: 844, height: 390, notch: 47 }, { width: 667, height: 375 }, { width: 810, height: 1080 }, { width: 1280, height: 800 }]) {
    const side = "notch" in size ? size.notch : 0;
    await phone.send("Emulation.setSafeAreaInsetsOverride", { insets: { left: side, right: side } });
    await page.setViewportSize(size);
    const corner = await expectCornerSeen(page);
    for (const other of await page.locator(".float, .float-zoom, .sf-home").filter({ visible: true }).all()) {
      await expect.poll(async () => overlaps(await box(corner), await box(other)), `${size.width}x${size.height}`).toBe(false);
    }
  }
});

test("the full list is in the map menu with its links, and Escape or a tap on the map closes it", async ({ page }) => {
  await page.goto("/?fixture=sample&from=powell&to=embarcadero");
  const credits = await openCredits(page);
  for (const [name, href] of [
    ["Data provided by 511.org", "https://511.org"], ["Real-time data from BART", "https://www.bart.gov"],
    ["© OpenStreetMap contributors", "https://www.openstreetmap.org/copyright"], ["USGS 3DEP", "https://www.usgs.gov/3d-elevation-program"],
    ["DataSF", "https://data.sf.gov/"], ["NOAA National Geodetic Survey", "https://www.fisheries.noaa.gov/inport/item/75476"],
    ["USDA-FSA Aerial Photography Field Office", "https://www.fisheries.noaa.gov/inport/item/70527"],
  ] as const) await expect(credits.getByRole("link", { name })).toHaveAttribute("href", href);
  await expect(credits).toContainText("Streets, parks and parcels");
  await expect(credits).toContainText("not affiliated with BART");
  await expect(credits).toContainText("Reproduced with permission granted by the City and County of San Francisco.");
  const menu = page.locator("#map-menu");
  await expect(menu.getByRole("link", { name: "Privacy policy" })).toHaveAttribute("href", "/privacy");
  await expect(menu.getByRole("link", { name: "Terms" })).toHaveAttribute("href", "/terms");

  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(page.locator(".float-menu")).toBeFocused();

  await openMapMenu(page);
  // Folded again, so that the menu opens on what one comes for.
  await expect(credits).toBeHidden();
  await expect.poll(async () => (await box(menu)).y).toBeGreaterThan(120);
  await page.locator("#map").tap({ position: { x: 100, y: 60 } });
  await expect(menu).toBeHidden();
});

test("on a small phone every credit can be reached, without sideways overflow", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/?fixture=sample&from=powell");
  await openCredits(page);
  const scroller = page.locator("#map-menu .panel-scroll");
  expect(await scroller.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expectAllReachable(page);
  // SFMTA's notice is long, so what counts is that its end can be reached.
  await scroller.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  const [last, frame] = [await box(page.locator("#map-menu").getByRole("link", { name: "Terms" })), await box(page.locator("#map-menu"))];
  expect(last.y + last.height).toBeLessThanOrEqual(frame.y + frame.height);
});

test.describe("wide screens", () => {
  test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

  test("the credits open in the panel's place, over the departures, a trip's ways to go and a ride", async ({ page }) => {
    await page.goto("/?fixture=1&from=powell");
    await expect(page.locator(".dep").first()).toBeVisible();
    await openCredits(page);
    await expect(page.locator(".sheet")).toBeHidden();
    await expectAllReachable(page);

    await page.goto("/?fixture=sample&from=powell&to=embarcadero");
    await expect(page.locator(".sheet .row").first()).toBeVisible();
    await openCredits(page);
    await expect(page.locator(".sheet")).toBeHidden();
    await expectAllReachable(page);
    await page.keyboard.press("Escape");

    await page.locator('.row[data-status="live"]').first().click();
    const ride = page.getByRole("region", { name: "Your ride" });
    await expect(ride).toBeVisible();
    await openCredits(page);
    await expect(ride).toBeHidden();
    await expectAllReachable(page);
  });
});

test("under a phone's clock and a word on late data, a tall panel leaves both and the credits readable", async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({ status: 503, json: {} }));
  await page.context().grantPermissions(["geolocation"]);
  await page.context().setGeolocation({ latitude: 37.769, longitude: -122.431 });
  await page.goto("/");
  const phone = await page.context().newCDPSession(page);
  await phone.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 59 } });
  const note = page.locator(".map-note").filter({ hasText: "Live positions unavailable" });
  await expect(note).toBeVisible();
  await openCredits(page);
  const menu = page.locator("#map-menu");
  await menu.locator(".panel-grab").click();
  await expect(menu).toHaveAttribute("data-level", "tall");
  const corner = page.locator(".attrib");
  await expect.poll(async () => (await box(corner)).y).toBeGreaterThanOrEqual((await box(note)).y + (await box(note)).height);
  expect((await box(note)).y).toBeGreaterThanOrEqual(59);
  await expectCornerSeen(page);
});
