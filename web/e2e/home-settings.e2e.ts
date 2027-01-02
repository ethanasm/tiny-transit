// The map menu's settings on the new home.
import { type Page, expect, test } from "@playwright/test";
import { open, recording, resize } from "./home-page";

const menu = async (page: Page) => {
  await page.getByRole("button", { name: /^Map menu and layers/ }).click();
  return page.getByRole("dialog", { name: "Map menu" });
};
const badges = (page: Page) => page.locator(".h-row .h-badge").allTextContents();

test("a service that is switched off leaves the map and the list, and stays off", async ({ page }) => {
  await resize(page, "desktop");
  await open(page);
  await expect(page.locator(".h-live")).toHaveAttribute("data-shown", /bart \d/);
  expect(await badges(page)).toContain("7");
  let dialog = await menu(page);
  await expect(dialog.getByRole("button", { name: "Show all" })).toBeHidden();
  await dialog.getByRole("switch", { name: "Muni buses" }).uncheck();
  await dialog.getByRole("switch", { name: "BART" }).uncheck();
  await page.keyboard.press("Escape");
  await expect(page.locator(".h-live")).not.toHaveAttribute("data-shown", /bart/);
  await expect(page.locator(".h-live")).toHaveAttribute("data-shown", /metro \d/);
  await expect.poll(() => badges(page)).not.toContain("7");
  expect(await badges(page)).toContain("N");

  await open(page);
  await expect(page.locator("#h-layers")).toHaveAccessibleName("Map menu and layers, some services are hidden");
  await expect(page.locator(".h-live")).toHaveAttribute("data-shown", /metro \d/);
  await expect(page.locator(".h-live")).not.toHaveAttribute("data-shown", /bart/);
  dialog = await menu(page);
  await expect(dialog.getByRole("switch", { name: "BART" })).not.toBeChecked();
  await dialog.getByRole("button", { name: "Show all" }).click();
  await expect(dialog.getByRole("switch", { name: "Muni Metro" })).toBeFocused();
  await expect(dialog.getByRole("switch", { name: "BART" })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect.poll(() => badges(page)).toContain("7");
});

test("a stop whose services are all hidden says so, and shows them again", async ({ page }) => {
  await open(page);
  const dialog = await menu(page);
  await dialog.getByRole("switch", { name: "Muni buses" }).uncheck();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Search stops or lines" }).click();
  await page.getByRole("searchbox").fill("Haight St & Pierce");
  await page.locator("[data-found]").first().click();
  await expect(page.locator(".h-empty")).toContainText("The services here are hidden.");
  await page.getByRole("button", { name: "Show them" }).click();
  await expect(page.locator(".h-compare", { hasText: "Ocean Beach" })).toBeVisible();
  await expect(page.locator(".h-panel h1")).toBeFocused();
});

test("a departure that is open keeps its times when its service is hidden", async ({ page }) => {
  await open(page);
  await page.locator(".h-row", { hasText: "Ocean Beach" }).first().click();
  const dialog = await menu(page);
  await dialog.getByRole("switch", { name: "Muni buses" }).uncheck();
  await page.keyboard.press("Escape");
  await expect(page.locator(".h-first .h-when")).toContainText("min");
});

test("an open line stays on the map with its service hidden, in its spacing too", async ({ page }) => {
  await resize(page, "desktop");
  await open(page, { spacing: {} });
  await page.locator(".h-row", { hasText: "Ocean Beach" }).first().click();
  const dialog = await menu(page), live = page.locator(".h-live");
  await dialog.getByRole("switch", { name: "Muni buses" }).uncheck();
  await page.keyboard.press("Escape");
  await expect(live).toHaveAttribute("data-shown", /bus \d/);
  await page.getByRole("button", { name: /Service spacing/ }).click();
  await expect(page.locator(".h-head h1")).toHaveText("Service spacing");
  await page.waitForTimeout(300);
  await expect(live).toHaveAttribute("data-shown", /bus \d/);
});

test("a stop with nothing left to list says that some of its services are off", async ({ page }) => {
  await open(page);
  // No streetcar is out.
  await page.route("**/api/sf-vehicles?buses=1", async (r) => {
    const vehicles = recording.frames[0].changed.filter((v: { line: string }) => v.line !== "F");
    await r.fulfill({ json: { vehicles, upcoming: [], stale: { muni: false, bart: false } } });
  });
  await page.reload();
  const dialog = await menu(page);
  for (const name of ["Muni buses", "Muni Metro"]) await dialog.getByRole("switch", { name }).uncheck();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Search stops or lines" }).click();
  await page.getByRole("searchbox").fill("castro");
  await page.locator("[data-found]", { hasText: /^\s*Castro/ }).first().click();
  await expect(page.locator(".h-empty")).toContainText("with the services that are switched on");
  await page.getByRole("button", { name: "Show the others" }).click();
  await expect(page.locator(".h-compare").first()).toBeVisible();
});

test("the map key opens in the menu, and fits", async ({ page }) => {
  await resize(page, "narrow");
  await open(page);
  const dialog = await menu(page), key = dialog.getByRole("button", { name: "How to read the map" });
  await key.click();
  await expect(key).toHaveAttribute("aria-expanded", "true");
  await expect(dialog.getByText("Position reported in the last 3 minutes.")).toBeVisible();
  await expect(dialog.getByText("BART positions are estimated from arrival predictions.")).toBeVisible();
  expect(await dialog.evaluate((d) => [d, ...d.querySelectorAll("*")].filter((e) => e instanceof HTMLElement && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline").map((e) => e.outerHTML.slice(0, 80)))).toEqual([]);
  await dialog.getByRole("switch", { name: "BART" }).uncheck();
  await expect(dialog.getByText("BART positions are estimated from arrival predictions.")).toHaveCount(0);
  await key.click();
  await expect(dialog.getByText("Position reported in the last 3 minutes.")).toBeHidden();
});

test("Market Street opens its own map, whose menu leads back here", async ({ page }) => {
  // The mark of someone who has signed in, as the plain address goes by it.
  await page.addInitScript(() => localStorage.setItem("tt-account", "1"));
  await open(page);
  await (await menu(page)).getByRole("button", { name: "Market Street" }).click();
  await expect(page).toHaveURL(/home=market/);
  await expect(page.locator("#app")).not.toHaveAttribute("data-sf", "");
  await expect(page.locator("#map")).toBeVisible();
  await page.getByRole("button", { name: /^Map settings/ }).click();
  await expect(page.locator(".menu-map", { hasText: "Market Street" })).toHaveAttribute("aria-pressed", "true");
  await page.locator(".menu-map", { hasText: "All of San Francisco" }).click();
  await expect(page.locator(".h-panel h1")).toContainText("Nearby stops");
});

const navy = "rgb(16, 27, 51)", cream = "rgb(255, 254, 250)";
/** How light the middle of the map's art is, from 0 to 255. */
const brightness = (page: Page) => page.locator(".h-art").evaluate((e) => {
  const c = e as HTMLCanvasElement, { data } = c.getContext("2d")!.getImageData(c.width * 0.3, c.height * 0.5, 80, 80);
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) sum += (data[i]! + data[i + 1]! + data[i + 2]!) / 3;
  return sum / (data.length / 4);
});

test("Auto turns the map and the list dark after sunset, and a choice stays", async ({ page }) => {
  // The recording's clock stands by the server's own, so only the sun's moves.
  await page.clock.setFixedTime(new Date("2026-12-14T22:00:00Z"));
  await open(page, { light: "auto" });
  const sheet = page.locator(".h-sheet");
  await expect(sheet).toHaveCSS("background-color", cream);
  await expect.poll(() => brightness(page)).toBeGreaterThan(110);
  await page.clock.setFixedTime(new Date("2026-12-15T04:00:00Z"));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(sheet).toHaveCSS("background-color", navy);
  await expect.poll(() => brightness(page)).toBeLessThan(100);
  const dialog = await menu(page);
  await expect(dialog).toHaveCSS("background-color", navy);
  await expect(dialog.getByRole("button", { name: "Auto" })).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "Day", exact: true }).click();
  await expect(sheet).toHaveCSS("background-color", cream);
  await expect.poll(() => brightness(page)).toBeGreaterThan(110);
  await open(page, { light: "auto" });
  await expect(sheet).toHaveCSS("background-color", cream);
  await expect((await menu(page)).getByRole("button", { name: "Day", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("every text on the night page can be read", async ({ page }) => {
  await open(page, { light: "night", notices: [{ id: "n", header: "Stop moved", description: "Half a block west.", about: [{ line: "7" }] }] });
  /** Texts with less than 4.5 to 1 against the nearest ground behind them. */
  const faint = () => page.evaluate(() => {
    const rgba = (s: string) => (s.match(/[\d.]+/g) ?? []).map(Number), lum = (c: number[]) => {
      const [r, g, b] = c.slice(0, 3).map((v) => v / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const out: string[] = [], root = document.querySelector("dialog[open]") ?? document.querySelector(".h-dock")!;
    for (const e of root.querySelectorAll<HTMLElement>("*")) {
      if (!e.offsetWidth || ![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())) continue;
      let at: Element | null = e;
      while (at && !((rgba(getComputedStyle(at).backgroundColor)[3] ?? 1) > 0)) at = at.parentElement;
      const [a, b] = [lum(rgba(getComputedStyle(e).color)), lum(rgba(getComputedStyle(at!).backgroundColor))].sort((x, y) => y - x) as [number, number];
      if ((a + 0.05) / (b + 0.05) < 4.5) out.push(`${e.className} ${e.textContent!.trim().slice(0, 30)}`);
    }
    return out;
  });
  expect(await faint()).toEqual([]);
  await page.locator(".h-stop").first().click();
  await expect(page.locator(".h-compare").first()).toBeVisible();
  expect(await faint()).toEqual([]);
  await page.locator(".h-main .h-notice").click();
  expect(await faint()).toEqual([]);
  await page.goBack();
  const dialog = await menu(page);
  await dialog.getByRole("button", { name: "How to read the map" }).click();
  expect(await faint()).toEqual([]);
  await dialog.getByRole("button", { name: "Plan a trip" }).click();
  expect(await faint()).toEqual([]);
  await page.locator("#h-account").click();
  expect(await faint()).toEqual([]);
});
