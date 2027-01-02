// The free map behind /?home=new, for someone without a subscription, on a recorded weekday morning.
import { readFileSync } from "node:fs";
import { type Page, expect, test } from "@playwright/test";
import { streetRailFrom } from "../src/map/sf";

const recording = JSON.parse(readFileSync(new URL("../public/demo/sf.json", import.meta.url), "utf8")), [frame] = recording.frames;
const HERE = { latitude: 37.77145, longitude: -122.434 };
/** As worker/src/public-data.ts sends them. */
const FREE = ["id", "destination", "direction", "service", "mode", "lat", "lon", "bearing", "previous", "line", "x", "y", "angle", "time", "idle"];
type Vehicle = { id: string; line: string; time: number; x: number; y: number };
const vehicles: Vehicle[] = frame.changed.map((v: object) => Object.fromEntries(Object.entries(v).filter(([k]) => FREE.includes(k))));

interface Setup { url?: string; pass?: boolean; open?: boolean; change?: (all: Vehicle[]) => Vehicle[] }
async function free(page: Page, { url = "/?home=new", pass = false, open = true, change = (v) => v }: Setup = {}) {
  const began = Date.now(), now = () => recording.recordedAt + 5 + Math.floor((Date.now() - began) / 1000);
  const state = { pass, change, asked: [] as string[] };
  page.on("request", (r) => { if (r.url().includes("/api/")) state.asked.push(new URL(r.url()).pathname); });
  await page.route("**/api/account", (r) => r.fulfill({ json: { signedIn: false, providers: ["google"], currency: null } }));
  await page.route("**/api/pass", (r) => r.fulfill({ status: state.pass ? 200 : 402, json: {} }));
  await page.route("**/api/sf-vehicles?buses=1", (r) => state.pass
    ? r.fulfill({ headers: { date: new Date(now() * 1000).toUTCString() }, json: { vehicles: frame.changed, upcoming: frame.upcoming, stale: { muni: false, bart: false } } })
    : r.fulfill({ status: 402, json: {} }));
  await page.route("**/api/public/sf-vehicles?buses=1", (r) => open || state.pass
    ? r.fulfill({ json: { generatedAt: now(), vehicles: state.change(vehicles), stale: { muni: false, bart: false } } }) : r.fulfill({ status: 402, json: {} }));
  // A station can ask for train details after sign-in. Keep Vite's current Date out of the recorded morning.
  await page.route("**/api/bart-trains", (r) => r.fulfill({
    headers: { date: new Date(now() * 1000).toUTCString() }, json: { generatedAt: now(), time: now(), known: true, trains: {}, cancelled: [] },
  }));
  await page.route("**/api/public/service", (r) => r.fulfill({ json: {
    generatedAt: now(), notices: { muni: { time: now(), known: true, items: [] }, bart: { time: now(), known: true, items: [] } },
    elevators: { time: now(), known: true, text: "", stations: [] }, trips: {},
  } }));
  await page.goto(url);
  if (open && !url.includes("signin")) await expect(row(page, "Haight St & Pierce St")).toBeVisible();
  return state;
}
const title = (page: Page) => page.locator(".h-panel h1");
const row = (page: Page, name: string) => page.locator(".h-choice", { hasText: name }).first();
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
/** How many vehicles the map has drawn. */
const shown = (page: Page) => page.locator(".h-live").evaluate((e) => Number((e as HTMLElement).dataset.vehicles ?? 0));
/** Nothing in the list says when anything comes. */
const noTimes = async (page: Page) => expect(await page.locator(".h-sheet").innerText()).not.toMatch(/\d\s*min\b(?! ago)|\d:\d\d|[Ss]cheduled|No prediction/);
const camera = (page: Page) => page.locator(".h-map").evaluate((e) => { const { scale, ox, oy } = (e as HTMLElement).dataset; return [scale, ox, oy].join(); });

