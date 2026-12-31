import { readFileSync } from "node:fs";
import { cityPoint, closeMapMenu, expect, mapOnScreen, openBoard, openMapMenu, pickPlace, showMap, test, withZoomButtons, zoomAllOut } from "./page";

const muniKinds = ["Muni Metro", "Muni buses", "Cable cars", "Streetcars"];
const every = [...muniKinds, "BART", "Caltrain", "Golden Gate Transit", "SamTrans"];

test.use({ reducedMotion: "reduce" });

test("vehicle settings carry over to both maps and reloads without dropping the trip", async ({ page }) => {
  await page.goto("/?fixture=sample&from=powell&to=embarcadero");
  const settings = page.getByRole("button", { name: /^Map settings/ });
  const kinds = page.getByRole("group", { name: "Services on the map" }).getByRole("switch");
  const kind = (name: string) => page.getByRole("switch", { name, exact: true });
  const reset = page.getByRole("button", { name: "Show all", exact: true });
  await page.locator('.row[data-status="live"]').first().tap();
  await expect(page.locator("body")).toHaveAttribute("data-highlight", /^muni:/);
  const vehicle = (await page.locator("body").getAttribute("data-highlight"))!;
  const marker = () => page.evaluate(id =>
    (window as unknown as { __tinyTransit: { vehicleScreen(id: string): unknown } }).__tinyTransit.vehicleScreen(id), vehicle);
  await expect.poll(marker).not.toBeNull();
  await openMapMenu(page);
  await expect(kinds).toHaveText(every);
  for (const name of every) await expect(kind(name)).toBeChecked();
  await expect(reset).toBeHidden();
  for (const name of muniKinds) await kind(name).tap();
  await expect(settings).toHaveAccessibleName(/hidden: Muni Metro, Muni buses, cable cars, streetcars/);
  await expect.poll(marker).toBeNull();
  await expect(page.locator("body")).toHaveAttribute("data-highlight", "");
  await closeMapMenu(page);
  await expect(page.getByRole("region", { name: "Your ride" })).toBeVisible();
  await page.getByRole("button", { name: "All options" }).tap();
  // Preserve the in-progress ride, then return to only the enabled options.
  await expect(page.locator('.row[data-mode="bart"]').first()).toBeVisible();
  await expect(page.locator('.row:not([data-mode="bart"])')).toHaveCount(0);
  await showMap(page, "All of San Francisco");
  await openMapMenu(page);
  for (const name of muniKinds) await expect(kind(name)).not.toBeChecked();
  await kind("Caltrain").tap();
  await page.reload();
  await mapOnScreen(page);
  await openMapMenu(page);
  for (const name of [...muniKinds, "Caltrain"]) await expect(kind(name)).not.toBeChecked();
  await expect.poll(marker).toBeNull();
  await reset.tap();
  for (const name of every) await expect(kind(name)).toBeChecked();
  // The button is gone, and the keyboard's place moves to the first switch.
  await expect(reset).toBeHidden();
  await expect(kind("Muni Metro")).toBeFocused();
  await expect.poll(marker).not.toBeNull();
  await expect(settings).not.toHaveAttribute("data-filtered");
});

