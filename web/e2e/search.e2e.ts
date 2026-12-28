import type { Page } from "@playwright/test";
import { expect, openBoard, pickPlace, searchBox, test } from "./page";

const allSF = (page: Page) => page.locator("#app[data-sf]");

test("Market Street's search covers the city, and a trip that leaves the corridor opens on All SF", async ({ page }) => {
  await page.goto("/?fixture=1&from=powell");
  await page.getByRole("button", { name: /^Where to\?/ }).tap();
  const search = searchBox(page);
  const input = search.getByRole("textbox", { name: "To" });
  const names = search.locator(".pk-sec.search .pk-name");
  // The corridor's own places first, and a station both maps have only once.
  await input.fill("mission");
  await expect(names).toHaveText(["16th St Mission", "24th Street / Mission", /Mission Rock/]);
  await input.fill("nowhere at all");
  await expect(search).toContainText("No matching places in San Francisco. Try a station, landmark or street.");
  await input.fill("Glen Park");
  await search.getByRole("button", { name: "Glen Park", exact: true }).tap();
  await expect(search).toBeHidden();
  await expect(allSF(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Starting point, Powell" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Destination, Glen Park" })).toBeVisible();
  await expect(page.locator(".sf-option").first()).toBeVisible();

  // Both maps keep the same recent places.
  await page.getByRole("button", { name: "Close trip planner" }).tap();
  await page.locator(".sf-where").tap();
  await expect(search.getByRole("button", { name: "Recent: Glen Park" })).toBeVisible();
  await search.getByRole("button", { name: "Cancel" }).tap();
  await expect(page.locator(".sf-where")).toBeFocused();
  await page.getByRole("button", { name: "Market Street" }).tap();
  await page.getByRole("button", { name: "Go to Glen Park" }).tap();
  await expect(allSF(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Destination, Glen Park" })).toBeVisible();
});

test("a station's Departures button opens its board on the map that has it", async ({ page }) => {
  await page.goto("/?fixture=1&from=powell&to=embarcadero");
  await page.getByRole("button", { name: /^Change trip/ }).tap();
  const search = searchBox(page);
  const castro = search.getByRole("button", { name: "Departures from Castro" });
  expect((await castro.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await castro.tap();
  await expect(search).toBeHidden();
  await expect(page.locator(".sheet h1")).toHaveText("Leaving Castro");
  await expect(page).toHaveURL(/from=castro(?!.*to=)/);

  // Only a station has a board.
  await page.getByRole("button", { name: /^Where to\?/ }).tap();
  await search.getByRole("textbox", { name: "To" }).fill("Ferry Building");
  await expect(search.getByRole("button", { name: "Ferry Building", exact: true })).toBeVisible();
  await expect(search.getByRole("button", { name: /^Departures/ })).toHaveCount(0);
  await search.getByRole("textbox", { name: "To" }).fill("Glen Park");
  await search.getByRole("button", { name: "Departures from Glen Park" }).first().tap();
  await expect(allSF(page)).toBeVisible();
  await expect(page.locator(".sf-stop")).toContainText("Leaving Glen Park");
  await openBoard(page, "Balboa Park");
  await expect(page.locator(".sf-stop")).toContainText("Leaving Balboa Park");
});

test("Market Street can still be searched when the rest of the city can't be loaded", async ({ page }) => {
  let broken = true;
  await page.route(/city-planner/, r => broken ? r.abort() : r.continue());
  await page.goto("/?fixture=1&from=powell");
  await page.getByRole("button", { name: /^Where to\?/ }).tap();
  const search = searchBox(page);
  await search.getByRole("textbox", { name: "To" }).fill("cas");
  await expect(search.getByRole("button", { name: "Castro", exact: true })).toBeVisible();
  await expect(search).toContainText("Couldn’t load the rest of San Francisco.");
  await pickPlace(page, "To", "cas");
  await expect(page.locator(".sheet h1")).toHaveText(/to Castro$/);

  await page.getByRole("button", { name: /^Change trip/ }).tap();
  await search.getByRole("textbox", { name: "To" }).fill("Glen Park");
  broken = false;
  await search.getByRole("button", { name: "Try again" }).tap();
  await expect(search.getByRole("button", { name: "Glen Park", exact: true })).toBeVisible();
});

test("the search starts from the rider, and choosing the start as the destination swaps them", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  // Out by the zoo, which only All SF covers.
  await context.setGeolocation({ latitude: 37.7345, longitude: -122.5015 });
  await page.goto("/?fixture=1&from=powell");
  await page.getByRole("button", { name: /^Where to\?/ }).tap();
  const search = searchBox(page);
  await search.getByRole("button", { name: "Powell, your start" }).tap();
  await expect(search.getByRole("textbox", { name: "From" })).toHaveValue("");
  await expect(search.getByRole("textbox", { name: "To" })).toHaveValue("Powell");
  await search.getByRole("button", { name: /^My location/ }).tap();
  await expect(allSF(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Starting point, My location" })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("tiny-transit:recent-places"))).toBe('["powell"]');
});

test("a start at My location on Market Street shows the walk to it", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  // Two blocks from Church station.
  await context.setGeolocation({ latitude: 37.7650, longitude: -122.4290 });
  await page.goto("/?fixture=1&from=powell&to=embarcadero");
  await expect(page.locator(".sheet")).not.toContainText("min walk to");
  await page.getByRole("button", { name: /^Change trip/ }).tap();
  const search = searchBox(page);
  await search.getByRole("textbox", { name: "From" }).tap();
  await search.getByRole("button", { name: /^My location/ }).tap();
  await expect(search).toBeHidden();
  await expect(page.locator(".sheet")).toContainText(/\d min walk to Church/);
});

test("a board asked for before the rail map loads is dropped once the rider moves on", async ({ page }) => {
  let load = () => {};
  const held = new Promise<void>(resolve => load = resolve);
  await page.route("**/sf/rail.json", async r => { await held; await r.continue(); });
  await page.goto("/?fixture=1&from=powell");
  await page.getByRole("button", { name: /^Where to\?/ }).tap();
  await searchBox(page).getByRole("textbox", { name: "To" }).fill("Glen Park");
  await searchBox(page).getByRole("button", { name: "Departures from Glen Park" }).first().tap();
  await expect(allSF(page)).toBeVisible();
  await page.getByRole("button", { name: "Market Street" }).tap();
  await page.getByRole("button", { name: "All SF" }).tap();
  load();
  await expect(page.locator(".sf-status")).toBeHidden();
  await expect(page.locator(".sf-where")).toBeVisible();
  await expect(page.locator(".sf-stop")).toBeHidden();
});
