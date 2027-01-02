// Metro Board behind /?board: the display, its settings and its pairing, on the recorded weekday morning. The server's
// side is a stand-in here, and worker/test/board.test.ts has the real one.
import { readFileSync } from "node:fs";
import { type Page, expect, test } from "@playwright/test";

const recording = JSON.parse(readFileSync(new URL("../public/demo/sf.json", import.meta.url), "utf8")), [frame] = recording.frames;
const TOKEN = "t".repeat(43), CODE = "482917";

interface Setup { url?: string; token?: boolean; signedIn?: boolean; access?: boolean; on?: boolean; store?: Record<string, string>; size?: [number, number]; lock?: "refused" | "granted"; late?: Promise<void> }
async function open(page: Page, { url = "/?board", token = false, signedIn = false, access = true, on = true, store = {}, size, lock = "granted", late }: Setup = {}) {
  if (size) await page.setViewportSize({ width: size[0], height: size[1] });
  const began = Date.now(), now = () => recording.recordedAt + 5 + Math.floor((Date.now() - began) / 1000);
  const server = { answer: 200, closed: false, confirmed: false, reads: 0, displays: [{ id: "old", kind: "tv", pairedAt: now() - 900, seenAt: now() - 40 }], sent: [] as string[], slow: undefined as Promise<void> | undefined };
  const feed = { vehicles: frame.changed, upcoming: frame.upcoming, stale: { muni: false, bart: false } };
  const date = () => ({ date: new Date(now() * 1000).toUTCString() });
  const weather = () => ({ generatedAt: now(), source: "National Weather Service", neighborhoods: [["Downtown", 37.7914, -122.3996], ["Castro", 37.762, -122.435]].map(([name, lat, lon]) => (
    { id: name, name, lat, lon, issued: now(), checked: now(), expires: now() + 9999, hours: [{ from: now() - 60, to: now() + 9999, temperature: 58 }] })) });
  await page.route("**/api/account", (r) => r.fulfill({ json: signedIn ? { signedIn, access, free: true, subscriptions: [], identities: [], providers: ["google"], board: true } : { signedIn, providers: ["google"], currency: null } }));
  await page.route("**/api/pass", (r) => r.fulfill({ status: 402, json: {} }));
  await page.route("**/api/sf-vehicles?buses=1", async (r) => {
    await late;
    return server.closed ? r.fulfill({ status: 402, json: {} }) : r.fulfill({ json: feed, headers: date() });
  });
  await page.route("**/api/city-context", (r) => r.fulfill({ json: weather() }));
  await page.route(/\/api\/board(\?|$)/, async (r) => {
    const request = r.request();
    if (!on) return r.fulfill({ status: 404, json: {} });
    if (request.headers()["board-token"] !== TOKEN) return r.fulfill({ status: 400, json: {} });
    if (request.method() === "DELETE") return r.fulfill({ json: { paired: false } });
    server.reads++;
    await late;
    return r.fulfill(server.answer === 200 ? { json: { generatedAt: now(), refresh: 90, city: feed, ...(request.url().includes("weather") && { weather: weather() }) } } : { status: server.answer, json: {} });
  });
  await page.route("**/api/board/*", async (r) => {
    const path = r.request().url().split("/").at(-1)!, body = r.request().postDataJSON();
    server.sent.push(path);
    if (path === "pair") return r.fulfill({ status: 201, json: { code: CODE, key: "k".repeat(43), lasts: 600, ask: 5 } });
    if (path === "session") return server.confirmed ? r.fulfill({ status: 201, json: { token: TOKEN } }) : r.fulfill({ status: 202, json: { lasts: 590, ask: 5 } });
    if (path === "displays") return r.fulfill({ json: { most: 5, displays: server.displays }, headers: date() });
    if (path === "find") return r.fulfill(body.code === CODE ? { json: { id: "new", kind: "tv", startedAt: now() - 30 }, headers: date() } : { status: 404, json: {} });
    if (path === "confirm") {
      server.confirmed = true;
      await server.slow;
      server.displays.push({ id: "new", kind: "tv", pairedAt: now(), seenAt: now() });
      return r.fulfill({ json: { confirmed: true } });
    }
    server.displays = server.displays.filter((d) => d.id !== body.id);
    return r.fulfill({ json: { removed: true } });
  });
  await page.addInitScript(([kept, granted]) => {
    if (!sessionStorage.getItem("begun")) for (const [key, value] of Object.entries(kept)) localStorage.setItem(key, value);
    sessionStorage.setItem("begun", "1");
    const locks = { asked: 0 };
    Object.assign(window, { locks });
    Object.defineProperty(navigator, "wakeLock", { value: { request: async () => {
      locks.asked++;
      if (!granted) throw new DOMException("no", "NotAllowedError");
      return Object.assign(new EventTarget(), { released: false, release: async () => {} });
    } } });
  }, [{ ...(token ? { "tiny-transit:board": TOKEN } : {}), ...store }, lock === "granted"] as const);
  await page.goto(url);
  return server;
}
const heading = (page: Page) => page.locator("h1:visible");
/** The departures, and not the empty rows that keep their room. */
const rows = (page: Page) => page.locator(".b-board ul:not([aria-hidden]) li");
const controls = (page: Page) => page.locator(".b-controls");
const press = (page: Page, name: string | RegExp) => page.getByRole("button", { name }).click();
/** What a display does by itself every 90 seconds. */
const readNow = (page: Page) => page.evaluate(() => { dispatchEvent(new Event("online")); });
/** The sum of the layout shifts since the page opened, without those right after a press. */
const shiftsOf = (page: Page) => page.evaluate(() => (window as unknown as { shifts: { sum: number } }).shifts.sum);
const watchShifts = (page: Page) => page.addInitScript(() => {
  const shifts = { sum: 0 };
  Object.assign(window, { shifts });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) if (!e.hadRecentInput) shifts.sum += e.value;
  }).observe({ type: "layout-shift", buffered: true });
});
const overflows = (page: Page) => page.evaluate(() => [...document.querySelectorAll("body *")].filter((e) => {
  const box = e.getBoundingClientRect();
  return box.width && !e.closest(".h-map") && (box.right > innerWidth + 1 || box.left < -1);
}).map((e) => e.className));

