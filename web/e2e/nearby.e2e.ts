import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./page";

const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));
const now: number = snapshot.generatedAt;
const train = (id: string, line: string, destination: string, direction: number, stops: Record<string, number>) => ({
  id, line, x: 543, y: 685, angle: 55, time: now, direction, destination,
  stops: Object.fromEntries(Object.entries(stops).map(([name, s]) => [name, now + s])),
});
const fleet = [
  train("m1", "M", "Embarcadero Station", 1, { Church: 690, Embarcadero: 1500 }),
  train("m2", "M", "Embarcadero Station", 1, { Church: 1290, Embarcadero: 2100 }),
  train("k", "K", "Embarcadero Station", 1, { Church: 20, Embarcadero: 900 }),
];
const near = (page: Page) => page.getByRole("region", { name: "Departures near you" });

async function open(page: Page, vehicles: unknown[] = fleet) {
  await page.route("**/api/snapshot", r => r.fulfill({ json: snapshot }));
  await page.route("**/api/sf-vehicles?buses=1", r => r.fulfill({ json: { vehicles } }));
  await page.goto("/");
  await expect(page.locator(".sf-status")).toBeHidden();
}

test("All SF opens on what leaves nearby and when to set off, once the page may see the location", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.7675, longitude: -122.431 });
  await open(page);
  const row = near(page).locator(".dep");
  await expect(row).toHaveCount(1);
  await expect(near(page).locator("h3")).toHaveText(/^Church \d min walk$/);
  await expect(row).toContainText("Embarcadero");
  await expect(row).toContainText("arrives 11, 21 min");
  const walk = Number((await near(page).locator("h3").innerText()).match(/(\d+) min/)![1]);
  await expect(row).toContainText(`Leave in ${11 - walk - 1} min`);
  // The board of that stop, the way the row goes, and back.
  await row.tap();
  await expect(page.locator(".sf-stop")).toContainText("Leaving Church");
  await expect(page.getByRole("group", { name: "Direction" }).getByRole("button", { name: "Downtown" })).toHaveAttribute("aria-pressed", "true");
  await expect(near(page)).toBeHidden();
  await page.getByRole("button", { name: "Close stop details" }).tap();
  await expect(row).toBeVisible();
  // Closed, it stays closed until the location button is pressed.
  await near(page).getByRole("button", { name: "Close departures near you" }).tap();
  await expect(near(page)).toBeHidden();
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(near(page)).toBeHidden();
  await page.getByRole("button", { name: "Show my location" }).tap();
  await expect(row).toBeVisible();
});

test("the page asks for the location only once the rider wants the departures", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "permissions", { value: { query: async () => ({ state: "prompt" }) } });
    Object.defineProperty(navigator, "geolocation", { value: {
      watchPosition: (done: PositionCallback) => {
        document.body.dataset.asked = "yes";
        setTimeout(() => done({ coords: { latitude: 37.7675, longitude: -122.431 } } as GeolocationPosition));
        return 1;
      },
      clearWatch: () => {},
    } });
  });
  await open(page);
  const use = near(page).getByRole("button", { name: "Use my location" });
  await expect(use).toBeVisible();
  await expect(page.locator("body")).not.toHaveAttribute("data-asked", "yes");
  await use.tap();
  await expect(near(page).locator(".dep")).toHaveCount(1);
});

test("turning the offer down keeps it away", async ({ page }) => {
  await open(page);
  await near(page).getByRole("button", { name: "Close departures near you" }).tap();
  await expect(near(page)).toBeHidden();
  await page.reload();
  await expect(page.locator(".sf-where")).toBeVisible();
  await expect(page.locator(".sf-status")).toBeHidden();
  await expect(near(page)).toBeHidden();
});

test("says so when nothing can be caught nearby, and stays away outside the city", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.7675, longitude: -122.431 });
  await open(page, []);
  await expect(near(page)).toContainText("No trains, streetcars or cable cars to catch within a 15 min walk.");
  await context.setGeolocation({ latitude: 37.8044, longitude: -122.2712 });
  await expect(near(page)).toBeHidden();
});
