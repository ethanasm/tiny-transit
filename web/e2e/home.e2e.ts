// The signed-in home behind /?home=new, on a recorded weekday morning. The recording's own time is the server's.
import { type Page, expect, test } from "@playwright/test";
import { SIZES, type Setup, fits, frame, open, read, recording, resize } from "./home-page";

const title = (page: Page) => page.locator(".h-panel h1");
const ocean = (page: Page) => page.locator(".h-compare", { hasText: "Ocean Beach" });
const shown = (page: Page) => page.locator(".h-live").evaluate((e) => Number((e as HTMLElement).dataset.vehicles ?? 0));
/** Presses a vehicle that the map has drawn with nothing over it, as a finger would. */
async function pressVehicle(page: Page) {
  const at = await page.locator(".h-live").evaluate((e) => {
    const canvas = e as HTMLCanvasElement, box = canvas.getBoundingClientRect(), k = canvas.width / box.width;
    const { data, width } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
    for (let y = 60; y < box.height - 60; y += 3) for (let x = 20; x < box.width - 20; x += 3) {
      // Solid all around, so not its ring or its edge.
      const solid = [[0, 0], [4, 0], [-4, 0], [0, 4], [0, -4]].every(([dx, dy]) => data[(Math.round((y + dy!) * k) * width + Math.round((x + dx!) * k)) * 4 + 3]! > 250);
      if (solid && document.elementFromPoint(box.left + x, box.top + y)?.closest(".h-map") && !document.elementFromPoint(box.left + x, box.top + y)?.closest("button")) return { x: box.left + x, y: box.top + y };
    }
    return undefined;
  });
  expect(at).toBeDefined();
  await page.mouse.click(at!.x, at!.y);
}
const art = (page: Page) => page.locator(".h-map").evaluate((e) => [e.dataset.scale, e.dataset.ox, e.dataset.oy].join());

for (const size of ["phone", "desktop"] as const) {
  test(`goes from home to one way from a stop and back (${size})`, async ({ page }) => {
    await resize(page, size);
    await open(page);
    const stop = page.locator(".h-stop").first();
    await expect(stop).toHaveAccessibleName("Haight St & Pierce St, 1 minute walk");
    await expect(page.locator(".h-row").first()).toHaveAccessibleName(/^7 to Ocean Beach: 3 minutes, then \d+ minutes, leave in [12] minutes? for the first$/);
    await expect(page.locator(".h-head .h-fresh")).toContainText(/Live · \d+(s| min) ago/);

    await stop.click();
    await expect(title(page)).toHaveText("Haight St & Pierce St");
    await expect(title(page)).toBeFocused();
    await expect(ocean(page)).toContainText(/Westbound · Leave in [12] min · then \d+ min/);
    await expect(page.locator(".h-compare", { hasText: "Transit Center" })).toContainText("Eastbound");
    await ocean(page).click();
    await expect(page.locator(".h-next")).toContainText(/Ocean Beach\s*Westbound\s*\d+ min\s*\d+:\d\d AM/);
    await expect(page.locator(".h-later").first()).toContainText(/\d+:\d\d AM\s*\d+ min/);

    // The page's own way back, then the browser's. Each goes back to what was pressed.
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(ocean(page)).toBeFocused();
    await page.goBack();
    await expect(title(page)).toContainText("Nearby stops");
    await expect(stop).toBeFocused();
    await page.goForward();
    await expect(ocean(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(stop).toBeFocused();
  });
}

test("coming back restores the list's place and the map's", async ({ page }) => {
  await resize(page, "desktop");
  await open(page);
  // The timetable adds rows once it is there.
  await expect(page.locator(".h-row", { hasText: "scheduled" }).first()).toBeAttached();
  const panel = page.locator(".h-panel"), scroll = () => panel.evaluate((e) => e.scrollTop);
  const whole = await art(page);
  await page.getByRole("button", { name: "Zoom in" }).click();
  // The map draws it a frame later.
  await expect.poll(() => art(page)).not.toBe(whole);
  await panel.evaluate((e) => { e.scrollTop = 200; });
  const before = { scroll: await scroll(), at: await art(page) };
  expect(before.scroll).toBe(200);
  await page.locator(".h-stop", { hasText: "Duboce Park" }).click();
  await expect(title(page)).toHaveText("Duboce Park");
  expect(await scroll()).toBe(0);
  await page.getByRole("button", { name: "Close stop" }).click();
  await expect(title(page)).toContainText("Nearby stops");
  await expect.poll(async () => ({ scroll: await scroll(), at: await art(page) })).toEqual(before);
});

test("a view that this version of the page doesn't have opens home", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const { state } = history;
    history.replaceState({ ...state, home: { ...state.home, now: { ...state.home.now, view: { is: "gone" } } } }, "");
  });
  await page.reload();
  await expect(title(page)).toContainText("Nearby stops");
  await expect(page.locator(".h-row").first()).toBeVisible();
});

