import { expect, test } from "@playwright/test";

test("open the app: live departures for the place in view, then Where to? and back", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/?fixture=1&from=powell");

  // No trip yet: the sheet lists what leaves Powell, grouped by direction.
  await expect(page.locator(".sheet h1")).toHaveText("Leaving Powell");
  const groups = page.locator(".dep-group h2");
  await expect(groups.first()).toHaveText(/^Toward /);
  expect(await groups.count()).toBeGreaterThanOrEqual(2);
  const first = page.locator(".dep").first();
  await expect(first).toHaveAttribute("aria-label", /: (leaving now|in \d+ minutes?)/);
  await expect(first.locator(".first")).toHaveText(/^(now|~?\d+ min)$/);

  // A departure with a vehicle opens that vehicle's card.
  await page.locator("button.dep").first().click();
  await expect(page.getByRole("dialog", { name: /./ }).or(page.locator(".vcard"))).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".sheet h1")).toHaveText("Leaving Powell");

  // The top bar asks where to, from here, and the picker starts at the end.
  const where = page.getByRole("button", { name: "Where to? Leaving from Powell" });
  await where.click();
  const dlg = page.getByRole("dialog", { name: "Plan a trip" });
  await expect(dlg.locator('.pk-field[data-field="to"]')).toHaveClass(/active/);
  await dlg.getByRole("button", { name: "Castro", exact: true }).click();
  await expect(page).toHaveURL(/from=powell&to=castro/);
  await expect(page.locator(".sheet h1")).toHaveText(/ways? to Castro$/);

  // With a trip: swap turns it around, back returns to departures with Castro one tap away.
  await page.getByRole("button", { name: "Swap from and to" }).click();
  await expect(page).toHaveURL(/from=castro&to=powell/);
  await page.getByRole("button", { name: "Back to departures from Castro" }).click();
  await expect(page.locator(".sheet h1")).toHaveText("Leaving Castro");
  await expect(page).not.toHaveURL(/to=/);
  await expect(page.getByRole("group", { name: "Recent places" }).getByRole("button", { name: "Go to Powell" })).toBeVisible();
  await page.getByRole("button", { name: "Go to Powell" }).click();
  await expect(page).toHaveURL(/from=castro&to=powell/);
  expect(errors).toEqual([]);
});

test("the place follows the map once it is moved by hand", async ({ page }) => {
  await page.goto("/?fixture=1&from=powell");
  await expect(page.locator(".sheet h1")).toHaveText("Leaving Powell");
  // Zoom out and drag the map well away from Powell: the sheet follows the middle of the map.
  await page.mouse.move(195, 300);
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 400);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(195, 300 - i * 30);
  await page.mouse.up();
  await expect(page.locator(".sheet h1")).not.toHaveText("Leaving Powell");
  const title = (await page.locator(".sheet h1").textContent())!;
  expect(title).toMatch(/^Leaving /);
  await expect(page.getByRole("button", { name: `Where to? Leaving from ${title.slice("Leaving ".length)}` })).toBeVisible();
});
