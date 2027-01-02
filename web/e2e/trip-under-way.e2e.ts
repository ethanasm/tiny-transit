// A trip under way on the signed-in home behind /?home=new. Nothing starts one yet, so these put a recorded one where
// the page keeps it: the 22 from Fillmore & Haight, then BART to Balboa Park.
import { readFileSync } from "node:fs";
import { type Page, expect, test } from "@playwright/test";

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const recording = read("../public/demo/sf.json"), [frame] = recording.frames, recorded = read("./active-trip.json");
const [, bus, , train] = recorded.trip.legs;
/** Where the 22 takes the rider on and lets them off, as the Worker names a stop that it skips: by its place in the line's list. */
const stops: { name: string; x: number; y: number }[] = read("../public/sf/bus.json").routes.find((r: { line: string }) => r.line === "22").stops;
const [getOn, getOff] = [[bus.from, bus.path[0], bus.startAt], [bus.to, bus.path.at(-1), bus.endAt]].map(([stop, p, at]) => {
  const far = (s: { x: number; y: number }) => Math.hypot(s.x - p.x, s.y - p.y);
  return { stop, at: at - 120, index: stops.reduce((best, s, i) => s.name === stop && (best < 0 || far(s) < far(stops[best]!)) ? i : best, -1) };
});

/** `late` holds the rider's own 22 up by that many seconds. `feed` can be changed while the page is open. */
async function open(page: Page, { trip = recorded as object | null, late = 0, view = "trip" }: { trip?: object | null; late?: number; view?: "trip" | "home" } = {}) {
  const feed = { up: true, late, canceled: false, told: true, skips: [] as unknown[] }, began = Date.now(), now = () => recording.recordedAt + 5 + Math.floor((Date.now() - began) / 1000);
  const since = () => now() - recording.recordedAt - 5;
  await page.route("**/api/account", (r) => r.fulfill({ json: { signedIn: true, access: true, free: true, identities: [], subscriptions: [] } }));
  await page.route("**/api/sf-vehicles?buses=1", (r) => feed.up ? r.fulfill({ headers: { date: new Date(now() * 1000).toUTCString() }, json: {
    vehicles: frame.changed.map((v: { id: string; time: number; due?: number[] }) => ({ ...v, time: v.time + since(), ...(v.id === bus.vehicleId && { due: v.due!.map((n, i) => i === 2 ? n + feed.late : n) }) })),
    upcoming: frame.upcoming.filter((v: { id: string }) => !feed.canceled || v.id !== train.vehicleId), stale: { muni: false, bart: false },
  } }) : r.abort());
  await page.route("**/api/public/service", (r) => feed.up && feed.told ? r.fulfill({ json: {
    generatedAt: now(), notices: { muni: { time: now(), known: true, items: [] }, bart: { time: now(), known: true, items: [] } }, elevators: { time: now(), known: true, text: "", stations: [] },
    trips: { time: now(), known: true, cancelled: [], skipping: feed.skips.length ? [{ tripId: "1", serviceDay: "20261230", line: "22", direction: 0, vehicle: bus.vehicleId, stops: feed.skips }] : [] },
    trains: { time: now(), known: true, cancelled: feed.canceled ? [{ station: "16TH", sign: "Daly City", line: "Green", direction: 1, time: train.startAt }] : [] },
  } }) : r.abort());
  await page.addInitScript((trip) => {
    if (sessionStorage.getItem("put")) return;
    sessionStorage.setItem("put", "1");
    if (trip) localStorage.setItem("tiny-transit:active-trip", JSON.stringify(trip));
  }, trip);
  await page.goto("/?home=new");
  if (view === "trip") {
    await page.getByRole("button", { name: /Return to your trip/ }).click();
    await expect(title(page)).toHaveText("Balboa Park");
    await expect(page.locator(".h-vehicle").first()).toBeVisible();
  }
  return feed;
}
const title = (page: Page) => page.locator(".h-panel h1");
const fact = (page: Page) => page.locator(".h-fact");
const press = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();
/** The button that leads on, which takes two quick presses as one. */
const onward = async (page: Page, name: string) => {
  await page.waitForTimeout(600);
  await press(page, name);
};
const kept = (page: Page) => page.evaluate(() => localStorage.getItem("tiny-transit:active-trip"));

