// Where the new home opens, what it lists away from any stop, its search, its vehicles and its keys.
import { type Page, expect, test } from "@playwright/test";
import { open, resize } from "./home-page";

const title = (page: Page) => page.locator(".h-panel h1");
const map = (page: Page) => page.locator(".h-map").evaluate((e) => {
  const { scale, ox, oy } = (e as HTMLElement).dataset;
  return { scale: Number(scale), x: (e.clientWidth / 2 - Number(ox)) / Number(scale), y: (e.clientHeight / 2 - Number(oy)) / Number(scale) };
});
const scale = async (page: Page) => (await map(page)).scale;
const choice = (page: Page, name: string) => page.locator(".h-choice", { hasText: name });
/** The pin for the rider is in the middle of the map. */
const centred = (page: Page) => expect.poll(async () => {
  const pin = (await page.locator("#h-pin").boundingBox())!, box = (await page.locator(".h-map").boundingBox())!;
  return Math.abs(pin.x + pin.width / 2 - box.x - box.width / 2) + Math.abs(pin.y + pin.height / 2 - box.y - box.height / 2);
}).toBeLessThan(60);

for (const size of ["phone", "desktop"] as const) test(`opens around the rider with the buses in sight, and the location button goes back there (${size})`, async ({ page }) => {
  await resize(page, size);
  await open(page);
  await expect.poll(() => scale(page)).toBeCloseTo(3, 1);
  await centred(page);
  await expect.poll(() => page.locator(".h-live").getAttribute("data-shown")).toContain("bus");
  await page.locator("#h-layers").click();
  await page.locator('[data-map="all"]').click();
  await page.keyboard.press("Escape");
  await expect.poll(() => scale(page)).toBeLessThan(1);
  await page.locator("#h-locate").click();
  await expect.poll(() => scale(page)).toBeCloseTo(3, 1);
  await centred(page);
});

test("an open stop brings its next vehicles into sight, unless the rider has moved the map", async ({ page }) => {
  await open(page);
  await expect.poll(() => scale(page)).toBeCloseTo(3, 1);
  await page.locator(".h-stop").first().click();
  await expect.poll(async () => Number(await page.locator(".h-live").getAttribute("data-vehicles"))).toBeGreaterThan(1);
  await page.goBack();
  await expect.poll(() => scale(page)).toBeCloseTo(3, 1);
  await page.locator(".h-map").focus().catch(() => {});
  await page.keyboard.press("+");
  // The next frame has it.
  await expect.poll(() => scale(page)).toBeGreaterThan(4);
  const before = await map(page);
  await page.locator(".h-stop").first().click();
  await expect(title(page)).toHaveText("Haight St & Pierce St");
  await page.waitForTimeout(300);
  expect(await scale(page)).toBe(before.scale);
});

test("without a location it opens as the older map does, and lists every station", async ({ page }) => {
  await open(page, { located: false, rows: false });
  await expect(page.locator(".h-stations .h-choice").first()).toContainText("4th & King");
  await expect.poll(() => scale(page)).toBeGreaterThan(0.7);
  await choice(page, "West Portal").click();
  await expect(title(page)).toHaveText("West Portal");
  await page.goBack();
  await page.locator("#h-find").click();
  await expect(page.locator(".h-results h2")).toHaveText("Stations");
  await expect(page.locator("[data-found]")).toHaveCount(22);
});

test("the search plans trips, and keeps the places that they went to", async ({ page }) => {
  await open(page);
  await page.locator("#h-find").click();
  await expect(page.locator(".h-results .h-choice").first()).toContainText("Plan a trip");
  await expect(page.locator(".h-results h2")).toHaveText(["Near you"]);
  await page.locator("#h-query").fill("zzzz");
  await expect(page.locator(".h-results")).toContainText("No matching stops or lines");
  await choice(page, "Plan a trip").click();
  await page.locator("#h-p-to").fill("Ferry Building");
  await page.locator(".h-offers button", { hasText: "Ferry Building" }).first().click();
  await page.locator("#h-p-find").click();
  await expect(title(page)).not.toContainText("Plan");
  await page.locator("#h-find").click();
  await expect(page.locator(".h-results h2")).toHaveText(["Recent places", "Near you"]);
  await choice(page, "Ferry Building").click();
  await expect(page.locator(".h-panel")).toContainText("Ferry Building");
  await expect(page.locator("#h-p-to")).toHaveCount(0);
});