for (const size of [[1920, 1080], [960, 540], [768, 1024], [820, 1180], [1024, 1366], [1080, 1920], [390, 844], [390, 664], [360, 640], [412, 782], [870, 1305]] as [number, number][]) {
  test(`shows a stop's next departures over the map (${size.join("x")})`, async ({ page }) => {
    await open(page, { token: true, size });
    await expect(heading(page)).toHaveText("Embarcadero");
    await expect(rows(page)).toHaveCount(size[1] === 1920 ? 6 : 4);
    await expect(page.locator(".b-board p").first()).toHaveText(/^Updated (\d+s|\d min) ago · Minutes · BART estimated/);
    await expect(page.locator(".b-board")).not.toContainText("Wake lock");
    await expect(page.locator(".b-clock")).toContainText(/^8:3\dSan Francisco$/);
    await expect(page.locator(".b-credit")).toHaveText("Powered by 511.org · © OpenStreetMap");
    // The times stand in two columns.
    const edges = (tag: string) => rows(page).locator(tag).evaluateAll((all) => new Set(all.map((e) => Math.round(e.getBoundingClientRect().right))).size);
    expect([await edges("strong"), await edges("small")]).toEqual([1, 1]);
    expect(await overflows(page)).toEqual([]);
    for (const part of [controls(page), page.locator(".b-credit"), page.locator(".b-lockup"), page.locator(".b-board")]) await expect(part).toBeInViewport({ ratio: 1 });
    expect(await page.locator(".b-face, .b-scroll").evaluateAll((all) => all.map((e) => e.scrollHeight - e.clientHeight))).toEqual([0, 0]);
    // The map fills the page, with no sky over the art on a tall one.
    expect(await page.locator(".h-map").evaluate((e) => [e.clientWidth, e.clientHeight, Math.round(Number.parseFloat(e.style.getPropertyValue("--north")))])).toEqual([...size, 0]);
  });
}

