// The signed-in home behind /?home=new, on a recorded weekday morning. The recording's own time is the server's.
import { readFileSync } from "node:fs";
import { type Page, expect, test } from "@playwright/test";

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const recording = read("../public/demo/sf.json"), [frame] = recording.frames;
const HERE = { latitude: 37.77145, longitude: -122.434 };
const SIZES = { phone: [390, 844], short: [390, 664], narrow: [320, 690], desktop: [1440, 900], laptop: [1280, 800], compact: [1024, 768], upright: [820, 1180] } as const;
const resize = (page: Page, size: keyof typeof SIZES) => page.setViewportSize({ width: SIZES[size][0], height: SIZES[size][1] });

interface Setup { url?: string; located?: boolean; feed?: boolean; notices?: unknown[]; rows?: boolean }
async function open(page: Page, { url = "/?home=new", located = true, feed = true, notices = [], rows = true }: Setup = {}) {
  const began = Date.now(), now = () => recording.recordedAt + 5 + Math.floor((Date.now() - began) / 1000);
  if (located) {
    await page.context().grantPermissions(["geolocation"]);
    await page.context().setGeolocation(HERE);
  }
  await page.route("**/api/account", (r) => r.fulfill({ json: { signedIn: true, access: true, free: true, subscriptions: [] } }));
  await page.route("**/api/sf-vehicles?buses=1", (r) => feed
    ? r.fulfill({ json: { vehicles: frame.changed, upcoming: frame.upcoming, stale: { muni: false, bart: false } } }) : r.fulfill({ status: 503, json: {} }));
  await page.route("**/api/public/service", (r) => r.fulfill({ json: {
    generatedAt: now(), notices: { muni: { time: now(), known: true, items: notices }, bart: { time: now(), known: true, items: [] } },
    elevators: { time: now(), known: true, text: "", stations: [] }, trips: {},
  } }));
  await page.goto(url);
  if (rows) await expect(page.locator(".h-row").first()).toBeVisible();
}
const title = (page: Page) => page.locator(".h-panel h1");
const ocean = (page: Page) => page.locator(".h-compare", { hasText: "Ocean Beach" });
const art = (page: Page) => page.locator("#h-pin").evaluate((e) => e.style.transform);

