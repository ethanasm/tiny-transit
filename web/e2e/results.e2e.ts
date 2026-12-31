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
  // Recorded real data: Powell to Castro has more than ten ways, more than half a phone screen holds.
  await page.goto("/?fixture=1&from=powell&to=castro");
  const rows = page.locator(".row");
  await expect(rows).toHaveCount(10);
  const sheet = page.locator(".sheet");
  await expect(sheet).toHaveAttribute("data-level", "middle");
  await expect(rows.last()).not.toBeInViewport();

  const height = async () => (await sheet.boundingBox())!.height;
  const middle = await height();
  await page.getByRole("button", { name: "Make the panel taller" }).click();
  await expect(sheet).toHaveAttribute("data-level", "tall");
  await expect.poll(height).toBeGreaterThan(middle + 150);
  await rows.last().scrollIntoViewIfNeeded();
  await expect(rows.last()).toBeInViewport();

  // From the top the handle goes to the low height, which leaves the map in sight, and up from there.
  await page.getByRole("button", { name: "Make the panel smaller" }).click();
  await expect(sheet).toHaveAttribute("data-level", "low");
  await expect.poll(height).toBeLessThan(200);
  await expect(page.getByRole("button", { name: "Make the panel taller" })).toBeFocused();
  await page.getByRole("button", { name: "Make the panel taller" }).click();
  await expect(sheet).toHaveAttribute("data-level", "middle");
  await expect.poll(height).toBe(middle);

  // A mouse drags the handle. data-level changes when the animation starts, and hover waits for its end.
  const grab = sheet.locator(".panel-grab");
  await grab.hover();
  const at = (await grab.boundingBox())!, x = at.x + at.width / 2, y = at.y + at.height / 2;
  await page.mouse.down();
  await page.mouse.move(x, y + 300, { steps: 10 });
  await page.mouse.up();
  await expect(sheet).toHaveAttribute("data-level", "low");

  // A finger drags the heading too, and goes on past the middle: tall.
  const heading = sheet.locator("h1");
  await heading.hover({ position: { x: 40, y: 10 } });
  const head = (await heading.boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", dy = 0) => cdp.send("Input.dispatchTouchEvent",
    { type, touchPoints: type === "touchEnd" ? [] : [{ x: head.x + 40, y: head.y + 10 + dy }] });
  await touch("touchStart");
  for (let i = 1; i <= 12; i++) await touch("touchMove", -50 * i);
  await touch("touchEnd");
  await expect(sheet).toHaveAttribute("data-level", "tall");
  expect(errors).toEqual([]);
});
