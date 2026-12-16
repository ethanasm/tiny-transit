import { readFileSync } from "node:fs";
import { expect, test } from "./page.ts";

type Hook = {
  __tinyTransit: {
    vehicleScreen(id: string): { x: number; y: number } | null;
    lookAt(lat: number, lon: number, scale?: number): void;
    scale(): number;
  };
};

// Vehicles reported on top of one another, on the real corridor, through the fixture replay with
// a made-up snapshot in place of the recorded one: on Market St at Civic Center, a 9 (outbound), a
// 19 (inbound) and an F (outbound), all running down Market in one lane; 120 m up the street, in the
// Metro tunnel beneath, an M and an L, both outbound. The page draws each group one behind another.
const recorded = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8")) as { generatedAt: number };
const georef = (JSON.parse(readFileSync(new URL("../public/lidar/manifest.json", import.meta.url), "utf8")) as { georef: number[] }).georef;
const STREET = { lat: 37.779028, lon: -122.41441 };
const TUNNEL = { lat: 37.779793, lon: -122.413443 };
const at = recorded.generatedAt;
const vehicle = (id: string, line: string, direction: string, p: { lat: number; lon: number }, cars: number) => ({ id: `muni:${id}`, agency: "muni", line, headsign: "", label: id, direction, bearing: null, cars, source: "gps", fixTime: at - 5, tripId: null, ...p });
const snapshot = {
  ...recorded,
  vehicles: [vehicle("9001", "9", "outbound", STREET, 1), vehicle("9002", "19", "inbound", STREET, 1), vehicle("9003", "F", "outbound", STREET, 1), vehicle("9004", "M", "outbound", TUNNEL, 2), vehicle("9005", "L", "outbound", TUNNEL, 2)],
  trips: [],
};

test("vehicles reported on top of one another are drawn one behind another, trains in the tunnel and buses and the F on the street", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // The fixture replay imports the recorded snapshot as a module: serve the made-up one in its place.
  await page.route(/snapshot\.recorded\.json/, (r) => r.fulfill({ contentType: "text/javascript", body: `export default ${JSON.stringify(snapshot)};` }));
  await page.goto("/?fixture=1&from=civic-center");
  await page.waitForFunction(() => (window as unknown as Partial<Hook>).__tinyTransit);
  await page.evaluate(({ lat, lon }) => (window as unknown as Hook).__tinyTransit.lookAt(lat, lon, 0.55), { lat: (STREET.lat + TUNNEL.lat) / 2, lon: (STREET.lon + TUNNEL.lon) / 2 });
  const ids = snapshot.vehicles.map((v) => v.id);
  await expect.poll(() => page.evaluate((list) => list.every((id) => (window as unknown as Hook).__tinyTransit.vehicleScreen(id)), ids), { timeout: 10_000 }).toBe(true);
  await page.waitForTimeout(1_500); // faded in
  const shots = process.env.SPACING_SHOTS;
  if (shots) await page.screenshot({ path: `${shots}/${process.env.SPACING_SHOT_NAME ?? "spacing"}.png` });
  const where = await page.evaluate((list) => list.map((id) => (window as unknown as Hook).__tinyTransit.vehicleScreen(id)!), ids);
  // Ground metres between two places on screen: back through the zoom and the map's georeference.
  const scale = await page.evaluate(() => (window as unknown as Hook).__tinyTransit.scale());
  const [a, b, , d, e] = georef as [number, number, number, number, number];
  const apart = (i: number, j: number) => {
    const x = (where[j]!.x - where[i]!.x) / scale;
    const y = (where[j]!.y - where[i]!.y) / scale;
    const det = a * e - b * d;
    return Math.hypot((e * x - b * y) / det, (a * y - d * x) / det);
  };
  // A bus is drawn 12.5 m long and a two-car Metro train 36 m; one behind another, lead points are
  // at least that far apart (and the margin), along the street, which here is about straight.
  for (const [i, j] of [[0, 1], [0, 2], [1, 2]] as const) expect(apart(i, j), `${ids[i]} ${ids[j]}`).toBeGreaterThan(15);
  expect(apart(3, 4)).toBeGreaterThan(38);
  expect(errors).toEqual([]);
});
