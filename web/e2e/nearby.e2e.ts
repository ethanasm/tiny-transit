import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { packTimes, stopsKey } from "../../shared/src/city-bus-times";
import { closeMapMenu, expect, openMapMenu, openPart, searchBox, showMap, test, withZoomButtons, zoomAllOut } from "./page";

const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));
const now: number = snapshot.generatedAt;
const train = (id: string, line: string, destination: string, direction: number, stops: Record<string, number>) => ({
  id, line, x: 543, y: 685, angle: 55, time: now, direction, destination,
  stops: Object.fromEntries(Object.entries(stops).map(([name, s]) => [name, now + s])),
});
const fleet = [
  train("m1", "M", "Embarcadero Station", 1, { Church: 690, Embarcadero: 1500 }),
  train("m2", "M", "Embarcadero Station", 1, { Church: 1290, Embarcadero: 2100 }),
  train("k", "K", "Embarcadero Station", 1, { Church: 20, Embarcadero: 900 }),
];
const near = (page: Page) => page.getByRole("region", { name: "Departures near you" });

async function open(page: Page, vehicles: unknown[] = fleet, upcoming: unknown[] = []) {
  await page.route("**/api/snapshot", r => r.fulfill({ json: snapshot }));
  await page.route("**/api/sf-vehicles?buses=1", r => r.fulfill({ json: { vehicles, upcoming } }));
  await page.goto("/");
  await expect(page.locator(".sf-status")).toBeHidden();
}

test("All SF opens on what leaves nearby and when to set off, once the page may see the location", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.7675, longitude: -122.431 });
  await open(page);
  const row = near(page).locator(".dep");
  await expect(row).toHaveCount(1);
  await expect(near(page).locator("h3")).toHaveText(/^Church \d min walk$/);
  await expect(row).toContainText("Embarcadero");
  await expect(row).toContainText("Arrives in 11, 21 min");
  const walk = Number((await near(page).locator("h3").innerText()).match(/(\d+) min/)![1]);
  await expect(near(page).locator(".list-head")).toContainText("Leave in");
  await expect(row.locator(".when")).toHaveText(`${11 - walk - 1}min`);
  await expect(row).toHaveAccessibleName(`Muni M, Embarcadero, Muni Metro: leave in ${11 - walk - 1} minutes, arrives in 11, 21 minutes.`);
  // The board of that stop, the way the row goes, and back.
  await row.tap();
  await expect(page.locator(".sf-stop h2")).toHaveText("Church");
  await expect(page.locator(".sf-stop")).toContainText(`${walk} min walk from you`);
  await expect(page.getByRole("group", { name: "Direction" }).getByRole("button", { name: "Downtown" })).toHaveAttribute("aria-pressed", "true");
  await expect(near(page)).toBeHidden();
  await page.getByRole("button", { name: "Close stop details" }).tap();
  await expect(row).toBeVisible();
  await expect(row).toBeFocused();
});

test("the page asks for the location only once the rider wants the departures", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "permissions", { value: { query: async () => ({ state: "prompt" }) } });
    Object.defineProperty(navigator, "geolocation", { value: {
      watchPosition: (done: PositionCallback) => {
        document.body.dataset.asked = "yes";
        setTimeout(() => done({ coords: { latitude: 37.7675, longitude: -122.431 } } as GeolocationPosition));
        return 1;
      },
      clearWatch: () => {},
    } });
  });
  await open(page);
  const use = near(page).getByRole("button", { name: "Use my location" });
  await expect(use).toBeVisible();
  await expect(page.locator("body")).not.toHaveAttribute("data-asked", "yes");
  await use.tap();
  await expect(near(page).locator(".dep")).toHaveCount(1);
});

test("says so when nothing can be caught nearby, and where to look from outside the city", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.7675, longitude: -122.431 });
  await open(page, []);
  await expect(near(page)).toContainText("Nothing to catch nearby right now.");
  await context.setGeolocation({ latitude: 37.8044, longitude: -122.2712 });
  await expect(near(page)).toContainText("You’re outside San Francisco. Move the map to look around.");
  await expect(near(page).getByText("Nothing to catch")).toHaveCount(0);
  await expect(near(page).getByRole("button")).toHaveCount(0);
});

