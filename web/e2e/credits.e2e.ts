import type { Locator } from "@playwright/test";
import { expect, test } from "./page.ts";

function trackErrors(page: import("@playwright/test").Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

async function box(l: Locator) {
  return (await l.boundingBox())!;
}

const overlaps = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test("the 511 credit sits in the map's corner, clear of the top bar, the slider and the sheet", async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto("/?fixture=sample&from=powell&to=embarcadero");
  const corner = page.getByRole("link", { name: "Powered by 511.org" });
  await expect(corner).toBeVisible();
  await expect(corner).toHaveAttribute("href", "https://511.org");
  await expect(page.locator(".sheet")).toBeVisible();

  const line = await box(page.locator(".attrib-line"));
  const sheet = await box(page.locator(".sheet"));
  expect(line.y + line.height).toBeLessThanOrEqual(sheet.y);
  expect(overlaps(line, await box(page.locator(".top")))).toBe(false);
  expect(overlaps(line, await box(page.locator(".scrub")))).toBe(false);
  expect(overlaps(line, await box(page.locator(".key-btn")))).toBe(false);
  expect(errors).toEqual([]);
});

test("Credits opens the full list with its links, and a tap on the map or Escape closes it", async ({ page }) => {
  await page.goto("/?fixture=sample&from=powell&to=embarcadero");
  const button = page.getByRole("button", { name: "Data and map credits" });
  await button.click();
  const card = page.getByRole("dialog", { name: "Data and map credits" });
  await expect(card).toBeVisible();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await expect(card.getByRole("link", { name: "Data provided by 511.org" })).toHaveAttribute("href", "https://511.org");
  await expect(card.getByRole("link", { name: "Real-time data from BART" })).toHaveAttribute("href", "https://www.bart.gov");
  await expect(card.getByRole("link", { name: "© OpenStreetMap contributors" })).toHaveAttribute(
    "href",
    "https://www.openstreetmap.org/copyright",
  );
  await expect(card).toContainText("Derived from Google Earth");

  // The card stays clear of the top bar.
  const c = await box(card);
  const top = await box(page.locator(".top"));
  expect(c.y).toBeGreaterThanOrEqual(top.y + top.height);

  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await expect(button).toBeFocused();

  await button.click();
  await expect(card).toBeVisible();
  await page.mouse.click(330, 90); // the map, between the top bar and the slider
  await expect(card).toBeHidden();

  // Credits and the map key don't stack: opening one closes the other.
  await button.click();
  await page.getByRole("button", { name: "How to read the map" }).click();
  await expect(card).toBeHidden();
});
