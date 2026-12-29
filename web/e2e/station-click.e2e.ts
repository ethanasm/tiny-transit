import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./page";

const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));

async function stationTargets(page: Page, station: string) {
  // Read where the renderer actually placed the label and its leader dot.
  // Label collisions and the overview projection can move both targets.
  await page.addInitScript(name => {
    const proto = CanvasRenderingContext2D.prototype;
    const arc = proto.arc, fillText = proto.fillText, clear = proto.clearRect;
    proto.clearRect = function (...args: Parameters<typeof clear>) {
      if (this.canvas.classList.contains("sf-stops")) delete this.canvas.dataset.targets;
      return clear.apply(this, args);
    };
    let dot: { x: number; y: number };
    proto.arc = function (...args: Parameters<typeof arc>) {
      const [x, y, radius] = args;
      if (radius === 3 && this.canvas.classList.contains("sf-stops")) dot = { x, y };
      return arc.apply(this, args);
    };
    proto.fillText = function (...args: Parameters<typeof fillText>) {
      const [s, x, y] = args;
      if (s === name && this.canvas.classList.contains("sf-stops")) {
        this.canvas.dataset.targets = JSON.stringify({ label: { x, y }, dot });
      }
      return fillText.apply(this, args);
    };
  }, station);
  const vehicles = [
    { id: "in", line: "M", x: 732, y: 586, angle: 57 },
    { id: "out", line: "K", x: 861, y: 495, angle: 233 },
    // On a phone this departing train's hit padding overlaps the Church dot.
    { id: "past", line: "L", x: 801, y: 538, angle: 55 },
    { id: "north", line: "Yellow", x: 867, y: 668, angle: 354 },
    { id: "south", line: "Blue", x: 903, y: 462, angle: 233 },
  ].map(v => ({ ...v, time: snapshot.generatedAt }));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/snapshot", r => r.fulfill({ json: snapshot }));
  await page.route("**/api/sf-vehicles?buses=1", r => r.fulfill({ json: { vehicles } }));
  await page.goto("/");
  const stops = page.locator(".sf-stops");
  await expect.poll(() => page.locator(".sf-vehicles").evaluate((canvas: HTMLCanvasElement) =>
    canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data.some(v => v > 0))).toBe(true);
  // A long name can be omitted entirely at overview scale on wider system fonts.
  if (station === "16th Street / Mission") {
    await page.getByRole("button", { name: "Zoom in", exact: true }).click();
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  }
  await expect(stops).toHaveAttribute("data-targets", /"dot"/);
  return JSON.parse((await stops.getAttribute("data-targets"))!);
}

test("tapping the Church station dot beside a passing train opens both directions", async ({ page }) => {
  const { dot } = await stationTargets(page, "Church");
  await page.locator(".sf-map").tap({ position: dot });
  const board = page.locator(".sf-stop");
  await expect(board).toContainText("Church");
  await expect(board.locator(".sf-arrivals .ln")).toHaveText(["M", "K"]);
  await board.getByRole("button", { name: "Outbound", exact: true }).tap();
  await expect(board.locator(".sf-arrivals .ln")).toHaveText(["K"]);
});

test.describe("desktop station controls", () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });

  test("hovering and clicking a BART label opens live direction filters", async ({ page }) => {
    const { label } = await stationTargets(page, "16th Street / Mission");
    const map = page.locator(".sf-map");
    await map.hover({ position: label });
    await expect(map).toHaveCSS("cursor", "pointer");
    await expect(map).toHaveAttribute("title", "Show arrivals at 16th Street / Mission");
    await map.click({ position: label });
    const board = page.locator(".sf-stop");
    await expect(board).toContainText("16th Street / Mission");
    await expect(board.locator(".sf-arrivals .ln")).toHaveCount(2);
    await board.getByRole("button", { name: "East Bay", exact: true }).click();
    await expect(board.locator(".sf-arrivals")).toContainText("Antioch");
    await board.getByRole("button", { name: "Daly City", exact: true }).click();
    await expect(board.locator(".sf-arrivals")).toContainText("Daly City");
  });
});