for (const size of [[320, 568], [390, 844], [820, 1180], [1440, 900]] as [number, number][]) for (const text of [1, 2]) for (const lock of ["granted", "refused"] as const) {
  test(`keeps the departures' room while it connects, with the controls clear of the rest (${size.join("x")}, text ${text}x, screen lock ${lock})`, async ({ page }) => {
    let answer = () => {};
    const late = new Promise<void>((done) => { answer = done; });
    await page.addInitScript((text) => { document.addEventListener("DOMContentLoaded", () => { document.documentElement.style.fontSize = `${text * 100}%`; }); }, text);
    await watchShifts(page);
    await open(page, { token: true, size, lock, late });
    await expect(page.locator(".b-board")).toContainText("Connecting…");
    // Nothing that looks or sounds like a departure.
    await expect(page.locator(".b-board ul")).toHaveText(/^\s*$/);
    await expect(page.getByRole("listitem")).toHaveCount(0);
    /** How much of the controls covers something else that shows. */
    const covered = () => page.evaluate(() => {
      const frame = document.querySelector(".b-scroll"), clip = !frame || getComputedStyle(frame).display === "contents" ? undefined : frame.getBoundingClientRect();
      const on = document.querySelector(".b-controls")!.getBoundingClientRect();
      return [".b-clock", ".b-board", ".b-lockup", ".b-credit"].filter((part) => {
        const it = [...document.querySelectorAll(`.b-face ${part}`)].at(-1)!.getBoundingClientRect(), top = Math.max(it.top, clip?.top ?? it.top), bottom = Math.min(it.bottom, clip?.bottom ?? it.bottom);
        return bottom > top && Math.min(on.right, it.right) - Math.max(on.left, it.left) > 1 && Math.min(on.bottom, bottom) - Math.max(on.top, top) > 1;
      });
    });
    await page.keyboard.press("ArrowDown");
    await expect(controls(page)).toBeInViewport({ ratio: 1 });
    expect(await covered()).toEqual([]);
    // Shifts within half a second of a key don't count.
    await page.waitForTimeout(600);
    answer();
    await expect(page.locator(".b-board")).toContainText("Updated");
    await page.waitForTimeout(500);
    expect(await covered()).toEqual([]);
    expect(await shiftsOf(page)).toBeLessThanOrEqual(0.1);
    // All of it can be reached by the keys that scroll, also from the controls.
    for (let i = 0; i < 8; i++) await page.keyboard.press("PageDown");
    await expect(page.locator(".b-credit")).toBeInViewport({ ratio: 0.9 });
    expect(await overflows(page)).toEqual([]);
  });
}

test("on a small phone the credits are in full once the controls are away", async ({ page }) => {
  await open(page, { token: true, size: [320, 568] });
  await expect(rows(page)).toHaveCount(3);
  await page.keyboard.press("ArrowDown");
  await expect(controls(page)).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await expect(controls(page)).toHaveCSS("opacity", "0", { timeout: 7000 });
  await expect(page.locator(".b-credit")).toBeInViewport({ ratio: 1 });
  // A touch on one opens it, and doesn't bring the controls in under the finger.
  await page.context().route("**://511.org/**", (r) => r.fulfill({ body: "" }));
  const credit = (await page.locator(".b-credit a").first().boundingBox())!, opened = page.context().waitForEvent("page", { timeout: 5000 });
  await page.touchscreen.tap(credit.x + credit.width / 2, credit.y + credit.height / 2);
  await opened;
  await expect(controls(page)).toHaveCSS("opacity", "0");
});

test("the shortest phones show three lines", async ({ page }) => {
  await open(page, { token: true, size: [375, 553] });
  await expect(rows(page)).toHaveCount(3);
});

test("the controls come with a touch, a pointer or a key, and go by themselves", async ({ page }) => {
  await open(page, { token: true, size: [1920, 1080] });
  await expect(rows(page)).toHaveCount(4);
  await expect(controls(page)).toHaveCSS("opacity", "0", { timeout: 7000 });
  await page.mouse.move(300, 300);
  await expect(controls(page)).toHaveCSS("opacity", "1");
  await expect(controls(page)).toHaveCSS("opacity", "0", { timeout: 7000 });
  // With the keyboard on one of them, they stay.
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("button", { name: "Settings" })).toBeFocused();
  await page.waitForTimeout(4500);
  await expect(controls(page)).toHaveCSS("opacity", "1");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(heading(page)).toHaveText("Metro Board");
  await press(page, /Return to display/);
  await expect(rows(page)).toHaveCount(4);
});

test("a touch that brings the controls presses none of them", async ({ page }) => {
  await open(page, { token: true, size: [1180, 820] });
  await expect(rows(page)).toHaveCount(4);
  await expect(controls(page)).toHaveCSS("opacity", "0", { timeout: 7000 });
  const exit = (await page.getByRole("button", { name: "Exit" }).boundingBox())!;
  const tap = () => page.touchscreen.tap(exit.x + exit.width / 2, exit.y + exit.height / 2);
  await tap();
  await expect(controls(page)).toHaveCSS("opacity", "1");
  await expect(heading(page)).toHaveText("Embarcadero");
  await tap();
  await expect(heading(page)).toHaveText("Metro Board");
});

