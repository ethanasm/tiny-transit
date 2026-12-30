import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, openBoard, pickPlace, searchBox, test } from "./page";

const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));
const vehicles = [
  { id: "in", line: "M", x: 732, y: 586, angle: 57 },
  { id: "out", line: "K", x: 861, y: 495, angle: 233 },
  { id: "past", line: "L", x: 820, y: 524, angle: 57 },
  { id: "north", line: "Yellow", x: 867, y: 668, angle: 354 },
  { id: "south", line: "Blue", x: 903, y: 462, angle: 233 },
].map(v => ({ ...v, time: snapshot.generatedAt }));

async function openCity(page: Page, fleet = vehicles, stale?: { muni: boolean; bart: boolean }) {
  await page.route("**/api/snapshot", r => r.fulfill({ json: snapshot }));
  await page.route("**/api/sf-vehicles?buses=1", r => r.fulfill({ json: { vehicles: fleet, stale } }));
  await page.goto("/");
  await page.getByRole("button", { name: "All SF" }).tap();
  await expect(page.locator(".sf-status")).toBeHidden();
}

test("My location to the Ferry Building previews a live train and both walks", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.769, longitude: -122.431 });
  const train = { id: "train", line: "M", x: 543, y: 685, angle: 55, time: snapshot.generatedAt };
  await openCity(page, [train]);
  await expect(page.locator(".sf-locate")).toHaveClass(/located/);
  await page.getByRole("button", { name: "Show my location" }).tap();
  // The map keeps the rider in the middle when the list of departures around them goes.
  await page.getByRole("button", { name: "Close departures near you" }).tap();
  await expect.poll(() => page.locator(".sf-stops").evaluate((canvas: HTMLCanvasElement) =>
    [...canvas.getContext("2d")!.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data])).toEqual([33,122,255,255]);
  await page.locator(".sf-where").tap();
  await expect(searchBox(page).getByRole("textbox", { name: "From" })).toHaveValue("My location");
  await searchBox(page).getByRole("button", { name: "Ferry Building", exact: true }).tap();
  const route = page.locator(".sf-option").filter({ has: page.locator(".sf-live") }).first();
  await route.tap();
  await expect(route).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: /Preview trip/ }).tap();
  const itinerary = page.locator(".sf-itinerary");
  await expect(itinerary).toContainText("Walk to Church");
  await expect(itinerary).toContainText("Live estimate");
  await expect(itinerary).toContainText("Get off at Embarcadero");
  await expect(itinerary).toContainText("Walk to Ferry Building");
  // Returning to the tab triggers the same refresh as the next feed poll.
  const boarding = page.locator(".sf-summary .sf-live");
  const before = await boarding.innerText();
  Object.assign(train, { x: 590.67, y: 649.18 });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(boarding).toHaveText(/Board in [89] min/);
  expect(await boarding.innerText()).not.toBe(before);
  await expect(itinerary).toContainText("Board at Church");
  await page.getByRole("button", { name: "Start", exact: true }).tap();
  await expect(itinerary).toContainText("Walk to Church");
  // On the way to the station it says where the train is, and has it and its line in color on the map.
  const seen = page.locator(".sf-train");
  await expect(seen).toContainText(/Between .+ and .+M is \d stops? away · seen/);
  await expect.poll(() => page.locator(".sf-stops").evaluate((canvas: HTMLCanvasElement) => {
    const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
    let green = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] === 0 && data[i + 1]! > 110 && data[i + 1]! < 150 && data[i + 2]! < 90) green++;
    return green;
  })).toBeGreaterThan(300);
  // From here it counts down, first to when to be at the station.
  const guide = page.locator(".sf-guide");
  await expect(guide).toContainText(/(Leave in \d+ min|Leave now)\d+ minBe at Church by/);
  await page.getByRole("button", { name: "Next step" }).tap();
  await expect(itinerary).toContainText("Board at Church");
  await expect(guide).toContainText(/\d minM toward .*Leaves Church at/);
  const waiting = await guide.locator(".sf-count").innerText();
  // A report brings the train closer, and the countdown with it.
  Object.assign(train, { x: 665.21, y: 609.74 });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(guide.locator(".sf-count")).not.toHaveText(waiting);
  await page.getByRole("button", { name: "Next step" }).tap();
  await expect(itinerary).toContainText("Walk to Ferry Building");
  await page.getByRole("button", { name: "Finish" }).tap();
  await expect(page.locator(".sf-where")).toBeVisible();
});