test("another nearby stop adds to the way back", async ({ page }) => {
  await resize(page, "desktop");
  await open(page);
  await page.locator(".h-stop").first().click();
  const other = page.locator(".h-other", { hasText: "Duboce Park" });
  await other.click();
  await expect(title(page)).toHaveText("Duboce Park");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(title(page)).toHaveText("Haight St & Pierce St");
  await expect(other).toBeFocused();
  // Turned on its side, it is the same view.
  await resize(page, "phone");
  await expect(title(page)).toHaveText("Haight St & Pierce St");
  await expect(page.locator("#h-pin")).toBeInViewport();
  await page.reload();
  await expect(title(page)).toHaveText("Haight St & Pierce St");
});

test("pulling the list up gives it more room, and down makes it a strip", async ({ page }) => {
  await open(page);
  const pull = async (y: number, by: number) => {
    await page.mouse.move(60, y);
    await page.mouse.down();
    await page.mouse.move(60, y + by, { steps: 3 });
    await page.mouse.up();
  };
  const sheet = page.locator(".h-sheet"), head = async () => (await page.locator(".h-head").boundingBox())!, { height } = (await sheet.boundingBox())!;
  const first = await head();
  // Less than the title's own height, so that it ends on its button.
  await pull(first.y + 42, -37);
  await expect.poll(async () => (await sheet.boundingBox())!.height).toBeGreaterThan(height + 50);
  await page.getByRole("button", { name: "Nearby stops", exact: true }).click();
  await expect.poll(async () => (await sheet.boundingBox())!.height).toBe(height);
  await page.locator(".h-stop").first().click();
  await expect(ocean(page)).toBeVisible();
  await pull((await head()).y + 10, 60);
  // It stays open, behind a strip with its name.
  const strip = page.locator("#h-strip");
  await expect(strip).toHaveAccessibleName("Show the list: Haight St & Pierce St");
  await expect(ocean(page)).toBeHidden();
  await strip.click();
  await expect(ocean(page)).toBeVisible();
  await expect(title(page)).toBeFocused();
  await page.locator("#h-back").click();
  await expect(title(page)).toContainText("Nearby stops");
});

test("the map's markers open what they stand for", async ({ page }) => {
  await open(page);
  await page.locator("#h-pin").click();
  await expect(title(page)).toHaveText("Haight St & Pierce St");
  // The first of the vehicles that are coming, wherever it is on the map now.
  await expect.poll(() => shown(page)).toBeGreaterThan(1);
  await pressVehicle(page);
  // Its line and its stops, also with a stop open.
  await expect(page.locator(".h-call").first()).toBeVisible();
  await page.goBack();
  await expect(ocean(page)).toBeVisible();
  await ocean(page).click();
  await page.locator("#h-pin").click();
  await expect(ocean(page)).toBeVisible();
  await page.goBack();
  await expect.poll(() => shown(page)).toBeGreaterThan(5);
  await pressVehicle(page);
  await expect(page.locator(".h-head")).toContainText(/Position \d+(s| min) ago/);
});

