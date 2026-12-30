import { expect, openBoard, pickPlace, searchBox, test } from "./page";

test("All SF says when an agency's data is behind", async ({ page }) => {
  let stale: object | undefined = { muni: true, bart: false };
  await page.route("**/api/sf-vehicles?*", (route) => route.fulfill({ json: { vehicles: [], stale } }));
  await page.goto("/");
  const status = page.locator(".sf-behind");
  await expect(status).toHaveText("Muni data is behind");
  await expect(status).toBeVisible();

  // The next poll clears it. An older Worker sends no `stale`.
  stale = undefined;
  await expect(status).toBeHidden({ timeout: 20_000 });
});

test("All SF still says so beside a station's times and a trip's", async ({ page }) => {
  await page.route("**/api/sf-vehicles?*", (route) => route.fulfill({ json: { vehicles: [], stale: { muni: true, bart: true } } }));
  await page.goto("/");
  const note = page.locator(".sf-behind");
  const clear = async () => {
    await expect(note).toBeVisible();
    const n = (await note.boundingBox())!;
    for (const other of await page.locator(".sf-ask, .sf-stop, .sf-trip, .sf-tools, .coverage").all()) {
      const o = await other.boundingBox();
      if (o) expect(n.x + n.width <= o.x || o.x + o.width <= n.x || n.y + n.height <= o.y || o.y + o.height <= n.y).toBe(true);
    }
  };
  await clear();
  await openBoard(page, "Castro");
  await clear();
  await page.locator(".sf-where").click();
  await pickPlace(page, "From", "Castro");
  await pickPlace(page, "To", "Powell");
  await expect(searchBox(page)).toBeHidden();
  await expect(page.locator(".sf-trip")).toBeVisible();
  await clear();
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