for (const size of ["phone", "desktop"] as const) {
  test(`goes from home to one way from a stop and back (${size})`, async ({ page }) => {
    await resize(page, size);
    await open(page);
    const stop = page.locator(".h-stop").first();
    await expect(stop).toHaveAccessibleName("Haight St & Pierce St, 1 minute walk");
    await expect(page.locator(".h-row").first()).toHaveAccessibleName(/^7 to Ocean Beach: 3 minutes, then \d+ minutes$/);
    await expect(page.locator(".h-head .h-fresh")).toContainText(/Live · \d+(s| min) ago/);

    await stop.click();
    await expect(title(page)).toHaveText("Haight St & Pierce St");
    await expect(title(page)).toBeFocused();
    await expect(ocean(page)).toContainText(/Westbound · Then \d+ min/);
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
  // The map is drawn with the next frame.
  await expect.poll(() => art(page)).not.toBe(whole);
  await panel.evaluate((e) => { e.scrollTop = 200; });
  const before = { scroll: await scroll(), at: await art(page) };
  expect(before.scroll).toBe(200);
  await page.locator(".h-stop", { hasText: "Duboce Park" }).click();
  await expect(title(page)).toHaveText("Duboce Park");
  expect(await scroll()).toBe(0);
  await page.getByRole("button", { name: "Zoom in" }).click();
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

test("pulling the list up gives it more room, and a stop's down closes it", async ({ page }) => {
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
  await expect(title(page)).toContainText("Nearby stops");
});

test("the map's markers open what they stand for", async ({ page }) => {
  await open(page);
  await page.locator("#h-pin").click();
  await expect(title(page)).toHaveText("Haight St & Pierce St");
  await page.locator(".h-marks").getByRole("button", { name: "7 to Ocean Beach" }).click();
  await expect(page.locator(".h-next")).toContainText("Ocean Beach");
  await page.locator("#h-pin").click();
  await expect(ocean(page)).toBeVisible();
  await page.goBack();
  await page.locator(".h-marks button[id^=h-v-]").first().click();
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

test("after a while away the times are worked out at once, and home shows the whole city", async ({ page }) => {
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
  await expect.poll(() => art(page)).toBe(whole);
  await expect(page.locator(".h-fresh")).toHaveText("Checking live times…");
  await expect(page.locator(".h-row").first()).toHaveAccessibleName("7 to Ocean Beach: checking");
  answer();
  await expect(page.locator(".h-row").first()).toHaveAccessibleName(/minutes/);
  expect(zoomed).not.toBe(whole);
  await page.goForward();
  await page.goBack();
  await expect.poll(() => art(page)).toBe(whole);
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
  await page.goBack();
  await expect(query).toHaveValue("ferry");
  await page.goBack();
  await expect(page.getByRole("button", { name: "Search stops or lines" })).toBeFocused();
});

test("notices say how many there are, in the agency's words", async ({ page }) => {
  await open(page, { notices: [{ id: "1", header: "<b>Reroute</b> on Haight", about: [{ line: "7" }], url: "javascript:alert(1)" }, { id: "2", header: "Other", about: [{ line: "91" }] }] });
  await expect(page.locator(".h-notice")).toContainText("1 active notice");
  await page.locator(".h-notice").click();
  await expect(page.getByRole("dialog")).toContainText("<b>Reroute</b> on Haight");
  await expect(page.getByRole("dialog").getByRole("link")).toHaveCount(0);
});

test("without live times it says so, and a stop has its timetable", async ({ page }) => {
  await open(page, { feed: false, rows: false });
  await expect(page.locator(".h-empty")).toContainText("Live departures are unavailable right now");
  await page.getByRole("button", { name: "Search stops or lines" }).click();
  await page.getByRole("searchbox").fill("haight pierce");
  await page.locator("[data-found]").first().click();
  await expect(page.locator(".h-head .h-fresh")).toContainText("Live times unavailable");
  await expect(ocean(page)).toContainText(/\d+:\d\d AM\s*Westbound · Scheduled/);
  await expect(page.locator(".h-compare", { hasText: "min" })).toHaveCount(0);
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
    const check = async () => {
      // Nothing is wider than what holds it.
      expect(await page.evaluate(() => [document.documentElement, ...document.querySelectorAll(".h-sheet, .h-panel, .h-foot, .h-nav, .h-panel *, .h-foot *")]
        .filter((e) => e instanceof HTMLElement && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline").map((e) => `${e.className} ${e.scrollWidth}>${e.clientWidth}`))).toEqual([]);
      // The map may take a vehicle off between finding its button and measuring it.
      const buttons = page.locator("#app button:visible");
      const small = await buttons.evaluateAll((all) => all.filter((b) => b.isConnected).map((b) => ({ id: b.id, r: b.getBoundingClientRect() })).filter(({ r }) => r.width < 43.9 || r.height < 43.9).map(({ id, r }) => `${id} ${r.width}x${r.height}`));
      expect(small).toEqual([]);
      // Each can be brought to where nothing covers its middle.
      const covered = await buttons.evaluateAll((all) => all.filter((b) => {
        b.scrollIntoView({ block: "center" });
        const r = b.getBoundingClientRect(), top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return b.isConnected && (!top || !(b.contains(top) || top.contains(b) && top.closest("button") === b));
      }).map((b) => b.id));
      expect(covered).toEqual([]);
      for (const name of ["Powered by 511.org", "© OpenStreetMap"]) {
        await page.getByRole("link", { name }).scrollIntoViewIfNeeded();
        await expect(page.getByRole("link", { name })).toBeInViewport();
      }
    };
    await check();
    await page.locator(".h-stop").first().click();
    await expect(ocean(page)).toBeVisible();
    await check();
    await ocean(page).click();
    await expect(page.locator(".h-next")).toBeVisible();
    await check();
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
