// Trips by bus and train on a thread of their own, in a real browser. No screen has them yet, so the page is asked
// for the module itself.
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

/** Where the dev server has the shared package. */
const SHARED = `/@fs${resolve(import.meta.dirname, "../../shared")}`;

test("gives the planner's own trips from another thread, and only the last of two quick searches", async ({ page }) => {
  await page.goto("/terms.html");
  const found = await page.evaluate(async shared => {
    const load = (path: string) => import(path);
    const { tripSearch } = await load("/src/data/trip-search.ts") as typeof import("../src/data/trip-search");
    const planner = await load(`${shared}/src/city-planner.ts`) as typeof import("../../shared/src/city-planner");
    const json = async (path: string) => (await fetch(path)).json();
    const { routes } = await json("/sf/bus.json"), demo = await json("/demo/sf.json");
    const vehicles = [...demo.frames[0].changed, ...demo.frames[0].upcoming], now = demo.recordedAt;
    const at = (name: string, lat: number, lon: number) => ({ ...planner.locate(lat, lon)!, name });
    const from = at("Presidio", 37.8005, -122.4586), to = at("Visitacion Valley", 37.7135, -122.4095), zoo = at("SF Zoo", 37.7351, -122.5024);

    const search = tripSearch();
    search.setBuses(routes);
    const first = search.ask("trip", "journeys", from, zoo, vehicles, now), second = search.ask("trip", "journeys", from, to, vehicles, now);
    const theirs = [await first, await second];
    search.stop();

    planner.setBuses(routes);
    planner.setTimetable((await load(`${shared}/data/city-timetable.json?import`)).default);
    return { theirs, mine: planner.journeys(from, to, vehicles, now) };
  }, SHARED);
  expect(found.theirs[0]).toBeUndefined();
  expect(found.theirs[1]).toEqual(found.mine);
  expect(found.mine.some(trip => trip.legs.some(leg => leg.mode === "bus"))).toBe(true);
});