/** A page whose location is answered only when the test says so. */
async function holdLocation(page: Page, state: PermissionState) {
  await page.addInitScript((state) => {
    const waiting: PositionCallback[] = [], failing: PositionErrorCallback[] = [];
    Object.defineProperty(navigator, "permissions", { value: { query: async () => ({ state }) } });
    Object.defineProperty(navigator, "geolocation", { value: {
      watchPosition: (done: PositionCallback, fail: PositionErrorCallback) => {
        failing.push(fail);
        return waiting.push(done);
      },
      clearWatch: () => { waiting.length = failing.length = 0; },
    } });
    Object.assign(window, { lose: (code: number) => [...failing].forEach(fail => fail({ code } as GeolocationPositionError)), fix: (latitude: number, longitude: number) =>
      waiting.forEach(done => done({ coords: { latitude, longitude } } as GeolocationPosition)) });
  }, state);
}
const fix = (page: Page, lat = 37.7675, lon = -122.431) =>
  page.evaluate(([a, b]) => (window as unknown as { fix(a: number, b: number): void }).fix(a!, b!), [lat, lon]);
/** The browser reports an error: 1 for no permission, 2 for no position and 3 for none in time. */
const lose = (page: Page, code: number) =>
  page.evaluate(c => (window as unknown as { lose(c: number): void }).lose(c), code);
async function hide(page: Page, hidden: boolean) {
  await page.evaluate((hidden) => {
    Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
}

test("leaving the page while it looks for the location brings the offer back, not an endless wait", async ({ page }) => {
  await holdLocation(page, "prompt");
  await open(page);
  await near(page).getByRole("button", { name: "Use my location" }).tap();
  await expect(near(page)).toContainText("Finding your location…");
  await hide(page, true);
  await hide(page, false);
  await expect(near(page).getByRole("button", { name: "Use my location" })).toBeVisible();
});

test("a small move leaves the rows alone", async ({ page }) => {
  await holdLocation(page, "granted");
  await open(page);
  await expect(near(page)).toContainText("Finding your location…");
  await fix(page);
  const row = near(page).locator(".dep");
  await expect(row).toHaveCount(1);
  await row.evaluate(e => { e.dataset.kept = "yes"; });
  await fix(page, 37.76751, -122.43101);
  await expect(row).toHaveAttribute("data-kept", "yes");
});

test("buses near the rider are listed too, and their stop has a board of its own", async ({ page, context }) => {
  const { routes } = JSON.parse(readFileSync(new URL("../public/sf/bus.json", import.meta.url), "utf8"));
  const { stops } = routes.find((r: { line: string }) => r.line === "38R");
  const at = (name: string, direction: number) => stops.findIndex((s: { name: string; direction: number }) => s.name === name && s.direction === direction);
  const bus = (id: string, direction: number, seconds: number, destination: string) => ({
    id, line: "38R", mode: "bus", x: 300, y: 453, angle: direction ? 90 : 270, time: now, direction, destination,
    due: packTimes(stopsKey(stops), [{ index: at("Geary Blvd & 20th Ave", direction), at: now + seconds }], true),
  });
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.78, longitude: -122.48 });
  await open(page, [bus("in", 1, 630, "Transit Center"), bus("out", 0, 930, "48th Avenue")]);
  await expect(near(page).locator("h3")).toHaveText(/^Geary Blvd & 20th Ave \d min walk$/);
  await expect(near(page).locator(".dep")).toHaveCount(2);
  await expect(near(page).locator(".dep").first()).toContainText("Arrives in 10 min");
  await near(page).locator(".dep").first().tap();
  const board = page.locator(".sf-stop");
  await expect(board.locator("h2")).toHaveText("Geary Blvd & 20th Ave");
  await expect(board.locator(".dep")).toHaveCount(1);
  await page.getByRole("group", { name: "Direction" }).getByRole("button", { name: "Outbound" }).tap();
  await expect(board.locator(".dep")).toContainText("48th Avenue");
  await expect(board.locator(".dep .when")).toHaveText("15min");
  // Nothing coming the other way.
  await page.route("**/api/sf-vehicles?buses=1", r => r.fulfill({ json: { vehicles: [] } }));
  await expect(board).toContainText("No buses are on their way here right now.", { timeout: 25_000 });
});