test("opens on the city without asking who or where anyone is", async ({ page }) => {
  await page.addInitScript(() => { navigator.geolocation.watchPosition = () => { throw new Error("asked"); }; });
  const errors: Error[] = [];
  page.on("pageerror", (e) => errors.push(e));
  const state = await free(page);
  await expect(title(page)).toContainText("Explore San Francisco");
  await expect(row(page, "Embarcadero")).toContainText("BART");
  await noTimes(page);
  await expect.poll(() => shown(page)).toBeGreaterThan(0);
  await expect(button(page, "Account")).toBeVisible();
  expect(state.asked).not.toContain("/api/account");
  expect(errors).toEqual([]);
});

test("vehicles come in at the same zoom as on today's map", async ({ page }) => {
  await free(page);
  const live = page.locator(".h-live"), kinds = () => live.evaluate((e) => (e as HTMLElement).dataset.shown!.replace(/ \d+/g, ""));
  const rail = streetRailFrom(390, 844);
  await expect.poll(kinds).toBe("bart,metro,train");
  for (const [scale, shown] of [[rail * 1.02, "bart,cable,f,metro,train"], [2.45, "bart,cable,f,metro,train"], [2.55, "bart,bus,cable,f,metro,train"]] as const) {
    await page.locator(".h-map").evaluate((e, scale) => {
      const { left, top } = e.getBoundingClientRect(), map = e as HTMLElement;
      // 0.006 is what a trackpad's pinch does for each px, and one event does no more than 25.
      const px = -Math.log(scale / Number(map.dataset.scale)) / 0.006, times = Math.ceil(Math.abs(px) / 20);
      for (let n = 0; n < times; n++) map.dispatchEvent(new WheelEvent("wheel", { deltaY: px / times, ctrlKey: true, cancelable: true, clientX: left + 200, clientY: top + 250 }));
    }, scale);
    await expect.poll(async () => Number(await live.getAttribute("data-scale"))).toBeCloseTo(scale, 1);
    expect(await kinds()).toBe(shown);
  }
});

test("a station lists its lines, and one leads to a vehicle that can be followed", async ({ page }) => {
  await free(page);
  await row(page, "Embarcadero").click();
  await expect(title(page)).toHaveText("Embarcadero");
  await expect(page.locator(".h-head .h-fresh")).toHaveText("Station · San Francisco");
  await expect(row(page, "Muni Metro")).toContainText("J · K · L · M · N");
  await expect(row(page, "BART")).toContainText("Blue · Green · Red · Yellow");
  await noTimes(page);
  await row(page, "F Market & Wharves").click();
  await expect(page.locator(".h-head")).toContainText(/Streetcar · Position \d+(s| min) ago/);
  await expect(page.locator(".h-identity")).toContainText(/bound\s*Next · /);
  await noTimes(page);
  const before = await camera(page);
  await button(page, "Follow vehicle").click();
  await expect(button(page, "Stop following")).toBeFocused();
  // With the streetcars before and behind it, as on today's map, though streetcars don't show from this far otherwise.
  await expect.poll(() => page.locator(".h-live").getAttribute("data-shown")).toMatch(/^f [2-9]$/);
  expect(await camera(page)).not.toBe(before);
  await button(page, "Stop following").click();
  await expect(button(page, "Follow vehicle")).toBeFocused();
  await expect.poll(() => camera(page)).toBe(before);
  await button(page, "Close").click();
  await expect(title(page)).toHaveText("Embarcadero");
  await expect(row(page, "F Market & Wharves")).toBeFocused();
  await row(page, "BART").click();
  await expect(page.locator(".h-compare", { hasText: "Antioch" })).toBeVisible();
  await expect(page.locator(".h-compare", { hasText: "Ocean Beach" })).toHaveCount(0);
});

