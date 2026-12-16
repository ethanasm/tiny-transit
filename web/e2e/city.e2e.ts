import { png } from "./wide-map";
import { expect, test } from "./page";

test("All SF opens on demand and restores Market Street after pinch, fit and night mode", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname;
    if (path.startsWith("/sf/") || path === "/api/sf-vehicles") requests.push(path);
  });
  await page.goto("/?fixture=1&from=powell");
  const market = page.getByRole("button", { name: "Market Street", exact: true });
  const all = page.getByRole("button", { name: "All SF", exact: true });
  const slider = page.getByRole("slider", { name: "Position along Market Street" });
  await expect(market).toHaveAttribute("aria-pressed", "true");
  await expect(slider).toBeVisible();
  const oldValue = await slider.getAttribute("aria-valuenow");
  expect(requests).toEqual([]);

  await all.tap();
  await expect(all).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#map")).toBeHidden();
  await expect(page.locator(".sheet")).toBeHidden();
  await expect(slider).toBeHidden();
  const city = page.locator(".sf-map");
  await expect(city).toBeVisible();
  await expect(page.locator(".sf-status")).toBeHidden();
  expect(requests).toContain("/sf/rail.json");
  expect(requests.find((x) => x.endsWith(".jpg"))).toBe("/sf/overview.jpg");

  await page.getByRole("button", { name: /Fit all/ }).tap();
  const minus = page.getByRole("button", { name: "Zoom out" });
  await expect(minus).toBeDisabled();
  const session = await page.context().newCDPSession(page);
  for (const gap of [30, 55, 80]) {
    await session.send("Input.dispatchTouchEvent", {
      type: gap === 30 ? "touchStart" : "touchMove",
      touchPoints: [{ x: 195 - gap, y: 400 }, { x: 195 + gap, y: 400 }],
    });
  }
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(minus).toBeEnabled();
  await page.locator(".lighting-toggle").tap();
  await page.getByRole("button", { name: "Night", exact: true }).tap();
  await expect(page.locator("body")).toHaveAttribute("data-night", "");
  await market.tap();
  await expect(slider).toBeVisible();
  await expect(slider).toHaveAttribute("aria-valuenow", oldValue!);
  await expect(page.locator(".sheet")).toBeVisible();
  await expect(city).toBeHidden();
  expect(requests).not.toContain("/api/sf-vehicles");
});

test.describe("All SF on desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });

  test("BART dashes and halo fade together east of the Ferry Building plaza", async ({ page }) => {
    // Isolate the tunnel over mid-gray ground. A solid white halo would
    // leave full-strength white pixels between the faded blue dashes.
    await page.addInitScript(() => localStorage.setItem("mapLighting", "day"));
    await page.route("**/sf/overview.jpg", (route) => route.fulfill({
      contentType: "image/png", body: png(1500, 1080, 3, Buffer.alloc(1500 * 1080 * 3, 120)),
    }));
    await page.route("**/sf/rail.json", (route) => route.fulfill({ json: {
      labels: [], stops: [], routes: [{ mode: "bart", line: "Blue", paths: [[[400, 540], [1400, 540]]] }],
    } }));
    await page.goto("/?fixture=1");
    await page.getByRole("button", { name: "All SF" }).click();
    await page.getByRole("button", { name: /Fit all/ }).click();
    await expect.poll(() => page.locator(".sf-map").evaluate((canvas: HTMLCanvasElement) => {
      const ctx = canvas.getContext("2d")!;
      const s = canvas.height / 1080;
      const range = (x: number) => {
        const { data } = ctx.getImageData(canvas.width / 2 + (x - 750) * s, canvas.height / 2, 80, 1);
        const reds = data.filter((_, i) => i % 4 === 0);
        return [Math.min(...reds), Math.max(...reds)];
      };
      const [low, high] = range(930);
      const [bayLow, bayHigh] = range(1070);
      return low! < 20 && high! > 235 && bayLow! > 80 && bayLow! < 117 && bayHigh! > 140 && bayHigh! < 180;
    })).toBe(true);
  });

  test("a stop can be opened on the map or by name while the trip planner is preserved", async ({ page }) => {
    await page.goto("/?fixture=sample&from=powell&to=embarcadero");
    await page.getByRole("button", { name: "All SF" }).click();
    await expect(page.locator(".side")).toBeHidden();
    const canvas = page.locator(".sf-map");
    const box = (await canvas.boundingBox())!;
    expect(box.x).toBe(0);
    expect(box.width).toBe(1440);
    await page.getByRole("button", { name: /Fit all/ }).click();
    await expect(page.getByRole("button", { name: "Zoom out" })).toBeDisabled();
    await expect(page.locator(".sf-status")).toBeHidden();
    const scale = Math.min(box.width / 1500, box.height / 1080);
    await page.mouse.click(box.width / 2 + (1057 - 750) * scale, box.y + box.height / 2 + (487 - 540) * scale);
    await expect(page.locator(".sf-stop")).toContainText("Caltrain");
    await page.keyboard.press("Escape");
    await expect(page.locator(".sf-stop")).toBeHidden();
    await page.getByLabel("Find a stop").selectOption({ label: "22nd Street" });
    await expect(page.locator(".sf-stop")).toContainText("22nd Street");
    await page.getByRole("button", { name: "Data and map credits" }).click();
    for (const name of ["Caltrain", "U.S. Census Bureau", "OpenStreetMap", "Mapzen", "USGS"]) {
      await expect(page.getByRole("link", { name })).toBeVisible();
    }
    await expect(page.getByRole("link", { name: "Third-party notices" })).toHaveAttribute("href", /NOTICE\.md$/);
    await page.getByRole("button", { name: "Market Street", exact: true }).click();
    await expect(page.getByRole("button", { name: /Change trip/ })).toBeVisible();
    await expect(page.locator(".side")).toBeVisible();
  });
});