test("the list waits for the bus routes, and says so when they can't be had", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.78, longitude: -122.48 });
  let fail = () => {};
  const asked = new Promise<void>(done => { fail = done; });
  await page.route("**/sf/bus.json", async r => { await asked; await r.fulfill({ status: 500 }); });
  await open(page, []);
  await expect(near(page)).toContainText("Loading departures…");
  fail();
  await expect(near(page)).toContainText("Bus times couldn’t be loaded.");
});

test("one failed location update keeps the list, and later ones are still heard", async ({ page }) => {
  await holdLocation(page, "granted");
  await open(page);
  await expect(near(page)).toContainText("Finding your location…");
  await fix(page);
  await expect(near(page).locator(".dep")).toHaveCount(1);
  await lose(page, 3);
  await lose(page, 2);
  await expect(near(page).locator("h3")).toHaveText(/^Church/);
  await fix(page, 37.7631, -122.4576);
  await expect(near(page).getByText(/^Church \d+ min walk$/)).toBeHidden();
});

test("a location that comes after a failed first try brings the list, and losing permission says so", async ({ page }) => {
  await holdLocation(page, "granted");
  await open(page);
  await expect(near(page)).toContainText("Finding your location…");
  await lose(page, 3);
  await expect(near(page)).toContainText("Can’t find your location yet. Still trying…");
  await fix(page);
  await expect(near(page).locator(".dep")).toHaveCount(1);
  await lose(page, 1);
  await expect(near(page).locator(".dep")).toHaveCount(0);
  await expect(near(page)).toContainText("Location is off. Move the map to see what’s leaving there.");
  await expect(page.locator(".sf-note")).toHaveText("Location is off. Choose a starting point.");
});

for (const state of ["granted", "prompt"] as const) {
  test(`coming back after a failed first try starts afresh, with permission ${state}`, async ({ page }) => {
    await holdLocation(page, state);
    await open(page);
    const ask = near(page).getByRole("button", { name: "Use my location" });
    if (state === "prompt") await ask.tap();
    await expect(near(page)).toContainText("Finding your location…");
    await lose(page, 2);
    await expect(near(page)).toContainText("Still trying…");
    await hide(page, true);
    await hide(page, false);
    if (state === "prompt") await ask.tap();
    await expect(near(page)).toContainText("Finding your location…");
    await fix(page);
    await expect(near(page).locator(".dep")).toHaveCount(1);
  });
}

test("a failed first try can be tried again with the location button", async ({ page }) => {
  await holdLocation(page, "granted");
  await open(page);
  await expect(near(page)).toContainText("Finding your location…");
  await lose(page, 3);
  await page.getByRole("button", { name: "Show my location" }).tap();
  await expect(page.locator(".sf-note")).toHaveText("Finding your location…");
  await expect(near(page)).toContainText("Finding your location…");
  await fix(page);
  await expect(near(page).locator(".dep")).toHaveCount(1);
});