test("following holds until the map is dragged, and says when the vehicle is lost", async ({ page }) => {
  const state = await free(page);
  await page.getByRole("button", { name: "Search stops or lines" }).click();
  await page.getByRole("searchbox").fill("judah");
  await row(page, "N Judah").click();
  await button(page, "Follow vehicle").click();
  const box = (await page.locator(".h-map").boundingBox())!;
  await page.mouse.move(box.x + 60, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + 140, box.y + 220, { steps: 5 });
  await page.mouse.up();
  await button(page, "Follow vehicle").click();
  await expect(button(page, "Stop following")).toBeVisible();
  state.change = (all) => all.filter((v) => v.line !== "N");
  // The page asks again when it is looked at.
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.locator(".h-head")).toContainText(/Last position (\d+s|1 min) ago/);
  state.change = (all) => all.map((v) => v.line === "N" ? { ...v, time: v.time - 420 } : v);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.locator(".h-say")).toContainText("Following pauses until this vehicle reports again.");
  await expect(page.locator(".h-head")).toContainText(/Last position \d+ min ago/);
  await expect.poll(() => shown(page)).toBe(0);
  state.change = (all) => all;
  await button(page, "Retry").click();
  await expect(page.locator(".h-say")).toHaveCount(0);
});

test("a stop shows both ways and where its buses are, and keeps its place through the offer", async ({ page }) => {
  const state = await free(page);
  await row(page, "Haight St & Pierce St").click();
  await expect(page.locator(".h-head")).toContainText("Muni · 7 Haight");
  await expect(page.locator(".h-compare", { hasText: "Ocean Beach" })).toContainText("Westbound");
  await expect.poll(() => shown(page)).toBeGreaterThan(0);
  await noTimes(page);
  await page.locator(".h-compare", { hasText: "Ocean Beach" }).click();
  await expect(page.locator(".h-next")).toContainText("Ocean Beach");
  await noTimes(page);
  await expect(button(page, "See live departures")).toBeVisible();
  // They subscribed, and the page is a new one.
  state.pass = true;
  await page.reload();
  await expect(title(page)).toHaveText("Haight St & Pierce St");
  await expect(page.locator(".h-next")).toContainText(/Ocean Beach\s*Westbound\s*\d+ min/);
  await expect(button(page, "See live departures")).toHaveCount(0);
});

/** As the server answers to someone who has signed in. */
const signedIn = (page: Page, access: boolean) => page.route("**/api/account*", (r) => r.fulfill({ json: { signedIn: true, access, providers: ["google"], currency: "usd", identities: [{ provider: "google", email: "rider@example.com" }], free: false, subscriptions: [], canSubscribe: true, trialUsed: false } }));
const drag = async (page: Page) => {
  const box = (await page.locator(".h-map").boundingBox())!, [x, y] = [box.x + box.width / 2, box.y + 150];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 60, y + 30, { steps: 5 });
  await page.mouse.up();
};

test("the stop and the map are as they were after the sign-in and the payment", async ({ page }) => {
  const state = await free(page);
  await row(page, "Embarcadero").click();
  await expect(title(page)).toHaveText("Embarcadero");
  await drag(page);
  const before = await camera(page);
  await button(page, "See live departures").click();
  await expect(page.locator("dialog[open]")).toBeVisible();
  await page.route("**/api/auth/google*", (r) => r.fulfill({ status: 302, headers: { location: "/?home=new&signin=ok" } }));
  await page.route("**/api/billing/checkout", (r) => r.fulfill({ json: { url: "/?subscribe=cancelled" } }));
  await page.locator("dialog[open]").getByRole("button", { name: "Sign in", exact: true }).click();
  await signedIn(page, false);
  for (const [leave, back] of [[".a-providers a", "Commuter Pro"], ["#a-buy", "Nothing was charged"]] as const) {
    await page.locator(leave).click();
    await expect(page.locator("dialog[open]")).toContainText(back);
    await expect(title(page)).toHaveText("Embarcadero");
    expect(await camera(page)).toBe(before);
  }
  // Back is the page before, not the payment.
  await page.goBack();
  await expect(title(page)).toContainText("Explore San Francisco");
  // A reload there isn't another sign-in, which would forget what this browser keeps.
  expect(new URL(page.url()).search).toBe("?home=new");
  await page.evaluate(() => localStorage.setItem("tt-account", "1"));
  await page.reload();
  await expect(title(page)).toContainText("Explore San Francisco");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await page.goForward();
  await expect(title(page)).toHaveText("Embarcadero");
  // Subscribed on another screen. A station has its departures now.
  state.pass = true;
  await page.route("**/api/snapshot", (r) => r.fulfill({ json: {} }));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.locator(".h-compare").first()).toContainText("min");
  await expect(title(page)).toHaveText("Embarcadero");
  expect(await camera(page)).toBe(before);
});

