import { expect, test } from "./page.ts";

test("plan a trip: corridor list with lines, street stops folded, search, swap and recents", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/?fixture=1");
  // "Where to?" starts from the place in view and asks for the end.
  await page.getByRole("button", { name: /^Where to\? Leaving from / }).click();
  const dlg = page.getByRole("dialog", { name: "Plan a trip" });
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.pk-field[data-field="to"]')).toHaveClass(/active/);
  await expect(dlg.getByRole("textbox", { name: "From" })).not.toHaveValue("");
  await dlg.getByRole("textbox", { name: "From" }).click();
  await expect(dlg.locator('.pk-field[data-field="from"]')).toHaveClass(/active/);

  // Stations in corridor order, each with the lines it serves.
  const stations = dlg.locator(".pk-sec.market .pk-item.station .pk-name");
  await expect(stations).toHaveText(["Embarcadero", "Montgomery", "Powell", "Civic Center", "Van Ness", "Church", "Castro"]);
  const powell = dlg.locator('[data-place="powell"]');
  await expect(powell.locator('[data-badge="square"]')).toHaveText(["Y", "B", "R", "G"]);
  await expect(powell.locator('[data-badge="circle"]')).toHaveText(["J", "K", "L", "M", "N"]);
  await expect(powell.locator('[data-badge="diamond"]')).toHaveText(["F"]);
  await expect(powell).toHaveAccessibleDescription(/BART Yellow Line, BART Blue Line, BART Red Line, BART Green Line, J Church/);
  await expect(powell.locator('[data-badge="circle"]').first()).toHaveCSS("border-radius", "50%");
  // The F's diamond is neither BART's square nor Metro's circle.
  const corner = (shape: string) => powell.locator(`[data-badge="${shape}"]`).first().evaluate((e) => getComputedStyle(e).borderTopLeftRadius);
  expect(new Set([await corner("square"), await corner("circle"), await corner("diamond")]).size).toBe(3);
  const turned = await powell.locator('[data-badge="diamond"]').evaluate((e) => [getComputedStyle(e, "::before").rotate, getComputedStyle(e, "::before").backgroundColor]);
  expect(turned).toEqual(["45deg", "rgb(180, 154, 54)"]);
  for (const shape of ["square", "circle", "diamond"]) {
    const bounds = await powell.locator(`[data-badge="${shape}"]`).first().boundingBox();
    expect(bounds?.width).toEqual(bounds?.height);
  }
  await expect(dlg.locator('[data-place="castro"] .pk-badge')).toHaveText(["K", "L", "M", "F"]);
  await expect(dlg.locator('[data-place="church-16th"] .pk-badge')).toHaveText(["J", "Bus"]);

  // Street stops fold away until asked for.
  await expect(dlg.locator('[data-place="market-3rd"]')).toHaveCount(0);
  await dlg.getByRole("button", { name: /^Show \d+ street stops between stations$/ }).click();
  await expect(dlg.locator('[data-place="market-3rd"]')).toBeVisible();

  // Choose the start: the To field takes over and rides from Powell appear.
  await dlg.getByRole("button", { name: "Powell", exact: true }).click();
  await expect(dlg.locator('.pk-field[data-field="to"]')).toHaveClass(/active/);
  await expect(dlg.locator(".pk-sec-head span")).toHaveText("ride from Powell");
  await expect(dlg.locator('[data-place="powell"] .pk-side')).toHaveText("Start");

  // Type to search; Enter takes the first match.
  await dlg.getByRole("textbox", { name: "To" }).fill("cas");
  await expect(dlg.locator(".pk-sec.search .pk-name")).toHaveText(["Castro"]);
  await dlg.getByRole("textbox", { name: "To" }).press("Enter");
  await expect(dlg).toBeHidden();
  await expect(page.locator(".sheet h1")).toHaveText(/ways? to Castro$/);
  await expect(page).toHaveURL(/from=powell&to=castro/);

  // Swap turns the trip around at once.
  await page.getByRole("button", { name: /^Change trip/ }).click();
  await dlg.getByRole("button", { name: "Swap from and to" }).click();
  await expect(dlg).toBeHidden();
  await expect(page).toHaveURL(/from=castro&to=powell/);
  await expect(page.locator(".sheet h1")).toHaveText(/ways? to Powell$/);

  // A new destination, then recent places come back as one-tap chips.
  await page.getByRole("button", { name: /^Change trip/ }).click();
  await dlg.getByRole("button", { name: "Embarcadero", exact: true }).click();
  await expect(page).toHaveURL(/from=castro&to=embarcadero/);
  await page.getByRole("button", { name: /^Change trip/ }).click();
  await expect(dlg.getByRole("button", { name: "Recent: Powell" })).toBeVisible();
  await dlg.getByRole("button", { name: "Recent: Powell" }).click();
  await expect(page).toHaveURL(/from=castro&to=powell/);
  expect(errors).toEqual([]);
});
