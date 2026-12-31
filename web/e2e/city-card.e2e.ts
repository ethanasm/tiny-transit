import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { aboveCard, expect, openBoard, test, withZoomButtons } from "./page";

const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));
const network = JSON.parse(readFileSync(new URL("../../shared/data/city-network.json", import.meta.url), "utf8"));
const time = snapshot.generatedAt;
const train = { id: "muni:2010", line: "K", x: 861, y: 495, angle: 233, time, destination: "Balboa Park" };

async function openCity(page: Page, vehicles: object[], more = async () => {}) {
  await page.route("**/api/snapshot", r => r.fulfill({ json: snapshot }));
  await page.route("**/api/sf-vehicles?buses=1", r => r.fulfill({ json: { vehicles } }));
  await more();
  // Where each badge was last drawn.
  await page.addInitScript(() => {
    const fill = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (...args: Parameters<typeof fill>) {
      if (this.canvas.classList.contains("sf-vehicles")) {
        const { e, f } = this.getTransform();
        this.canvas.dataset[`at${args[0]}`] = JSON.stringify({ x: e / devicePixelRatio, y: f / devicePixelRatio });
      }
      return fill.apply(this, args);
    };
  });
  await page.goto("/");
  await expect(page.locator(".sf-status")).toBeHidden();
}
const at = (page: Page, badge: string) => page.locator(".sf-vehicles").evaluate(async (canvas: HTMLCanvasElement, key) => {
  // Let a zoom or a pan that was just asked for reach the canvas.
  for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
  return JSON.parse(canvas.dataset[key] ?? "null") as { x: number; y: number } | null;
}, `at${badge}`);

async function openCard(page: Page, badge: string) {
  const card = page.getByRole("dialog");
  await expect(async () => {
    await page.locator(".sf-map").tap({ position: (await at(page, badge))! });
    await expect(card).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 5000 });
  return card;
}

/** Where the trip on screen goes, where it starts, and when to set off on a train that was heard of just now. */
const destination = (page: Page) => page.locator(".sf-trip h2");
const start = (page: Page) => page.locator(".sf-trip .sf-from span");
const liveTime = (page: Page) => page.locator(".sf-option .sf-leave.sf-live");
/** Said over the options once that report is old. */
const updating = (page: Page) => page.locator(".sf-trip .sf-estimate");

test("a train's card lists its next stops as estimates and rides it to one", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openCity(page, [train]);
  const card = await openCard(page, "K");
  await expect(card).toHaveAccessibleName("K Muni Metro");
  await expect(card).toContainText("To Balboa Park");
  await expect(card).toContainText(/Live · position \d+ s ago/);
  await expect(card).toContainText("Tap one to ride there");
  const stops = card.locator(".vc-stops li");
  await expect(stops).toHaveCount(5);
  await expect(stops.locator("strong")).toHaveText(Array(5).fill(/^(now|~\d+ min)$/));
  await expect(stops.locator("small")).toHaveText(Array(5).fill(/^~\d+:\d\d$/));
  await expect(card).toContainText(/\d+ more stops, to /);
  // It is already going to its next stop, so the ride can only be to a later one.
  await expect(stops.first().getByRole("button")).toHaveCount(0);
  const name = await stops.nth(2).locator(".vc-name").innerText();
  await card.getByRole("button", { name: new RegExp(`^Ride to ${name}, in about \\d+ min$`) }).tap();
  await expect(card).toBeHidden();
  await expect(page.locator(".sf-trip")).toBeVisible();
  await expect(destination(page)).toHaveText(name);
  await expect(page.locator(".sf-option")).toHaveCount(1);
  await expect(liveTime(page)).toBeVisible();
});

test("a train in the recorded demo never claims to be live, or offers a ride", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openCity(page, [], async () => {
    for (const live of ["**/api/snapshot", "**/api/sf-vehicles?buses=1"]) await page.route(live, r => r.fulfill({ status: 402, json: {} }));
    await page.route("**/api/pass", r => r.fulfill({ status: 401, json: {} }));
    await page.route("**/api/account", r => r.fulfill({ json: { signedIn: false, providers: ["google"] } }));
    await page.route("**/demo/sf.json", r => r.fulfill({ json: { recordedAt: time, seconds: 360, frames: [{ at: 0, changed: [train], gone: [], upcoming: [] }] } }));
  });
  await expect(page.getByText("Recorded demo, not live", { exact: true })).toBeVisible();
  const card = await openCard(page, "K");
  await expect(card).toContainText("Recorded earlier");
  await expect(card.locator(".vc-stops li")).toHaveCount(5);
  await expect(card).not.toContainText(/live|ride there/i);
  await expect(card.locator(".vc-stops button")).toHaveCount(0);
  await expect(card).not.toContainText(/\d:\d\d/);
  const [box, offer] = [(await card.boundingBox())!, (await page.locator(".demo-bar").boundingBox())!];
  expect(box.y + box.height).toBeLessThanOrEqual(offer.y);
});