test("a vehicle has its next stops with their times, and those ahead and behind", async ({ page }) => {
  await open(page);
  await page.locator("#h-find").click();
  await page.locator("#h-query").fill("N");
  await page.locator("[data-found]").first().click();
  await expect(page.locator(".h-call").first()).toContainText(/(now|\d+ min)\s*~?\d+:\d\d/);
  await expect(page.locator(".h-calling li")).toHaveCount(5);
  const stops = await page.locator(".h-calling").innerText();
  // The map has its whole line, and the stops of no other.
  await expect.poll(async () => (await page.locator(".h-stops").getAttribute("data-line"))).toBe("N");
  // To the next one behind, and back to the first.
  await page.locator('[id^="h-b-"]', { hasText: "behind" }).click();
  await expect.poll(() => page.locator(".h-calling").innerText()).not.toBe(stops);
  await page.locator("#h-opened").click();
  await expect.poll(() => page.locator(".h-calling").innerText()).toBe(stops);
  await expect(page.locator("#h-opened")).toHaveCount(0);
  // The whole line, with the others where they are. A press on a stop shows it on the map.
  await page.locator("#h-all").click();
  await expect(page.locator("#h-own")).toBeInViewport();
  await expect(page.locator(".h-train button")).not.toHaveCount(0);
  const before = await map(page);
  await page.locator("li:not(.h-train):not(.h-past) > button", { hasText: "Powell" }).last().click();
  await expect.poll(async () => await scale(page)).toBeGreaterThan(5.9);
  expect((await map(page)).x).not.toBeCloseTo(before.x, 0);
  // Along the line it stayed one page.
  await page.goBack();
  await expect(title(page)).toContainText("Find a stop");
  await page.goBack();
  await expect.poll(() => page.locator(".h-stops").getAttribute("data-line")).toBe("");
});

test("a train's later stop leads to the ride on that train", async ({ page }) => {
  await open(page);
  await page.locator("#h-find").click();
  await page.locator("#h-query").fill("N");
  await page.locator("[data-found]").first().click();
  const calls = page.locator(".h-call span"), from = await calls.nth(0).innerText(), to = await calls.nth(3).innerText();
  await calls.nth(3).click();
  await expect(title(page)).toHaveText(to);
  await expect(page.locator(".h-head")).toContainText(`From ${from}`);
  await expect(page.locator(".h-plan")).toContainText("N");
  await expect(page.getByRole("button", { name: "Start trip" })).toBeVisible();
  await page.reload();
  await expect(title(page)).toHaveText(to);
  await expect(page.locator(".h-head")).toContainText(`From ${from}`);
  await page.getByRole("button", { name: "See other trips" }).click();
  await expect(page.locator(".h-way-to").first()).toBeVisible();
});

for (const [kind, find, line] of [["bus", "22", "22"], ["BART train", "Yellow", "Yellow"]] as const) test(`a ${kind} lights its line too`, async ({ page }) => {
  await open(page);
  await page.locator("#h-find").click();
  await page.locator("#h-query").fill(find);
  await page.locator("[data-found]").first().click();
  await expect.poll(() => page.locator(".h-stops").getAttribute("data-line")).toBe(line);
  await expect(page.locator(".h-call").first()).toBeVisible();
});

test("the arrow keys move the map, and plus and minus zoom it", async ({ page }) => {
  await resize(page, "desktop");
  await open(page);
  await expect.poll(() => scale(page)).toBeCloseTo(3, 1);
  const start = await map(page);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await expect.poll(async () => (await map(page)).x - start.x).toBeCloseTo(80 / 3, 0);
  await expect.poll(async () => (await map(page)).y - start.y).toBeCloseTo(80 / 3, 0);
  await page.keyboard.press("+");
  await expect.poll(async () => await scale(page) / start.scale).toBeCloseTo(1.5, 1);
  await page.keyboard.press("-");
  await expect.poll(() => scale(page)).toBeCloseTo(start.scale, 1);
  // Not from a field.
  await page.locator("#h-find").click();
  await page.locator("#h-query").press("-");
  await page.waitForTimeout(200);
  expect(await scale(page)).toBeCloseTo(start.scale, 1);
});

test("a link to a trip opens it here for someone who has signed in, once", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("tt-account", "1"));
  await open(page, { url: "/?from=powell&to=castro", rows: false });
  await expect(page.locator(".h-panel")).toContainText("Castro");
  await expect(title(page)).not.toContainText("Nearby stops");
  await expect(page).toHaveURL(/\/$/);
});

