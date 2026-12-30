import { expect, test } from "./page";

test("All SF says when an agency's data is behind", async ({ page }) => {
  let stale: object | undefined = { muni: true, bart: false };
  await page.route("**/api/sf-vehicles?*", (route) => route.fulfill({ json: { vehicles: [], stale } }));
  await page.goto("/");
  const status = page.locator(".sf-status");
  await expect(status).toHaveText("Muni data is behind");
  await expect(status).toBeVisible();

  // The next poll clears it. An older Worker sends no `stale`.
  stale = undefined;
  await expect(status).toBeHidden({ timeout: 20_000 });
});

test("Market Street says so too, clear of the map switch", async ({ page }) => {
  await page.route("**/api/snapshot", (route) => route.fulfill({ json: {
    generatedAt: Math.floor(Date.now() / 1000), vehicles: [], trips: [], stale: { muni: true, bart: true },
    fetchedAt: { muniPositions: null, muniTrips: null, bart: null },
  } }));
  await page.route("**/api/sf-vehicles?*", (route) => route.fulfill({ json: { vehicles: [] } }));
  await page.goto("/?from=powell");
  const note = page.locator(".note");
  await expect(note).toHaveText("Muni and BART data are behind");
  const a = (await note.boundingBox())!, b = (await page.locator(".coverage").boundingBox())!;
  expect(a.y).toBeGreaterThanOrEqual(b.y + b.height);
  expect(a.x).toBeGreaterThanOrEqual(0);
  expect(a.x + a.width).toBeLessThanOrEqual(390);
});