test("a sign-in that failed says so", async ({ page }) => {
  await free(page, { url: "/?home=new&signin=failed" });
  await expect(title(page)).toHaveText("Sign in");
  await expect(page.locator(".h-panel")).toContainText(/couldn’t sign you in/i);
  await page.goBack();
  await expect(title(page)).toContainText("Explore San Francisco");
});

test("the account opens from the free map, and leaves it as it was", async ({ page }) => {
  await free(page);
  await row(page, "Haight St & Pierce St").click();
  const stop = await camera(page);
  await button(page, "Account").click();
  await expect(title(page)).toHaveText("Account & settings");
  await expect(page.locator(".h-panel")).toContainText("Exploring without sign-in");
  // The offer from there leads to the payment too, and what comes after it is the same page.
  await page.getByRole("button", { name: /Commuter Pro/ }).click();
  await page.route("**/api/auth/google*", (r) => r.fulfill({ status: 302, headers: { location: "/?home=new&signin=ok" } }));
  await page.locator("dialog[open]").getByRole("button", { name: "Sign in", exact: true }).click();
  await signedIn(page, false);
  await page.getByRole("link", { name: "Continue with Google" }).click();
  await expect(page.locator("dialog[open]")).toContainText("Commuter Pro");
  await page.route("**/api/billing/checkout", (r) => r.fulfill({ json: { url: "/?subscribe=cancelled" } }));
  await page.locator("#a-buy").click();
  await expect(page.locator("dialog[open]")).toContainText("Nothing was charged");
  await page.getByRole("button", { name: "Back to map" }).click();
  await expect(title(page)).toHaveText("Haight St & Pierce St");
  expect(await camera(page)).toBe(stop);
});

test("a sign-in from the account comes back to it, over the same stop", async ({ page }) => {
  await free(page);
  await row(page, "Haight St & Pierce St").click();
  await drag(page);
  const stop = await camera(page);
  await button(page, "Account").click();
  await page.getByRole("button", { name: /^Sign in/ }).click();
  await page.route("**/api/auth/google*", (r) => r.fulfill({ status: 302, headers: { location: "/?home=new&signin=ok" } }));
  await expect(title(page)).toHaveText("Sign in");
  await signedIn(page, false);
  await page.getByRole("link", { name: "Continue with Google" }).click();
  await expect(title(page)).toHaveText("Account & settings");
  await expect(page.locator(".h-panel")).toContainText("rider@example.com");
  await page.goBack();
  await expect(title(page)).toHaveText("Haight St & Pierce St");
  expect(await camera(page)).toBe(stop);
});

test("live times open for someone whose payment came through just after the page opened", async ({ page }) => {
  const state = await free(page);
  await row(page, "Haight St & Pierce St").click();
  await signedIn(page, true);
  await page.route("**/api/account*", async (r) => {
    // The map was turned away by then.
    await expect.poll(() => state.asked.filter((p) => p === "/api/public/sf-vehicles").length).toBeGreaterThan(1);
    state.pass = true;
    await r.fallback();
  });
  await page.goto("/?home=new&signin=ok");
  await expect(row(page, "Use my location")).toHaveCount(0);
  await expect(page.locator(".h-panel")).toContainText("Nearby stops");
});

test("access without live times is explained, and not passed over", async ({ page }) => {
  await free(page);
  await signedIn(page, true);
  await page.goto("/?home=new&signin=ok");
  await expect(title(page)).toHaveText("Account & settings");
  await expect(page.locator(".h-panel")).toContainText("You have access, but");
});