for (const [name, width, height] of [["phone", 390, 844], ["desktop", 1440, 900]] as const) {
  test(`leads through a trip to its end (${name})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page);
    await expect(title(page)).toBeFocused();
    await expect(page.locator(".h-head .h-fresh")).toContainText(/Live · \d+(s| min) ago · Local guidance/);
    await expect(page.locator(".h-identity")).toContainText(/22\s*UCSF Mission Bay\s*Depart \d+:\d\d AM/);
    await expect(fact(page)).toContainText(/Board at Fillmore St & Haight St\s*Arrive about \d+:\d\d AM/);
    await expect(page.locator(".h-end", { hasText: "Balboa Park" })).toBeInViewport();
    await onward(page, "I’m on board");
    await expect(fact(page)).toContainText("Get off at 16th St & Mission St");
    await expect(page.locator(".h-identity")).toContainText("Then transfer to Daly City");
    await onward(page, "At my stop");
    await expect(fact(page)).toContainText("Transfer at 16th Street / Mission");
    await onward(page, "I’m on board");
    await expect(page.locator(".h-identity")).toContainText("stops to go");
    await onward(page, "At my stop");
    await expect(page.locator(".h-identity")).toContainText("Check for your belongings");
    await onward(page, "Finish trip");
    await expect(title(page)).toHaveText("Trip complete");
    expect(await kept(page)).toBeNull();
    // What was before it is over.
    await page.goBack();
    await expect(title(page)).toHaveText("No active trip");
    await press(page, "Back to map");
    await expect(title(page)).toContainText("Nearby stops");
    await expect(page.locator("#h-trip")).toHaveCount(0);
  });
}

test("a point chosen on the map is not where the rider is on the trip", async ({ page, context }) => {
  await open(page);
  const walk = page.locator(".h-sheet").getByText(/min walk/).first(), before = await walk.innerText();
  await press(page, "Close trip");
  await press(page, "Center on my location");
  await press(page, "Choose a stop instead");
  await page.getByRole("button", { name: /Choose a point on the map/ }).click();
  await press(page, "Use this point");
  await expect(page.locator(".h-me")).toBeVisible();
  await page.getByRole("button", { name: /Return to your trip/ }).click();
  await expect(walk).toHaveText(before);
  await expect(page.locator("#h-here")).toHaveCount(0);
  // The button asks where the rider really is.
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.7719, longitude: -122.4331 });
  await press(page, "Center on my location");
  await expect(page.locator("#h-here")).toBeVisible();
});

test("closing the trip leaves it under way, and a reload finds it again", async ({ page }) => {
  await open(page);
  await onward(page, "I’m on board");
  await press(page, "Close trip");
  const row = page.locator("#h-trip");
  await expect(row).toBeFocused();
  await expect(row).toContainText("Balboa Park · In progress");
  await row.click();
  await page.reload();
  await expect(fact(page)).toContainText("Get off at 16th St & Mission St");
});

test("without reports it keeps to the saved times, and says when it is live again", async ({ page }) => {
  await page.clock.install();
  const feed = await open(page);
  feed.up = false;
  // The page's own clock runs on; the server's follows it.
  await page.clock.runFor(90_000);
  await expect(fact(page)).toContainText(/Using saved times\s*Board at Fillmore St & Haight St\s*Last confirmed · Check station displays/);
  await expect(page.locator(".h-head .h-fresh")).toContainText(/^Offline · Last update \d+ min ago$/);
  // The rider can still go on.
  await onward(page, "I’m on board");
  await expect(fact(page)).toContainText("Get off at 16th St & Mission St");
  feed.up = true;
  await press(page, "Reconnect");
  await expect(page.locator(".h-head .h-fresh")).toContainText(/^Trip restored ·/);
  await expect(page.locator("#h-onward")).toBeFocused();
});

test("a connection changes only when the rider takes the next train", async ({ page }) => {
  await open(page, { trip: { ...recorded, step: 1, on: true }, late: 480 });
  await page.getByRole("button", { name: /Check my connection/ }).click();
  await expect(page.locator(".h-change")).toContainText("Connection missed");
  const train = async () => JSON.parse((await kept(page))!).trip.legs[3].vehicleId, before = await train();
  await page.getByRole("button", { name: /See next train · \d+:\d\d AM/ }).click();
  await expect(page.locator(".h-arrival")).toContainText(/Arrive at Balboa Park\s*\d+:\d\d AM/);
  await press(page, "Close trip");
  await expect(page.locator(".h-change")).toContainText("Connection missed");
  expect(await train()).toBe(before);
  await page.getByRole("button", { name: /See next train/ }).click();
  await page.getByRole("button", { name: /Use the \d+:\d\d AM train/ }).click();
  await expect(fact(page)).toContainText("Get off at 16th St & Mission St");
  await expect(page.locator("#h-change")).toHaveCount(0);
  expect(await train()).not.toBe(before);
  // The change is behind them, and the home is as it opens without a location.
  await page.goBack();
  await expect(fact(page)).toContainText("Nothing to change now");
  await page.goForward();
  await press(page, "Close trip");
  await expect(title(page)).toContainText("Nearby stops");
  await expect.poll(async () => Number(await page.locator(".h-map").getAttribute("data-scale"))).toBeCloseTo(0.82, 1);
});

for (const [name, width, height] of [["phone", 390, 844], ["desktop", 1280, 720]] as const) {
  test(`a connection that is called off is warned of, and changes only when the rider says so (${name})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const feed = await open(page, { trip: { ...recorded, step: 1, on: true } });
    await expect(fact(page)).toContainText(/Arrive about 8:59 AM/);
    const connection = async () => JSON.parse((await kept(page))!).trip.legs[3].vehicleId;
    feed.canceled = true;
    await page.reload();
    await expect(fact(page)).toContainText(/Get off at 16th St & Mission St\s*Connecting 8:52 AM train canceled\s*Arrival depends on your connection/);
    await expect(fact(page)).not.toContainText("Arrive about");
    await page.getByRole("button", { name: /Check my connection/ }).click();
    await expect(page.locator(".h-change")).toContainText("This train won’t run.");
    await page.getByRole("button", { name: /See next train/ }).click();
    await expect(page.locator(".h-arrival")).toContainText(/Arrive at Balboa Park\s*\d+:\d\d AM/);
    expect(await connection()).toBe(train.vehicleId);
    await page.goBack();
    await page.goBack();
    // Without an answer from the agencies it stays.
    feed.told = false;
    await page.reload();
    await expect(fact(page)).toContainText("Connecting 8:52 AM train canceled");
    feed.told = true;
    feed.canceled = false;
    await page.reload();
    await expect(fact(page)).toContainText(/Arrive about 8:59 AM/);
    await expect(page.locator("#h-change")).toHaveCount(0);
    feed.canceled = true;
    await page.reload();
    await page.getByRole("button", { name: /Check my connection/ }).click();
    await page.getByRole("button", { name: /See next train/ }).click();
    await page.getByRole("button", { name: /Use the \d+:\d\d AM train/ }).click();
    await expect(fact(page)).toContainText(/Arrive about \d+:\d\d AM/);
    expect(await connection()).not.toBe(train.vehicleId);
  });
}