test("following a vehicle ends with an arrow key and with the location button", async ({ page }) => {
  await resize(page, "desktop");
  await open(page);
  await expect.poll(() => scale(page)).toBeCloseTo(3, 1);
  const home = await map(page);
  await page.locator("#h-find").click();
  await page.locator("#h-query").fill("N");
  await page.locator("[data-found]").first().click();
  for (const look of [() => page.keyboard.press("ArrowRight"), () => page.locator("#h-locate").click()]) {
    await page.locator(".h-panel button", { hasText: "Follow vehicle" }).click();
    await expect(page.locator(".h-panel")).toContainText("Stop following");
    await page.waitForTimeout(300);
    await look();
    await expect(page.locator(".h-panel")).not.toContainText("Stop following");
  }
  // The map stays at the rider. Following would take it back to the vehicle at once.
  await page.waitForTimeout(500);
  const now = await map(page);
  expect(Math.hypot(now.x - home.x, now.y - home.y)).toBeLessThan(1);
});

test("another vehicle of the open line opens without moving a map that the rider moved", async ({ page }) => {
  await resize(page, "desktop");
  await open(page);
  await page.locator("#h-find").click();
  await page.locator("#h-query").fill("N");
  await page.locator("[data-found]").first().click();
  await expect(page.locator(".h-call").first()).toBeVisible();
  for (let n = 0; n < 3; n++) await page.locator("#h-out").click();
  await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(300);
  const before = await map(page), stops = await page.locator(".h-calling").innerText();
  const at = await page.locator(".h-map").evaluate((e) => {
    // The open train is near the middle, where the map followed it. The one farthest from there is another.
    const r = e.getBoundingClientRect(), found: { x: number; y: number; far: number }[] = [];
    for (let y = 60; y < r.height - 60; y += 6) for (let x = 420; x < r.width - 90; x += 6) {
      e.dispatchEvent(new PointerEvent("pointermove", { pointerType: "mouse", clientX: r.left + x, clientY: r.top + y, bubbles: true }));
      if (/^N .* to /.test((e as HTMLElement).title)) found.push({ x: r.left + x, y: r.top + y, far: Math.hypot(x - r.width / 2, y - r.height / 2) });
    }
    return found.sort((a, b) => b.far - a.far)[0];
  });
  await page.mouse.click(at!.x, at!.y);
  await expect.poll(() => page.locator(".h-calling").innerText()).not.toBe(stops);
  await page.waitForTimeout(300);
  expect(await map(page)).toEqual(before);
});

test("a ride on a train says so when there is no feed as the page opens again", async ({ page }) => {
  await open(page);
  await page.locator("#h-find").click();
  await page.locator("#h-query").fill("N");
  await page.locator("[data-found]").first().click();
  await page.locator(".h-call").nth(3).click();
  await expect(page.getByRole("button", { name: "Start trip" })).toBeVisible();
  await page.route("**/api/sf-vehicles?buses=1", (r) => r.fulfill({ status: 503, json: {} }));
  await page.reload();
  await expect(page.locator(".h-plan")).toContainText("Live departures are unavailable right now.");
  await expect(page.locator(".h-plan")).not.toContainText("no longer");
});

for (const size of ["phone", "desktop"] as const) test(`the list follows the map when it is moved, and the location button takes it back (${size})`, async ({ page }) => {
  await resize(page, size);
  await open(page);
  await expect(title(page)).toContainText("Nearby stops");
  const mine = await page.locator(".h-stop").first().innerText();
  for (let n = 0; n < 4; n++) await page.keyboard.press("ArrowRight");
  await expect(title(page)).toContainText(/Near [A-Z0-9]/);
  await expect(title(page)).not.toContainText("Nearby stops");
  const there = page.locator(".h-stop").first();
  expect(await there.innerText()).not.toBe(mine);
  // The walk to each is the rider's, and not one from the middle of the map, which is around the corner.
  const walks = page.locator(".h-groups .h-walk");
  await expect.poll(async () => (await walks.count()) - (await page.locator(".h-groups .h-stop").count())).toBe(0);
  for (const walk of await walks.allInnerTexts()) expect(parseInt(walk)).toBeGreaterThan(8);
  await expect(there).toHaveAccessibleName(/, \d+ minute walk$/);
  await expect(page.locator(".h-groups")).toContainText(/leave (in|now)/i);
  const near = await title(page).innerText(), moved = await map(page);
  await there.click();
  await expect(title(page)).not.toContainText(near);
  await page.goBack();
  await expect(title(page)).toContainText(near);
  expect((await map(page)).x).toBeCloseTo(moved.x, 0);
  await page.locator("#h-locate").click();
  await expect(title(page)).toContainText("Nearby stops");
  await expect(page.locator(".h-stop").first()).toHaveText(mine);
});