test("regional buses have distinct tappable badges and hiding an agency dismisses its vehicle", async ({ page }) => {
  const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));
  const vehicles = [
    { id: "ggt:1", line: "GG:101", x: 712, y: 540, angle: 40 },
    { id: "samtrans:1", line: "SM:292", x: 700, y: 640, angle: 130 },
  ].map(v => ({ ...v, time: snapshot.generatedAt, mode: "bus", destination: "San Francisco" }));
  await page.route("**/api/snapshot", r => r.fulfill({ json: snapshot }));
  await page.route("**/api/sf-vehicles?buses=1", r => r.fulfill({ json: { vehicles } }));
  // Tap each badge at the point its icon was actually painted.
  await page.addInitScript(() => {
    const proto = CanvasRenderingContext2D.prototype;
    const draw = proto.drawImage;
    proto.drawImage = function (this: CanvasRenderingContext2D, ...args: Parameters<typeof draw>) {
      const img = args[0];
      if (this.canvas.classList.contains("sf-vehicles") && img instanceof HTMLImageElement && img.src.endsWith("_icon.svg")) {
        const { e, f } = this.getTransform();
        const marks = JSON.parse(this.canvas.dataset.marks ?? "{}");
        marks[img.src.split("/").pop()!] = { x: e * this.canvas.clientWidth / this.canvas.width, y: f * this.canvas.clientHeight / this.canvas.height };
        this.canvas.dataset.marks = JSON.stringify(marks);
      }
      return draw.apply(this, args);
    } as typeof draw;
  });
  await page.goto("/");
  const overlay = page.locator(".sf-vehicles");
  await openMapMenu(page);
  for (const name of [...muniKinds, "BART", "Caltrain"]) await page.getByRole("switch", { name, exact: true }).tap();
  await closeMapMenu(page);
  for (const [agency, icon, route] of [["Golden Gate Transit", "gg_icon.svg", "101"], ["SamTrans", "sm_icon.svg", "292"]] as const) {
    await expect(overlay).toHaveAttribute("data-marks", new RegExp(icon));
    const marks = JSON.parse((await overlay.getAttribute("data-marks"))!);
    await page.locator(".sf-map").tap({ position: marks[icon] });
    const card = page.locator(".sf .vcard");
    await expect(card.getByRole("heading").first()).toHaveText(agency);
    await expect(card.locator(".vc-badge")).toHaveText(route);
    await expect(card.locator("img")).toHaveAttribute("src", "/sprites/" + icon);
    await openMapMenu(page);
    await page.getByRole("switch", { name: agency }).tap();
    await closeMapMenu(page);
    await expect(card).toBeHidden();
  }
  await expect.poll(() => overlay.evaluate((c: HTMLCanvasElement) =>
    c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data.some(v => v > 0))).toBe(false);
});

test("Muni's four kinds switch one by one across maps, even on short screens", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/?fixture=sample&from=powell");
  const kind = (name: string) => page.getByRole("switch", { name, exact: true });
  const markers = () => page.evaluate(() => {
    const map = (window as unknown as { __tinyTransit: { vehicleScreen(id: string): unknown } }).__tinyTransit;
    return ["muni:2112", "muni:1061", "muni:8815"].map(id => !!map.vehicleScreen(id));
  });
  await expect.poll(markers).toEqual([true, true, true]);
  await openMapMenu(page);
  await kind("Muni Metro").tap();
  await expect.poll(markers).toEqual([false, true, true]);
  await kind("Streetcars").tap();
  await expect.poll(markers).toEqual([false, false, true]);
  await page.locator(".menu-maps").getByRole("button", { name: "All of San Francisco" }).tap();
  await openMapMenu(page);
  await expect(kind("Muni Metro")).not.toBeChecked();
  await kind("Cable cars").tap();
  await page.reload();
  await mapOnScreen(page);
  await openMapMenu(page);
  await expect(page.locator("#map-menu").getByRole("switch", { checked: false })).toHaveText(["Muni Metro", "Cable cars", "Streetcars", "Zoom buttons"]);
  // By keyboard too.
  await kind("Muni buses").press("Space");
  await expect(kind("Muni buses")).not.toBeChecked();
  await kind("Streetcars").tap();
  await expect.poll(markers).toEqual([false, true, false]);
  await page.getByRole("button", { name: "Show all", exact: true }).tap();
  await expect.poll(markers).toEqual([true, true, true]);
});

test("Streetcar disappears from a live Van Ness board without closing the station", async ({ page }) => {
  const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));
  const vehicles = ["F", "M"].map(line => ({ id: line, line, x: 779, y: 552, angle: 55, time: snapshot.generatedAt }));
  await page.route("**/api/snapshot", r => r.fulfill({ json: snapshot }));
  await page.route("**/api/sf-vehicles?buses=1", r => r.fulfill({ json: { vehicles } }));
  await page.goto("/");
  await openBoard(page, "Van Ness");
  const board = page.locator(".sf-arrivals .ln");
  await expect(board).toHaveText(["M", "F"]);
  // A panel out of sight still follows the switches.
  const filter = page.getByRole("switch", { name: "Streetcars", exact: true });
  await openMapMenu(page);
  await filter.tap();
  await expect(board).toHaveText(["M"]);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(board).toHaveText(["M"]);
  await page.getByRole("switch", { name: "Muni Metro" }).tap();
  await closeMapMenu(page);
  await expect(page.locator(".sf-stop")).toContainText("The services here are hidden");
  await expect(page.locator(".sf-stop .directions")).toBeHidden();
  await page.locator(".sf-stop").getByRole("button", { name: /^Show/ }).tap();
  await expect(board).toHaveText(["M", "F"]);
});