test("a live bus that skips the rider's stop is warned of, and another is offered", async ({ page }) => {
  const feed = await open(page, { trip: { ...recorded, step: 1 } });
  await expect(fact(page)).toContainText("Board at Fillmore St & Haight St");
  feed.skips = [getOn];
  await page.reload();
  await expect(fact(page)).toContainText(/\d+:\d\d AM bus skips Fillmore St & Haight St\s*Arrival depends on another bus/);
  await page.getByRole("button", { name: /Take another bus/ }).click();
  await expect(page.locator(".h-change")).toContainText("This bus won’t stop at Fillmore St & Haight St.");
  await page.getByRole("button", { name: /See next bus/ }).click();
  await page.getByRole("button", { name: /Use the \d+:\d\d AM bus/ }).click();
  await expect(fact(page)).toContainText(/Board at Fillmore St & Haight St\s*Arrive about \d+:\d\d AM/);
  expect(JSON.parse((await kept(page))!).trip.legs[1].vehicleId).not.toBe(bus.vehicleId);
});

test("a rider on a bus that skips where they get off is told to ask the driver", async ({ page }) => {
  const feed = await open(page, { trip: { ...recorded, step: 1, on: true } });
  await expect(fact(page)).toContainText("Get off at 16th St & Mission St");
  feed.skips = [getOff];
  await page.reload();
  await expect(fact(page)).toContainText(/This bus skips 16th St & Mission St\s*Ask the driver for the closest stop/);
});

