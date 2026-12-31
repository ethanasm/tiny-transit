// The map is hidden until its art and the first data are in, and a hidden map takes no taps, drags
// or wheel. Tests that go on to touch the map open the page through this `test`: its page.goto()
// returns once the map is on screen. A test about the time before that (cold-load.e2e.ts), or one
// that steps the clock by hand, takes `test` from @playwright/test and waits for itself.
import { type Page, expect, test as base } from "@playwright/test";

export const mapOnScreen = (page: Page) => page.locator("#app:not([data-sf]) > #map, #app[data-sf] .sf-map").waitFor({ state: "visible" });

/** For a test that has installed a clock: frames only go by as it is stepped. */
export async function mapOnScreenByClock(page: Page): Promise<void> {
  for (let i = 0; i < 100 && !(await page.locator("#map").isVisible()); i++) await page.clock.runFor(100);
  await mapOnScreen(page);
}

export const test = base.extend({
  page: async ({ page }, use) => {
    const goto = page.goto.bind(page);
    page.goto = async (url, options) => {
      const response = await goto(url, options);
      await mapOnScreen(page);
      return response;
    };
    await use(page);
  },
});
export { expect };

/** The middle of the map above All SF's open card, in CSS px from the top of the map. */
export const aboveCard = (page: Page) => page.locator(".sf .vcard").evaluate((card: HTMLElement) =>
  (card.offsetTop - card.parentElement!.querySelector<HTMLElement>(".sf-map")!.offsetTop) / 2);

/**
 * A point of Market Street's map that the rider can see on a phone: on the screen, above the panel
 * and not under the floating control.
 */
export async function expectInView(page: Page, p: { x: number; y: number }): Promise<void> {
  const sheet = (await page.locator(".sheet").boundingBox())!;
  const float = (await page.locator(".float").boundingBox())!;
  expect(p.x).toBeGreaterThan(0);
  expect(p.x).toBeLessThan(sheet.x + sheet.width);
  expect(p.y).toBeGreaterThan(0);
  expect(p.y).toBeLessThan(sheet.y);
  expect(p.x > float.x && p.y < float.y + float.height, "under the map controls").toBe(false);
}

/** The search both maps share. */
export const searchBox = (page: Page) => page.getByRole("dialog", { name: "Plan a trip" });

/** Types into one end of the search and takes the first match. */
export async function pickPlace(page: Page, end: "From" | "To", query: string): Promise<void> {
  await searchBox(page).getByRole("textbox", { name: end, exact: true }).fill(query);
  await searchBox(page).locator(".pk-sec.search .pk-place").first().click();
}

/** Opens a station's departures on All SF from the search. */
export async function openBoard(page: Page, station: string): Promise<void> {
  await page.locator(".sf-where:visible").click();
  await searchBox(page).getByRole("textbox", { name: "To", exact: true }).fill(station);
  await searchBox(page).getByRole("button", { name: `Departures from ${station}`, exact: true }).first().click();
  await expect(searchBox(page)).toBeHidden();
}

/** Has the zoom buttons over the map on a phone too, as "Zoom buttons" in the map menu does. Call it before goto(). */
export const withZoomButtons = (page: Page) => page.addInitScript(() => localStorage.setItem("mapZoom", "on"));

const mapMenu = (page: Page) => page.locator("#map-menu");

/** Opens the map menu, if it isn't open, and returns it. */
export async function openMapMenu(page: Page) {
  if (!(await mapMenu(page).isVisible())) await page.locator(".float-menu").click();
  await expect(mapMenu(page)).toBeVisible();
  return mapMenu(page);
}

export async function closeMapMenu(page: Page): Promise<void> {
  await mapMenu(page).getByRole("button", { name: "Close map settings" }).click();
  await expect(mapMenu(page)).toBeHidden();
}

/** Goes to one of the two maps from the map menu, which closes. */
export async function showMap(page: Page, name: "All of San Francisco" | "Market Street"): Promise<void> {
  await (await openMapMenu(page)).getByRole("button", { name, exact: true }).click();
  await expect(mapMenu(page)).toBeHidden();
}

/** Zooms out as far as it goes with the minus button. On All SF the whole city is then in the open part of the map. */
export async function zoomAllOut(page: Page): Promise<void> {
  const minus = page.getByRole("button", { name: "Zoom out", exact: true });
  await expect(async () => {
    for (let i = 0; i < 12 && (await minus.getAttribute("aria-disabled")) !== "true"; i++) await minus.click({ timeout: 1000 });
    expect(await minus.getAttribute("aria-disabled")).toBe("true");
  }).toPass();
}

/** The part of All SF's map that no panel covers, in CSS px of the map, with the panel at rest. */
export const openPart = (page: Page) => page.evaluate(() => {
  const map = document.querySelector<HTMLElement>(".sf-map")!;
  const beside = matchMedia("(min-width: 960px), (min-width: 600px) and (max-height: 500px)").matches;
  const shown = [".sf .vcard", ".sf-stop", ".sf-trip", ".sf-home"].map((s) => document.querySelector<HTMLElement>(s))
    // A card beside its vehicle covers no edge of the map.
    .find((p) => p?.offsetHeight && !p.dataset.side);
  let left = 0, bottom = map.clientHeight;
  if (shown && beside) left = shown.offsetLeft + shown.offsetWidth;
  // The map keeps the same room for the list of departures however much is in it.
  else if (shown?.dataset.level !== "low" && shown?.querySelector(".sf-near[data-view=list]")) bottom -= Math.round(bottom * 0.54);
  // The height it is on its way to.
  else if (shown) bottom -= parseFloat(shown.style.height) || shown.offsetHeight;
  return { left, width: map.clientWidth - left, height: bottom, x: (left + map.clientWidth) / 2, y: bottom / 2 };
});

/** Where a point of All SF is on screen while the whole city is in view (`zoomAllOut`), in CSS px of the map. */
export async function cityPoint(page: Page, p: { x: number; y: number }) {
  const open = await openPart(page), scale = Math.min(open.width / 1500, open.height / 1032);
  return { x: open.x + (p.x - 750) * scale, y: open.y + (p.y - 516) * scale };
}