test("dragging the map leaves its buttons working, and ends with the press", async ({ page }) => {
  await resize(page, "desktop");
  await open(page);
  const zoomIn = page.getByRole("button", { name: "Zoom in" });
  const drag = async (button: "left" | "right") => {
    await page.mouse.move(900, 600);
    await page.mouse.down({ button });
    await page.mouse.move(800, 560, { steps: 4 });
    await page.mouse.up({ button });
  };
  await zoomIn.click();
  await page.waitForTimeout(100);
  const first = await art(page);
  await drag("right");
  expect(await art(page)).toBe(first);
  await drag("left");
  await expect.poll(() => art(page)).not.toBe(first);
  const dragged = await art(page);
  await zoomIn.click();
  await expect.poll(() => art(page)).not.toBe(dragged);
  // Pressed on the map, and let go over the list.
  const zoomed = await art(page);
  await page.mouse.move(700, 600);
  await page.mouse.down();
  await page.mouse.move(100, 600, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  const after = await art(page);
  expect(after).not.toBe(zoomed);
  await page.mouse.move(900, 500, { steps: 4 });
  expect(await art(page)).toBe(after);
});

test("after a while away the times are worked out at once, and the map is where the rider left it", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(document, "hidden", { get: () => Boolean((window as { away?: boolean }).away) });
  });
  await open(page);
  const whole = await art(page);
  await page.evaluate(() => document.getElementById("h-in")!.click());
  await expect.poll(() => art(page)).not.toBe(whole);
  const zoomed = await art(page);
  await page.locator(".h-stop").first().click();
  await expect(ocean(page)).toContainText("min");
  const look = (away: boolean) => page.evaluate((away) => {
    (window as { away?: boolean }).away = away;
    document.dispatchEvent(new Event("visibilitychange"));
    return document.querySelector(".h-fresh")!.textContent;
  }, away);
  // The feed answers late.
  let answer = () => {};
  const asked = new Promise<void>((done) => { answer = done; });
  await page.route("**/api/sf-vehicles?buses=1", async (r) => { await asked; await r.fallback(); });
  await look(true);
  await page.evaluate(() => { const real = Date.now; Date.now = () => real() + 11 * 60_000; });
  expect(await look(false)).toBe("Checking live times…");
  await expect(ocean(page)).toContainText("Checking…");
  await page.goBack();
  await expect.poll(() => art(page)).toBe(zoomed);
  await expect(page.locator(".h-fresh")).toHaveText("Checking live times…");
  await expect(page.locator(".h-row").first()).toHaveAccessibleName("7 to Ocean Beach: checking");
  answer();
  await expect(page.locator(".h-row").first()).toHaveAccessibleName(/minutes/);
  await page.goForward();
  await page.goBack();
  await expect.poll(() => art(page)).toBe(zoomed);
});