test("a shared skipped exit survives a second tab reloading before the bus routes arrive", async ({ page, context }) => {
  const link = "a".repeat(22), key = "b".repeat(22), ended: string[] = [];
  let made = 0;
  await context.route("**/api/ride", (r) => {
    const request = r.request();
    if (request.method() === "POST") {
      made++;
      return r.fulfill({ status: 201, json: { link, key, expiresAt: recording.recordedAt + 7200 } });
    }
    if (request.method() === "DELETE") {
      ended.push(request.headers()["ride-key"]!);
      return r.fulfill({ json: { ended: true } });
    }
    // Sharing is enabled, but a delayed viewer update cannot confirm that the link ended.
    return r.fulfill({ status: request.headers()["ride-token"] ? 503 : 400 });
  });
  const feed = await open(page, { trip: { ...recorded, step: 1, on: true } });
  const other = await context.newPage();
  const peer = await open(other, { trip: null });
  await press(page, "Watch My Train");
  await press(page, "Create ride link");
  await expect(page.locator("#h-recipient")).toHaveAttribute("href", new RegExp("#" + link + "$"));
  await press(page, "Close sharing");

  feed.skips = peer.skips = [getOff];
  const warning = "Ask the driver for the closest stop";
  await page.reload();
  await expect(fact(page)).toContainText(warning);
  const saved = async () => JSON.parse((await kept(page))!).off;
  const skip = expect.arrayContaining([expect.objectContaining({ riding: true, skips: bus.to })]);
  await expect.poll(saved).toEqual(skip);

  // The fresh service report names a stop by index. It cannot be resolved yet in this tab.
  let release!: () => void;
  const routes = new Promise<void>((resolve) => { release = resolve; });
  await other.route(/\/sf\/bus\.json(?:\?.*)?$/, async (r) => {
    await routes;
    await r.continue();
  });
  let loaded: Promise<unknown>;
  try {
    await Promise.all([
      other.waitForRequest(/\/sf\/bus\.json/),
      other.waitForResponse("**/api/public/service"),
      other.reload({ waitUntil: "domcontentloaded" }),
    ]);
    await expect(other.locator(".h-head .h-fresh")).toContainText("Live");
    await expect(fact(other)).toContainText(warning);
    await press(other, "Watch My Train");
    await expect(other.locator("#h-recipient")).toHaveAttribute("href", new RegExp("#" + link + "$"));
    await press(other, "Close sharing");
    await expect(fact(other)).toContainText(warning);
    await expect(fact(page)).toContainText(warning);
    expect(await saved()).toEqual(skip);
    loaded = other.waitForResponse(/\/sf\/bus\.json/).then(r => r.finished());
  } finally {
    release();
  }
  expect(await loaded).toBeNull();
  for (const tab of [page, other]) await expect(fact(tab)).toContainText(warning);
  expect([made, ended]).toEqual([1, []]);
  await press(other, "Stop trip");
  await other.getByRole("dialog").getByRole("button", { name: "Stop trip" }).click();
  await expect.poll(() => ended).toContain(key);
  await expect.poll(() => kept(page)).toBeNull();
  for (const tab of [page, other]) await expect(tab.getByText(warning)).toHaveCount(0);
});