test("offline, the rows stay with dashes, and the times are back by themselves", async ({ page, context }) => {
  const server = await open(page, { token: true });
  await expect(rows(page)).toHaveCount(4);
  const before = await rows(page).locator("b").allTextContents();
  await context.setOffline(true);
  await expect(page.locator(".b-board p").first()).toHaveText(/^Offline · Last update 8:3\d · Times paused$/);
  await expect(rows(page).locator("strong")).toHaveText(["—", "—", "—", "—"]);
  expect(await rows(page).locator("b").allTextContents()).toEqual(before);
  await expect(page.getByRole("button", { name: "Reconnect" })).toBeAttached();
  const { reads } = server;
  await context.setOffline(false);
  await expect(rows(page).locator("strong").first()).not.toHaveText("—");
  await expect.poll(() => server.reads).toBe(reads + 1);
});

test("without a subscription nothing of the display is left, and it carries on with one", async ({ page }) => {
  const server = await open(page, { token: true });
  await expect(rows(page)).toHaveCount(4);
  server.answer = 402;
  await readNow(page);
  await expect(heading(page)).toHaveText("Display paused");
  await expect(heading(page)).toBeFocused();
  await expect(page.locator(".b-face")).not.toContainText("Embarcadero");
  await expect(page.locator(".b-face")).toHaveCSS("background-color", "rgb(13, 24, 45)");
  await expect(page.locator(".h-live")).toHaveAttribute("data-vehicles", "0");
  server.answer = 200;
  await readNow(page);
  await expect(heading(page)).toHaveText("Embarcadero");
});

test("a display that was revoked forgets its view, and can be paired again", async ({ page }) => {
  const kept = { source: { is: "stop", name: "Castro", x: 0, y: 0 }, spot: { zoom: 3, x: 900, y: 500 }, weather: true };
  const server = await open(page, { token: true, store: { "tiny-transit:board-view": JSON.stringify(kept) } });
  await expect(heading(page)).toHaveText("Castro");
  server.answer = 401;
  await readNow(page);
  await expect(heading(page)).toHaveText("Display disconnected");
  expect(await page.evaluate(() => [localStorage.getItem("tiny-transit:board"), localStorage.getItem("tiny-transit:board-view")])).toEqual([null, '{"weather":true,"dim":true}']);
  await expect(page.locator(".h-live")).toHaveAttribute("data-vehicles", "0");
  server.answer = 200;
  await press(page, "Pair again");
  await expect(heading(page)).toHaveText("Pair Metro Board");
  server.confirmed = true;
  await expect(heading(page)).toHaveText("Embarcadero", { timeout: 10_000 });
  expect(server.sent.filter((s) => s === "pair")).toHaveLength(1);
});

test("shows a code that counts down, swaps it, and opens once it is confirmed", async ({ page }) => {
  const server = await open(page);
  await expect(heading(page)).toHaveText("Metro Board");
  await expect(page.getByRole("button", { name: /Open display|Save this map view|Revoke/ })).toHaveCount(0);
  await press(page, /Show pairing code/);
  await expect(page.locator(".b-digits")).toHaveText("482 917");
  await expect(page.locator(".b-page")).toContainText(/Expires in (10:00|9:5\d)/);
  await expect(page.locator(".b-page")).toContainText("Expires in 9:5");
  await press(page, "New code");
  await expect.poll(() => server.sent.filter((s) => s === "pair").length).toBe(2);
  await expect(page.locator(".b-digits")).toHaveText("482 917");
  // Nobody is signed in here, and leaving the code for that page doesn't end it.
  await press(page, "Continue on phone");
  await expect(page.getByRole("button", { name: "Sign in on your phone" })).toBeVisible();
  server.confirmed = true;
  await expect(heading(page)).toHaveText("Embarcadero", { timeout: 10_000 });
  await page.reload();
  await expect(heading(page)).toHaveText("Embarcadero");
  // One step back, past the code.
  await page.goBack();
  await expect(heading(page)).toHaveText("Metro Board");
});

