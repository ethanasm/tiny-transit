import { expect, test } from "./page.ts";
import staticJson from "../../shared/data/static.json" with { type: "json" };
import type { StaticData } from "../../shared/src/contract.ts";

const staticData = staticJson as unknown as StaticData;

test("follow a ride: where to be and by when, a countdown, your stops and the corridor rail", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/?fixture=sample&from=powell&to=embarcadero");
  await page.locator('.row[data-status="live"]').first().click();

  const ride = page.getByRole("region", { name: "Your ride" });
  await expect(ride).toBeVisible();
  await expect(page.locator(".sheet")).toBeHidden();
  await expect(ride.locator(".fw-headline")).toHaveText(/^Be (on the .*platform|at .+) by \d{1,2}:\d\d$/);
  await expect(ride.locator(".fw-big")).toHaveText(/^(\d+|Now)$/);
  await expect(ride.locator(".fw-status")).toContainText("Live · ");

  // Your stops, from where you board to where you get off, with the vehicle on its way.
  await expect(ride.locator(".fw-pip.board")).toContainText("Powell");
  await expect(ride.locator(".fw-pip.alight")).toContainText("Embarcadero");
  await expect(ride.locator(".fw-token")).toBeVisible();

  // The corridor rail replaces the slider down the right edge.
  await expect(page.locator(".vrail")).toBeVisible();
  await expect(page.locator(".vrail .vr-dot.origin")).toHaveCount(1);
  await expect(page.getByRole("slider")).toBeHidden();

  // Move the map by hand: following stops, and a button brings the ride back.
  const recentre = ride.getByRole("button", { name: "Show my ride on the map" });
  await expect(recentre).toBeHidden();
  await page.mouse.move(150, 300);
  await page.mouse.down();
  await page.mouse.move(150, 420, { steps: 5 });
  await page.mouse.up();
  await expect(recentre).toBeVisible();
  await recentre.click();
  await expect(recentre).toBeHidden();

  // All options goes back to the list with this one picked; Escape works the same.
  await page.getByRole("button", { name: "All options" }).click();
  await expect(ride).toBeHidden();
  await expect(page.locator(".sheet")).toBeVisible();
  await expect(page.locator('.row[aria-pressed="true"]')).toHaveCount(1);
  await expect(page.getByRole("slider")).toBeVisible();
  await page.locator('.row[aria-pressed="true"]').click();
  await expect(ride).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(ride).toBeHidden();
  expect(errors).toEqual([]);
});

test("a train still outside the map: how far away it is, and no button to show it", async ({ page }) => {
  const now = Math.floor(Date.now() / 1000);
  const stop = (stopId: string, placeId: string, at: number) => ({ stopId, placeId, arrive: at - 20, depart: at });
  const k = {
    id: "muni:2001", agency: "muni", line: "K", headsign: "Embarcadero", label: "2001", direction: "inbound", bearing: null,
    cars: 2, source: "gps", fixTime: now, tripId: "k1", lat: 37.7411, lon: -122.4657, // West Portal
  };
  const stopOf = (id: string) => staticData.places.find((p) => p.id === id)!.stops.find((s) => s.level === "metro" && s.lines.includes("K"))!.id;
  const trip = {
    tripId: "k1", agency: "muni", line: "K", headsign: "Embarcadero", direction: "inbound", vehicleId: k.id, vehicleOnTrip: true,
    stops: [["castro", 400], ["church", 500], ["powell", 900]].map(([id, in_]) => stop(stopOf(id as string), id as string, now + (in_ as number))),
  };
  await page.route("**/api/static", (r) => r.fulfill({ json: staticData }));
  await page.route("**/api/sf-vehicles*", (r) => r.fulfill({ json: { vehicles: [] } }));
  await page.route("**/api/snapshot", (r) => r.fulfill({ json: {
    generatedAt: now, vehicles: [k], trips: [trip], stale: { muni: false, bart: false }, fetchedAt: { muniPositions: now, muniTrips: now, bart: now },
  } }));
  await page.goto("/?from=church&to=powell");
  const row = page.locator('.row[data-status="live"]');
  await expect(row).toContainText(/Live · \d\.\d km away/);
  await row.click();
  const ride = page.getByRole("region", { name: "Your ride" });
  await expect(ride).toContainText(/\d\.\d km away/);
  await page.mouse.move(150, 300);
  await page.mouse.down();
  await page.mouse.move(150, 420, { steps: 5 });
  await page.mouse.up();
  await expect(ride.getByRole("button", { name: "Show my ride on the map" })).toBeHidden();
});
