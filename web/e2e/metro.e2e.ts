import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { mapOnScreenByClock } from "./page.ts";
import { type MapManifest, type StaticData, project } from "@tms/shared";
import { BEHIND_DIM } from "../src/vehicles/layer";

const manifest = JSON.parse(readFileSync(new URL("../public/lidar/manifest.json", import.meta.url), "utf8")) as MapManifest;
const staticData = JSON.parse(readFileSync(new URL("../../shared/data/static.json", import.meta.url), "utf8")) as StaticData;
// The Metro line under Market Street, through its stations' Metro platforms, in map px.
const subway = ["embarcadero", "montgomery", "powell", "civic-center", "van-ness", "church", "castro"].map((id) => {
  const stop = staticData.places.find((p) => p.id === id)!.stops.find((s) => s.level === "metro")!;
  return project(manifest, stop);
});
/** Map px from p to the Market Street subway. */
const offSubway = (p: { x: number; y: number }) =>
  Math.min(
    ...subway.slice(1).map((b, i) => {
      const a = subway[i]!;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / ((b.x - a.x) ** 2 + (b.y - a.y) ** 2)));
      return Math.hypot(p.x - a.x - t * (b.x - a.x), p.y - a.y - t * (b.y - a.y));
    }),
  );

// Live Muni Metro snapshots, 15 s apart (2026-12-12). Between 1797143045 and 1797143060 the
// predictions change with no new fix: the J and the L on the map used to fade out mid-run there.
const snaps = (JSON.parse(readFileSync(new URL("../src/test/metro-live.json", import.meta.url), "utf8")) as { generatedAt: number }[]).filter(
  (s) => s.generatedAt >= 1797143030,
);

test("Muni Metro trains on recorded live snapshots never fade out on a routine correction", async ({ page }) => {
  test.setTimeout(120_000); // about 40 s alone; longer beside another worker's map tests
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let served = 0;
  await page.route("**/api/snapshot", (route) => route.fulfill({ json: snaps[Math.min(served++, snaps.length - 1)] }));
  // Every Metro car drawn, with the opacity it is drawn at and where (device px: a car is drawn
  // centred on the transform's origin), and every map tile drawn, to tell where those px are on the map.
  await page.addInitScript(() => {
    const w = window as unknown as { lrv: number[][]; tiles: number[][] };
    w.lrv = [];
    w.tiles = [];
    // This probe measures the original JPEG draw calls. Night uses pre-lit canvases.
    localStorage.setItem("mapLighting", "day");
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
      const img = args[0] as HTMLImageElement;
      if (img instanceof HTMLImageElement) {
        const t = this.getTransform();
        if (/\/lrv(_tail)?\.svg$/.test(img.src)) w.lrv.push([this.globalAlpha, t.e, t.f]);
        const tile = /\/lidar\/z(\d+)\/(\d+)_(\d+)\.jpg$/.exec(img.src);
        if (tile && args.length === 5) {
          const [x, y, dw] = args.slice(1, 4) as [number, number, number];
          w.tiles.push([+tile[1]!, +tile[2]!, +tile[3]!, img.naturalWidth, t.a * x + t.e, t.d * y + t.f, t.a * (dw - 0.5)]);
        }
      }
      return (draw as (...a: unknown[]) => void).apply(this, args);
    } as typeof draw;
  });
  await page.clock.install();
  // Mid-Market, where the J and the L run in the tunnel.
  await page.goto("/?from=van-ness");
  await expect(page.getByRole("button", { name: /^Where to\?/ })).toBeVisible();
  await mapOnScreenByClock(page);
  // Zoom out so the whole width of the map, and the tunnel under Market, is on screen. A plain
  // wheel scrolls the map; with Ctrl held it zooms.
  await page.mouse.move(195, 250); // on the map, above the panel
  await page.keyboard.down("Control");
  for (let i = 0; i < 40; i++) await page.mouse.wheel(0, 400);
  await page.keyboard.up("Control");
  // Trains fade in when the page first draws them; count from after that.
  await page.clock.runFor(1_000);
  await page.evaluate(() => {
    const w = window as unknown as { lrv: number[][]; tiles: number[][] };
    w.lrv = [];
    w.tiles = [];
  });
  // A fade starts in the first frame after a snapshot and lasts 0.4 s: draw every frame of the
  // two seconds after each poll and skip ahead between them.
  for (let i = 1; i < snaps.length; i++) {
    await page.clock.fastForward(13_000);
    await page.clock.runFor(2_000);
  }

  expect(served).toBeGreaterThanOrEqual(snaps.length);
  const { lrv, tiles } = await page.evaluate(() => {
    const w = window as unknown as { lrv: number[][]; tiles: number[][] };
    return { lrv: w.lrv, tiles: w.tiles };
  });
  // Where a device px is on the map, from the tiles: each z<L> tile <col>_<row> starts at map px
  // col * tileSize / 2^-L and is drawn at the same scale and offset as every other while the map
  // stands still.
  const fit = tiles.map(([level, col, row, natural, x, y, dw]) => {
    const span = natural! / 2 ** -level!;
    const k = dw! / span;
    return { k, ox: x! - ((col! * manifest.tileSize) / 2 ** -level!) * k, oy: y! - ((row! * manifest.tileSize) / 2 ** -level!) * k };
  });
  expect(fit.length).toBeGreaterThan(10);
  const { k, ox, oy } = fit[0]!;
  // Check every tile, but record only the worst errors in Playwright's report.
  // Two assertions per draw would create tens of thousands of test steps.
  let maxScaleError = 0;
  let maxOffsetError = 0;
  for (const f of fit) {
    maxScaleError = Math.max(maxScaleError, Math.abs(f.k / k - 1));
    maxOffsetError = Math.max(maxOffsetError, Math.hypot(f.ox - ox, f.oy - oy));
  }
  expect(maxScaleError).toBeLessThan(0.01);
  expect(maxOffsetError).toBeLessThan(2);
  // A live train is drawn at exactly 1 - BEHIND_DIM in the subway (x-rayed) or 1 on the street.
  // Anything else is a fade: a correction fade, presence (joining, leaving, the art's edge) or
  // easing at a portal. In the Market Street subway, where the J and the L used to fade, no train
  // in this recorded window joins, leaves, turns round or crosses a portal, and the window never
  // changes, so there no in-between value is allowed. Off Market the art now shows presence fades
  // that are meant: 2078 turning round at the T's end and crossfading onto its other track, 2192
  // joining at the Duboce portal, the N at the art's edge on Duboce. Those are left out by place;
  // fleet.test.ts tells correction fades from presence across the whole map. A new fixture with
  // a portal crossing on Market would need to allow BEHIND_SEC's worth of easing frames here.
  const onMarket = lrv.filter(([, x, y]) => offSubway({ x: (x! - ox) / k, y: (y! - oy) / k }) < 60 * manifest.pxPerMetre);
  expect(onMarket.length).toBeGreaterThan(100); // trains were on screen, in the subway
  const settled = (a: number) => Math.abs(a - (1 - BEHIND_DIM)) < 1e-6 || Math.abs(a - 1) < 1e-6;
  expect(onMarket.map(([a]) => a).filter((a) => !settled(a!))).toEqual([]);
  expect(errors).toEqual([]);
});
