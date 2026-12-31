import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, openBoard, openPart, pickPlace, searchBox, showMap, test } from "./page";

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
  await expect(page.locator(".sf-status")).toBeHidden();
}

/** When to set off for a train that has been seen. For the others it says "About". */
const knownTrain = (page: Page) => page.locator(".sf-leave", { hasText: /^(Leave|Board)/ });
/** The options whose train is in sight. */
const liveOptions = (page: Page) => page.locator(".sf-option").filter({ has: knownTrain(page) });
const next = (page: Page) => page.locator(".sf-next");

test("My location to the Ferry Building offers a live train and both walks, then guides through each", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.769, longitude: -122.431 });
  const train = { id: "train", line: "M", x: 543, y: 685, angle: 55, time: snapshot.generatedAt,
    // Muni says when it gets there, so its time is live.
    stops: { Church: snapshot.generatedAt + 660, Embarcadero: snapshot.generatedAt + 1200 } };
  await openCity(page, [train]);
  const locate = page.getByRole("button", { name: "Show my location" });
  await expect(locate).toHaveAttribute("aria-pressed", "true");
  await locate.tap();
  const rider = async () => page.locator(".sf-stops").evaluate((canvas: HTMLCanvasElement, { x, y }) =>
    [...canvas.getContext("2d")!.getImageData(x * devicePixelRatio, y * devicePixelRatio, 1, 1).data], await openPart(page));
  await expect.poll(rider).toEqual([33,122,255,255]);
  // The map keeps the rider in the middle when the list of departures around them makes room for more of it.
  const home = page.locator(".sf-home"), middle = (await openPart(page)).y;
  await home.getByRole("button", { name: "Make the panel smaller" }).tap();
  await expect(home).toHaveAttribute("data-level", "low");
  expect((await openPart(page)).y).toBeGreaterThan(middle + 50);
  await expect.poll(rider).toEqual([33,122,255,255]);
  await page.locator(".sf-where:visible").tap();
  await expect(searchBox(page).getByRole("textbox", { name: "From" })).toHaveValue("My location");
  await searchBox(page).getByRole("button", { name: "Ferry Building", exact: true }).tap();
  const route = liveOptions(page).first(), pick = route.locator(".sf-pick");
  await pick.tap();
  await expect(pick).toHaveAttribute("aria-expanded", "true");
  await expect(pick).toHaveAccessibleName(/^Leave (in \d+ min|now), arrive \d+:\d+\. walk \d+ minutes, M \d+ minutes, walk \d+ minutes\. Be at Church by \d+:\d+, M toward Embarcadero leaves \d+:\d+\.$/);
  // Returning to the tab triggers the same refresh as the next feed poll.
  const leave = route.locator(".sf-leave"), plan = route.locator(".sf-plan");
  const before = await plan.innerText();
  Object.assign(train, { x: 590.67, y: 649.18, stops: { Church: snapshot.generatedAt + 540, Embarcadero: snapshot.generatedAt + 1080 } });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(plan).not.toHaveText(before);
  await expect(plan).toHaveText(/^Be at Church by .*, M toward Embarcadero leaves /);
  await expect(leave).toHaveClass(/sf-live/);
  await expect(pick).toHaveAttribute("aria-expanded", "true");
  await route.getByRole("button", { name: "Start this trip" }).tap();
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
  await expect(guide).toContainText(/(Leave in \d+ min|Leave now)\d+ minBe at Church by \d+:\d+\d+ min walk · M leaves at/);
  await expect(next(page)).toHaveText("I’m at Church");
  await next(page).tap();
  await expect(guide).toContainText(/Live\d minM toward .*Leaves Church at/);
  const waiting = await guide.locator(".sf-count").innerText();
  // A report brings the train closer, and the countdown with it.
  Object.assign(train, { x: 665.21, y: 609.74, stops: { Church: snapshot.generatedAt + 360, Embarcadero: snapshot.generatedAt + 900 } });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(guide.locator(".sf-count")).not.toHaveText(waiting);
  await expect(next(page)).toHaveText("I’m on the M");
  await next(page).tap();
  await expect(guide).toContainText("Get off at Embarcadero");
  await expect(next(page)).toHaveText("I’m off the train");
  await next(page).tap();
  await expect(guide).toContainText("Walk to Ferry Building");
  await expect(next(page)).toHaveText("Finish");
  await next(page).tap();
  await expect(page.locator(".sf-where:visible")).toBeVisible();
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
  await page.locator(".sf-where:visible").tap();
  await pickPlace(page, "From", "Church");
  await pickPlace(page, "To", "Embarcadero");
  await liveOptions(page).first().locator(".sf-pick").tap();
  await page.getByRole("button", { name: "Start this trip" }).tap();
  const guide = page.locator(".sf-guide"), on = next(page);
  const missed = guide.getByRole("button", { name: /^Missed it\? Take the M at / });
  while (!/toward/.test(await guide.innerText())) await on.tap();
  await expect(missed).toBeHidden();
  await on.focus();
  // Due, but last seen too far away to have come.
  await page.clock.fastForward(150_000);
  await expect(guide).toContainText(/LateM toward .*Was due at Church/);
  await expect(missed).toBeHidden();
  Object.assign(first, { time: now + 145, x: 770, y: 558 });
  second.time = now + 145;
  await poll();
  await page.clock.fastForward(45_000);
  await expect(guide).toContainText(/On the M.*Get off at Embarcadero/);
  await expect(page.locator(".sf-stopline")).toContainText("Van Ness");
  await expect(missed).toBeVisible();
  await expect(on).toBeFocused();
  // It hadn't come yet after all.
  for (const k of Object.keys(first.stops) as (keyof typeof first.stops)[]) first.stops[k] += 200;
  await poll();
  await expect(guide).toContainText("M toward");
  await expect(missed).toBeHidden();
  await expect(on).toBeFocused();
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
  await showMap(page, "All of San Francisco");
  await page.locator(".sf-where:visible").tap();
  await expect(searchBox(page)).toContainText("Location is unavailable. Choose a starting point.");
  await expect(searchBox(page).locator('.pk-field[data-field="from"]')).toHaveClass(/active/);
  await searchBox(page).getByRole("textbox", { name: "From" }).fill("Oakland");
  await expect(searchBox(page)).toContainText("No match. Try a station, address or landmark.");
  await pickPlace(page, "From", "Church");
  await pickPlace(page, "To", "Union Square");
  await expect(page.locator(".sf-leave").first()).toHaveText(/^About \d+ min$/);
  await expect(knownTrain(page)).toHaveCount(0);
  const change = (from: string, to: string) => page.getByRole("button", { name: `Change trip, from ${from} to ${to}`, exact: true });
  await change("Church", "Union Square").tap();
  // Backing out of the search leaves the trip, and the way into it, as they were.
  await page.keyboard.press("Escape");
  await expect(searchBox(page)).toBeHidden();
  await expect(change("Church", "Union Square")).toBeFocused();
  await page.keyboard.press("Enter");
  await searchBox(page).getByRole("button", { name: /^Swap/ }).tap();
  await expect(change("Union Square", "Church")).toBeVisible();
  await change("Union Square", "Church").tap();
  await pickPlace(page, "To", "Castro");
  await expect(change("Union Square", "Castro")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".sf-trip")).toBeHidden();
});

