// The signed-in home on a recorded weekday morning, for its tests. The recording's own time is the server's.
import { readFileSync } from "node:fs";
import { type Page, expect } from "@playwright/test";

export const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
export const recording = read("../public/demo/sf.json"), [frame] = recording.frames;
const HERE = { latitude: 37.77145, longitude: -122.434 };
export const SIZES = { phone: [390, 844], short: [390, 664], narrow: [320, 690], desktop: [1440, 900], laptop: [1280, 800], compact: [1024, 768], upright: [820, 1180] } as const;
export const resize = (page: Page, size: keyof typeof SIZES) => page.setViewportSize({ width: SIZES[size][0], height: SIZES[size][1] });

export interface Setup { url?: string; located?: boolean; feed?: boolean; notices?: unknown[]; rows?: boolean; service?: object; trains?: object; spacing?: object; place?: { latitude: number; longitude: number }; light?: "auto" | "day" | "night";
  /** A request that isn’t answered until then. */
  hold?: [url: string, until: Promise<unknown>] }
export async function open(page: Page, { url = "/?home=new", located = true, feed = true, notices = [], rows = true, service = {}, trains, spacing, place = HERE, hold, light = "day" }: Setup = {}) {
  const began = Date.now(), now = () => recording.recordedAt + 5 + Math.floor((Date.now() - began) / 1000);
  if (located) {
    await page.context().grantPermissions(["geolocation"]);
    await page.context().setGeolocation(place);
  }
  await page.route("**/api/account", (r) => r.fulfill({ json: { signedIn: true, access: true, free: true, subscriptions: [] } }));
  await page.route("**/api/sf-vehicles?buses=1", (r) => feed
    ? r.fulfill({ json: { vehicles: frame.changed, upcoming: frame.upcoming, stale: { muni: false, bart: false } } }) : r.fulfill({ status: 503, json: {} }));
  await page.route("**/api/public/service", (r) => r.fulfill({ json: {
    generatedAt: now(), notices: { muni: { time: now(), known: true, items: notices }, bart: { time: now(), known: true, items: [] } },
    elevators: { time: now(), known: true, text: "All elevators are in service.", stations: [] }, trips: {}, ...service,
  } }));
  await page.route("**/api/bart-trains", (r) => trains ? r.fulfill({ json: { generatedAt: now(), time: now() - 9, known: true, cancelled: [], ...trains } }) : r.fulfill({ status: 503, json: {} }));
  await page.route("**/api/muni-spacing", (r) => spacing ? r.fulfill({ json: { generatedAt: now(), time: now() - 13, expires: now() + 500, known: true, judged: ["7"], late: [], bunches: [], gaps: [], ...spacing } }) : r.fulfill({ status: 503, json: {} }));
  if (hold) await page.route(hold[0], async (r) => {
    await hold[1];
    await r.fallback();
  });
  // The sun would have the tests see one page by day and another by night.
  if (light !== "auto") await page.addInitScript((mode) => localStorage.setItem("mapLighting", mode), light);
  await page.goto(url);
  if (rows) await expect(page.locator(".h-row").first()).toBeVisible();
}

/** Nothing is cut off, too small to press or covered. */
export async function fits(page: Page) {
  // Nothing is wider than what holds it.
  expect(await page.evaluate(() => [document.documentElement, ...document.querySelectorAll(".h-sheet, .h-panel, .h-foot, .h-nav, .h-panel *, .h-foot *")]
    .filter((e) => e instanceof HTMLElement && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline").map((e) => `${e.className || e.textContent} ${e.scrollWidth}>${e.clientWidth}`))).toEqual([]);
  // A vehicle's marker can go between being found and being measured.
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
}