test("losing access closes a board or a trip, and the demo opens neither", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const open of ["board", "trip"]) {
    await page.unrouteAll();
    await openCity(page, [train]);
    if (open === "board") await openBoard(page, "Church");
    else await (await openCard(page, "K")).getByRole("button", { name: /^Ride to / }).first().tap();
    const shown = page.locator(open === "board" ? ".sf-stop" : ".sf-trip");
    await expect(shown).toBeVisible();
    await page.route("**/api/sf-vehicles?buses=1", r => r.fulfill({ status: 402, json: {} }));
    await page.route("**/api/pass", r => r.fulfill({ status: 402, json: {} }));
    await page.route("**/api/account", r => r.fulfill({ json: { signedIn: false, providers: ["google"] } }));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(page.locator(".demo-bar")).toBeVisible();
    await expect(shown).toBeHidden();
    if (open === "trip") continue;
    // The board had put its station in the middle of the map.
    const map = (await page.locator(".sf-map").boundingBox())!;
    for (const [dx, dy] of [[0, 0], [0, 12], [0, -12], [12, 0], [-12, 0]] as const) await page.touchscreen.tap(map.x + map.width / 2 + dx, map.y + map.height / 2 + dy);
    await expect(shown).toBeHidden();
  }
});

test("a ride stays on its train as it moves, and says when that train is gone", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const ahead = { ...train };
  const fleet = [ahead, { ...train, id: "muni:2011", x: 953, y: 425 }];
  await page.clock.install();
  await openCity(page, fleet);
  const poll = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await openBoard(page, "Church");
  await page.locator(".sf-stop .dep").first().tap();
  const card = page.getByRole("dialog");
  const stops = card.locator(".vc-stops li .vc-name");
  await expect(stops).toHaveCount(5);
  const [first, second, , last] = await stops.allInnerTexts();
  await card.getByRole("button", { name: new RegExp(`^Ride to ${last}, `) }).tap();
  await expect(start(page)).toHaveText(first!);
  // Past its next stop, while the train behind has yet to reach it.
  Object.assign(ahead, { x: 800, y: 538 });
  await poll();
  await expect(start(page)).toHaveText(second!);
  await expect(destination(page)).toHaveText(last!);
  await page.getByRole("button", { name: "Other trips" }).tap();
  // The ride's own train is still the one chosen.
  await expect(page.locator(".sf-option.open")).toHaveCount(1);
  await expect(page.locator(".sf-option.open .sf-pick")).toHaveAttribute("aria-label", new RegExp(`K leaves .* from ${second}`));
  await page.getByRole("button", { name: "Close trip planner" }).tap();

  await openBoard(page, "Church");
  await page.locator(".sf-stop .dep").first().tap();
  await card.getByRole("button", { name: new RegExp(`^Ride to ${last}, `) }).tap();
  await expect(liveTime(page)).toBeVisible();
  // One report without it, then it is back.
  fleet.shift();
  const answered = page.waitForResponse("**/api/sf-vehicles?buses=1");
  await poll();
  await answered;
  await expect(liveTime(page)).toBeVisible();
  await expect(page.locator(".sf-note")).toBeHidden();
  // Its last estimate is not called live for long: here it stays away for the first minute of guidance.
  await page.getByRole("button", { name: "Start this trip" }).tap();
  await expect(page.locator(".sf-guide")).toContainText("Live");
  await page.clock.fastForward(61_000);
  await expect(page.locator(".sf-guide")).toContainText("Updating…");
  await poll();
  await page.getByRole("button", { name: "Back", exact: true }).tap();
  await expect(updating(page)).toHaveText("Updating…");
  await expect(liveTime(page)).toHaveCount(0);
  // Muni's positions are asked for every 150 s, so one bad answer keeps it away this long.
  await page.clock.fastForward(160_000);
  await expect(page.locator(".sf-note")).toBeHidden();
  await expect(destination(page)).toHaveText(last!);
  await expect(page.locator(".sf-option")).toHaveCount(1);
  await page.clock.fastForward(180_000);
  await expect(page.locator(".sf-note")).toHaveText(`That train can no longer take you to ${last}.`);
  // Clear of the buttons over the map.
  const note = (await page.locator(".sf-note").boundingBox())!;
  const float = (await page.locator(".float").boundingBox())!;
  expect(note.x + note.width).toBeLessThan(float.x);
  await expect(page.locator(".sf-option").first()).toBeVisible();
});