test("a trip says so when no trains are reporting", async ({ page }) => {
  await openCity(page, [{ id: "owl", line: "NOWL", x: 700, y: 600, angle: 0, time: snapshot.generatedAt }], { muni: false, bart: false });
  await page.locator(".sf-where:visible").tap();
  await pickPlace(page, "From", "Castro");
  await pickPlace(page, "To", "Embarcadero");
  await expect(page.locator(".sf-trip")).toContainText("No trains are reporting on this route right now. They may have stopped for the night.");
  await expect(page.locator(".sf-option")).toHaveCount(0);
});

test("a trip on Muni is still offered when only BART is reporting", async ({ page }) => {
  await openCity(page, vehicles.filter(v => v.line === "Yellow"), { muni: true, bart: false });
  await page.locator(".sf-where:visible").tap();
  await pickPlace(page, "From", "Castro");
  await pickPlace(page, "To", "West Portal");
  await expect(page.locator(".sf-option").first()).toBeVisible();
});

test("the chosen option stays open when the next report makes other lines better", async ({ page }) => {
  const fleet = [{ id: "yellow", line: "Yellow", x: 1150, y: 309.5, angle: 247, time: snapshot.generatedAt }];
  await openCity(page, fleet);
  await page.locator(".sf-where:visible").tap();
  await pickPlace(page, "From", "Embarcadero");
  await pickPlace(page, "To", "Powell");
  const open = page.locator(".sf-option.open");
  await liveOptions(page).locator(".sf-pick").tap();
  await expect(open.locator(".sf-pick")).toHaveAccessibleName(/Yellow Line/);
  // BART's times are estimates here as on its boards.
  await expect(open.locator(".sf-leave")).toHaveText(/^Board (in ~\d+ min|now), estimated$/);
  await expect(open.locator(".sf-live")).toHaveCount(0);
  // The train has gone, and other lines now come first.
  fleet.length = 0;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(knownTrain(page)).toHaveCount(0);
  await expect(open).toHaveCount(1);
  await expect(open.locator(".sf-pick")).toHaveAccessibleName(/Yellow Line/);
  await expect(open.getByRole("button", { name: "Start this trip" })).toBeVisible();
});

