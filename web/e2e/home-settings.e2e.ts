// The map menu's settings on the new home.
import { type Page, expect, test } from "@playwright/test";
import { open, resize } from "./home-page";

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