test("a trip started in another tab takes the question about the old one away", async ({ page, context }) => {
  await open(page);
  await press(page, "Stop trip");
  await expect(page.getByRole("dialog")).toContainText("Stop tracking?");
  const other = await context.newPage();
  await open(other, { trip: { ...recorded, id: "another" }, view: "home" });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(fact(page)).toBeVisible();
  expect(JSON.parse((await kept(page))!).id).toBe("another");
});

test("stopping asks first, and another tab's end is the end here", async ({ page, context }) => {
  await open(page);
  await press(page, "Stop trip");
  await expect(page.getByRole("dialog")).toContainText("Stop tracking?");
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await expect(fact(page)).toBeVisible();
  const other = await context.newPage();
  await open(other, { trip: null, view: "home" });
  await expect(other.locator("#h-trip")).toBeVisible();
  await press(page, "Stop trip");
  await page.getByRole("dialog").getByRole("button", { name: "Stop trip" }).click();
  await expect(title(page)).toContainText("Nearby stops");
  expect(await kept(page)).toBeNull();
  await expect(other.locator("#h-trip")).toHaveCount(0);
});

test("fits large text and a narrow phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 690 });
  await open(page);
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  const over = await page.evaluate(() => [...document.querySelectorAll(".h-trip *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).length);
  expect(over).toBe(0);
  await page.getByRole("button", { name: "Stop trip" }).scrollIntoViewIfNeeded();
  await expect(page.getByRole("button", { name: "Stop trip" })).toBeInViewport();
  for (const b of await page.locator(".h-trip button").all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
});

test("a trip's map fills the page when its list is pulled down, and is as it was when that is back", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  const at = async () => { await page.waitForTimeout(300); return page.locator(".h-map").evaluate((e) => [e.dataset.scale, e.dataset.ox, e.dataset.oy].map(Number)); };
  const same = (now: number[], was: number[]) => now.forEach((n, i) => expect(n).toBeCloseTo(was[i]!, 4));
  const before = await at(), head = (await page.locator(".h-head").first().boundingBox())!;
  await page.mouse.move(head.x + 100, head.y + 10);
  await page.mouse.down();
  await page.mouse.move(head.x + 100, head.y + 90, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator("#h-strip")).toHaveText("Balboa Park");
  const [scale, , oy] = await at();
  expect(scale).toBeGreaterThan(before[0]!);
  expect(oy).toBeLessThanOrEqual(0.001);
  await page.locator("#h-strip").click();
  await expect(title(page)).toBeVisible();
  same(await at(), before);
});

test("a trip that the rider never moved is framed again after the page changed size on another screen", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  const scale = async () => { await page.waitForTimeout(200); return page.locator(".h-map").evaluate((e) => Number(e.dataset.scale)); };
  const before = await scale();
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await expect(title(page)).not.toHaveText("Balboa Park");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goBack();
  await expect(title(page)).toHaveText("Balboa Park");
  const after = await scale();
  expect(after).toBeLessThan(before);
  // The button that fits the trip has nothing left to do.
  await page.evaluate(() => document.getElementById("h-locate")!.click());
  expect(await scale()).toBeCloseTo(after, 4);
});

test("a sign-out takes the trip along, in every tab", async ({ page, context }) => {
  await open(page);
  const other = await context.newPage();
  await open(other, { trip: null, view: "home" });
  await expect(other.locator("#h-trip")).toBeVisible();
  // What signing out does to what the browser keeps.
  await page.evaluate(() => {
    localStorage.removeItem("tiny-transit:active-trip");
    localStorage.setItem("tt-forgotten", String(Date.now()));
  });
  await expect(other).not.toHaveURL(/home=new/);
  // Longer than it takes for the next report.
  await other.waitForTimeout(6000);
  expect(await kept(other)).toBeNull();
});

test("a link made after another tab stops the trip is revoked, even across reload", async ({ page, context }) => {
  const key = "k".repeat(22), ended: string[] = [];
  let finish!: () => void;
  const reply = new Promise<void>((resolve) => { finish = resolve; });
  await context.route("**/api/ride", async (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      await reply;
      return route.fulfill({ status: 201, json: { link: "a".repeat(22), key, expiresAt: recording.recordedAt + 7200 } });
    }
    if (request.method() === "DELETE") {
      ended.push(request.headers()["ride-key"]!);
      return route.fulfill({ json: { ended: true } });
    }
    return route.fulfill({ status: 400 });
  });

  await open(page);
  const other = await context.newPage();
  await open(other, { trip: null });
  await press(page, "Watch My Train");
  try {
    await Promise.all([
      page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/ride"),
      press(page, "Create ride link"),
    ]);
    await press(other, "Stop trip");
    await other.getByRole("dialog").getByRole("button", { name: "Stop trip" }).click();
    // The sharing tab must have observed Stop before the late answer arrives.
    await expect(page.locator(".s-share")).toContainText("Start a trip before creating a link.");
  } finally {
    finish();
  }
  await expect.poll(() => ended).toContain(key);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("tiny-transit:shared-rides"))).toBe("[]");
  await page.reload();
  await expect(page.locator(".h-panel h1")).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy existing link" })).toHaveCount(0);
  expect(await kept(page)).toBeNull();
});

