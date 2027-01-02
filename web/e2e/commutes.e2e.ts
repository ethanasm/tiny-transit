// Saved commutes on the new home, over the same recorded morning as home.e2e.ts.
import { readFileSync } from "node:fs";
import { type Page, expect, test } from "@playwright/test";

const recording = JSON.parse(readFileSync(new URL("../public/demo/sf.json", import.meta.url), "utf8")), [frame] = recording.frames;
const FILLMORE = { name: "Fillmore St & Haight St", detail: "Stop", lat: 37.7718, lon: -122.4303 };
const EMBARCADERO = { name: "Embarcadero", detail: "Station", lat: 37.7929, lon: -122.397 };
const WORK = { id: "work", name: "Work", from: FILLMORE, to: EMBARCADERO, avoid: [] };
const KEY = "tiny-transit:commutes";

interface Setup { at?: number; saved?: unknown[]; here?: { latitude: number; longitude: number }; size?: [number, number] }
async function open(page: Page, { at, saved = [WORK], here = { latitude: 37.77145, longitude: -122.434 }, size = [390, 844] }: Setup = {}) {
  const feed = { up: true }, began = Date.now();
  await page.setViewportSize({ width: size[0], height: size[1] });
  await page.context().grantPermissions(["geolocation"]);
  await page.context().setGeolocation(here);
  // Only once, as the page's own changes have to outlive a reload.
  await page.addInitScript(([key, list]) => { localStorage.getItem(key!) ?? localStorage.setItem(key!, list!); }, [KEY, JSON.stringify(saved)]);
  await page.route("**/api/account", (r) => r.fulfill({ json: { signedIn: true, access: true, free: true, subscriptions: [] } }));
  // Move the server clock and reports together. The recorded departures
  // describe the original morning only.
  const reports = at === undefined ? frame.changed : frame.changed.map((v: { time: number }) => ({ ...v, time: v.time + at - recording.recordedAt }));
  await page.route("**/api/sf-vehicles?buses=1", (r) => feed.up
    ? r.fulfill({
      headers: at === undefined ? {} : { date: new Date(at * 1000).toUTCString() },
      json: { vehicles: reports, upcoming: at === undefined ? frame.upcoming : [], stale: { muni: false, bart: false } },
    }) : r.fulfill({ status: 503, json: {} }));
  await page.route("**/api/public/service", (r) => {
    const time = (at ?? recording.recordedAt + 5) + Math.floor((Date.now() - began) / 1000), none = { time, known: true, items: [] };
    return r.fulfill({ json: { generatedAt: time, notices: { muni: none, bart: none }, elevators: { time, known: true, text: "", stations: [] }, trips: {} } });
  });
  await page.goto("/?home=new");
  return feed;
}
const row = (page: Page) => page.locator(".c-answer");
const title = (page: Page) => page.locator(".h-panel h1");
const stored = (page: Page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), KEY);
async function list(page: Page) {
  await page.getByRole("button", { name: "Map menu and layers" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Saved commutes" }).click();
  await expect(title(page)).toHaveText("Saved commutes");
}

test("shows the saved trip over the nearby stops", async ({ page }) => {
  await open(page);
  await expect(row(page)).toContainText(/^Work · \S+( → \S+)?Board ~?\d+:\d\d.* · Arrive ~?\d+:\d\d · \d+(s| min) ago$/);
  await expect(page.locator(".h-row").first()).toBeVisible();
});

test("shows nothing of commutes without one, and an empty list", async ({ page }) => {
  await open(page, { saved: [] });
  await expect(page.locator(".h-row").first()).toBeVisible();
  await expect(page.locator(".c-now")).toHaveCount(0);
  // The planner's thread is large, and there is nothing for it to do.
  await page.waitForTimeout(1000);
  expect(page.workers()).toHaveLength(0);
  await list(page);
  await expect(page.locator(".h-panel")).toContainText("Save a trip to see it on Home.");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.locator("#h-layers")).toBeVisible();
  await expect(title(page)).toContainText("Nearby stops");
});

test("shows the way home at work, and the next one where that ends", async ({ page }) => {
  const home = { ...WORK, id: "home", name: "Home", from: EMBARCADERO, to: FILLMORE }, gym = { ...WORK, id: "gym", name: "Gym", from: "here", to: EMBARCADERO };
  await open(page, { saved: [WORK, home], here: { latitude: 37.7929, longitude: -122.397 } });
  await expect(row(page)).toContainText(/^Home · .*Arrive/);
  await page.evaluate(([key, list]) => localStorage.setItem(key!, list!), [KEY, JSON.stringify([gym, WORK])]);
  await page.reload();
  await expect(row(page)).toContainText(/^Work · .*Arrive/);
});

test("says that it is offline, and tries again when pressed", async ({ page }) => {
  const feed = await open(page, { saved: [{ ...WORK, from: "here" }] });
  await expect(row(page)).toContainText("Arrive");
  feed.up = false;
  await page.reload();
  await expect(row(page)).toContainText(/Offline · /, { timeout: 15_000 });
  await expect(row(page)).not.toContainText(/Board \d+:\d\d ·/);
  feed.up = true;
  if (await page.getByText("Tap to retry").count()) await row(page).click();
  await expect(row(page)).toContainText(/Board ~?\d+:\d\d.* ago$/, { timeout: 20_000 });
  await expect(row(page)).not.toContainText("Offline");
});

test("edits, reverses and deletes", async ({ page }) => {
  await open(page);
  await list(page);
  await page.getByRole("button", { name: "Edit Work" }).click();
  await expect(title(page)).toBeFocused();
  await expect(title(page)).toHaveText("Edit commute");
  await page.getByRole("textbox", { name: "Name" }).fill("Home again");
  await page.getByRole("button", { name: "Reverse direction" }).click();
  await expect(page.locator(".c-body")).toContainText(/Embarcadero.*Fillmore/);
  await expect(page.getByRole("textbox", { name: "Name" })).toHaveValue("Home again");
  await page.getByRole("switch", { name: "Prefer no transfers" }).check();
  await page.getByRole("switch", { name: /^Leave after/ }).check();
  await page.locator("#h-after").fill("17:30");
  await expect(page.getByRole("switch", { name: "Leave after 5:30 PM" })).toBeChecked();
  // The page draws itself again every few seconds.
  await page.waitForTimeout(5500);
  await expect(page.getByRole("textbox", { name: "Name" })).toHaveValue("Home again");
  await page.getByRole("button", { name: "Save commute" }).click();
  await expect(title(page)).toHaveText("Saved commutes");
  expect(await stored(page)).toEqual([{ ...WORK, name: "Home again", from: EMBARCADERO, to: FILLMORE, direct: true, after: 1050 }]);

  await page.reload();
  await expect(title(page)).toHaveText("Saved commutes");
  await page.getByRole("button", { name: "Edit Home again" }).click();
  await page.getByRole("button", { name: "Delete commute" }).click();
  await expect(page.getByRole("dialog")).toContainText("Remove Home again from this device?");
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  expect(await stored(page)).toHaveLength(1);
  await page.getByRole("button", { name: "Delete commute" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete commute" }).click();
  await expect(page.locator(".h-panel")).toContainText("Save a trip to see it on Home.");
  expect(await stored(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(title(page)).toContainText("Nearby stops");
  await expect(page.locator(".c-now")).toHaveCount(0);
});

test("saves a trip and opens it again from Home", async ({ page }) => {
  await open(page, { saved: [] });
  await page.getByRole("button", { name: "Map menu and layers" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Plan a trip" }).click();
  await page.getByLabel("To", { exact: true }).fill("embarcadero");
  await page.getByRole("group", { name: "Places to go" }).getByRole("button").first().click();
  await page.getByRole("button", { name: "Find trips" }).click();
  await page.locator(".h-way-to").first().click();
  await page.getByRole("button", { name: "Save commute" }).click();
  await expect(title(page)).toHaveText("Save commute");
  await expect(page.getByRole("button", { name: "Reverse direction" })).toHaveCount(0);
  await page.getByRole("textbox", { name: "Name" }).fill("Work");
  await page.keyboard.press("Enter");
  await expect(title(page)).toHaveText("Saved commutes");
  expect(await stored(page)).toMatchObject([{ name: "Work", from: "here", to: { name: "Embarcadero" } }]);

  // Back goes to the trip that it was saved from.
  await page.goBack();
  await expect(page.getByRole("button", { name: "Save commute" })).toBeVisible();
  // The same address would open the same view again.
  await page.goto("/terms.html");
  await page.goto("/?home=new");
  await expect(row(page)).toContainText(/^Work · .*Arrive/);
  await row(page).click();
  await expect(title(page)).toHaveText("Embarcadero");
  await expect(page.locator(".h-leg").first()).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(row(page)).toBeFocused();
  await list(page);
  await page.getByRole("button", { name: /^Work/ }).click();
  await expect(page.locator(".h-way-to").first()).toBeVisible();
});

test("starts the trip it shows, and comes back once that has ended", async ({ page }) => {
  await open(page, { saved: [{ ...WORK, from: "here" }] });
  await page.getByRole("button", { name: "Start Work" }).click();
  await expect(page.locator(".h-sheet")).toHaveAttribute("data-view", "ride");
  await page.goBack();
  // The trip under way takes the commute's place, and can't be replaced by a slip.
  await expect(page.locator("#h-trip")).toContainText("Embarcadero");
  await expect(row(page)).toHaveCount(0);
  await page.locator("#h-trip").click();
  await page.getByRole("button", { name: "Stop trip" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Stop trip" }).click();
  await expect(page.getByRole("button", { name: "Start Work" })).toBeVisible();
});

/** Two tabs of one browser with the same commute open to edit. */
async function twoTabs(page: Page) {
  const other = await page.context().newPage();
  for (const tab of [page, other]) {
    await open(tab);
    await list(tab);
    await tab.getByRole("button", { name: "Edit Work" }).click();
  }
  return other;
}

test("doesn't bring back what another tab has deleted", async ({ page }) => {
  const other = await twoTabs(page);
  await page.getByLabel("Name", { exact: true }).fill("New name");
  await other.getByRole("button", { name: "Delete commute" }).click();
  await other.getByRole("dialog").getByRole("button", { name: "Delete commute" }).click();
  await expect(page.getByRole("alert")).toHaveText("“Work” was deleted in another tab.");
  await expect(title(page)).toHaveText("Saved commutes");
  await expect(title(page)).toBeFocused();
  // Not through the browser's Forward either.
  await page.goForward();
  await expect(page.getByRole("button", { name: "Save commute" })).toHaveCount(0);
  expect(await stored(page)).toEqual([]);
  // Said once.
  await page.goBack();
  await expect(title(page)).toHaveText("Saved commutes");
  await page.getByRole("button", { name: "Close" }).click();
  await expect(title(page)).toContainText("Nearby stops");
  await page.goForward();
  await expect(title(page)).toHaveText("Saved commutes");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("leaves with a sign-out in another tab, whatever is open", async ({ page }) => {
  const other = await twoTabs(page);
  await page.getByRole("button", { name: "Delete commute" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  // What signing out does to what the browser keeps.
  await other.evaluate((key) => {
    localStorage.removeItem(key);
    localStorage.setItem("tt-forgotten", String(Date.now()));
  }, KEY);
  await expect(page).not.toHaveURL(/home=new/);
});

test("asks again about what another tab has edited", async ({ page }) => {
  const other = await twoTabs(page), question = page.getByRole("dialog").getByRole("button", { name: "Delete commute" });
  await page.getByRole("button", { name: "Delete commute" }).click();
  await expect(question).toBeVisible();
  await other.getByLabel("Name", { exact: true }).fill("Office");
  await other.getByLabel("Name", { exact: true }).press("Enter");
  await expect(question).toBeHidden();
  await expect(page.getByRole("alert")).toHaveText("“Work” was changed in another tab. Open it again to edit it.");
  await page.getByRole("button", { name: "Edit Office" }).click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Office");
  await page.getByLabel("Name", { exact: true }).fill("Desk");
  // A tab that slept through the change hears of it only when it saves.
  await page.evaluate((key) => localStorage.setItem(key, localStorage.getItem(key)!.replace("Office", "Lab")), KEY);
  await page.getByRole("button", { name: "Save commute" }).click();
  await expect(page.getByRole("alert")).toContainText("“Office” was changed in another tab.");
  expect(await stored(page)).toMatchObject([{ id: "work", name: "Lab" }]);
});

test("keeps an open form when another tab changes another commute", async ({ page }) => {
  const other = await twoTabs(page);
  await page.getByLabel("Name", { exact: true }).fill("Office");
  await other.evaluate(([key, gym]) => localStorage.setItem(key!, JSON.stringify([...JSON.parse(localStorage.getItem(key!)!), JSON.parse(gym!)])), [KEY, JSON.stringify({ ...WORK, id: "gym", name: "Gym" })]);
  await page.getByLabel("Name", { exact: true }).press("Enter");
  await expect(title(page)).toHaveText("Saved commutes");
  expect(await stored(page)).toMatchObject([{ name: "Office" }, { name: "Gym" }]);
});

test("a skipped hour needs a new time before starting, even after reload", async ({ page }) => {
  const saved = [{ ...WORK, after: 150 }];
  await open(page, { saved, at: Date.parse("2027-03-14T01:50-08:00") / 1000 });
  await expect(row(page)).toBeVisible();
  await expect(row(page)).not.toContainText("Checking times", { timeout: 15_000 });
  expect(await stored(page)).toEqual(saved);
  await page.reload();
  await expect(row(page)).toBeVisible();
  await expect(row(page)).not.toContainText("Checking times", { timeout: 15_000 });
  expect(await stored(page)).toEqual(saved);
  const message = await row(page).innerText();
  expect.soft(message).toMatch(/2:30|clocks?|time change|daylight saving/i);
  expect.soft(message).toMatch(/choose|change|pick|invalid|doesn.t exist|skip|unavailable|another time/i);
  const start = page.getByRole("button", { name: "Start Work", disabled: false });
  await expect(start).toBeHidden();
});

for (const [now, after, label, local] of [
  ["2027-03-13T01:50-08:00", 150, "2:30 AM", "2027-03-13T02:30-08:00"],
  ["2027-03-14T00:30-08:00", 1410, "11:30 PM", "2027-03-14T23:30-07:00"],
  ["2027-11-07T01:50-07:00", 150, "2:30 AM", "2027-11-07T02:30-08:00"],
] as const) {
  test("saved departure from " + now + " survives list, selection and Start", async ({ page }) => {
    const saved = [{ ...WORK, after }], expected = Date.parse(local) / 1000;
    await open(page, { saved, at: Date.parse(now) / 1000 });
    await expect(row(page)).toContainText("After " + label, { timeout: 15_000 });
    await page.reload();
    await expect(row(page)).toContainText("After " + label, { timeout: 15_000 });
    await list(page);
    await page.getByRole("button", { name: /^Work/ }).click();
    await expect(page.locator(".h-by")).toContainText("After " + label);
    const departure = () => page.evaluate(() => history.state.home.now.view.ask.after);
    expect.soft(await departure()).toBe(expected);
    await page.locator(".h-way-to").first().click();
    const boarding = page.locator(".h-leg strong").first();
    await expect(boarding).toBeVisible();
    const displayed = (await boarding.innerText()).replace(/^~/, "");
    expect.soft(await departure()).toBe(expected);
    await page.getByRole("button", { name: "Start trip" }).click();
    await expect(page.locator(".h-sheet")).toHaveAttribute("data-view", "ride");
    const active = () => page.evaluate(() => JSON.parse(localStorage.getItem("tiny-transit:active-trip") ?? "null"));
    await expect.poll(active).toBeTruthy();
    const ride = await active();
    expect.soft(ride.ask.after).toBe(expected);
    const first = ride.trip.legs.find((leg: { kind: string }) => leg.kind === "ride");
    expect.soft(first.startAt).toBeGreaterThanOrEqual(expected);
    const pacific = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit", hour12: true });
    expect.soft(displayed).toBe(pacific.format(first.startAt * 1000).split(/\s/)[0]);
    expect(await stored(page)).toEqual(saved);
  });
}