test("an option keeps its train's times without signal, and says that they are old", async ({ page }) => {
  await page.clock.install({ time: snapshot.generatedAt * 1000 });
  // Two minutes old already, so that a minute on its report would be too old to plan from.
  await openCity(page, [{ id: "train", line: "M", x: 543, y: 685, angle: 55, time: snapshot.generatedAt - 120 }]);
  await page.locator(".sf-where:visible").tap();
  await pickPlace(page, "From", "Church");
  await pickPlace(page, "To", "Embarcadero");
  const option = liveOptions(page).first(), live = await option.locator(".sf-pick").getAttribute("data-focus");
  await option.locator(".sf-pick").tap();
  const open = page.locator(".sf-option.open"), leave = open.locator(".sf-leave");
  await expect(leave).toHaveText(/^Board in ~\d+ min, estimated$/);
  const times = async () => [await open.locator(".sf-arrive").innerText(), await open.locator(".sf-plan").innerText()];
  const minutes = async () => parseInt((await leave.innerText()).replace("Board in ~", ""));
  const known = await times(), before = await minutes();
  await page.unroute("**/api/sf-vehicles?buses=1");
  await page.route("**/api/sf-vehicles?buses=1", r => r.abort());
  await page.clock.runFor(120_000);
  await expect(page.locator(".sf-lost")).toContainText("Live positions unavailable. Times are from");
  await expect(page.locator(".sf-estimate")).toHaveText("Updating…");
  await expect(open.locator(".sf-pick")).toHaveAttribute("data-focus", live!);
  expect(await times()).toEqual(known);
  // Two minutes on, or as of the last poll, up to 15 s ago.
  expect([before - 2, before - 1]).toContain(await minutes());
  await expect(page.locator(".sf-trip .sf-live")).toHaveCount(0);
  // Its train has left by now, so there is nothing known to keep.
  await page.clock.fastForward(1_200_000);
  await page.clock.runFor(20_000);
  await expect(page.locator(".sf-lost")).toHaveText("Live positions unavailable.");
});

test("without signal, a trip whose train has left doesn't outlast it when an estimate is chosen", async ({ page }) => {
  await page.clock.install({ time: snapshot.generatedAt * 1000 });
  await openCity(page, [{ id: "train", line: "M", x: 805, y: 535, angle: 57, time: snapshot.generatedAt }]);
  await page.locator(".sf-where:visible").tap();
  await pickPlace(page, "From", "Powell");
  await pickPlace(page, "To", "Embarcadero");
  const live = liveOptions(page);
  await expect(live).toHaveCount(1);
  const arrive = await live.locator(".sf-arrive").innerText();
  await page.locator(".sf-option").filter({ hasNot: knownTrain(page) }).first().locator(".sf-pick").tap();
  await page.unroute("**/api/sf-vehicles?buses=1");
  await page.route("**/api/sf-vehicles?buses=1", r => r.abort());
  await page.clock.runFor(75_000);
  // The known train keeps its time meanwhile, whichever is chosen.
  await expect(page.locator(".sf-options")).toContainText(arrive);
  const planned = await page.locator(".sf-lost").innerText();
  // Planned again during the outage, the note keeps the time of the last reports.
  await page.getByRole("button", { name: "Start this trip" }).tap();
  await page.getByRole("button", { name: "Back", exact: true }).tap();
  await expect(page.locator(".sf-lost")).toHaveText(planned);
  await page.clock.fastForward(600_000);
  await page.clock.runFor(20_000);
  await expect(page.locator(".sf-lost")).toHaveText("Live positions unavailable.");
  await expect(page.locator(".sf-options")).not.toContainText(arrive);
  for (const when of await page.locator(".sf-option .sf-leave").allInnerTexts()) expect(when).toMatch(/^About \d+ min$|walk$/);
});

