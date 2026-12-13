import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

// Live Muni Metro snapshots, 15 s apart (2026-12-12). Between 1797143045 and 1797143060 the
// predictions change with no new fix: the J and the L on the map used to fade out mid-run there.
const snaps = (JSON.parse(readFileSync(new URL("../src/test/metro-live.json", import.meta.url), "utf8")) as { generatedAt: number }[]).filter(
  (s) => s.generatedAt >= 1797143030,
);

test("Muni Metro trains on recorded live snapshots never fade out on a routine correction", async ({ page }) => {
  test.setTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let served = 0;
  await page.route("**/api/snapshot", (route) => route.fulfill({ json: snaps[Math.min(served++, snaps.length - 1)] }));
  // Every Metro car drawn, with the opacity it is drawn at.
  await page.addInitScript(() => {
    const w = window as unknown as { lrv: number[] };
    w.lrv = [];
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
      const img = args[0] as HTMLImageElement;
      if (img instanceof HTMLImageElement && /\/lrv(_tail)?\.svg$/.test(img.src)) w.lrv.push(this.globalAlpha);
      return (draw as (...a: unknown[]) => void).apply(this, args);
    } as typeof draw;
  });
  await page.clock.install();
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Where to\?/ })).toBeVisible();
  // Zoom out so the whole width of the map, and the tunnel under Market, is on screen.
  await page.mouse.move(195, 400);
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, 400);
  // Trains fade in when the page first draws them; count from after that.
  await page.clock.runFor(1_000);
  await page.evaluate(() => ((window as unknown as { lrv: number[] }).lrv = []));
  // A fade starts in the first frame after a snapshot and lasts 0.4 s: draw every frame of the
  // two seconds after each poll and skip ahead between them.
  for (let i = 1; i < snaps.length; i++) {
    await page.clock.fastForward(13_000);
    await page.clock.runFor(2_000);
  }

  expect(served).toBeGreaterThanOrEqual(snaps.length);
  const lrv = await page.evaluate(() => (window as unknown as { lrv: number[] }).lrv);
  expect(lrv.length).toBeGreaterThan(100); // trains were on screen
  // In the subway a train is drawn x-rayed, at 1 - BEHIND_DIM (0.45); on the street at 1, or eased
  // between at a portal. A correction fade would take it toward 0, below both. The drawn alpha also
  // includes presence, so this needs every train to stay clear of joining, leaving and the art's
  // edge: true of this recorded window, which never changes.
  expect(lrv.filter((a) => a < 0.45 - 1e-6)).toEqual([]);
  expect(errors).toEqual([]);
});