test("a phone approves a screen by its code, and revokes one", async ({ page }) => {
  const server = await open(page, { url: "/?board=pair", signedIn: true });
  await expect(heading(page)).toHaveText("Pair a display");
  await expect(page.locator(".b-line")).toContainText("TV browser");
  await expect(page.locator(".b-line")).toContainText(/Last on \d+s ago/);
  const code = page.getByLabel("Six-digit code");
  await code.fill("12");
  await press(page, "Check code");
  await expect(page.getByRole("status")).toHaveText("Type the six digits on your display.");
  expect(server.sent).not.toContain("find");
  await code.fill("111 111");
  await code.press("Enter");
  await expect(page.getByRole("status")).toHaveText("Code not recognized. Check the six digits and try again.");
  await expect(code).toHaveValue("111 111");
  // What was typed before isn't sent from an empty field.
  await press(page, "Back");
  await press(page, /Confirm on phone/);
  await press(page, "Check code");
  await expect(page.getByRole("status")).toHaveText("Type the six digits on your display.");
  await code.fill("482 917");
  await press(page, "Check code");
  await expect(heading(page)).toHaveText("Connect this display?");
  await expect(page.locator(".h-panel")).toContainText("cannot access your account, location or billing");
  await press(page, "Decline");
  expect(server.sent).not.toContain("confirm");
  await code.fill("482917");
  await press(page, "Check code");
  await press(page, "Confirm pairing");
  await expect(page.getByRole("status")).toHaveText("Display connected.");
  await expect(page.locator(".b-line")).toHaveCount(2);
  await page.getByRole("button", { name: /^Revoke display/ }).first().click();
  await expect(page.locator(".b-line")).toHaveCount(1);
  await expect(page.getByRole("status")).toHaveText("Display revoked.");
});

test("leaving while a pairing is being confirmed still says that it was", async ({ page }) => {
  const server = await open(page, { url: "/?board", signedIn: true });
  let answer = () => {};
  server.slow = new Promise((done) => { answer = done; });
  await press(page, /Confirm on phone/);
  await page.getByLabel("Six-digit code").fill("482917");
  await press(page, "Check code");
  await press(page, "Confirm pairing");
  await expect(page.getByRole("button", { name: "Decline" })).toBeDisabled();
  await page.goBack();
  await expect(heading(page)).toHaveText("Metro Board");
  await press(page, /Confirm on phone/);
  await expect(page.locator(".b-line")).toHaveCount(1);
  answer();
  await expect(page.getByRole("status")).toHaveText("Display connected.");
  await expect(page.locator(".b-line")).toHaveCount(2);
});

test("a subscriber picks the stop, the forecast and the map's view, and finds them again", async ({ page }) => {
  const server = await open(page, { signedIn: true });
  await press(page, /Favorite station or commute/);
  await page.getByLabel("Stop or line").fill("church");
  await page.getByRole("button", { name: /^Church/ }).first().click();
  await expect(heading(page)).toHaveText("Metro Board");
  await expect(page.getByRole("button", { name: /^Open display/ })).toContainText("Church");
  await page.getByRole("switch", { name: "Weather forecast" }).check();
  const middle = page.locator(".h-map");
  await middle.hover();
  await page.keyboard.down("Control");
  for (let n = 0; n < 8; n++) await page.mouse.wheel(0, -20);
  await page.keyboard.up("Control");
  await press(page, "Save this map view");
  await expect(page.getByRole("status")).toHaveText("Map view saved on this device.");
  const spot = () => page.evaluate(() => JSON.parse(localStorage.getItem("tiny-transit:board-view")!).spot);
  expect((await spot()).zoom).toBeGreaterThan(1.3);
  await press(page, /^Open display/);
  await expect(heading(page)).toHaveText("Church");
  await expect(page.locator(".b-clock")).toContainText("Castro · 58°F forecast");
  await expect(page.locator(".b-credit")).toContainText("National Weather Service");
  await page.reload();
  await expect(heading(page)).toHaveText("Church");
  await page.goBack();
  await expect(heading(page)).toHaveText("Metro Board");
  await press(page, /^Open display/);
  await expect(rows(page).first()).toBeVisible();
  // The plan ends while it is open. The next read is 45 seconds later, or as soon as it is asked for.
  server.closed = true;
  await readNow(page);
  await expect(heading(page)).toHaveText("Display paused");
});