test("notices are free, without saying when a vehicle was due, and nothing that needs a pass is asked for", async ({ page }) => {
  const state = await free(page), now = recording.recordedAt + 5;
  await page.route("**/api/public/service", (r) => r.fulfill({ json: {
    generatedAt: now, notices: { muni: { time: now, known: true, items: [{ id: "1", header: "7 Haight on detour", about: [{ line: "7" }] }] }, bart: { time: now, known: true, items: [] } },
    elevators: { time: now, known: true, text: "", stations: [] },
    trips: { time: now, known: true, cancelled: [{ tripId: "x", serviceDay: "20261231", line: "7", direction: 0, stops: { "Haight St & Pierce St": now + 600 } }], skipping: [] },
  } }));
  await page.reload();
  await row(page, "Haight St & Pierce St").click();
  await expect(page.locator(".h-panel")).toContainText("7 Haight on detour");
  await expect(page.locator(".h-panel")).not.toContainText(/cancell?ed/i);
  await noTimes(page);
  // Without a notice of its own, a line with a trip called off isn't said to be clear, and the others are.
  await expect(page.getByRole("button", { name: /Service & accessibility/ })).toContainText("1 active notice");
  await page.getByRole("button", { name: /Service & accessibility/ }).click();
  await expect(page.locator(".h-panel")).toContainText("7 Haight on detour");
  await expect(page.locator(".h-panel")).not.toContainText(/cancell?ed|\d:\d\d/i);
  await page.goBack();
  await page.goBack();
  await row(page, "Embarcadero").click();
  await row(page, "BART").click();
  await page.locator(".h-compare").first().click();
  await expect(page.locator(".h-next")).toBeVisible();
  await expect(page.getByRole("button", { name: /Service spacing|Next stop/ })).toHaveCount(0);
  await noTimes(page);
  expect(state.asked.filter((p) => /bart-trains|muni-spacing/.test(p))).toEqual([]);
});

test("a line isn't called clear while the free map keeps something back", async ({ page }) => {
  await free(page);
  const now = recording.recordedAt + 5, run = { tripId: "x", serviceDay: "20261231", line: "7", direction: 0 };
  const clear = { time: now, known: true, items: [] };
  const button = page.getByRole("button", { name: /Service & accessibility/ });
  for (const [trips, says] of [[{ known: true, cancelled: [{ ...run, stops: { "Haight St & Pierce St": now + 600 } }] }, "Notices unavailable"],
    [{ known: false }, "Notices unavailable"], [{ known: true, cancelled: [{ ...run, line: "22" }] }, "No active notices"]] as const) {
    await page.unroute("**/api/public/service");
    await page.route("**/api/public/service", (r) => r.fulfill({ json: { generatedAt: now, notices: { muni: clear, bart: clear }, elevators: { time: now, known: true, text: "", stations: [] }, trips } }));
    await page.goto("/?home=new");
    await row(page, "Haight St & Pierce St").click();
    await expect(button).toContainText(says);
    await expect(page.locator(".h-panel")).not.toContainText(/cancell?ed/i);
    await page.goBack();
  }
});

test("a try for the real location that fails leaves the chosen point", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.geolocation, "watchPosition", { value: (_: unknown, fail: (e: object) => void) => { setTimeout(() => fail({ code: 3 }), 50); return 1; } });
  });
  await free(page);
  await row(page, "Use my location").click();
  await page.getByRole("button", { name: "Allow while using" }).click();
  await expect(title(page)).toHaveText("Location unavailable");
  await page.getByRole("button", { name: "Choose a point on the map" }).click();
  await page.getByRole("button", { name: "Use this point" }).click();
  await expect(page.locator(".h-panel")).toContainText("Near you");
  await page.locator("#h-locate").click();
  await page.getByRole("button", { name: "Allow while using" }).click();
  await expect(title(page)).toHaveText("Location unavailable");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.locator(".h-panel")).toContainText("Near you");
});

test("a point being chosen stays the same when the list is pulled down and comes back", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await free(page);
  await row(page, "Use my location").click();
  await button(page, "Choose a stop instead").click();
  await row(page, "Choose a point on the map").click();
  await expect(page.locator("#h-start")).toBeVisible();
  const chosen = async () => {
    await page.waitForTimeout(300);
    const mark = (await page.locator("#h-start").boundingBox())!, [scale, ox, oy] = (await camera(page)).split(",").map(Number) as [number, number, number];
    return [(mark.x + mark.width / 2 - ox) / scale, (mark.y + mark.height / 2 - oy) / scale];
  };
  const same = (now: number[], was: number[]) => now.forEach((n, i) => expect(Math.abs(n - was[i]!)).toBeLessThan(1));
  const first = await chosen();
  await page.locator("#h-layers").click();
  await button(page, "Show more of the map").click();
  same(await chosen(), first);
  await page.mouse.move(150, 400);
  await page.mouse.down();
  await page.mouse.move(190, 300, { steps: 5 });
  await page.mouse.up();
  const moved = await chosen();
  expect(Math.abs(moved[1]! - first[1]!)).toBeGreaterThan(10);
  await page.locator("#h-strip").click();
  same(await chosen(), moved);
});