test("Bayshore distinguishes missing estimates from disabled Caltrain service", async ({ page }) => {
  await withZoomButtons(page);
  await page.goto("/?fixture=1");
  await showMap(page, "All of San Francisco");
  // Just past the city line, so the search doesn't have it.
  await zoomAllOut(page);
  await page.locator(".sf-map").tap({ position: await cityPoint(page, { x: 1012, y: 1013 }) });
  const board = page.locator(".sf-stop");
  await expect(board).toContainText("Bayshore");
  await expect(board).toContainText("Arrival estimates unavailable");
  await openMapMenu(page);
  await page.getByRole("switch", { name: "Caltrain" }).tap();
  await closeMapMenu(page);
  await expect(board).toContainText("The services here are hidden");
});

test("Market departures, destination badges and trip choices follow the same service filters", async ({ page }) => {
  await page.goto("/?fixture=sample&from=powell");
  const f = page.locator(".dep .ln", { hasText: /^F$/ });
  await expect(f.first()).toBeAttached();
  await openMapMenu(page);
  await page.getByRole("switch", { name: "Streetcars" }).tap();
  await page.getByRole("switch", { name: "BART" }).tap();
  await expect(f).toHaveCount(0);
  await expect(page.locator('.dep[data-agency="bart"]')).toHaveCount(0);
  await closeMapMenu(page);
  await page.locator(".sf-where:visible").tap();
  const target = page.getByRole("button", { name: "Embarcadero", exact: true });
  await expect(target).toBeVisible();
  await expect(target).not.toHaveAccessibleDescription(/BART|F Market/);
  await expect(target.locator(".pk-badge", { hasText: /^F$|^BART$/ })).toHaveCount(0);
  await target.tap();
  await expect(page.locator('.row[data-mode="metro"]').first()).toBeVisible();
  await expect(page.locator('.row[data-mode="streetcar"], .row[data-mode="bart"]')).toHaveCount(0);
  await openMapMenu(page);
  await page.getByRole("button", { name: "Show all", exact: true }).tap();
  await expect(page.locator('.row[data-mode="streetcar"]').first()).toBeAttached();
});

test("All SF replaces hidden options while keeping an active journey intact", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "geolocation", { value: undefined }));
  await page.goto("/?fixture=1&from=church");
  await showMap(page, "All of San Francisco");
  await page.locator(".sf-where:visible").tap();
  await pickPlace(page, "From", "Church");
  await pickPlace(page, "To", "Ferry Building");
  const lines = page.locator(".sf-option .sf-legs .ride b");
  await expect(lines).toHaveText(["J", "K", "L", "M", "N", "F", "B", "G", "R", "Y"]);
  const flip = async (...names: string[]) => {
    await openMapMenu(page);
    for (const name of names) await page.getByRole("switch", { name, exact: true }).tap();
    await closeMapMenu(page);
  };
  await flip("Muni Metro");
  await expect(lines.first()).toHaveText("F");
  await flip("Streetcars");
  await expect(lines).toHaveText(["B", "G", "R", "Y"]);
  await page.getByRole("button", { name: "Start this trip" }).tap();
  const current = page.locator(".sf-guide");
  const text = await current.innerText();
  await flip("BART");
  expect(await current.innerText()).toEqual(text);
  await page.locator(".sf-trip").getByRole("button", { name: "Back" }).tap();
  await expect(page.locator(".sf-trip")).toContainText("No trips found with the services that are switched on");
  await openMapMenu(page);
  await page.getByRole("button", { name: "Show all", exact: true }).tap();
  await closeMapMenu(page);
  await expect(lines).toHaveText(["J", "K", "L", "M", "N", "F", "B", "G", "R", "Y"]);
});
