import { expect, test } from "./page.ts";

test("results lead with arrive time and minutes to board, in plain words", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // The hand-placed sample has one option of each status.
  await page.goto("/?fixture=sample&from=powell&to=embarcadero");
  const rows = page.locator(".row");
  await expect(rows.first()).toBeVisible();
  await expect(page.locator(".sheet h1")).toHaveText(/^\d+ ways? to Embarcadero$/);
  await expect(page.locator(".sheet .sub")).toHaveText(/^fastest arrives \d{1,2}:\d\d/);

  for (const row of await rows.all()) {
    await expect(row).toContainText(/Arrive ~?\d{1,2}:\d\d/);
    await expect(row).toContainText(/\d+ min ride/);
    await expect(row).toContainText(/min to board|boarding/);
  }
  await expect(page.locator('.row[data-tone="live"]').first()).toContainText(/^.*Live · /);
  await expect(page.locator('.row[data-tone="estimated"]').first()).toContainText("Estimated · ");
  await expect(page.locator('.row[data-tone="scheduled"]').first()).toContainText("Scheduled · not on its way yet");
  // No jargon from the old rows.
  await expect(page.locator(".sheet")).not.toContainText("Finishing another run first");
  await expect(page.locator(".sheet")).not.toContainText("assigned");

  // The corridor strip shows where the vehicles are; tapping one picks its row.
  const strip = page.locator(".strip");
  await expect(strip).toBeVisible();
  await expect(strip.locator(".pip.origin .pip-name")).toHaveText("Powell");
  const tok = strip.locator(".tok").first();
  await expect(tok).toBeVisible();
  // Tokens never cover each other, however close their vehicles are.
  await page.waitForTimeout(1600); // past the slide to their places
  const boxes = (await strip.locator(".tok").evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => [r.left, r.right]))).sort((a, b) => a[0]! - b[0]!);
  for (let i = 1; i < boxes.length; i++) expect(boxes[i]![0]!).toBeGreaterThanOrEqual(boxes[i - 1]![1]!);
  await tok.click();
  await expect(tok).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('.row[aria-pressed="true"]')).toHaveCount(1);

  // Mode chips filter the list.
  const chips = page.locator(".chips .chip");
  await expect(chips.first()).toHaveText("All");
  await page.locator('.chip[data-mode="bart"]').click();
  await expect(page.locator('.row:visible')).toHaveCount(1);
  await expect(page.locator(".row:visible .ln")).toHaveText("Y");
  await expect(page.locator(".row:visible .ln")).toHaveAttribute("data-badge", "square");
  await expect(page.locator(".row:visible")).toHaveAccessibleName(/Yellow Line/);
  await page.locator('.chip[data-mode="all"]').click();
  expect(await page.locator(".row:visible").count()).toBeGreaterThan(1);
  await page.waitForTimeout(500);
  expect(errors).toEqual([]);
});

test("every option can be reached: expand the sheet, scroll, or drag it", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Recorded real data: Powell to Castro has eight ways, more than half a phone screen holds.
  await page.goto("/?fixture=1&from=powell&to=castro");
  const rows = page.locator(".row");
  await expect(rows).toHaveCount(8);
  const sheet = page.locator(".sheet");
  await expect(sheet).toHaveAttribute("data-snap", "half");
  await expect(rows.last()).not.toBeInViewport();

  const grab = page.getByRole("button", { name: "Show all options" });
  await expect(grab).toHaveAttribute("aria-expanded", "false");
  const halfH = (await sheet.boundingBox())!.height;
  await grab.click();
  await expect(sheet).toHaveAttribute("data-snap", "full");
  await expect(page.getByRole("button", { name: "Show fewer options" })).toHaveAttribute("aria-expanded", "true");
  await expect.poll(async () => (await sheet.boundingBox())!.height).toBeGreaterThan(halfH + 150);
  await rows.last().scrollIntoViewIfNeeded();
  await expect(rows.last()).toBeInViewport();

  // Back to half, then drag the heading down: it settles at a peek of the best option.
  await page.getByRole("button", { name: "Show fewer options" }).click();
  await expect(sheet).toHaveAttribute("data-snap", "half");
  const head = (await page.locator(".sheet h1").boundingBox())!;
  await page.mouse.move(head.x + 40, head.y + 10);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(head.x + 40, head.y + 10 + i * 30);
  await page.mouse.up();
  await expect(sheet).toHaveAttribute("data-snap", "peek");
  await expect(rows.first()).toBeInViewport();
  await expect(rows.nth(1)).not.toBeInViewport();

  // And up again past half: full.
  const head2 = (await page.locator(".sheet h1").boundingBox())!;
  await page.mouse.move(head2.x + 40, head2.y + 10);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(head2.x + 40, head2.y + 10 - i * 50);
  await page.mouse.up();
  await expect(sheet).toHaveAttribute("data-snap", "full");
  expect(errors).toEqual([]);
});