test("shares the ride while sharing is on, and ends the link with the trip", async ({ page, context }) => {
  const LINK = "a".repeat(22), KEY = "b".repeat(22), asked: string[] = [];
  const server = { on: false, ended: false };
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.route("**/api/ride", async (r) => {
    const method = r.request().method(), token = r.request().headers()["ride-token"];
    asked.push(method === "GET" ? token ? "look" : "on?" : method === "POST" ? r.request().postData()! : `end ${r.request().headers()["ride-key"]}`);
    if (!server.on) return r.fulfill({ status: 404 });
    if (method === "DELETE") server.ended = true;
    if (method === "POST") {
      server.ended = false;
      return r.fulfill({ status: 201, json: { link: LINK, key: KEY, expiresAt: recording.recordedAt + 7200 } });
    }
    if (method === "GET" && !token) return r.fulfill({ status: 400 });
    return server.ended && method === "GET" ? r.fulfill({ status: 410, json: { error: "ended" } }) : r.fulfill({ json: { ended: true } });
  });
  const row = page.getByRole("button", { name: "Watch My Train" });
  await open(page);
  await expect.poll(() => asked).toEqual(["on?"]);
  await expect(row).toHaveCount(0);

  server.on = true;
  await page.reload();
  await row.click();
  await expect(title(page)).toHaveText("Watch My Train");
  await page.getByRole("button", { name: "Create ride link" }).press("Enter");
  await expect(page.getByRole("button", { name: "Copy existing link" })).toBeFocused();
  await expect(page.locator(".s-share")).toContainText("Sharing to 16th St & Mission St · Ends by 10:31 AM");
  expect(JSON.parse(asked.find((a) => a.startsWith("{"))!)).toMatchObject({ vehicle: bus.vehicleId, line: "22", stop: "16th St & Mission St" });
  await press(page, "Copy existing link");
  await expect(page.getByRole("status")).toHaveText("Link copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${new URL(page.url()).origin}/r#${LINK}`);

  await page.getByRole("button", { name: "Revoke link" }).press("Enter");
  await expect(page.getByRole("dialog")).toContainText("Recipients can no longer follow this trip.");
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).press("Enter");
  await expect(page.getByRole("button", { name: "Create ride link" })).toBeFocused();
  await press(page, "Create ride link");
  await press(page, "Close sharing");
  await expect(row).toBeFocused();
  asked.length = 0;
  await press(page, "Stop trip");
  await page.getByRole("dialog").getByRole("button", { name: "Stop trip" }).click();
  await expect.poll(() => asked).toContain(`end ${KEY}`);
  // Once the server has answered.
  await expect.poll(() => page.evaluate(() => localStorage.getItem("tiny-transit:shared-rides"))).toBe("[]");
});