test("coming back keeps the list and its place while the feed is asked again", async ({ page }) => {
  await resize(page, "desktop");
  await open(page);
  await expect(page.locator(".h-row", { hasText: "scheduled" }).first()).toBeAttached();
  const panel = page.locator(".h-panel"), names = () => page.locator(".h-stop").allTextContents(), stops = await names();
  await panel.evaluate((e) => { e.scrollTop = 200; });
  const scheduled = () => page.locator(".h-row:has(.h-when.clock)").evaluateAll((all) => all.map((e) => e.id)), planned = await scheduled();
  const fails: (() => void)[] = [];
  await page.route("**/api/sf-vehicles?buses=1", async (r) => {
    await new Promise<void>((done) => fails.push(done));
    await r.fulfill({ status: 503, json: {} });
  });
  // One is asked before the page is hidden.
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(() => fails.length).toBe(1);
  await page.evaluate(() => {
    const real = Date.now, mono = performance.now.bind(performance);
    let away = true;
    Object.defineProperty(document, "hidden", { get: () => away });
    document.dispatchEvent(new Event("visibilitychange"));
    Date.now = () => real() + 4 * 60_000;
    performance.now = () => mono() + 4 * 60_000;
    away = false;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.locator(".h-fresh")).toHaveText("Checking live times…");
  await expect.poll(() => fails.length).toBe(2);
  fails[0]!();
  // Longer than the page goes between updates.
  await page.waitForTimeout(5500);
  expect(await names()).toEqual(stops);
  expect(await panel.evaluate((e) => e.scrollTop)).toBe(200);
  await expect(page.locator(".h-when:not(.clock)")).toHaveCount(0);
  // A later time in the timetable doesn't pass for the next one.
  for (const id of await scheduled()) expect(planned).toContain(id);
  // Only now is it known that there are none.
  fails[1]!();
  await expect(page.locator(".h-sheet")).toContainText(/[Ll]ive (times|departures are) unavailable/);
});

test("search finds a stop by name or line, away from the rider too", async ({ page }) => {
  await open(page);
  const query = page.getByRole("searchbox");
  await page.getByRole("button", { name: "Search stops or lines" }).click();
  await expect(query).toBeFocused();
  await query.fill("ferry");
  await expect(page.locator("[data-found]").first()).toContainText("Ferry");
  await query.press("Enter");
  await expect(title(page)).toContainText("Ferry");
  await expect(page.locator(".h-compare").first()).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.goBack();
  await expect(query).toHaveValue("ferry");
  await page.goBack();
  await expect(page.getByRole("button", { name: "Search stops or lines" })).toBeFocused();
});

test("notices say how many there are, in the agency's words, and have a screen of their own", async ({ page }) => {
  await open(page, { notices: [{ id: "1", header: "<b>Reroute</b> on Haight", description: "Until noon.", about: [{ line: "7" }], url: "javascript:alert(1)" }, { id: "2", header: "Other", about: [{ line: "91" }] }] });
  await expect(page.locator(".h-notice")).toContainText("1 active notice");
  await page.locator(".h-notice").click();
  await expect(title(page)).toHaveText("Service & accessibility");
  const notice = page.locator(".h-card", { hasText: "<b>Reroute</b> on Haight" });
  await expect(page.locator(".h-card", { hasText: "Other" })).toHaveCount(0);
  await expect(notice).toHaveCSS("background-color", "rgb(255, 240, 216)");
  await notice.click();
  await expect(page.getByRole("dialog")).toContainText("Until noon.");
  await expect(page.getByRole("dialog").getByRole("link")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.goBack();
  await expect(page.locator(".h-notice")).toBeFocused();
});

test("a notice for another stop of the line says which, and without any stops there is still an answer", async ({ page }) => {
  const at = (id: string, stop: string) => ({ id, header: `${id} closed`, description: `${id} closed`, about: [{ line: "7", direction: 0, stopId: id, stop }] });
  await open(page, { notices: [at("a", "Haight St & Pierce St"), at("b", "Haight St & Stanyan St")] });
  await page.locator(".h-stop").first().click();
  await expect(page.locator(".h-card")).toHaveCount(1);
  await expect(page.locator(".h-card")).toHaveText(/^a closed\s*Muni · \d+s ago$/);
  await page.locator(".h-notice").click();
  await expect(page.locator(".h-card")).toHaveCount(2);
  await page.locator(".h-card", { hasText: "b closed" }).click();
  await expect(page.getByRole("dialog")).toContainText("Haight St & Stanyan St");
  await expect(page.getByRole("dialog")).not.toContainText("Pierce");
  await page.context().clearPermissions();
  await page.goto("about:blank");
  await open(page, { located: false, rows: false });
  await page.evaluate(() => history.replaceState(null, ""));
  await page.reload();
  await page.locator(".h-notice").click();
  await expect(page.locator(".h-card")).toContainText("Open a stop to see the notices for its lines");
});

/** The 7 at Haight & Pierce to Ocean Beach, and its stops there: see bus.json. */
const SEVEN = read("../public/sf/bus.json").routes.find((r: { line: string }) => r.line === "7");
const PIERCE = "Haight St & Pierce St", T0: number = recording.recordedAt;
const westward: number = SEVEN.stops.findIndex((s: { name: string; direction: number }) => s.name === PIERCE && s.direction === 0);
const away = (at: number) => ({ tripId: "11", line: "7", direction: 0, serviceDay: "", stops: [{ stopId: "1", stop: PIERCE, index: westward, at }] });

test("a skipped stop stands under its line, at the stop and one way from it", async ({ page }) => {
  await open(page, { service: { trips: { time: T0 - 12, known: true, skipping: [away(T0 + 15 * 60)] } } });
  await expect(page.locator(".h-notice")).toContainText("1 active notice");
  await page.locator(".h-stop").first().click();
  const card = ocean(page).locator("+ .h-card");
  await expect(card).toContainText(/AM bus skips this stop\s*It continues toward Ocean Beach/);
  await ocean(page).click();
  await expect(page.locator(".h-next ~ .h-card")).toContainText("bus skips this stop");
  await page.locator(".h-card").click();
  await expect(page.getByRole("dialog")).toContainText(PIERCE);
});

test("a Muni line's spacing never claims that nothing is canceled", async ({ page }) => {
  const event = { line: "7", direction: 0, stopId: "1", stop: PIERCE, time: T0, expires: T0 + 600, at: T0 + 420, seconds: 120, usual: 720 };
  const who = (id: string) => ({ tripId: id, vehicleId: `muni:${id}` });
  let spacing: object = { bunches: [{ ...event, first: who("1"), second: who("2") }] };
  await open(page);
  await page.route("**/api/muni-spacing", (r) => r.fulfill({ json: { time: T0, expires: T0 + 600, known: true, judged: ["7"], late: [], bunches: [], gaps: [], ...spacing } }));
  const look = async () => {
    await page.locator(".h-row").first().click();
    await page.getByRole("button", { name: "Service spacing" }).click();
    await expect(title(page)).toHaveText("Service spacing");
  };
  await look();
  await expect(page.locator(".h-card")).toHaveCount(1);
  await expect(page.locator(".h-card")).toContainText(/7 · Close together\s*Two buses are due at Haight St & Pierce St in \d and \d min/);
  spacing = {};
  await page.reload();
  await expect(page.locator(".h-card")).toContainText("Muni doesn’t report every missing bus");
  await expect(page.locator(".h-sheet")).not.toContainText(/cancel/i);
  // The feed works, and the line has too few vehicles, or the last that was said of it has run out.
  for (const unknown of [{ known: false }, { judged: [] }, { late: [{ ...event, ...who("3"), expires: T0 }] }]) {
    spacing = unknown;
    await page.reload();
    await expect(page.locator(".h-card")).toContainText("Spacing unavailable");
  }
});

const MISSION = { latitude: 37.765062, longitude: -122.419694 };
const antioch = (page: Page) => page.locator(".h-compare", { hasText: "Antioch" });
async function atMission(page: Page, setup: Setup = {}) {
  await open(page, { place: MISSION, ...setup });
  await page.locator(".h-stop", { hasText: "16th Street / Mission" }).first().click();
  await expect(antioch(page)).toBeVisible();
}
/** The next train to Antioch from there. */
const train = [...frame.changed, ...frame.upcoming].filter((v) => v.line === "Yellow" && v.destination === "Antioch" && v.stops["16th Street / Mission"] > T0 + 30)
  .sort((a, b) => a.stops["16th Street / Mission"] - b.stops["16th Street / Mission"])[0].id.slice(5);

test("a BART train has its platform, and its cars and delay when it is told from others", async ({ page }) => {
  let trains: object = { trains: { [train]: { cars: 10, delay: 190 } }, platforms: { [train]: { "16TH": "2" } } }, asked = 0;
  await atMission(page, { trains, service: { trains: { time: T0 - 14, known: true, cancelled: [{ station: "16TH", sign: "Antioch", line: "Yellow", direction: 0, time: T0 + 900 }] } } });
  await page.route("**/api/bart-trains", (r) => {
    asked++;
    return r.fulfill({ json: { time: T0, known: true, cancelled: [], ...trains } });
  });
  await expect(antioch(page)).toContainText(/Platform 2 · Leave in ~\d+ min · then ~\d+ min/);
  await expect(page.locator(".h-card", { hasText: /train canceled/ })).toHaveCount(1);
  await antioch(page).click();
  const stats = page.locator(".h-stats");
  await expect(stats).toContainText(/Platform\s*2\s*Cars\s*10\s*Delay\s*3 min late/);
  await expect(page.getByRole("img", { name: "10 cars" })).toBeVisible();
  await page.getByRole("button", { name: "Next stop · Civic Center" }).click();
  await expect(page.getByRole("dialog")).toContainText(/16th Street \/ Mission\s*Next · Civic Center\s*Powell\s*Montgomery\s*Embarcadero\s*West Oakland\s*Continues to Antioch/);
  await page.keyboard.press("Escape");
  await expect.poll(() => asked).toBe(1);
  // It can't be told from another any more.
  trains = { trains: {}, platforms: { [train]: { "16TH": "2" } } };
  await page.reload();
  await expect(stats).toContainText(/Platform\s*2\s*Cars\s*Unknown\s*Delay\s*Unknown/);
  await expect(page.locator(".h-reason")).toContainText("doesn’t clearly match");
});

test("without BART's train list it says so, and a Muni stop doesn't ask for it", async ({ page }) => {
  let asked = 0;
  page.on("request", (r) => { if (r.url().includes("bart-trains")) asked++; });
  await open(page);
  await page.locator(".h-stop").first().click();
  await expect(ocean(page)).toBeVisible();
  expect(asked).toBe(0);
  await page.getByRole("button", { name: "Search stops or lines" }).click();
  await page.getByRole("searchbox").fill("16th mission");
  await page.locator("[data-found]", { hasText: "16th Street / Mission" }).first().click();
  await antioch(page).click();
  await expect(page.locator(".h-card")).toContainText("Live train details unavailable");
  expect(asked).toBeGreaterThan(0);
});

test("a station without trains still says that its elevator is out", async ({ page }) => {
  await open(page, { feed: false, rows: false, service: { elevators: { time: T0 - 38, known: true, text: "There is 1 elevator out of service at this time: 16TH: Street", stations: ["16TH"] } } });
  await page.getByRole("button", { name: "Search stops or lines" }).click();
  await page.getByRole("searchbox").fill("16th mission");
  await page.locator("[data-found]", { hasText: "16th Street / Mission" }).first().click();
  await expect(page.locator(".h-notice")).toContainText("1 active notice");
  await page.locator(".h-notice").click();
  await expect(page.locator(".h-card", { hasText: "Elevator out of service" })).toBeVisible();
});

test("when the phone wakes without a network, an old answer no longer says that the elevators work", async ({ page }) => {
  await atMission(page);
  await page.locator(".h-notice").click();
  await expect(page.locator(".h-card", { hasText: "No elevator outages reported" })).toBeVisible();
  await page.route("**/api/**", (r) => r.abort());
  await page.evaluate(() => {
    const real = Date.now;
    let away = true;
    Object.defineProperty(document, "hidden", { get: () => away });
    document.dispatchEvent(new Event("visibilitychange"));
    Date.now = () => real() + 120 * 60_000;
    away = false;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.locator(".h-card", { hasText: "Elevator status unknown" })).toBeVisible();
  await expect(page.getByText("No elevator outages reported")).toHaveCount(0);
});

test("an elevator is only said to work when BART says so", async ({ page }) => {
  const elevators = (text: string, stations: string[], known = true) => ({ elevators: { time: T0 - 38, known, text, stations } });
  const OUT = "There are 2 elevators out of service at this time: COLM: Station - SF; 16TH: Street";
  for (const [service, said] of [
    [elevators(OUT, ["COLM", "16TH"]), /Elevator out of service\s*BART lists “Street”/], [elevators(OUT, ["COLM", "16TH"], false), /Elevator status unknown.*Last report \d+:\d\d AM/s],
    [elevators("", [], false), /Elevator status unknown.*No recent report/s], [elevators("All elevators are in service.", []), "No elevator outages reported"],
  ] as const) {
    await atMission(page, { service });
    await page.locator(".h-notice").click();
    await expect(page.locator(".h-card", { hasText: "levator" })).toContainText(said);
    await expect(page.getByText("No step-free alternative has been verified.")).toHaveCount(said === "No elevator outages reported" ? 0 : 1);
    await expect(page.getByRole("link", { name: "Check BART elevator status" })).toBeVisible();
    await page.goto("about:blank");
    await page.unrouteAll();
  }
});

test("says when to leave from where the rider is, not from a point chosen on the map", async ({ page, context }) => {
  await open(page, { located: false, rows: false });
  await page.getByRole("button", { name: "Center on my location" }).click();
  await page.getByRole("button", { name: "Choose a stop instead" }).click();
  await page.getByRole("button", { name: /Choose a point on the map/ }).click();
  await page.getByRole("button", { name: "Use this point" }).click();
  const leave = page.locator(".h-sub", { hasText: /leave (in|now)/i });
  await expect(page.locator(".h-row").first()).toBeVisible();
  await expect(leave).toHaveCount(0);
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.77145, longitude: -122.434 });
  await page.getByRole("button", { name: "Center on my location" }).click();
  await page.getByRole("button", { name: "Allow while using" }).click();
  await expect(leave.first()).toBeVisible();
});

test("without live times it says so, and a stop has its timetable", async ({ page }) => {
  await open(page, { feed: false, rows: false });
  await expect(page.locator(".h-empty")).toContainText("Live departures are unavailable right now");
  await page.getByRole("button", { name: "Search stops or lines" }).click();
  await page.getByRole("searchbox").fill("haight pierce");
  await page.locator("[data-found]").first().click();
  await expect(page.locator(".h-head .h-fresh")).toContainText("Live times unavailable");
  await expect(ocean(page)).toContainText(/\d+:\d\d AM\s*Westbound · Scheduled/);
  // No countdown to a train that nobody is tracking: only when to set off for its timetable.
  await expect(page.locator(".h-compare .h-when").first()).toBeVisible();
  await expect(page.locator(".h-compare .h-when", { hasText: "min" })).toHaveCount(0);
});

test("asks for the rider's place only when they say so", async ({ page }) => {
  await open(page, { located: false, rows: false });
  await expect(page.locator(".h-empty")).toBeVisible();
  await expect(page.locator(".h-row")).toHaveCount(0);
  await page.getByRole("button", { name: "Search stops or lines" }).click();
  await page.getByRole("searchbox").fill("haight pierce");
  await page.locator("[data-found]", { hasText: "Haight St & Pierce St" }).first().click();
  await expect(ocean(page)).toBeVisible();
});

for (const size of Object.keys(SIZES) as (keyof typeof SIZES)[]) for (const text of [100, 200]) {
  test(`fits and can be pressed: ${size}, text at ${text}%`, async ({ page }) => {
    await resize(page, size);
    await open(page);
    await page.evaluate((t) => { document.documentElement.style.fontSize = `${t}%`; }, text);
    await fits(page);
    await page.locator(".h-stop").first().click();
    await expect(ocean(page)).toBeVisible();
    await fits(page);
    await ocean(page).click();
    await expect(page.locator(".h-next")).toBeVisible();
    await fits(page);
    await page.getByRole("button", { name: "Service spacing" }).click();
    await expect(page.locator(".h-card")).toBeVisible();
    await fits(page);
  });
  test(`a BART train and the notices fit: ${size}, text at ${text}%`, async ({ page }) => {
    await resize(page, size);
    await atMission(page, { trains: { trains: { [train]: { cars: 10, delay: 190 } }, platforms: { [train]: { "16TH": "2" } } }, notices: [{ id: "1", header: "Reroute ".repeat(30), description: "Construction ".repeat(40), about: [{ line: "14" }] }],
      service: { trains: { time: T0, known: true, cancelled: [{ station: "16TH", sign: "Antioch", line: "Yellow", direction: 0, time: T0 + 900 }] } } });
    await page.evaluate((t) => { document.documentElement.style.fontSize = `${t}%`; }, text);
    await expect(antioch(page)).toContainText("Platform 2");
    await fits(page);
    await antioch(page).click();
    await expect(page.locator(".h-stats")).toContainText("10");
    await fits(page);
    await page.locator(".h-notice").click();
    await expect(page.locator(".h-primary")).toBeVisible();
    await fits(page);
  });
}

test("nobody has it without asking, nor without a subscription", async ({ page }) => {
  await open(page, { url: "/", rows: false });
  await expect(page.locator("#app[data-sf] .sf-map")).toBeVisible();
  await expect(page.locator(".h-dock")).toHaveCount(0);
  await page.route("**/api/pass", (r) => r.fulfill({ status: 402, json: {} }));
  await page.route(/\/api\/(snapshot|sf-vehicles|public)/, (r) => r.fulfill({ status: 402, json: {} }));
  await page.goto("/?home=new");
  await expect(page.locator("#app")).toHaveAttribute("data-demo", /.*/);
  await expect(page).not.toHaveURL(/home=/);
  await expect(page.locator(".h-dock")).toHaveCount(0);
});

test("leaves when another tab signs out", async ({ page }) => {
  await open(page);
  await page.locator(".h-stop").first().click();
  const other = await page.context().newPage();
  await other.goto("/favicon.svg");
  await other.evaluate(() => localStorage.setItem("tt-forgotten", String(Date.now())));
  await expect(page).not.toHaveURL(/home=/);
  await expect(page.locator(".h-dock")).toHaveCount(0);
});

test.describe("while the nearby stops load", () => {
  /** Waits for a request that the test lets go. Without the first answer of the feed there is no page yet. */
  async function held(page: Page, url: string, setup: Setup = {}) {
    let release = () => {};
    const until = new Promise<void>((done) => { release = done; });
    await open(page, { ...setup, rows: false, hold: [url, until] });
    if (url === BUSES) await expect(page.locator(".h-foot .h-notice")).toBeAttached();
    return release;
  }
  /** Counts how much moves by itself on a small phone, as Chrome does. */
  async function small(page: Page, rem: number) {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.addInitScript((px) => {
      addEventListener("DOMContentLoaded", () => { document.documentElement.style.fontSize = `${px}px`; });
      const moved: number[] = Object.assign(window, { moved: [] }).moved;
      new PerformanceObserver((list) => {
        for (const e of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) if (!e.hadRecentInput) moved.push(e.value);
      }).observe({ type: "layout-shift", buffered: true });
    }, rem);
  }
  const moved = (page: Page) => page.evaluate(() => (window as unknown as { moved: number[] }).moved.reduce((a, b) => a + b, 0));
  const first = (page: Page) => page.locator(".h-stop").first();
  const BUSES = "**/sf/bus.json", HAIGHT = "Haight St & Pierce St", slowly = { timeout: 10_000 };

  for (const rem of [16, 32]) {
    for (const [late, url] of [["buses", BUSES], ["feed", "**/api/sf-vehicles?buses=1"]] as const) {
      test(`nothing jumps with the ${late} last, at ${rem} px`, async ({ page }) => {
        await small(page, rem);
        const release = await held(page, url);
        await page.waitForTimeout(300);
        release();
        await expect(first(page)).toContainText(HAIGHT, slowly);
        await page.waitForTimeout(500);
        expect(await moved(page)).toBeLessThan(0.1);
        await fits(page);
      });
    }
    test(`nothing jumps without a location, at ${rem} px`, async ({ page }) => {
      await small(page, rem);
      await open(page, { located: false, rows: false });
      await expect(page.locator(".h-empty")).toContainText(/Move the map|near you/);
      await page.waitForTimeout(700);
      expect(await moved(page)).toBeLessThan(0.1);
      await fits(page);
    });
  }

  test("the trains don’t wait long for the buses", async ({ page }) => {
    const release = await held(page, BUSES);
    await expect(first(page)).toContainText("Duboce Park", slowly);
    release();
    await expect(first(page)).toContainText(HAIGHT, slowly);
  });

  test("it doesn’t say that nothing leaves where only buses do", async ({ page }) => {
    const release = await held(page, BUSES, { place: { latitude: 37.7767, longitude: -122.4945 } });
    await page.waitForTimeout(3500);
    await expect(page.locator(".h-empty")).toContainText("Finding what’s leaving near you");
    release();
    await expect(page.locator(".h-row").first()).toBeVisible(slowly);
  });

  test("the notices opened meanwhile are for the stops that come", async ({ page }) => {
    const release = await held(page, BUSES);
    await page.locator(".h-foot .h-notice").click();
    await expect(title(page)).toHaveText("Service & accessibility");
    release();
    await expect(page.getByText("No lines to check")).toHaveCount(0, slowly);
    await expect(page.locator(".h-panel")).toContainText("Muni");
  });
});
