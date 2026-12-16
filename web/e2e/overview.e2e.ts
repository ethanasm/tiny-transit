import { expect, test } from "@playwright/test";

test("the map opens and moves to 4th & Brannan while every JPEG is delayed", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("mapLighting", "day");
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: Parameters<typeof draw>) {
      const img = args[0];
      if (this.canvas.id === "map" && img instanceof HTMLImageElement && img.src.endsWith(".jpg")) {
        this.canvas.dataset.sharp = "yes";
      }
      return draw.apply(this, args);
    } as typeof draw;
  });
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let pending = 0;
  await page.route(/\/lidar\/z\d\/\d+_\d+\.jpg$/, async (route) => {
    pending++;
    await gate;
    await route.continue();
  });
  const map = page.locator("#map");
  try {
    await page.goto("/?fixture=1&from=embarcadero", { waitUntil: "domcontentloaded" });
    await expect(map).toBeVisible({ timeout: 5000 });
    expect(pending).toBeGreaterThan(0);
    const first = pending;
    await page.evaluate(() => {
      const app = (window as unknown as { __tinyTransit: { lookAt(lat: number, lon: number, scale: number): void } }).__tinyTransit;
      app.lookAt(37.778372, -122.396601, 0.82);
    });
    await expect.poll(() => pending).toBeGreaterThan(first);
    // At this inland zoom the exact fog colour over most of the frame means
    // vehicles are floating over an empty canvas. Ignore overlaid labels.
    const blank = await map.evaluate((c: HTMLCanvasElement) => {
      const pixels = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      let count = 0;
      for (let i = 0; i < pixels.length; i += 4 * 17) {
        if (pixels[i] === 234 && pixels[i + 1] === 238 && pixels[i + 2] === 243) count++;
      }
      return count * 4 * 17 / pixels.length;
    });
    expect(blank).toBeLessThan(0.05);
    await expect(map).not.toHaveAttribute("data-sharp", "yes");
  } finally {
    release();
  }
  await expect(map).toHaveAttribute("data-sharp", "yes");
});