for (const [name, width, height] of [["phone", 390, 844], ["desktop", 1280, 720]] as const) {
  // `pressed`: the second tab ends the link as soon as it sees it, while it still waits to be given it.
  for (const pressed of [false, true]) test(`two tabs share the one link, and revoking it ${pressed ? "at once" : "in either"} ends it in both (${name})`, async ({ page, context }) => {
    const other = await context.newPage(), tabs = [page, other], live = new Set<string>();
    let made = 0, down = false, answer = () => {};
    const held = new Promise<void>((done) => (answer = done));
    await context.route("**/api/ride", async (r) => {
      const method = r.request().method(), key = r.request().headers()["ride-key"]!;
      if (method === "GET") return r.fulfill({ status: r.request().headers()["ride-token"] ? 503 : 400 });
      if (method === "DELETE") return down ? r.abort() : (live.delete(key), r.fulfill({ json: { ended: true } }));
      const id = "abc"[made++]!.repeat(22);
      await held;
      live.add(id);
      return r.fulfill({ status: 201, json: { link: id, key: id, expiresAt: recording.recordedAt + 7200 } });
    });
    for (const tab of tabs) {
      await tab.setViewportSize({ width, height });
      await open(tab);
      await tab.getByRole("button", { name: "Watch My Train" }).click();
      await press(tab, "Create ride link");
    }
    await expect(other.getByText("Creating…")).toBeVisible();
    answer();
    if (pressed) {
      // Redrawn as when the rider turns to it.
      await other.waitForFunction(() => localStorage.getItem("tiny-transit:shared-rides")?.includes('"link"'), null, { polling: 20 });
      await other.evaluate(() => {
        document.dispatchEvent(new Event("visibilitychange"));
        document.getElementById("h-revoke")!.click();
      });
      await expect(other.getByRole("dialog")).toContainText("Recipients can no longer follow this trip.");
      expect([made, [...live]]).toEqual([1, []]);
      await expect(page.getByRole("button", { name: "Create ride link" })).toBeVisible();
      return;
    }
    for (const tab of tabs) await expect(tab.locator("#h-recipient")).toHaveAttribute("href", new RegExp(`#${"a".repeat(22)}$`));
    expect([made, [...live]]).toEqual([1, ["a".repeat(22)]]);

    down = true;
    await press(other, "Revoke link");
    await expect(other.getByRole("status")).toContainText("We couldn’t revoke the link.");
    await expect(other.getByRole("button", { name: "Create ride link" })).toHaveCount(0);
    down = false;
    await press(other, "Revoke link");
    await expect(other.getByRole("dialog")).toContainText("Recipients can no longer follow this trip.");
    expect([...live]).toEqual([]);
    await expect(page.getByRole("button", { name: "Create ride link" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: "Create ride link" })).toBeVisible();
  });
}

test("says where the rider's vehicle is, and takes back a press that came too early", async ({ page }) => {
  await open(page);
  const undo = page.getByRole("button", { name: "Undo last step" }), seen = page.locator(".h-seen");
  await expect(seen).toContainText(/22 is (\d+ stops? away|at your stop)/);
  await expect(undo).toHaveCount(0);
  const before = await fact(page).innerText();
  await onward(page, "I’m on board");
  await expect(fact(page)).not.toHaveText(before);
  await expect(seen).toContainText("You’re on the 22");
  await page.waitForTimeout(600);
  await undo.click();
  await expect(seen).toContainText(/22 is/);
  await expect(undo).toHaveCount(0);
  await expect(page.getByRole("button", { name: "I’m on board", exact: true })).toBeVisible();
  await onward(page, "I’m on board");
  await onward(page, "At my stop");
  await page.waitForTimeout(600);
  await undo.click();
  await expect(seen).toContainText("You’re on the 22");
});

test("the home is about the rider after a trip that was stopped with the map elsewhere", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.77145, longitude: -122.434 });
  await open(page, { view: "home" });
  await expect(page.locator(".h-row").first()).toBeVisible();
  for (let n = 0; n < 4; n++) await page.keyboard.press("ArrowRight");
  await expect(title(page)).toContainText(/Near [A-Z0-9]/);
  await page.getByRole("button", { name: /Return to your trip/ }).click();
  await press(page, "Stop trip");
  await page.locator("#h-yes").click();
  await expect(title(page)).toContainText("Nearby stops", { timeout: 1000 });
});