test("deep zoom keeps z3 visible and retries a failed indexed tile without a camera change", async ({ page }) => {
  let indexCalls = 0;
  await page.route("**/sf/detail.json", (r) => {
    indexCalls++;
    return r.fulfill({ json: { levels: [{ z: 6, tiles: ["66_30"] }] } });
  });
  const requests: string[] = [];
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => { resume = resolve; });
  await page.route("**/sf/**/*.webp", async (route) => {
    requests.push(new URL(route.request().url()).pathname);
    await gate;
    if (requests.length === 1) {
      await route.fulfill({ status: 503, headers: { "Cache-Control": "no-store" } });
      return;
    }
    await route.fulfill({ contentType: "image/png", body: png(1024, 1024, 3, Buffer.alloc(1024 * 1024 * 3, 140)) });
  });
  await page.addInitScript(() => {
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: Parameters<typeof draw>) {
      const img = args[0];
      if (this.canvas.classList.contains("sf-map") && img instanceof HTMLImageElement) {
        if (img.src.endsWith("/sf/z3/16_7.jpg")) this.canvas.dataset.base = "yes";
        if (img.src.endsWith("/sf/z6/66_30.webp")) this.canvas.dataset.sharp = "yes";
      }
      return draw.apply(this, args);
    } as typeof draw;
  });
  await page.goto("/?fixture=1");
  await page.getByRole("button", { name: "All SF" }).tap();
  await page.getByLabel("Find a stop").selectOption({ label: "4th & King" });
  expect(indexCalls).toBe(0);
  const canvas = page.locator(".sf-map");
  const zoom = page.getByRole("button", { name: "Zoom in" });
  try {
    for (let i = 0; i < 8; i++) await zoom.tap();
    await expect(zoom).toBeDisabled();
    await expect.poll(() => requests).toEqual(["/sf/z6/66_30.webp"]);
    await expect(canvas).toHaveAttribute("data-base", "yes");
    await expect(canvas).not.toHaveAttribute("data-sharp", "yes");
    expect(indexCalls).toBe(1);
  } finally {
    resume();
  }
  await expect(canvas).toHaveAttribute("data-sharp", "yes", { timeout: 10_000 });
  expect(requests).toEqual(["/sf/z6/66_30.webp", "/sf/z6/66_30.webp"]);
  await expect(page.locator(".sf-stop")).toContainText("4th & King");
});