test("a trip planned during an outage says when its times are from", async ({ page }) => {
  await page.clock.install({ time: snapshot.generatedAt * 1000 });
  await openCity(page, [{ id: "train", line: "M", x: 543, y: 685, angle: 55, time: snapshot.generatedAt }]);
  const seen = await page.evaluate(() => new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles" }).replace(/ .M$/, ""));
  await page.unroute("**/api/sf-vehicles?buses=1");
  await page.route("**/api/sf-vehicles?buses=1", r => r.abort());
  await page.clock.runFor(120_000);
  await page.locator(".sf-where:visible").tap();
  await pickPlace(page, "From", "Church");
  await pickPlace(page, "To", "Embarcadero");
  await expect(page.locator(".sf-lost")).toContainText(`Times are from ${seen}`);
  // It is two minutes old, so not live.
  await expect(page.locator(".sf-trip .sf-live")).toHaveCount(0);
});

test("Muni and BART filter the map and arrivals together using small arrows in the station sheet", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openCity(page);
  await openBoard(page, "Church");
  const filters = page.getByRole("group", { name: "Direction" });
  const rows = page.locator(".sf-arrivals .ln");
  await expect(rows).toHaveText(["M", "K"]);
  const downtown = filters.getByRole("button", { name: "Downtown" });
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
  await page.getByRole("button", { name: "Close stop details" }).tap();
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
  await expect(page.locator(".sf-stop h2")).toHaveText("Church");
  const row = page.locator(".sf-arrivals .dep");
  await expect(row).toHaveCount(1);
  await expect(row.locator(".when")).toHaveText(/^~\d+min$/);
  await expect(row.locator(".dep-next")).toHaveText(/^Then \d+ min, estimated$/);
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
  await expect(page.locator(".sf-stop h2")).toHaveText("Church");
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
  await showMap(page, "All of San Francisco");
  await openBoard(page, "Sunnydale");
  const board = page.locator(".sf-stop");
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
  // A longer list has the sheet grow to its middle height.
  const short = (await board.boundingBox())!.height;
  await board.locator(".sf-arrivals").evaluate(list => {
    const more = document.createElement("div");
    more.style.height = "800px";
    list.append(more);
  });
  await expect.poll(async () => (await board.boundingBox())!.height).toBeGreaterThan(Math.max(short, 400));
  await expect.poll(visible).toBe(true);
  await page.setViewportSize({ width: 844, height: 390 });
  await expect.poll(visible).toBe(true);
  await page.getByRole("button", { name: "Close stop details" }).tap();
  await expect(board).toBeHidden();
});

test("a trip's panel holds still on small phones, and the rider's own view of the map outlasts a taller panel", async ({ page }) => {
  await openCity(page);
  const height = () => page.locator(".sf-trip").evaluate(async (el: HTMLElement) => {
    const seen = new Set<string>();
    for (let i = 0; i < 40; i++) {
      await new Promise(requestAnimationFrame);
      seen.add(el.style.height);
    }
    return seen.size;
  });
  await page.locator(".sf-where:visible").tap();
  await pickPlace(page, "From", "Church");
  await pickPlace(page, "To", "Powell");
  await page.getByRole("button", { name: "Start this trip" }).tap();
  for (const size of [{ width: 320, height: 568 }, { width: 360, height: 740 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    await expect.poll(height, `${size.width}x${size.height}`).toBe(1);
  }
  await page.getByRole("button", { name: "Back", exact: true }).tap();
  const map = page.locator(".sf-stops");
  const picture = () => map.evaluate((c: HTMLCanvasElement) => c.toDataURL());
  await expect.poll(height).toBe(1);
  const framed = await picture();
  await page.mouse.move(150, 150);
  await page.mouse.down();
  await page.mouse.move(80, 90, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await picture()) === framed).toBe(false);
  await expect.poll(async () => (await picture()) === (await picture())).toBe(true);
  const own = await picture();
  await page.locator(".sf-trip").getByRole("button", { name: "Make the panel taller" }).tap();
  await expect(page.locator(".sf-trip")).toHaveAttribute("data-level", "tall");
  await expect.poll(height).toBe(1);
  expect((await picture()) === own).toBe(true);

  // Nor does a report with nothing new move it, or take the keyboard's place on the handle.
  await page.getByRole("button", { name: "Start this trip" }).tap();
  await expect.poll(height).toBe(1);
  await page.mouse.move(150, 150);
  await page.mouse.down();
  await page.mouse.move(90, 100, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await picture()) === (await picture())).toBe(true);
  const dragged = await picture(), handle = page.locator(".sf-trip .panel-grab");
  await handle.focus();
  const answered = page.waitForResponse("**/api/sf-vehicles?buses=1");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await answered;
  await expect.poll(height).toBe(1);
  await expect(handle).toBeFocused();
  expect((await picture()) === dragged).toBe(true);
});