for (const [size, viewport] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 800 }]] as const) {
  test(`the map stays with the rider while the list is open, on a ${size}`, async ({ page, context }) => {
    await page.setViewportSize(viewport);
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({ latitude: 37.7675, longitude: -122.431 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    // A train that has stopped a little west of Church, clear of the rider.
    await open(page, [...fleet, { ...train("k2", "K", "Balboa Park", 0, { "Balboa Park": 1500 }), x: 733, y: 576, angle: 237 }]);
    await expect(near(page).locator(".dep").first()).toBeVisible();
    // Where the blue dot is: the left, right and bottom edges of its colour. A label can cover its top.
    const dot = () => page.locator(".sf-stops").evaluate((c: HTMLCanvasElement) => {
      const { data } = c.getContext("2d")!.getImageData(0, 0, c.width, c.height);
      let left = Infinity, right = -Infinity, bottom = -Infinity;
      for (let i = 0; i < data.length; i += 4) {
        if (Math.abs(data[i]! - 33) > 6 || Math.abs(data[i + 1]! - 122) > 6 || Math.abs(data[i + 2]! - 255) > 6) continue;
        const x = i / 4 % c.width;
        left = Math.min(left, x);
        right = Math.max(right, x);
        bottom = Math.floor(i / 4 / c.width);
      }
      return right < 0 ? "" : [left, right, bottom].map(n => Math.round(n / devicePixelRatio / 3)).join();
    });
    await expect.poll(dot).not.toBe("");
    const before = await dot();
    const same = () => expect.poll(dot).toBe(before);
    // Switching a service off or on again leaves it there, also one that empties the list, and so does the menu.
    for (const [service, rows] of [["BART", 1], ["BART", 1], ["Muni Metro", 0], ["Muni Metro", 1]] as const) {
      await (await openMapMenu(page)).getByRole("switch", { name: service, exact: true }).click();
      await closeMapMenu(page);
      await expect(near(page).locator(".dep")).toHaveCount(rows);
      await page.waitForTimeout(150);
      await same();
    }
    // Nor does a tap where there is nothing move it.
    const box = (await page.locator(".sf-stops").boundingBox())!;
    const [left, right, bottom] = before.split(",").map(n => Number(n) * 3) as [number, number, number];
    const x = box.x + (left + right) / 2, y = box.y + bottom - 18;
    await page.mouse.click(x - 60, y - 75);
    await page.waitForTimeout(150);
    await same();
    // A board opened from the map goes to its station, and closing it leaves the map there.
    await page.mouse.click(x + 48, y + 3);
    await expect(page.locator(".sf-stop h2")).toHaveText("Church");
    await expect.poll(dot).not.toBe(before);
    // The dot from the middle of the open part of the map, whose size goes with the panel's.
    const fromMiddle = async () => {
      const [l, r, b] = (await dot()).split(",").map(n => Number(n) * 3) as [number, number, number];
      const middle = await openPart(page);
      return { x: (l + r) / 2 - middle.x, y: b - middle.y };
    };
    const apart = (p: { x: number; y: number }, q: { x: number; y: number }) => Math.hypot(p.x - q.x, p.y - q.y);
    const there = await fromMiddle();
    await page.getByRole("button", { name: "Close stop details" }).click();
    // The list is now about the station that the map is on.
    const list = page.getByRole("region", { name: "Departures near Church" });
    await expect(list).toBeVisible();
    await page.waitForTimeout(150);
    expect(apart(await fromMiddle(), there)).toBeLessThan(5);
    // A vehicle's card takes the map to the vehicle, and closing it leaves the map there too.
    const [a, b, c] = (await dot()).split(",").map(n => Number(n) * 3) as [number, number, number];
    await page.mouse.click(box.x + (a + b) / 2 - (768 - 733) * 3, box.y + c - 18 + (576 - 556) * 3);
    const card = page.getByRole("dialog");
    await expect(card).toHaveAccessibleName("K Muni Metro");
    await page.waitForTimeout(300);
    const followed = await fromMiddle();
    expect(apart(followed, there)).toBeGreaterThan(50);
    await page.keyboard.press("Escape");
    await expect(card).toBeHidden();
    await expect(page.locator(".sf-near")).toBeVisible();
    await page.waitForTimeout(150);
    expect(apart(await fromMiddle(), followed)).toBeLessThan(5);
  });
}

test("BART trains that aren't on the map yet are on the board, as plain rows", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.793, longitude: -122.3965 });
  const bart = (id: string, destination: string, s: number) => ({
    id: `bart:${id}`, line: "Yellow", direction: 0, destination, time: now, stops: { Montgomery: now + s - 60, Embarcadero: now + s },
  });
  await open(page, [], [bart("1", "Antioch", 930), bart("2", "Antioch", 2130)]);
  const row = near(page).locator(".dep");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Antioch");
  await row.tap();
  const board = page.locator(".sf-stop");
  await expect(board.locator("h2")).toHaveText("Embarcadero");
  await expect(board.locator(".dep")).toContainText("Then 35 min, estimated");
  await expect(board.getByRole("button", { name: /Antioch/ })).toHaveCount(0);
});

