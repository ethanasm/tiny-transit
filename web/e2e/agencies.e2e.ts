import { readFileSync } from "node:fs";
import { expect, mapOnScreen, test } from "./page";

test.use({ reducedMotion: "reduce" });

test("vehicle settings carry over to both maps and reloads without dropping the trip", async ({ page }) => {
  await page.goto("/?fixture=sample&from=powell&to=embarcadero");
  const settings = page.getByRole("button", { name: /^Map settings/ });
  const muni = page.getByRole("switch", { name: "Muni" });
  const reset = page.getByRole("button", { name: "Show all", exact: true });
  await page.locator('.row[data-status="live"]').first().tap();
  await expect(page.locator("body")).toHaveAttribute("data-highlight", /^muni:/);
  const vehicle = (await page.locator("body").getAttribute("data-highlight"))!;
  const marker = () => page.evaluate(id =>
    (window as unknown as { __tinyTransit: { vehicleScreen(id: string): unknown } }).__tinyTransit.vehicleScreen(id), vehicle);
  await expect.poll(marker).not.toBeNull();
  await settings.tap();
  await expect(page.getByRole("switch", { checked: true })).toHaveCount(5);
  await expect(reset).toBeDisabled();
  await muni.tap();
  await expect(settings).toHaveAccessibleName(/hidden vehicles from Muni/);
  await expect.poll(marker).toBeNull();
  await expect(page.locator("body")).toHaveAttribute("data-highlight", "");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("region", { name: "Your ride" })).toBeVisible();
  await page.getByRole("button", { name: "All options" }).tap();
  await expect(page.locator('.row[data-status="live"]').first()).toBeVisible();
  await page.getByRole("button", { name: "All SF" }).tap();
  await settings.tap();
  await expect(muni).not.toBeChecked();
  await page.getByRole("switch", { name: "Caltrain" }).tap();
  await page.reload();
  await mapOnScreen(page);
  await settings.tap();
  await expect(page.getByRole("switch", { checked: false })).toHaveCount(2);
  await expect.poll(marker).toBeNull();
  await reset.tap();
  await expect(page.getByRole("switch", { checked: true })).toHaveCount(5);
  await expect.poll(marker).not.toBeNull();
  await expect(settings).not.toHaveAttribute("data-filtered");
});

test("regional buses have distinct tappable badges and hiding an agency dismisses its vehicle", async ({ page }) => {
  const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));
  const vehicles = [
    { id: "ggt:1", line: "GG:101", x: 712, y: 540, angle: 40 },
    { id: "samtrans:1", line: "SM:292", x: 955, y: 540, angle: 130 },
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
  const settings = page.locator(".lighting-toggle");
  const overlay = page.locator(".sf-vehicles");
  await settings.tap();
  for (const name of ["Muni", "BART", "Caltrain"]) await page.getByRole("switch", { name }).tap();
  await page.keyboard.press("Escape");
  for (const [agency, icon, route] of [["Golden Gate Transit", "gg_icon.svg", "101"], ["SamTrans", "sm_icon.svg", "292"]] as const) {
    await expect(overlay).toHaveAttribute("data-marks", new RegExp(icon));
    const marks = JSON.parse((await overlay.getAttribute("data-marks"))!);
    await page.locator(".sf-map").tap({ position: marks[icon] });
    const card = page.locator(".sf-vehicle");
    await expect(card.locator("strong")).toHaveText(agency);
    await expect(card.locator(".sf-badge")).toHaveText(route);
    await expect(card.locator("img")).toHaveAttribute("src", "/sprites/" + icon);
    await settings.tap();
    await page.getByRole("switch", { name: agency }).tap();
    await expect(card).toBeHidden();
    await page.keyboard.press("Escape");
  }
  await expect.poll(() => overlay.evaluate((c: HTMLCanvasElement) =>
    c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data.some(v => v > 0))).toBe(false);
});
