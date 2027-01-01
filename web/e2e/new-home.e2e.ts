// The new home, behind ?home=new, on the recorded feed.
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { shifted } from "../../shared/src/demo";
import { expect, openMapMenu, searchBox, test } from "./page";

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const snapshot = read("../../shared/fixtures/snapshot.recorded.json");
const recording = read("../public/demo/sf.json");

async function open(page: Page, url = "/?home=new") {
  const now = Math.floor(Date.now() / 1000), by = now - recording.recordedAt, [frame] = recording.frames;
  await page.addInitScript(() => localStorage.setItem("mapLighting", "day"));
  await page.context().grantPermissions(["geolocation"]);
  await page.context().setGeolocation({ latitude: 37.77145, longitude: -122.434 });
  await page.route("**/api/snapshot", r => r.fulfill({ json: shifted(snapshot, now - snapshot.generatedAt) }));
  await page.route("**/api/sf-vehicles?buses=1", r => r.fulfill({ json: { vehicles: shifted(frame.changed, by), upcoming: shifted(frame.upcoming, by), stale: { muni: false, bart: false } } }));
  await page.goto(url);
}
const rows = (page: Page) => page.locator(".sf-near .dep");
const box = async (page: Page, selector: string) => (await page.locator(selector).boundingBox())!;

test("opens on the whole city with the departures around the rider", async ({ page }) => {
  await open(page);
  await expect(page.locator(".sf-near h3").first()).toHaveText("Haight St & Pierce St");
  await expect(page.locator(".home-head")).toContainText("Arrives in");
  await expect(rows(page).first()).toHaveAccessibleName(/^Muni 7, .+: arrives in /);
  for (const row of (await rows(page).all()).slice(0, 4)) expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // The map has not gone to the rider.
  await expect(page.locator(".float-locate")).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("group", { name: "Lines on the map" })).toContainText("BART");
  // Both credits stay in sight: in the sheet, then on the map over a lower one.
  await expect(page.locator(".home-credit").getByRole("link", { name: "Powered by 511.org" })).toBeInViewport();
  await expect(page.locator(".attrib")).toBeHidden();
  const before = await box(page, ".sf-home");
  await page.getByRole("button", { name: "More departures" }).tap();
  await expect.poll(async () => (await box(page, ".sf-home")).height).toBeGreaterThan(before.height + 100);
  await page.locator(".sf-home .panel-grab").tap();
  await expect(page.locator(".attrib")).toBeVisible();
});

test("search, a stop, the credits and the menu work from it", async ({ page }) => {
  await open(page);
  await rows(page).first().tap();
  await expect(page.locator(".sf-stop h2")).toHaveText("Haight St & Pierce St");
  await expect(page.locator(".attrib")).toBeVisible();
  await page.getByRole("button", { name: "Close stop details" }).tap();
  await expect(rows(page).first()).toBeFocused();
  await page.locator(".sf-home .sf-where").tap();
  await expect(searchBox(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await page.locator(".home-credit").getByRole("button", { name: "Credits" }).tap();
  await expect(page.locator("#credits")).toBeVisible();
  await page.getByRole("button", { name: "Close map settings" }).tap();
  await expect((await openMapMenu(page)).getByRole("button", { name: "Market Street", exact: true })).toBeHidden();
});

test("text at twice the size fits across the phone", async ({ page }) => {
  await open(page);
  await expect(rows(page).first()).toBeVisible();
  await page.evaluate(() => { document.documentElement.style.fontSize = "32px"; });
  for (const selector of [".sf-home", ".sf-near", ".home-foot"]) {
    await expect.poll(() => page.locator(selector).evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
  }
  await expect(page.locator(".home-credit").getByRole("button", { name: "Credits" })).toBeInViewport();
});

test("stands in a rail beside the map on a wide screen", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 810 });
  await open(page);
  await expect(rows(page).first()).toBeVisible();
  expect(await box(page, ".sf-home")).toMatchObject({ x: 0, y: 0, width: 336, height: 810 });
  await expect(page.locator(".attrib").getByRole("button", { name: "Credits" })).toBeVisible();
  const top = () => page.locator(".sf-near").evaluate(e => e.scrollTop);
  expect(await top()).toBe(0);
  await page.locator(".home-peek").click();
  await expect.poll(top).toBeGreaterThan(0);
});

test("nobody has it without asking, nor without a subscription", async ({ page }) => {
  await open(page, "/");
  await expect(rows(page).first()).toBeVisible();
  await expect(page.locator("#app")).not.toHaveAttribute("data-home", /.*/);
  await expect(page.locator(".home-foot, .home-legend, .home-credits")).toHaveCount(0);
  await page.route("**/api/pass", r => r.fulfill({ status: 401, json: {} }));
  await page.route(/\/api\/(snapshot|sf-vehicles)/, r => r.fulfill({ status: 402, json: {} }));
  await page.goto("/?home=new");
  await expect(page.locator("#app")).toHaveAttribute("data-demo", /.*/);
  await expect(page.locator("#app")).not.toHaveAttribute("data-home", /.*/);
  await expect(page.locator(".home-legend")).toHaveCount(0);
  await expect(page.locator(".attrib .home-credits")).toHaveCount(0);
});