test("a later error doesn't hide that the rider is outside the city", async ({ page }) => {
  await holdLocation(page, "prompt");
  await open(page);
  await near(page).getByRole("button", { name: "Use my location" }).tap();
  await fix(page, 37.8044, -122.2712);
  await expect(page.locator(".sf-note")).toHaveText(/^Outside San Francisco/);
  await lose(page, 3);
  await page.getByRole("button", { name: "Show my location" }).tap();
  await expect(page.locator(".sf-note")).toHaveText(/^Outside San Francisco/);
});

const title = (page: Page) => page.locator(".sf-near h2");
/** Drag the map by so many CSS px, slowly enough that it is no tap. */
async function drag(page: Page, dx: number, dy: number) {
  const box = (await page.locator(".sf-map").boundingBox())!;
  const x = box.x + box.width * 0.6, y = box.y + 150;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await page.mouse.up();
}

test("the list follows the map to where the rider looks, and one tap brings it back to them", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  // West of the train's stop, too far to walk there.
  await context.setGeolocation({ latitude: 37.7631, longitude: -122.4576 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await withZoomButtons(page);
  await open(page);
  await expect(title(page)).toHaveText("Leaving near you");
  // Filled in while the map is on the rider.
  const back = page.getByRole("button", { name: "Show my location" });
  await expect(back).toHaveAttribute("aria-pressed", "true");
  // A nudge is still where the rider is.
  await drag(page, -20, 0);
  await page.waitForTimeout(400);
  await expect(title(page)).toHaveText("Leaving near you");
  // Church is about 199 units to the east, at three pixels each.
  await drag(page, -200, 30);
  await drag(page, -200, 30);
  await drag(page, -180, 0);
  await expect(title(page)).toHaveText(/^Leaving near (?!you)/);
  await expect(back).toHaveAttribute("aria-pressed", "false");
  const list = page.locator(".sf-near");
  await expect(list.locator("h3", { hasText: /^Church$/ })).toBeVisible();
  // When it goes, even a train that is about to, and nothing about setting off or walking.
  await expect(list).not.toContainText(/Leave (in|now)|walk/);
  await expect(list.locator(".list-head").first()).toContainText("Arrives in");
  await expect(list.locator(".dep .when").first()).toHaveText(/^(Now|\d+min)$/);
  // A board opened from the list closes to the same place.
  const name = await title(page).innerText();
  await list.locator(".dep").first().tap();
  await expect(page.locator(".sf-stop h2")).toHaveText("Church");
  await page.getByRole("button", { name: "Close stop details" }).tap();
  await page.waitForTimeout(400);
  await expect(title(page)).toHaveText(name);
  // Zooming with the buttons keeps the place.
  await page.getByRole("button", { name: "Zoom in" }).tap();
  await page.waitForTimeout(400);
  await expect(title(page)).toHaveText(name);
  await back.tap();
  await expect(title(page)).toHaveText("Leaving near you");
  await expect(back).toHaveAttribute("aria-pressed", "true");
  await page.waitForTimeout(400);
  await expect(title(page)).toHaveText("Leaving near you");
});

test("moving the map lists what leaves there without a location too", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.8044, longitude: -122.2712 });
  await open(page);
  await expect(page.locator(".sf-near")).toContainText("You’re outside San Francisco. Move the map to look around.");
  await drag(page, 60, 0);
  await expect(title(page)).toHaveText(/^Leaving near (?!you)/);
  await expect(page.locator(".sf-near .dep").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Show my location" })).toHaveAttribute("aria-pressed", "false");
});

/** Where the rider's dot is from the ring, in CSS px. */
const off = (page: Page) => page.locator(".sf-stops").evaluate((c: HTMLCanvasElement) => {
  const { data } = c.getContext("2d")!.getImageData(0, 0, c.width, c.height);
  let left = Infinity, right = -Infinity, bottom = -Infinity;
  for (let i = 0; i < data.length; i += 4) {
    if (Math.abs(data[i]! - 33) > 6 || Math.abs(data[i + 1]! - 122) > 6 || Math.abs(data[i + 2]! - 255) > 6) continue;
    const x = i / 4 % c.width;
    left = Math.min(left, x);
    right = Math.max(right, x);
    bottom = Math.floor(i / 4 / c.width);
  }
  const aim = document.querySelector<HTMLElement>(".sf-aim")!, scale = c.width / c.clientWidth;
  // The colour ends 18 pixels below the dot's middle.
  return Math.hypot((left + right) / 2 / scale - aim.offsetLeft, bottom / scale - 18 - (aim.offsetTop - c.offsetTop));
});