test("a trip under way waits for a late train, offers the next one, and stays put for the keyboard", async ({ page }) => {
  await page.clock.install();
  const now = snapshot.generatedAt;
  const first = { id: "first", line: "M", x: 665.21, y: 609.74, angle: 55, time: now, destination: "Embarcadero", direction: 1,
    stops: { Church: now + 120, "Van Ness": now + 240, "Civic Center": now + 300, Powell: now + 360, Montgomery: now + 420, Embarcadero: now + 480 } };
  const second = { ...first, id: "second", x: 543, y: 685, stops: Object.fromEntries(Object.entries(first.stops).map(([k, t]) => [k, t + 600])) };
  await openCity(page, [first, second]);
  const poll = async () => {
    const answered = page.waitForResponse("**/api/sf-vehicles?buses=1");
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await answered;
  };
  await page.locator(".sf-where").tap();
  await pickPlace(page, "From", "Church");
  await pickPlace(page, "To", "Embarcadero");
  await page.locator(".sf-option").filter({ has: page.locator(".sf-live") }).first().tap();
  await page.getByRole("button", { name: /Preview trip/ }).tap();
  await page.getByRole("button", { name: "Start", exact: true }).tap();
  const guide = page.locator(".sf-guide"), next = page.getByRole("button", { name: /^(Next step|Finish)$/ });
  const missed = guide.getByRole("button", { name: /^Missed it\? Take the M at / });
  while (!/toward/.test(await guide.innerText())) await next.tap();
  await expect(missed).toBeHidden();
  await next.focus();
  // Due, but last seen too far away to have come.
  await page.clock.fastForward(150_000);
  await expect(guide).toContainText(/LateM toward .*Was due at Church/);
  await expect(missed).toBeHidden();
  Object.assign(first, { time: now + 145, x: 770, y: 558 });
  second.time = now + 145;
  await poll();
  await page.clock.fastForward(45_000);
  await expect(guide).toContainText("Next stop: Van Ness");
  await expect(missed).toBeVisible();
  await expect(next).toBeFocused();
  // It hadn't come yet after all.
  for (const k of Object.keys(first.stops) as (keyof typeof first.stops)[]) first.stops[k] += 200;
  await poll();
  await expect(guide).toContainText("M toward");
  await expect(missed).toBeHidden();
  await expect(next).toBeFocused();
  // Now it leaves without them.
  Object.assign(first, { time: now + 370, x: 840, y: 510 });
  second.time = now + 370;
  await page.clock.fastForward(190_000);
  await missed.tap();
  await expect(guide).toContainText(/\d minM toward/);
  await expect(page.getByRole("button", { name: "Back", exact: true })).toBeInViewport();
});

