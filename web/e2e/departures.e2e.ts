import { readFileSync } from "node:fs";
import { expect, test } from "./page.ts";

test("open the app: live departures for the place in view, then Where to? and back", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/?fixture=1&from=powell");

  // A single list interleaves all directions in departure order.
  await expect(page.locator(".sheet h1")).toHaveText("Leaving Powell");
  await expect(page.locator(".sheet .rows h2")).toHaveCount(0);
  const times = (await page.locator(".dep .first").allTextContents())
    .map((t) => t === "Now" ? 0 : Number.parseInt(t.replace("~", ""), 10));
  expect(times.length).toBeGreaterThan(1);
  expect(times).toEqual([...times].sort((a, b) => a - b));
  const first = page.locator(".dep").first();
  await expect(first).toHaveAttribute("aria-label", /: (leaving now|in \d+ minutes?)/);
  await expect(first.locator(".when")).toHaveText(/^(Now|~?\d+ ?min)$/);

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
  // Scroll and drag the map well away from Powell: the sheet follows the middle of the map.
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

test("a narrow board shows the whole signed destination, route and boarding point", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/?fixture=1&from=embarcadero");
  const rows = page.locator(".sheet .rows").getByRole("listitem");
  const yellow = rows.filter({ has: page.locator(".ln", { hasText: /^Y$/ }) }).first();
  await expect(yellow.locator(".dep-title")).toHaveText("Antioch");
  await expect(yellow.locator(".dep-sub")).toHaveText("Yellow Line · BART platform");
  const bus = rows.filter({ has: page.locator(".ln", { hasText: /^9$/ }) })
    .filter({ hasText: "Ferry Plaza" }).first();
  await expect(bus.locator(".dep-title")).toHaveText("Ferry Plaza");
  await expect(bus.locator(".dep-sub")).toHaveText("San Bruno · Market & Beale");
  await expect(bus.locator(".dep")).toHaveAttribute("aria-label", /^Muni 9, Ferry Plaza, San Bruno · Market & Beale:/);
  const clipped = await page.locator(".dep-title, .dep-sub, .dep").evaluateAll((nodes) =>
    nodes.filter((n) => n.scrollWidth > n.clientWidth + 1 || n.scrollHeight > n.clientHeight + 1).map((n) => n.textContent));
  expect(clipped).toEqual([]);
});

test("the direction switch filters the departures, stays put and works from the keyboard", async ({ page }) => {
  await page.goto("/?fixture=1&from=market-6th");
  const group = page.locator(".sheet").getByRole("group", { name: "Direction" });
  const both = group.getByRole("button", { name: "Both" });
  const inbound = group.getByRole("button", { name: "Inbound" });
  const outbound = group.getByRole("button", { name: "Outbound" });
  const lines = page.locator(".sheet .dep .dep-title");
  await expect(both).toHaveAttribute("aria-pressed", "true");
  const all = await lines.allTextContents();
  expect((await inbound.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // The switch is fixed above the list as the rows scroll under it.
  const top = (await group.boundingBox())!.y;
  await page.locator(".sheet .rows").evaluate((el) => el.scrollTo(0, 80));
  expect((await group.boundingBox())!.y).toBe(top);

  await inbound.tap();
  await expect(inbound).toHaveAttribute("aria-pressed", "true");
  await expect(both).toHaveAttribute("aria-pressed", "false");
  await expect(lines.first()).toHaveText("Fisherman's Wharf");
  const some = await lines.allTextContents();
  expect(some.length).toBeLessThan(all.length);
  expect(some).not.toContain("Ocean Beach");
  // Two refreshes later the shorter list has neither moved the switch nor changed the place.
  await page.waitForTimeout(1200);
  expect((await group.boundingBox())!.y).toBeCloseTo(top, 0);
  await expect(page.locator(".sheet h1")).toHaveText("Leaving Market & 6th / Taylor");

  // Keyboard: focus stays on the switch, and pressing the chosen one shows both again.
  await inbound.focus();
  await page.keyboard.press("Tab");
  await expect(outbound).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(outbound).toHaveAttribute("aria-pressed", "true");
  await expect(lines.filter({ hasText: "Fisherman's Wharf" })).toHaveCount(0);
  await expect(outbound).toBeFocused();
  await page.keyboard.press("Space");
  await expect(both).toHaveAttribute("aria-pressed", "true");
  await expect(outbound).toHaveAttribute("aria-pressed", "false");
  await expect(lines).toHaveCount(all.length);
});

test("the chosen direction holds from place to place and ends with a trip", async ({ page }) => {
  await page.goto("/?fixture=1&from=powell");
  const chosen = page.locator('.sheet .directions button[aria-pressed="true"]');
  await page.locator(".sheet").getByRole("button", { name: "Outbound" }).tap();
  await expect(chosen).toHaveText("Outbound");
  await page.mouse.move(195, 300);
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 400);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(195, 300 - i * 30);
  await page.mouse.up();
  await expect(page.locator(".sheet h1")).not.toHaveText("Leaving Powell");
  await expect(chosen).toHaveText("Outbound");

  await page.getByRole("button", { name: /^Where to\?/ }).tap();
  await page.getByRole("dialog", { name: "Plan a trip" }).getByRole("button", { name: "Embarcadero", exact: true }).tap();
  await expect(page.locator(".sheet .directions")).toBeHidden();
  await page.getByRole("button", { name: /^Back to departures/ }).tap();
  await expect(chosen).toHaveText("Both");
});

test("a direction with nothing leaving says so and can be switched back", async ({ page }) => {
  const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));
  snapshot.trips = snapshot.trips.filter((t: { direction: string }) => t.direction !== "outbound");
  await page.route("**/api/snapshot", (r) => r.fulfill({ json: snapshot }));
  await page.goto("/?from=church");
  await expect(page.locator(".sheet .dep").first()).toBeVisible();
  const outbound = page.locator(".sheet").getByRole("button", { name: "Outbound" });
  await outbound.tap();
  await expect(page.locator(".sheet .rows")).toHaveText("No Outbound departures in the next hour.");
  await expect(outbound).toBeInViewport();
  await page.locator(".sheet").getByRole("button", { name: "Downtown" }).tap();
  await expect(page.locator(".sheet .dep").first()).toBeVisible();
});

test("mobile recent places fade overflowing edges without showing desktop step buttons", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("tiny-transit:recent-places", JSON.stringify([
      { name: "Oracle Park", detail: "Ballpark", x: 1030, y: 560 },
      { name: "9th Ave & Irving St", detail: "Inner Sunset", x: 430, y: 650 },
      { name: "555 Market St", detail: "Financial District", x: 980, y: 430 },
    ]));
  });
  await page.goto("/?fixture=1&from=powell");
  const strip = page.locator(".sheet .home-recents");
  const track = strip.locator(".chip-strip-track");
  await expect(strip).toHaveAttribute("data-can-next", "");
  await expect(strip).not.toHaveAttribute("data-can-prev");
  await expect(strip.locator(".chip-strip-step.prev")).toBeHidden();
  await expect(strip.locator(".chip-strip-step.next")).toBeHidden();
  await track.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
  await expect(strip).toHaveAttribute("data-can-prev", "");
  await expect(strip).not.toHaveAttribute("data-can-next");
});