const end = (name: string, lat: number, lon: number) => ({ name, detail: "", lat, lon });
const commute = { id: "one", name: "To my doctor", from: end("My flat", 37.7693, -122.4292), to: end("My clinic", 37.7892, -122.4014), avoid: [] };
for (const size of [[320, 568], [1440, 900]] as [number, number][]) {
  test(`a commute's board keeps still as its first connection comes in (${size.join("x")})`, async ({ page }) => {
    let answer = () => {};
    const late = new Promise<void>((done) => { answer = done; });
    await watchShifts(page);
    await open(page, { signedIn: true, size, late, store: { "tiny-transit:commutes": JSON.stringify([commute]), "tiny-transit:board-view": JSON.stringify({ source: { is: "commute", id: "one" } }) } });
    await press(page, /^Open display/);
    await expect(page.locator(".b-board")).toContainText("Connecting…");
    await page.waitForTimeout(600);
    const before = await shiftsOf(page);
    answer();
    await expect(rows(page)).not.toHaveCount(0);
    await page.waitForTimeout(500);
    expect(await shiftsOf(page) - before).toBeLessThanOrEqual(0.05);
  });
}
test("a commute shows its lines, and nothing of its name or ends", async ({ page }) => {
  await open(page, { signedIn: true, store: { "tiny-transit:commutes": JSON.stringify([commute, { ...commute, id: "two", name: "My secret" }, { ...commute, id: "three", name: "Anywhere", from: "here" }]) } });
  await press(page, /Favorite station or commute/);
  await expect(page.getByRole("button", { name: /^Saved commute/ })).toHaveCount(2);
  await expect(page.locator("body")).not.toContainText(/doctor|secret/);
  await press(page, /^Saved commute 1/);
  await expect(page.getByRole("button", { name: /^Open display/ })).toContainText("Commute · Private labels hidden");
  await press(page, /^Open display/);
  await expect(heading(page)).toHaveText("Next connections");
  await expect(rows(page).first().locator("strong")).toHaveText(/^~?\d+$|^Now$/);
  await expect(page.locator("body")).not.toContainText(/My flat|My clinic|doctor/);
});

for (const asks of ["nobody", "the rider", "the device"]) {
  test(`vehicles glide unless less motion is asked for (${asks})`, async ({ page }) => {
    await open(page, { token: true, size: [1280, 800], store: asks === "the rider" ? { "tiny-transit:reduce-motion": "1" } : {} });
    await expect(rows(page)).toHaveCount(4);
    // While the display is open, as on a TV that stays on.
    if (asks === "the device") await page.emulateMedia({ reducedMotion: "reduce" });
    const places = () => page.locator(".h-live").evaluate((e) => (e as HTMLCanvasElement).toDataURL());
    await expect(page.locator(".h-live")).toHaveAttribute("data-vehicles", /[1-9]/);
    // Those that were under way stop where they are.
    await page.waitForTimeout(500);
    const there = await places();
    await page.waitForTimeout(3000);
    expect(await places() === there).toBe(asks !== "nobody");
    await expect(page.locator("#app")).toHaveJSProperty("dataset.still", asks === "nobody" ? undefined : "");
  });
}

test("says so when the screen may sleep, and asks again when it is looked at", async ({ page }) => {
  await open(page, { token: true, lock: "refused" });
  await expect(page.locator(".b-wake")).toHaveText("Wake lock unavailable · Screen may sleep");
  await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
  await expect.poll(() => page.evaluate(() => (window as unknown as { locks: { asked: number } }).locks.asked)).toBe(2);
});

test("large text fits a phone", async ({ page }) => {
  await open(page, { token: true, signedIn: true });
  const large = () => page.addStyleTag({ content: "html { font-size: 200% !important; }" });
  await large();
  await expect(rows(page)).toHaveCount(4);
  expect(await overflows(page)).toEqual([]);
  for (const [button, title] of [["Settings", "Metro Board"], [/Confirm on phone/, "Pair a display"]] as const) {
    await press(page, button);
    await expect(heading(page)).toHaveText(title);
    expect(await overflows(page)).toEqual([]);
  }
});

test("there is no such page while the server has it switched off", async ({ page }) => {
  await open(page, { on: false, token: true });
  await expect(page.locator("#map")).toBeAttached();
  await expect(page.locator(".b-face")).toHaveCount(0);
  await expect(page.locator(".h-sheet")).toHaveCount(0);
});

test("nor while the server doesn't say", async ({ page }) => {
  await open(page, { on: false });
  await page.route(/\/api\/board$/, (r) => r.abort());
  await page.reload();
  await expect(page.locator("#map")).toBeAttached();
  await expect(page.locator(".h-sheet")).toHaveCount(0);
});