test("manual SF endpoints work without location, reject out-of-city searches and swap", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "geolocation", { value: undefined }));
  await page.goto("/?fixture=1&from=church");
  await page.getByRole("button", { name: "All SF" }).tap();
  await page.locator(".sf-where").tap();
  await expect(searchBox(page)).toContainText("Location is unavailable. Choose a starting point.");
  await expect(searchBox(page).locator('.pk-field[data-field="from"]')).toHaveClass(/active/);
  await searchBox(page).getByRole("textbox", { name: "From" }).fill("Oakland");
  await expect(searchBox(page)).toContainText("No matching places in San Francisco");
  await pickPlace(page, "From", "Church");
  await pickPlace(page, "To", "Union Square");
  await expect(page.locator(".sf-estimate")).toHaveText("Estimated travel times");
  await expect(page.locator(".sf-live")).toHaveCount(0);
  await page.getByRole("button", { name: /Swap starting/ }).tap();
  await expect(page.getByRole("button", { name: "Starting point, Union Square", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Destination, Church", exact: true }).tap();
  // Backing out of the search leaves the trip, and the way into it, as they were.
  await page.keyboard.press("Escape");
  await expect(searchBox(page)).toBeHidden();
  await expect(page.getByRole("button", { name: "Destination, Church", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await pickPlace(page, "To", "Castro");
  await expect(page.getByRole("button", { name: "Destination, Castro", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".sf-trip")).toBeHidden();
});

test("a trip says so when no trains are reporting", async ({ page }) => {
  await openCity(page, [{ id: "owl", line: "NOWL", x: 700, y: 600, angle: 0, time: snapshot.generatedAt }], { muni: false, bart: false });
  await page.locator(".sf-where").tap();
  await pickPlace(page, "From", "Castro");
  await pickPlace(page, "To", "Embarcadero");
  await expect(page.locator(".sf-trip")).toContainText("No trains are reporting on this route right now. They may have stopped for the night.");
  await expect(page.locator(".sf-option")).toHaveCount(0);
});

test("a trip on Muni is still offered when only BART is reporting", async ({ page }) => {
  await openCity(page, vehicles.filter(v => v.line === "Yellow"), { muni: true, bart: false });
  await page.locator(".sf-where").tap();
  await pickPlace(page, "From", "Castro");
  await pickPlace(page, "To", "West Portal");
  await expect(page.locator(".sf-option").first()).toBeVisible();
});

test("a preview stays open when the next report makes other lines better", async ({ page }) => {
  const fleet = [{ id: "yellow", line: "Yellow", x: 1150, y: 309.5, angle: 247, time: snapshot.generatedAt }];
  await openCity(page, fleet);
  await page.locator(".sf-where").tap();
  await pickPlace(page, "From", "Embarcadero");
  await pickPlace(page, "To", "Powell");
  await page.locator(".sf-option").filter({ has: page.locator(".sf-live") }).tap();
  await page.getByRole("button", { name: /Preview trip/ }).tap();
  const boarding = page.locator(".sf-summary .sf-live");
  await expect(boarding).toBeVisible();
  // The train has gone, and other lines now come first.
  fleet.length = 0;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(boarding).toBeHidden();
  await expect(page.locator(".sf-itinerary")).toContainText("Board at Embarcadero");
  await expect(page.locator(".sf-option")).toHaveCount(0);
});

test("a preview keeps its train's times without signal, and says that they are old", async ({ page }) => {
  await page.clock.install({ time: snapshot.generatedAt * 1000 });
  // Two minutes old already, so that a minute on its report would be too old to plan from.
  await openCity(page, [{ id: "train", line: "M", x: 543, y: 685, angle: 55, time: snapshot.generatedAt - 120 }]);
  await page.locator(".sf-where").tap();
  await pickPlace(page, "From", "Church");
  await pickPlace(page, "To", "Embarcadero");
  await page.locator(".sf-option").filter({ has: page.locator(".sf-live") }).tap();
  await page.getByRole("button", { name: /Preview trip/ }).tap();
  const itinerary = page.locator(".sf-itinerary"), summary = page.locator(".sf-summary"), title = page.locator(".sf-trip h2");
  await expect(itinerary).toContainText("Live estimate");
  const times = await itinerary.locator("time").allInnerTexts(), before = parseInt(await title.innerText());
  await page.unroute("**/api/sf-vehicles?buses=1");
  await page.route("**/api/sf-vehicles?buses=1", r => r.abort());
  await page.clock.runFor(120_000);
  await expect(page.locator(".sf-lost")).toContainText("Live positions unavailable. Times are from");
  await expect(summary).toContainText("Updating…");
  expect(await itinerary.locator("time").allInnerTexts()).toEqual(times);
  expect(parseInt(await title.innerText())).toBe(before - 2);
  await page.getByRole("button", { name: "Other trips" }).tap();
  await expect(page.locator(".sf-trip .sf-live")).toHaveCount(0);
  // Its train has left by now, so there is nothing known to keep.
  await page.clock.fastForward(1_200_000);
  await page.clock.runFor(20_000);
  await expect(page.locator(".sf-lost")).toHaveText("Live positions unavailable.");
});

test("without signal, a trip whose train has left doesn't outlast it when an estimate is chosen", async ({ page }) => {
  await page.clock.install({ time: snapshot.generatedAt * 1000 });
  await openCity(page, [{ id: "train", line: "M", x: 805, y: 535, angle: 57, time: snapshot.generatedAt }]);
  await page.locator(".sf-where").tap();
  await pickPlace(page, "From", "Powell");
  await pickPlace(page, "To", "Embarcadero");
  const live = page.locator(".sf-option").filter({ has: page.locator(".sf-live") });
  await expect(live).toHaveCount(1);
  const arrive = await live.locator("small").first().innerText();
  await page.locator(".sf-option").filter({ hasNot: page.locator(".sf-live") }).first().tap();
  await page.unroute("**/api/sf-vehicles?buses=1");
  await page.route("**/api/sf-vehicles?buses=1", r => r.abort());
  await page.clock.runFor(75_000);
  // The known train keeps its time meanwhile, whichever is chosen.
  await expect(page.locator(".sf-options")).toContainText(arrive);
  const planned = await page.locator(".sf-lost").innerText();
  // Planned again during the outage, the note keeps the time of the last reports.
  await page.getByRole("button", { name: /Preview trip/ }).tap();
  await page.getByRole("button", { name: "Other trips" }).tap();
  await expect(page.locator(".sf-lost")).toHaveText(planned);
  await page.clock.fastForward(600_000);
  await page.clock.runFor(20_000);
  await expect(page.locator(".sf-lost")).toHaveText("Live positions unavailable.");
  await expect(page.locator(".sf-options")).not.toContainText(arrive);
  for (const minutes of await page.locator(".sf-option .sf-line > strong:first-child").allInnerTexts()) expect(minutes).not.toBe("now");
});

test("a trip planned during an outage says when its times are from", async ({ page }) => {
  await page.clock.install({ time: snapshot.generatedAt * 1000 });
  await openCity(page, [{ id: "train", line: "M", x: 543, y: 685, angle: 55, time: snapshot.generatedAt }]);
  const seen = await page.evaluate(() => new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles" }).replace(/ .M$/, ""));
  await page.unroute("**/api/sf-vehicles?buses=1");
  await page.route("**/api/sf-vehicles?buses=1", r => r.abort());
  await page.clock.runFor(120_000);
  await page.locator(".sf-where").tap();
  await pickPlace(page, "From", "Church");
  await pickPlace(page, "To", "Embarcadero");
  await expect(page.locator(".sf-lost")).toContainText(`Times are from ${seen}`);
  // It is two minutes old, so not live.
  await expect(page.locator(".sf-trip .sf-live")).toHaveCount(0);
});

test("Muni and BART filter the map and arrivals together using small arrows in the station sheet", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openCity(page);
  const muni = page.locator(".sf-legend").getByRole("button", {name: "Muni Metro"});
  await muni.tap();
  await openBoard(page, "Church");
  const filters = page.getByRole("group", { name: "Direction" });
  const rows = page.locator(".sf-arrivals .ln");
  await expect(rows).toHaveText(["M", "K"]);
  const downtown = filters.getByRole("button", { name: "Downtown" });
  await expect(muni).toHaveAttribute("aria-pressed", "false");
  await expect(downtown.locator("svg")).toHaveCSS("width", "13px");
  expect((await downtown.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // Count separated columns of ink in the actual moving canvas. The L
  // already past Church and the two BART trains should be absent.
  const visible = () => page.locator(".sf-vehicles").evaluate((canvas: HTMLCanvasElement) => {
    const { width, height } = canvas;
    const { data } = canvas.getContext("2d")!.getImageData(0, 0, width, height);
    const ink = new Uint8Array(width);
    for (let i = 3; i < data.length; i += 4) if (data[i]) ink[(i - 3) / 4 % width] = 1;
    return ink.filter((v, i) => v && !ink[i - 1]).length;
  });
  await expect.poll(visible).toBe(2);
  await downtown.tap();
  await expect(downtown).toHaveAttribute("aria-pressed", "true");
  await expect(rows).toHaveText(["M"]);
  await expect.poll(visible).toBe(1);
  await filters.getByRole("button", { name: "Both" }).tap();
  await expect(rows).toHaveText(["M", "K"]);
  await openBoard(page, "16th Street / Mission");
  await expect(rows).toHaveCount(2);
  await filters.getByRole("button", { name: "East Bay" }).tap();
  await expect(page.locator(".sf-arrivals")).toContainText("Antioch");
  await expect(rows).toHaveCount(1);
  await filters.getByRole("button", { name: "Daly City" }).tap();
  await expect(page.locator(".sf-arrivals")).toContainText("Daly City");
  await expect(rows).toHaveCount(1);
  await page.getByRole("button", { name: "Close stop details" }).tap();
  await expect.poll(visible).toBeGreaterThan(1);
});

test("a station's rows group a line's next vehicles and open the soonest one", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openCity(page, [
    { id: "near", line: "K", x: 861, y: 495, angle: 233 },
    { id: "far", line: "K", x: 903, y: 462, angle: 233 },
  ].map(v => ({ ...v, time: snapshot.generatedAt })));
  await openBoard(page, "Church");
  await expect(page.locator(".sf-stop strong").first()).toHaveText("Leaving Church");
  const row = page.locator(".sf-arrivals .dep");
  await expect(row).toHaveCount(1);
  await expect(row.locator(".dep-sub")).toHaveText(/^Muni Metro\s· Outbound$/);
  await expect(row.locator(".first")).toHaveText(/^~\d+ min$/);
  await expect(row.locator("small")).toHaveText(/^then \d+$/);
  await expect(row.locator(".dot")).toHaveCount(0);
  await expect(row).toHaveAttribute("aria-label", /^Muni K, Balboa Park, Muni Metro · Outbound: in \d+ minutes, estimated, then \d+ minutes\.$/);
  await row.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".sf-stop")).toBeHidden();
  await expect(page.locator(".sf .vcard")).toContainText("Muni Metro");
  await expect(page.locator(".sf .vcard h2")).toBeFocused();
  // Closing the card goes back to the station, on the same row.
  await page.keyboard.press("Escape");
  await expect(page.locator(".sf .vcard")).toBeHidden();
  await expect(page.locator(".sf-stop strong").first()).toHaveText("Leaving Church");
  await expect(row).toBeFocused();
});

test("Sunnydale stays above the station sheet as it grows and beside it in landscape", async ({ page }) => {
  // RailLayer draws a 9 px outer ring only on the selected stop. Measure
  // the actual marker in CSS pixels, including the camera's south clamp.
  await page.addInitScript(() => {
    const arc = CanvasRenderingContext2D.prototype.arc;
    CanvasRenderingContext2D.prototype.arc = function (...args: Parameters<typeof arc>) {
      const [x, y, radius] = args;
      if (this.canvas.classList.contains("sf-stops") && radius === 9) {
        this.canvas.dataset.station = JSON.stringify({ x, y });
      }
      return arc.apply(this, args);
    };
  });
  await page.goto("/?fixture=1&from=church");
  await page.getByRole("button", { name: "All SF" }).tap();
  await openBoard(page, "Sunnydale");
  const board = page.locator(".sf-stop.with-arrivals");
  await expect(board).toBeVisible();
  const visible = () => board.evaluate(sheet => {
    const canvas = document.querySelector<HTMLCanvasElement>(".sf-stops")!;
    const map = canvas.getBoundingClientRect(), rect = sheet.getBoundingClientRect();
    if (!canvas.dataset.station) return false;
    const { x, y } = JSON.parse(canvas.dataset.station);
    return x >= 12 && y >= 12 && x <= map.width - 12 && y <= map.height - 12 &&
      (map.top + y + 12 < rect.top || map.left + x - 12 > rect.right);
  });
  await expect.poll(visible).toBe(true);
  await board.evaluate(el => el.style.minHeight = "44vh");
  await expect.poll(visible).toBe(true);
  await page.setViewportSize({ width: 844, height: 390 });
  await expect.poll(visible).toBe(true);
  await page.getByRole("button", { name: "Close stop details" }).tap();
  await expect(board).toBeHidden();
});
