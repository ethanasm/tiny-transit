// The map is hidden until its art and the first data are in, and a hidden map takes no taps, drags
// or wheel. Tests that go on to touch the map open the page through this `test`: its page.goto()
// returns once the map is on screen. A test about the time before that (cold-load.e2e.ts), or one
// that steps the clock by hand, takes `test` from @playwright/test and waits for itself.
import { type Page, test as base } from "@playwright/test";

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
export { expect } from "@playwright/test";

/** The middle of the map above All SF's open card, in CSS px from the top of the map. */
export const aboveCard = (page: Page) => page.locator(".sf .vcard").evaluate((card: HTMLElement) =>
  (card.offsetTop - card.parentElement!.querySelector<HTMLElement>(".sf-map")!.offsetTop) / 2);