test("planning and commutes lead to the offer", async ({ page }) => {
  const state = await free(page);
  for (const name of ["Plan a trip", "Saved commutes"]) {
    await page.locator("#h-layers").click();
    await page.getByRole("button", { name }).click();
    await expect(page.locator("dialog[open]")).toContainText("Commuter Pro");
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(page.locator("#h-layers")).toBeFocused();
  }
  expect(state.asked.filter((p) => /bart-trains|muni-spacing|\/snapshot/.test(p))).toEqual([]);
});

test("the offer opens over the stop", async ({ page }) => {
  await free(page);
  await row(page, "Haight St & Pierce St").click();
  await button(page, "See live departures").click();
  await expect(page.locator("dialog[open]")).toBeVisible();
  await expect(title(page)).toHaveText("Haight St & Pierce St");
});

test("location is asked for when it is needed, and there is always another way", async ({ page, context }) => {
  await free(page);
  await row(page, "Use my location").click();
  await expect(title(page)).toHaveText("Find nearby stops");
  await button(page, "Choose a stop instead").click();
  await expect(title(page)).toHaveText("Location is off");
  await row(page, "Choose a point on the map").click();
  await expect(page.locator("#h-start")).toBeVisible();
  // A tap on a station is no press of it there. Close in, every stop on the map could take one.
  const map = (await page.locator(".h-map").boundingBox())!;
  for (let x = 40; x < 300; x += 20) await page.mouse.click(map.x + x, map.y + 200);
  await expect(page.locator("#h-start")).toBeVisible();
  await button(page, "Use this point").click();
  await expect(page.locator(".h-part")).toHaveText("Near you");
  await expect(page.locator(".h-me")).toBeVisible();
  await noTimes(page);
  // The pages that led here are gone from the way back.
  await row(page, "Service & accessibility").waitFor();
  await page.locator("[id^=h-e-]").first().click();
  await page.goBack();
  await expect(page.locator(".h-part")).toHaveText("Near you");
  // From a stop, that stop stays on the way back.
  await page.locator("[id^=h-e-]").first().click();
  const stop = await title(page).innerText();
  await page.getByRole("button", { name: "Center on my location" }).click();
  await button(page, "Choose a stop instead").click();
  await row(page, "Choose a point on the map").click();
  await button(page, "Use this point").click();
  await expect(page.locator(".h-part")).toHaveText("Near you");
  await page.goBack();
  await expect(title(page)).toHaveText(stop);
  // The button leads from the chosen place to the real one.
  await page.getByRole("button", { name: "Center on my location" }).click();
  await expect(title(page)).toHaveText("Find nearby stops");
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation(HERE);
  await page.reload();
  await expect(row(page, "Haight St & Pierce St")).toBeVisible();
  await expect(page.locator(".h-part")).toHaveText("Near you");
});

test("it opens on the whole city for someone whose place is known too", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation(HERE);
  await free(page);
  await expect(page.locator(".h-part")).toHaveText("Near you");
  await page.waitForTimeout(300);
  expect(Number(await page.locator(".h-map").getAttribute("data-scale"))).toBeLessThan(1);
});

test("allowing it lists the stops around, and a refusal says so", async ({ page, context }) => {
  await free(page);
  await row(page, "Use my location").click();
  await button(page, "Allow while using").click();
  await expect(title(page)).toHaveText("Location is off");
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.3, longitude: -121.9 });
  await row(page, "Try location again").click();
  await expect(title(page)).toHaveText("You’re outside San Francisco");
  await context.setGeolocation(HERE);
  await expect(page.locator(".h-part")).toHaveText("Near you");
  await expect(title(page)).toContainText("Explore San Francisco");
});

