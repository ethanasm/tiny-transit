// The page that a shared ride's link opens, against made-up answers.
import { type Page, expect, test } from "@playwright/test";

const LINK = "a".repeat(22);
const now = () => Math.floor(Date.now() / 1000);
const answer = (more: object = {}) => ({
  generatedAt: now(), expiresAt: now() + 7000, state: "live", line: "22", stop: "16th St & Mission St", stale: false,
  vehicle: { id: "muni:5900", line: "22", x: 1, y: 2, angle: 3, time: now() - 18, destination: "UCSF Mission Bay" },
  way: { from: "Bay St & Fillmore St", done: 0.38 }, ...more,
});
type Answer = { status?: number; json: object } | "offline";

/** Opens the page with answers that the test can change, and counts what it asks for. */
async function open(page: Page, first: Answer, hash = `#${LINK}`) {
  const server = { answer: first, asked: [] as string[], others: [] as string[] };
  page.on("request", (r) => void server.others.push(r.url()));
  await page.route("**/api/**", (route) => {
    server.asked.push(route.request().headers()["ride-token"] ?? "");
    return server.answer === "offline" ? route.abort() : route.fulfill(server.answer);
  });
  await page.goto(`/r.html${hash}`);
  return server;
}

test("shows the ride, and puts the link in no address", async ({ page }) => {
  const server = await open(page, { json: answer() });
  await expect(page.getByRole("heading")).toHaveText("On the way");
  await expect(page.locator("main")).toContainText("Toward UCSF Mission Bay");
  await expect(page.locator("main")).toContainText(/Vehicle position · \d+s ago/);
  await expect(page.locator("main")).toContainText(/Ends on arrival or by \d+:\d\d/);
  expect(server.asked).toEqual([LINK]);
  // Fragments aren't sent, and nothing else may have it.
  for (const url of server.others) expect(new URL(url).pathname + new URL(url).search).not.toContain(LINK);
  await page.getByRole("link", { name: "Close" }).click();
  await expect(page).toHaveURL(/\/$/);
});

test("pauses without the vehicle, and goes on when Retry finds the same trip", async ({ page }) => {
  const server = await open(page, { json: answer({ state: "unavailable", vehicle: null, way: null }) });
  await expect(page.getByRole("heading")).toHaveText("Trip match lost");
  server.answer = "offline";
  await page.getByRole("button", { name: "Retry" }).press("Enter");
  await expect(page.getByRole("heading")).toHaveText("Tracking offline");
  await expect(page.getByRole("button", { name: "Retry" })).toBeFocused();
  server.answer = { json: answer() };
  await page.getByRole("button", { name: "Retry" }).press("Enter");
  await expect(page.getByRole("heading")).toHaveText("On the way");
  await expect(page.getByRole("heading")).toBeFocused();
  expect(server.asked).toHaveLength(3);
});

test("keeps nothing of a ride that is over", async ({ page }) => {
  const server = await open(page, { json: answer() });
  await expect(page.getByRole("heading")).toHaveText("On the way");
  server.answer = { status: 410, json: { error: "arrived" } };
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByRole("heading")).toHaveText("Ride complete");
  await expect(page.locator("main")).not.toContainText("Mission");
  await page.reload();
  server.answer = { status: 410, json: { error: "ended" } };
  await page.reload();
  await expect(page.getByRole("heading")).toHaveText("Link ended");
});

test("lets go of the ride as its time is up, also without a connection", async ({ page }) => {
  const server = await open(page, { json: answer({ expiresAt: now() + 4 }) });
  await expect(page.getByRole("heading")).toHaveText("On the way");
  server.answer = "offline";
  await expect(page.getByRole("heading")).toHaveText("Link expired", { timeout: 6000 });
  await expect(page.locator("main")).not.toContainText("Mission");
  await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
  expect(server.asked).toHaveLength(1);
});

test("asks the server nothing without a link", async ({ page }) => {
  const server = await open(page, { json: answer() }, "#nope");
  await expect(page.getByRole("heading")).toHaveText("Link ended");
  expect(server.asked).toEqual([]);
  // A link pasted into the same tab.
  await page.evaluate((link) => void (location.hash = link), LINK);
  await expect(page.getByRole("heading")).toHaveText("On the way");
});

for (const [width, height] of [[320, 568], [390, 844], [820, 1180], [1440, 900]] as const) {
  test(`fits ${width}x${height}, also with text at twice the size`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page, { json: answer() });
    for (const size of ["100%", "200%"]) {
      await page.evaluate((s) => void (document.documentElement.style.fontSize = s), size);
      await expect(page.getByRole("heading")).toHaveText("On the way");
      const wide = await page.evaluate(() => [...document.querySelectorAll("main, main *:not(.unseen)")].filter((e) => {
        const box = e.getBoundingClientRect();
        return box.right > innerWidth + 0.5 || box.left < -0.5;
      }).map((e) => e.className || e.tagName));
      expect(wide).toEqual([]);
      for (const target of await page.locator("main :is(a, button)").all()) expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(42);
    }
  });
}
