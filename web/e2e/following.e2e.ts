import { expect, test } from "@playwright/test";

test("follow a ride: where to be and by when, a countdown, your stops and the corridor rail", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/?fixture=sample&from=powell&to=embarcadero");
  await page.locator('.row[data-status="live"]').first().click();

  const ride = page.getByRole("region", { name: "Your ride" });
  await expect(ride).toBeVisible();
  await expect(page.locator(".sheet")).toBeHidden();
  await expect(ride.locator(".fw-headline")).toHaveText(/^Be (on the .*platform|at .+) by \d{1,2}:\d\d$/);
  await expect(ride.locator(".fw-big")).toHaveText(/^(\d+|Now)$/);
  await expect(ride.locator(".fw-status")).toContainText("Live · ");

  // Your stops, from where you board to where you get off, with the vehicle on its way.
  await expect(ride.locator(".fw-pip.board")).toContainText("Powell");
  await expect(ride.locator(".fw-pip.alight")).toContainText("Embarcadero");
  await expect(ride.locator(".fw-token")).toBeVisible();

  // The corridor rail replaces the slider down the right edge.
  await expect(page.locator(".vrail")).toBeVisible();
  await expect(page.locator(".vrail .vr-dot.origin")).toHaveCount(1);
  await expect(page.getByRole("slider")).toBeHidden();

  // Move the map by hand: following stops, and a button brings the ride back.
  const recentre = ride.getByRole("button", { name: "Show my ride on the map" });
  await expect(recentre).toBeHidden();
  await page.mouse.move(150, 300);
  await page.mouse.down();
  await page.mouse.move(150, 420, { steps: 5 });
  await page.mouse.up();
  await expect(recentre).toBeVisible();
  await recentre.click();
  await expect(recentre).toBeHidden();

  // All options goes back to the list with this one picked; Escape works the same.
  await page.getByRole("button", { name: "All options" }).click();
  await expect(ride).toBeHidden();
  await expect(page.locator(".sheet")).toBeVisible();
  await expect(page.locator('.row[aria-pressed="true"]')).toHaveCount(1);
  await expect(page.getByRole("slider")).toBeVisible();
  await page.locator('.row[aria-pressed="true"]').click();
  await expect(ride).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(ride).toBeHidden();
  expect(errors).toEqual([]);
});
