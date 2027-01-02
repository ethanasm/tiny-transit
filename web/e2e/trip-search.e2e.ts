// Trips by bus and train on a thread of their own, in a real browser. No screen has them yet, so the page is asked
// for the module itself.
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

/** Where the dev server has the shared package. */
const SHARED = `/@fs${resolve(import.meta.dirname, "../../shared")}`;

test("gives the planner's own trips from another thread, only the last of two quick searches, and goes on after one that fails", async ({ page }) => {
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

    planner.setBuses(routes);
    planner.setTimetable((await load(`${shared}/data/city-timetable.json?import`)).default);
    const mine = [planner.journeys(from, to, vehicles, now)];

    // Without the buses that only the timetable has, which Muni says aren't coming.
    const { scheduledTrips } = await load(`${shared}/src/city-timetable.ts`) as typeof import("../../shared/src/city-timetable");
    const cancelled = { expires: now + 600, trips: scheduledTrips(now, now + 7200).map(({ run, at }) => ({ line: run.line, direction: run.direction, start: at[0]!, end: at.at(-1)! })) };
    search.setCancelled(cancelled);
    const broken = await search.ask("trip", "journeys", null as never, to, vehicles, now).catch(String);
    theirs.push(await search.ask("trip", "journeys", from, to, vehicles, now));
    planner.setCancelled(cancelled);
    mine.push(planner.journeys(from, to, vehicles, now));
    search.stop();
    return { theirs, mine, broken };
  }, SHARED);
  const [dropped, all, fewer] = found.theirs;
  expect(dropped).toBeUndefined();
  expect([all, fewer]).toEqual(found.mine);
  expect(all!.some(trip => trip.legs.some(leg => leg.mode === "bus"))).toBe(true);
  expect(fewer).not.toEqual(all);
  expect(found.broken).toContain("Error");
});