test("search finds lines and stops, and says when there are none", async ({ page }) => {
  await free(page);
  await page.getByRole("button", { name: "Search stops or lines" }).click();
  const query = page.getByRole("searchbox");
  await expect(query).toBeFocused();
  await query.press("Enter");
  await expect(title(page)).toHaveText("Find a stop or line");
  await query.fill("zzzz");
  await expect(page.locator(".h-say")).toContainText("No matching stops");
  await button(page, "Clear search").click();
  await expect(query).toBeFocused();
  await expect(query).toHaveValue("");
  await query.fill("haight pierce");
  await expect(page.locator("[data-found]").first()).toContainText("7 · Ocean Beach / Transit Center");
  await noTimes(page);
  await query.press("Enter");
  await expect(title(page)).toHaveText("Haight St & Pierce St");
  await page.goBack();
  await expect(query).toHaveValue("haight pierce");
});

test("a subscription that ends leaves the free map at the same stop", async ({ page }) => {
  const state = await free(page, { pass: true, open: false });
  await page.getByRole("button", { name: "Search stops or lines" }).click();
  await page.getByRole("searchbox").fill("haight pierce");
  await page.locator("[data-found]").first().click();
  await expect(page.locator(".h-compare", { hasText: "Ocean Beach" })).toContainText("min");
  await page.unroute("**/api/public/sf-vehicles?buses=1");
  await page.route("**/api/public/sf-vehicles?buses=1", (r) => r.fulfill({ json: { vehicles } }));
  state.pass = false;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(button(page, "See live departures")).toBeVisible();
  await expect(title(page)).toHaveText("Haight St & Pierce St");
  await noTimes(page);
});

test("a subscription that ends over the trip time leaves the free map's first page", async ({ page }) => {
  const state = await free(page, { url: "/?home=new&times=1", pass: true, open: false });
  await page.getByRole("button", { name: "Search stops or lines" }).click();
  await page.locator("#h-trip-plan").click();
  await page.locator("#h-p-when").click();
  await expect(title(page)).toHaveText("Trip time");
  await page.unroute("**/api/public/sf-vehicles?buses=1");
  await page.route("**/api/public/sf-vehicles?buses=1", (r) => r.fulfill({ json: { vehicles } }));
  state.pass = false;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(title(page)).toContainText("Explore San Francisco");
});

test("a subscriber can look at the free map", async ({ page }) => {
  await free(page, { url: "/?home=free", pass: true });
  await expect(title(page)).toContainText("Explore San Francisco");
  await noTimes(page);
});