test("a ride waits out a long loss of signal", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install();
  await openCity(page, [train]);
  const card = await openCard(page, "K");
  // One stop, which the train is soon estimated to have reached.
  await card.getByRole("button", { name: /^Ride to / }).first().tap();
  await expect(liveTime(page)).toBeVisible();
  await page.route("**/api/sf-vehicles?buses=1", r => r.abort());
  // Past the three minutes a report is good for, then past the wait for a missing train.
  for (let i = 0; i < 9; i++) {
    const failed = page.waitForEvent("requestfailed", r => r.url().includes("sf-vehicles"));
    await page.clock.fastForward(31_000);
    await failed;
    if (i === 2) await expect(updating(page)).toHaveText("Updating…");
  }
  await expect(updating(page)).toHaveText("Updating…");
  await expect(liveTime(page)).toHaveCount(0);
  await expect(page.locator(".sf-option")).toHaveCount(1);
  await expect(page.locator(".sf-note")).toBeHidden();
});

test("a short ride waits for a new report, not an estimate, to say its train has passed", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install();
  const fleet = [{ ...train }];
  await openCity(page, fleet);
  const card = await openCard(page, "K");
  const second = await card.locator(".vc-stops li .vc-name").nth(1).innerText();
  await card.getByRole("button", { name: new RegExp(`^Ride to ${second}, `) }).tap();
  const note = page.locator(".sf-note");
  const pass = async (ms: number) => {
    const answered = page.waitForResponse("**/api/sf-vehicles?buses=1");
    await page.clock.fastForward(ms);
    await answered;
  };
  // The same report from every poll, until it is too old to use.
  for (let i = 0; i < 7; i++) {
    await pass(31_000);
    await expect(destination(page)).toHaveText(second);
    await expect(note).toBeHidden();
  }
  await expect(updating(page)).toHaveText("Updating…");
  // Time with the page hidden doesn't count towards the wait.
  const hide = (hidden: boolean) => page.evaluate(value => {
    Object.defineProperty(document, "hidden", { configurable: true, value });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
  await hide(true);
  await page.clock.fastForward(400_000);
  const answered = page.waitForResponse("**/api/sf-vehicles?buses=1");
  await hide(false);
  await answered;
  await expect(destination(page)).toHaveText(second);
  await expect(note).toBeHidden();
  Object.assign(fleet[0]!, { x: 800, y: 538, time: time + 617 });
  await pass(31_000);
  await expect(note).toHaveText(`That train’s next stop is ${second}.`);
});

test("a ride whose train is about to reach the destination says so", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const ahead = { ...train };
  await openCity(page, [ahead]);
  const card = await openCard(page, "K");
  const second = await card.locator(".vc-stops li .vc-name").nth(1).innerText();
  await card.getByRole("button", { name: new RegExp(`^Ride to ${second}, `) }).tap();
  await expect(destination(page)).toHaveText(second);
  await expect(page.locator(".sf-option")).toHaveCount(1);
  Object.assign(ahead, { x: 800, y: 538 });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.locator(".sf-note")).toHaveText(`That train’s next stop is ${second}.`);
  await expect(page.locator(".sf-option").first()).toBeVisible();
});

test("the map follows a vehicle until it is moved by hand", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const vehicle = { ...train };
  await withZoomButtons(page);
  await openCity(page, [vehicle]);
  const card = await openCard(page, "K");
  const follow = card.getByRole("button", { name: /follow/i });
  const box = (await page.locator(".sf-map").boundingBox())!;
  const away = async () => {
    const p = (await at(page, "K"))!;
    return Math.hypot(p.x - box.width / 2, p.y - await aboveCard(page));
  };
  await expect(follow).toHaveText("Stop following");
  await expect.poll(away).toBeLessThan(12);
  // The card opens at the middle height, which leaves the rest of the screen to the map, with its last button in sight.
  expect((await card.boundingBox())!.height).toBeLessThanOrEqual(Math.round(box.height * 0.54));
  await expect(follow).toBeInViewport({ ratio: 1 });

  const zoom = page.getByRole("button", { name: "Zoom in", exact: true });
  for (let i = 0; i < 2; i++) await zoom.tap();
  Object.assign(vehicle, { x: 820, y: 524 });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(away).toBeLessThan(12);
  await expect(follow).toHaveText("Stop following");

  await page.mouse.move(200, 330);
  await page.mouse.down();
  await page.mouse.move(120, 330, { steps: 4 });
  await page.mouse.up();
  await expect(follow).toHaveText("Follow on the map");
  await expect.poll(away).toBeGreaterThan(50);
  await follow.tap();
  await expect(follow).toHaveText("Stop following");
  await expect.poll(away).toBeLessThan(12);
});

