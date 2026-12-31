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

for (const [width, height] of [[390, 844], [667, 375], [844, 390], [960, 600], [1440, 900]] as const) {
  test(`All SF still says so beside a card, a station's times and a trip's at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("**/api/sf-vehicles?*", (route) => route.fulfill({ json: {
      vehicles: [{ id: "muni:2010", line: "K", x: 861, y: 495, angle: 233, time: Math.floor(Date.now() / 1000), destination: "Balboa Park" }],
      stale: { muni: true, bart: true },
    } }));
    await page.goto("/");
    const note = page.locator(".sf-behind");
    const clear = async () => {
      await expect(note).toBeVisible();
      await expect(async () => {
        const n = (await note.boundingBox())!;
        for (const other of await page.locator(".sf-home, .sf-stop, .sf-trip, .vcard, .float, .float-zoom, .attrib-511").filter({ visible: true }).all()) {
          const o = await other.boundingBox();
          if (o) expect(n.x + n.width <= o.x || o.x + o.width <= n.x || n.y + n.height <= o.y || o.y + o.height <= n.y, await other.getAttribute("class") ?? "").toBe(true);
        }
      }).toPass({ timeout: 5000 });
    };
    await clear();
    await openBoard(page, "Forest Hill");
    await clear();
    await page.locator(".sf-stop [data-dep]").first().click();
    await expect(page.locator(".sf .vcard")).toBeVisible();
    await clear();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.locator(".sf-where:visible").click();
    await pickPlace(page, "From", "Castro");
    await pickPlace(page, "To", "Powell");
    await expect(searchBox(page)).toBeHidden();
    await expect(page.locator(".sf-trip")).toBeVisible();
    await clear();
  });
}

test("Market Street says so too, clear of the map controls", async ({ page }) => {
  await page.route("**/api/snapshot", (route) => route.fulfill({ json: {
    generatedAt: Math.floor(Date.now() / 1000), vehicles: [], trips: [], stale: { muni: true, bart: true },
    fetchedAt: { muniPositions: null, muniTrips: null, bart: null },
  } }));
  await page.route("**/api/sf-vehicles?*", (route) => route.fulfill({ json: { vehicles: [] } }));
  await page.goto("/?from=powell");
  const note = page.locator(".note");
  await expect(note).toHaveText("Muni and BART data are behind");
  const a = (await note.boundingBox())!, b = (await page.locator(".float").boundingBox())!;
  expect(a.x).toBeGreaterThanOrEqual(0);
  expect(a.y).toBeGreaterThanOrEqual(0);
  expect(a.x + a.width).toBeLessThanOrEqual(b.x);
});