for (const [name, width, height] of [["phone", 390, 844], ["narrow", 320, 690], ["desktop", 1440, 900], ["upright", 820, 1180]] as const) for (const text of [100, 200]) {
  test(`fits and can be pressed: ${name}, text at ${text}%`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await free(page);
    await page.evaluate((t) => { document.documentElement.style.fontSize = `${t}%`; }, text);
    const check = async () => {
      expect(await page.evaluate(() => [document.documentElement, ...document.querySelectorAll(".h-sheet, .h-panel, .h-panel *, .h-foot *")]
        .filter((e) => e instanceof HTMLElement && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline").map((e) => `${e.className} ${e.scrollWidth}>${e.clientWidth}`))).toEqual([]);
      // A marker on the map can move between two looks.
      await expect.poll(() => page.locator("#app button:visible").evaluateAll((all) => all.filter((b) => {
        b.scrollIntoView({ block: "center" });
        const r = b.getBoundingClientRect(), top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return r.width < 43.9 || r.height < 43.9 || !top || !b.contains(top);
      }).map((b) => b.id))).toEqual([]);
    };
    await check();
    await row(page, "Embarcadero").click();
    await check();
    await row(page, "F Market & Wharves").click();
    await button(page, "Follow vehicle").click();
    await check();
    await page.getByRole("button", { name: "Search stops or lines" }).click();
    await check();
  });
}

test("the free map leaves a saved trip as it was", async ({ page }) => {
  const trip = JSON.parse(readFileSync(new URL("./active-trip.json", import.meta.url), "utf8"));
  // It has begun, and without a bus it needs no timetable, so any answer could work it out again.
  const [walk, , last, train] = trip.trip.legs;
  const legs = [{ ...walk, to: last.to, path: [walk.path[0], last.path.at(-1)] }, train];
  const kept = JSON.stringify({ ...trip, trip: { ...trip.trip, legs } }, (key, value) => ["startAt", "endAt", "at"].includes(key) ? value - 300 : value);
  await page.addInitScript((value) => {
    if (!sessionStorage.seen) localStorage.setItem("tiny-transit:active-trip", value);
    sessionStorage.seen = "1";
  }, kept);
  await page.context().grantPermissions(["geolocation"]);
  await page.context().setGeolocation({ latitude: 37.7715, longitude: -122.434 });
  // Days after it, the trip would be over.
  await page.clock.install({ time: (recording.recordedAt + 5) * 1000 });
  await free(page);
  // Once more with what the notices say already there.
  const answer = page.waitForResponse("**/api/public/service");
  await page.clock.runFor(61_000);
  await answer;
  await expect(page.locator(".h-panel")).toContainText("Near you");
  expect(await page.evaluate(() => localStorage.getItem("tiny-transit:active-trip"))).toBe(kept);
});

test("a trip from before the subscription ended stays out of the free map", async ({ page }) => {
  const trip = readFileSync(new URL("./active-trip.json", import.meta.url), "utf8");
  await page.addInitScript((kept) => localStorage.setItem("tiny-transit:active-trip", kept), trip);
  const state = await free(page);
  await expect(title(page)).toContainText("Explore San Francisco");
  await expect(row(page, "Return to your trip")).toHaveCount(0);
  const whole = await camera(page);
  await page.evaluate(() => {
    const { home } = history.state;
    history.replaceState({ ...history.state, home: { steps: [home.now], now: { ...home.now, spot: { ...home.now.spot, zoom: 4 }, view: { is: "ride" } } } }, "");
  });
  await page.reload();
  await expect(title(page)).toContainText("Explore San Francisco");
  await noTimes(page);
  // The trip's part of the map isn't left behind either.
  await expect.poll(() => camera(page)).toBe(whole);
  // It is open again with a subscription.
  state.pass = true;
  await page.reload();
  await expect(title(page)).toHaveText("Balboa Park");
});

test("going back leaves the map where the location button took it", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation(HERE);
  await free(page);
  const scale = () => page.locator(".h-map").evaluate((e) => Number((e as HTMLElement).dataset.scale));
  await expect(page.locator(".h-part")).toHaveText("Near you");
  await page.locator("#h-layers").click();
  await page.locator('[data-map="all"]').click();
  await page.keyboard.press("Escape");
  const whole = await scale();
  await page.locator(".h-choice").first().click();
  await page.locator("#h-locate").click();
  await expect.poll(scale).toBeGreaterThan(whole * 1.5);
  const close = await scale();
  await page.goBack();
  await expect(page.locator(".h-part")).toHaveText("Near you");
  await page.waitForTimeout(300);
  expect(await scale()).toBeCloseTo(close, 4);
});

test("a service that is switched off leaves the lists too, and there is no way to Market Street", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation(HERE);
  await free(page);
  await page.getByRole("button", { name: "Map menu and layers" }).click();
  const dialog = page.getByRole("dialog", { name: "Map menu" });
  await expect(dialog.getByRole("button", { name: "Market Street" })).toHaveCount(0);
  await dialog.getByRole("switch", { name: "Muni buses" }).uncheck();
  await page.keyboard.press("Escape");
  await expect(row(page, "Haight St & Pierce St")).toHaveCount(0);
  await expect(row(page, "Duboce Park")).toBeVisible();
  await page.locator("#h-find").click();
  await page.getByRole("searchbox").fill("haight pierce");
  await row(page, "Haight St & Pierce St").click();
  await expect(page.locator(".h-empty")).toContainText("The services here are hidden.");
  await button(page, "Show them").click();
  await expect(page.locator(".h-compare", { hasText: "Ocean Beach" })).toBeVisible();
});