test("a departure opens its vehicle, with its line and its stops, and back leads to the stop", async ({ page }) => {
  await open(page);
  await page.locator(".h-row").first().click();
  const next = page.locator("button.h-next");
  await expect(next).toBeVisible();
  const before = await title(page).innerText();
  await next.click();
  await expect(page.locator(".h-call").first()).toBeVisible();
  await expect(page.locator(".h-stops")).toHaveAttribute("data-line", "7");
  await page.goBack();
  await expect(title(page)).toHaveText(before);
  await expect(next).toBeFocused();
});

/** Moves the map until the list is about another place. */
async function away(page: Page) {
  for (let n = 0; n < 4; n++) await page.keyboard.press("ArrowRight");
  await expect(title(page)).toContainText(/Near [A-Z0-9]/);
}

test("a reload near the rider stays about them when their location takes a while", async ({ page }) => {
  await page.addInitScript(() => {
    const own = navigator.geolocation.watchPosition.bind(navigator.geolocation);
    navigator.geolocation.watchPosition = (ok, no, how) => {
      setTimeout(() => own(ok, no, how), 1500);
      return 1;
    };
  });
  await open(page);
  await page.locator("#h-locate").click();
  await page.locator(".h-stop").first().click();
  await expect(title(page)).toHaveText("Haight St & Pierce St");
  await page.goBack();
  await page.reload();
  await expect(page.locator(".h-row").first()).toBeVisible();
  await page.waitForTimeout(600);
  await expect(title(page)).toContainText("Nearby stops");
  await away(page);
  const near = await title(page).innerText();
  // A view kept in the history takes the map's place along.
  await page.locator(".h-stop").first().click();
  await page.goBack();
  await page.reload();
  await expect(title(page)).toContainText(near, { timeout: 8000 });
});

