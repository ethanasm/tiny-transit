import { readFileSync } from "node:fs";
import { expect, test } from "./page";

test.use({ reducedMotion: "reduce" });
const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));

test("Market Street draws and follows regional GPS reports independently of Muni", async ({ page }) => {
  // Keep the sample buses side by side. Following the first one recentres
  // the map, so a second bus far up Market would sit under the search bar.
  const vehicles = [
    { id: "ggt:1", line: "GG:101", lat: 37.784665, lon: -122.407251, bearing: 45, destination: "Northbound" },
    { id: "samtrans:1", line: "SM:292", lat: 37.78448, lon: -122.40695, bearing: 135, destination: "San Francisco" },
  ].map(v => ({ ...v, time: snapshot.generatedAt, mode: "bus" }));
  await page.route("**/api/snapshot", r => r.fulfill({ json: snapshot }));
  await page.route("**/api/sf-vehicles?buses=regional", r => r.fulfill({ json: { vehicles } }));
  await page.addInitScript(() => {
    localStorage.setItem("hiddenMapAgencies", '["muni", "bart"]');
    const proto = CanvasRenderingContext2D.prototype;
    const draw = proto.drawImage;
    proto.drawImage = function (this: CanvasRenderingContext2D, ...args: Parameters<typeof draw>) {
      const img = args[0];
      if (this.canvas.id === "map" && img instanceof HTMLImageElement) {
        const match = /\/(gg|sm)(_side|_rear|_icon)?\.svg$/.exec(img.src);
        if (match) {
          const { e, f } = this.getTransform();
          const key = match[1]! + (match[2] === "_icon" ? "Icon" : "");
          this.canvas.dataset[key] = JSON.stringify({
            x: e * this.canvas.clientWidth / this.canvas.width, y: f * this.canvas.clientHeight / this.canvas.height,
          });
        }
      }
      return draw.apply(this, args);
    } as typeof draw;
  });
  await page.goto("/?from=powell");
  const map = page.locator("#map");
  for (const id of ["gg", "sm"]) {
    await expect(map).toHaveAttribute("data-" + id, /"x"/);
    await expect(map).toHaveAttribute("data-" + id + "-icon", /"x"/);
  }
  const gg = JSON.parse((await map.getAttribute("data-gg"))!);
  await map.tap({ position: gg });
  const card = page.getByRole("dialog", { name: "Golden Gate Transit 101" });
  await expect(card).toBeVisible();
  await expect(card.locator(".vc-sub")).toHaveText("Northbound");
  await expect(card.getByRole("button", { name: "Following" })).toHaveAttribute("aria-pressed", "true");
  await page.locator(".lighting-toggle").tap();
  await page.getByRole("switch", { name: "Golden Gate Transit" }).tap();
  await expect(card).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(page.locator("body")).toHaveAttribute("data-highlight", "");
  await map.evaluate(el => { delete el.dataset.gg; delete el.dataset.sm; });
  await expect(map).toHaveAttribute("data-sm", /"x"/);
  await expect(map).not.toHaveAttribute("data-gg");
  const sm = JSON.parse((await map.getAttribute("data-sm"))!);
  await map.tap({ position: sm });
  await expect(page.getByRole("dialog", { name: "SamTrans 292" })).toContainText("To San Francisco");
});