test("the list and the map stay on the same place through everything else", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.7675, longitude: -122.431 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await withZoomButtons(page);
  await open(page);
  const same = async () => {
    await page.waitForTimeout(500);
    await expect(title(page)).toHaveText("Leaving near you");
    await expect.poll(() => off(page)).toBeLessThan(5);
  };
  await same();
  // The other map and back.
  await showMap(page, "Market Street");
  await showMap(page, "All of San Francisco");
  await same();
  // Another tab, twice.
  for (let i = 0; i < 2; i++) {
    await hide(page, true);
    await hide(page, false);
    await same();
  }
  // Turned on its side and back, and a toolbar's height less.
  for (const size of [{ width: 844, height: 390 }, { width: 390, height: 844 }, { width: 390, height: 760 }]) {
    await page.setViewportSize(size);
    await same();
  }
  // A trip and back.
  await page.locator(".sf-where:visible").tap();
  await searchBox(page).getByRole("button", { name: "Ferry Building", exact: true }).tap();
  await expect(page.locator(".sf-trip")).toBeVisible();
  await page.getByRole("button", { name: "Close trip planner" }).tap();
  await same();
  // The whole city, then in again on the place that the list is about.
  const zoomIn = async () => { for (let i = 0; i < 5; i++) await page.getByRole("button", { name: "Zoom in" }).tap(); };
  await zoomAllOut(page);
  await zoomIn();
  await same();
  // The same for a place that the map was moved to. Its ring hides with the whole city in view.
  await drag(page, -120, 20);
  await expect(title(page)).toHaveText(/^Leaving near (?!you)/);
  const name = await title(page).innerText();
  const ring = page.locator(".sf-aim.on");
  await expect(ring).toHaveCount(1);
  const away = await off(page);
  const kept = async () => {
    await page.waitForTimeout(500);
    await expect(title(page)).toHaveText(name);
    await expect(ring).toHaveCount(1);
    await expect.poll(async () => Math.abs(await off(page) - away)).toBeLessThan(5);
  };
  // Turned in the background.
  await hide(page, true);
  await page.setViewportSize({ width: 844, height: 390 });
  await hide(page, false);
  await kept();
  await page.setViewportSize({ width: 390, height: 760 });
  await kept();
  await zoomAllOut(page);
  await expect(ring).toHaveCount(0);
  await expect(title(page)).toHaveText(name);
  // A browser's toolbar coming or going meanwhile changes nothing.
  await page.setViewportSize({ width: 390, height: 844 });
  await zoomIn();
  await page.waitForTimeout(500);
  await expect(title(page)).toHaveText(name);
  await expect(ring).toHaveCount(1);
  // As far off again at the same scale: five steps in from the whole city, with and without the change of size.
  const far = await off(page);
  await zoomAllOut(page);
  await zoomIn();
  await expect.poll(async () => Math.abs(await off(page) - far)).toBeLessThan(5);
  await page.getByRole("button", { name: "Show my location" }).tap();
  await same();
});

test("a trip closed as soon as it shows leaves the list where it was", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.7675, longitude: -122.431 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  await expect(title(page)).toHaveText("Leaving near you");
  await page.locator(".sf-where:visible").tap();
  // From within the page, as a tap from here can take longer than the map takes to count as at rest.
  await searchBox(page).getByRole("button", { name: "Ferry Building", exact: true }).evaluate(async (choose: HTMLElement) => {
    choose.click();
    let close;
    while (!(close = document.querySelector<HTMLElement>(".sf-trip:not([hidden]) [aria-label='Close trip planner']"))) await new Promise(requestAnimationFrame);
    // Long enough for the map to take its size beside the trip.
    await new Promise(r => setTimeout(r, 50));
    close.click();
  });
  await page.waitForTimeout(500);
  await expect(title(page)).toHaveText("Leaving near you");
  await expect.poll(() => off(page)).toBeLessThan(5);
});