test("zooming in before the rider is found leaves the list theirs", async ({ page }) => {
  await page.addInitScript(() => {
    const own = navigator.geolocation.watchPosition.bind(navigator.geolocation);
    navigator.geolocation.watchPosition = (ok, no, how) => {
      setTimeout(() => own(ok, no, how), 4000);
      return 1;
    };
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await open(page, { rows: false });
  await page.locator("#h-in").click();
  await expect(page.locator(".h-row")).toHaveCount(0);
  await expect(page.locator(".h-row").first()).toBeVisible();
  await page.waitForTimeout(600);
  await expect(title(page)).toContainText("Nearby stops");
});

test("search offers the rider's own stops while the map is elsewhere", async ({ page }) => {
  await open(page);
  await away(page);
  await page.locator(".h-stop").first().click();
  await page.goBack();
  await expect(title(page)).toContainText(/Near [A-Z0-9]/);
  await page.route("**/sf/bus.json*", async (route) => {
    await new Promise((done) => setTimeout(done, 3000));
    await route.continue();
  });
  await page.reload();
  await page.locator("#h-find").click();
  const panel = page.locator(".h-panel");
  await expect(panel).toContainText("Near you", { timeout: 10_000 });
  await expect(panel).toContainText("Haight St & Pierce St");
  // And without those of a service that was switched off meanwhile.
  await page.goBack();
  await page.locator("#h-layers").click();
  await page.getByRole("switch", { name: "Muni buses" }).uncheck();
  await page.keyboard.press("Escape");
  await page.locator("#h-find").click();
  await expect(panel).not.toContainText("Haight St & Pierce St");
});

test("without the rider's location the list around the map has no walks", async ({ page }) => {
  await open(page, { located: false, rows: false });
  // Close enough for there to be a place in the middle.
  await page.locator(".h-map").focus();
  for (let n = 0; n < 3; n++) await page.keyboard.press("+");
  await away(page);
  await expect(page.locator(".h-row").first()).toBeVisible();
  await expect(page.locator(".h-walk")).toHaveCount(0);
  await expect(page.locator(".h-groups")).not.toContainText(/leave/i);
});

// Badges keep their size, whatever else is in the row. The one in "Other nearby stops" took the whole row without a walk beside it.
for (const size of ["phone", "desktop"] as const) for (const located of [true, false]) test(`badges keep their size in every list, ${located ? "with" : "without"} a location (${size})`, async ({ page }) => {
  await resize(page, size);
  await open(page, { located, rows: located });
  if (!located) {
    await page.locator(".h-map").focus();
    for (let n = 0; n < 3; n++) await page.keyboard.press("+");
  }
  await away(page);
  const wide = () => page.locator("#app .h-badge:visible").evaluateAll((all) => all.map((b) => ({ line: b.textContent, r: b.getBoundingClientRect(), round: b.getAttribute("data-shape") === "circle" }))
    .filter(({ r, round }) => round ? Math.abs(r.width - r.height) > 2 : r.width > 90).map(({ line, r }) => `${line} ${Math.round(r.width)}x${Math.round(r.height)}`));
  await expect(page.locator(".h-row").first()).toBeVisible();
  expect(await wide()).toEqual([]);
  await page.locator(".h-stop").first().click();
  await expect(page.locator(".h-compare").first()).toBeVisible();
  if (size === "desktop") await expect(page.locator(".h-other").first()).toBeVisible();
  expect(await wide()).toEqual([]);
  await page.locator(".h-compare").first().click();
  await expect(page.locator(".h-next")).toBeVisible();
  expect(await wide()).toEqual([]);
  await page.locator("button.h-next").click();
  await expect(page.locator(".h-call").first()).toBeVisible();
  expect(await wide()).toEqual([]);
  await page.locator("#h-find").click();
  await page.locator("#h-query").fill("Church");
  await expect(page.locator("[data-found]").first()).toBeVisible();
  expect(await wide()).toEqual([]);
});

test("back from a departure's vehicle the home is the rider's again", async ({ page }) => {
  await open(page);
  await page.locator(".h-row").first().click();
  await page.locator("button.h-next").click();
  await expect(page.locator(".h-call").first()).toBeVisible();
  await page.goBack();
  await expect(page.locator("button.h-next")).toBeVisible();
  await page.goBack();
  await page.waitForTimeout(600);
  await expect(title(page)).toContainText("Nearby stops");
  await centred(page);
});

test("with the map elsewhere the search still has what is near the rider, and the whole city is theirs again", async ({ page }) => {
  await open(page);
  await away(page);
  await page.locator("#h-find").click();
  await expect(page.locator(".h-part", { hasText: "Near you" })).toBeVisible();
  await expect(page.locator("[data-found]").first()).toContainText("Haight St & Pierce St");
  await page.goBack();
  await expect(title(page)).toContainText(/Near [A-Z0-9]/);
  await page.locator("#h-layers").click();
  await page.locator('[data-map="all"]').click();
  await page.keyboard.press("Escape");
  await expect(title(page)).toContainText("Nearby stops");
});

test("the pin of a place chosen by hand takes the map back there", async ({ page }) => {
  await open(page);
  await page.locator("#h-find").click();
  await page.locator("#h-point").click();
  await page.getByRole("button", { name: "Use this point" }).click();
  await expect(title(page)).toContainText("Nearby stops");
  for (let n = 0; n < 2; n++) await page.keyboard.press("ArrowRight");
  await expect(title(page)).toContainText(/Near [A-Z0-9]/);
  await page.locator("#h-pin").click();
  await expect(title(page)).toContainText("Nearby stops");
  await centred(page);
});

test("after a while away the title and the list stay about the same place", async ({ page }) => {
  await page.addInitScript(() => {
    let off = false, by = 0;
    const now = Date.now;
    Date.now = () => now() + by;
    Object.defineProperty(document, "hidden", { get: () => off });
    Object.assign(window, { leave() { off = true; document.dispatchEvent(new Event("visibilitychange")); }, back() { by += 400_000; off = false; document.dispatchEvent(new Event("visibilitychange")); } });
  });
  await open(page);
  await page.evaluate(() => (window as unknown as { leave(): void }).leave());
  await page.route("**/api/sf-vehicles?buses=1", () => {});
  await page.evaluate(() => (window as unknown as { back(): void }).back());
  await expect(page.locator(".h-head")).toContainText("Checking live times");
  await away(page);
  await expect(page.locator(".h-groups")).toHaveCount(0);
  await page.locator("#h-locate").click();
  await expect(title(page)).toContainText("Nearby stops");
  await expect(page.locator(".h-stop").first()).toContainText("Haight St & Pierce St");
  // Without the minutes from before.
  await expect(page.locator(".h-row").first()).toContainText("Checking…");
});

test("with large text, a nearby stop's arrow stays beside its walk", async ({ page }) => {
  await resize(page, "desktop");
  await open(page);
  await page.addStyleTag({ content: ":root { font-size: 24px !important; }" });
  await page.locator(".h-stop").first().click();
  await expect(page.locator(".h-other").first()).toBeVisible();
  for (const other of await page.locator(".h-other").all()) {
    const walk = (await other.locator(".h-walk").boundingBox())!, arrow = (await other.locator("svg").last().boundingBox())!;
    expect(Math.abs(walk.y + walk.height / 2 - arrow.y - arrow.height / 2)).toBeLessThan(4);
  }
});