test("departures nearby that load behind a vehicle's card leave the map to it", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "permissions", { value: { query: async () => ({ state: "granted" }) } });
    Object.defineProperty(navigator, "geolocation", { value: {
      watchPosition: (done: PositionCallback) => {
        Object.assign(window, { fix: () => done({ coords: { latitude: 37.7675, longitude: -122.431 } } as GeolocationPosition) });
        return 1;
      },
      clearWatch: () => {},
    } });
  });
  await openCity(page, [{ ...train }]);
  await openCard(page, "K");
  const box = (await page.locator(".sf-map").boundingBox())!;
  const away = async () => {
    const p = (await at(page, "K"))!;
    return Math.hypot(p.x - box.width / 2, p.y - await aboveCard(page));
  };
  await expect.poll(away).toBeLessThan(12);
  await page.evaluate(() => (window as unknown as { fix(): void }).fix());
  // The list is in, under the card.
  await expect(page.locator(".sf-near")).toHaveAttribute("data-view", "list");
  // The next poll places the map again.
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(away).toBeLessThan(12);
  await page.locator(".sf .vc-close").tap();
  await expect(page.locator('.sf-near[data-view="list"]')).toBeVisible();
});

test("a bus's stops are found on the map, not ridden to", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await withZoomButtons(page);
  // At 20th Street, near the middle of what the map opens on.
  await openCity(page, [{ id: "muni:14", mode: "bus", line: "14", x: 862.38, y: 621.14, angle: 354, direction: 1, time }]);
  const zoom = page.getByRole("button", { name: "Zoom in", exact: true });
  for (let i = 0; i < 4; i++) await zoom.tap();
  const card = await openCard(page, "14");
  await expect(card).toHaveAccessibleName("14 Mission");
  await expect(card).toContainText("Tap one to find it on the map");
  await expect(card.getByRole("button", { name: /^Ride to/ })).toHaveCount(0);
  await card.getByRole("button", { name: /^Find .+ on the map, / }).nth(3).tap();
  await expect(card).toBeVisible();
  await expect(card.getByRole("button", { name: "Follow on the map", exact: true })).toBeVisible();
});

test("closing a card opened from a station's board goes back to it with the direction kept", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openCity(page, [train, { ...train, id: "muni:2011", line: "M", x: 732, y: 586, angle: 57, destination: "Embarcadero" }]);
  await openBoard(page, "Church");
  const board = page.locator(".sf-stop");
  const rows = board.locator(".dep");
  await expect(rows).toHaveCount(2);
  const outbound = board.getByRole("group", { name: "Direction" }).getByRole("button", { name: "Outbound" });
  await outbound.tap();
  await expect(rows).toHaveCount(1);
  for (const close of [() => page.keyboard.press("Escape"), () => page.getByRole("dialog").getByLabel("Close").tap()]) {
    await rows.tap();
    await expect(page.getByRole("dialog")).toHaveAccessibleName("K Muni Metro");
    await close();
    await expect(board.locator("h2")).toHaveText("Church");
    await expect(outbound).toHaveAttribute("aria-pressed", "true");
    await expect(rows).toHaveCount(1);
    await expect(rows).toBeFocused();
  }
  // Opened from the map, a card just closes.
  await board.getByRole("button", { name: "Close stop details" }).tap();
  await openCard(page, "K");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(board).toBeHidden();
});

test("the trains behind stay scrolled through a poll, and their cards close to the same board", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const path = network.rail.routes.find((r: { line: string }) => r.line === "K").paths[0] as [number, number][];
  const lead = path.findIndex(([x]) => x < 861);
  const fleet = [train, ...Array.from({ length: 9 }, (_, i) => {
    const [[x, y], [x2, y2]] = path.slice(lead - 3 * (i + 1)) as [[number, number], [number, number]];
    return { ...train, id: `muni:30${i}`, x, y, angle: (Math.atan2(x2 - x, y - y2) * 180 / Math.PI + 360) % 360 };
  })];
  await openCity(page, fleet);
  await openBoard(page, "Church");
  const board = page.locator(".sf-stop");
  await board.locator(".dep").first().tap();
  const card = page.getByRole("dialog");
  const row = card.locator(".vc-behind");
  await expect(row).toContainText("9 behind it");
  await row.evaluate(e => e.scrollLeft = 90);
  fleet.pop();
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(row).toContainText("8 behind it");
  expect(await row.evaluate(e => e.scrollLeft)).toBe(90);
  await row.getByRole("button", { name: "Vehicle 3 behind it" }).tap();
  await expect(row).toContainText("5 behind it");
  await page.keyboard.press("Escape");
  await expect(board.locator("h2")).toHaveText("Church");
});
