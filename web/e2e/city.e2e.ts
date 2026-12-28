import { readFileSync } from "node:fs";
import { SF } from "../src/map/sf";
import { png } from "./wide-map";
import { aboveCard, expect, test } from "./page";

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

  test("a solid BART line fades under the Ferry Building and bay", async ({ page }) => {
    // Sample long stretches of the tunnel over constant gray ground.
    // The rail beside the light spine should be continuous and fade over water.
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
    const legend = page.locator(".sf-legend").getByRole("button", { name: "BART" });
    await expect(legend).toHaveAttribute("aria-pressed", "false");
    await expect.poll(() => page.locator(".sf-map").evaluate((canvas: HTMLCanvasElement, frame) => {
      const ctx = canvas.getContext("2d")!;
      const s = canvas.height / frame.height;
      const y = canvas.height / 2 + (540 - frame.height / 2) * s;
      const range = (x: number) => {
        const { data } = ctx.getImageData(canvas.width / 2 + (x - 750) * s, y - 2, 80, 1);
        const reds = data.filter((_, i) => i % 4 === 0);
        return [Math.min(...reds), Math.max(...reds)];
      };
      const [low, high] = range(930);
      const [bayLow, bayHigh] = range(1070);
      // The headlands and bay are clear at the same depth, with fog
      // across the entire north edge and beyond the south and east limits.
      const north = [100, 300, 415, 750];
      for (const x of north) {
        if (ctx.getImageData(canvas.width / 2 + (x - 750) * s, 90 * s, 1, 1).data[0] !== 120) return false;
      }
      const fog = [...north.map((x) => [x, 0] as const), [750, 1025] as const, [1550, 165] as const].every(([x, y]) =>
        ctx.getImageData(canvas.width / 2 + (x - 750) * s, y * s, 1, 1).data[0]! > 170);
      const spine = ctx.getImageData(canvas.width / 2 + 180 * s, y, 1, 1).data[0]!;
      return fog && spine > 175 && low! >= 52 && high! <= 54 && bayLow! >= 98 && bayHigh! <= 100;
    }, SF)).toBe(true);
  });

  test("Fit keeps a southern bus locator clear of the open vehicle card", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));
    const bus = { id: "bus", mode: "bus", line: "9", x: 762, y: 960, angle: 90, time: snapshot.generatedAt };
    await page.route("**/api/snapshot", (r) => r.fulfill({ json: snapshot }));
    await page.route("**/api/sf-vehicles?buses=1", (r) => r.fulfill({ json: { vehicles: [bus] } }));
    await page.route("**/sf/rail.json", (r) => r.fulfill({ json: {
      routes: [], labels: [], stops: [{ name: "South", x: bus.x, y: bus.y, lines: [] }],
    } }));
    await page.route("**/sf/bus.json", (r) => r.fulfill({ json: { routes: [
      { line: "9", name: "San Bruno", paths: [[[650, bus.y], [850, bus.y]]] },
    ] } }));
    await page.goto("/");
    await page.getByRole("button", { name: "All SF" }).click();
    const south = page.getByLabel("Find a stop");
    await south.selectOption({ label: "South" });
    await page.getByRole("button", { name: "Zoom in", exact: true }).click();
    await south.selectOption({ label: "South" });
    await page.getByRole("button", { name: "Close stop details" }).click();
    const overlay = page.locator(".sf-vehicles");
    const map = page.locator(".sf-map");
    const box = (await map.boundingBox())!;
    // The southern camera limit prevents centering this bus vertically.
    // Locate the only vehicle where it crosses the middle column.
    const busY = () => overlay.evaluate((canvas: HTMLCanvasElement) => {
      const ctx = canvas.getContext("2d")!;
      const { data } = ctx.getImageData(canvas.width / 2, 0, 1, canvas.height);
      return Math.floor(data.findIndex((v, i) => i % 4 === 3 && v > 0) / 4);
    });
    await expect.poll(busY).toBeGreaterThan(0);
    await map.click({ position: { x: box.width / 2, y: (await busY()) + 3 } });
    const card = page.locator(".sf .vcard");
    await expect(card).toContainText("San Bruno");
    await page.getByRole("button", { name: /Fit all/ }).click();
    await expect(card).toBeVisible();
    await expect(card).toBeInViewport({ ratio: 1 });
    const scale = box.height / SF.height;
    const dot = { x: box.width / 2 + (bus.x - SF.width / 2) * scale, y: bus.y * scale };
    await expect.poll(() => overlay.evaluate((canvas: HTMLCanvasElement, p) =>
      Array.from(canvas.getContext("2d")!.getImageData(p.x + 8, p.y, 1, 1).data), dot))
      .toEqual([0, 91, 149, 255]);
    await expect.poll(async () => {
      const rect = (await card.boundingBox())!;
      const x = box.x + dot.x, y = box.y + dot.y;
      return x + 8 < rect.x || x - 8 > rect.x + rect.width || y + 8 < rect.y || y - 8 > rect.y + rect.height;
    }).toBe(true);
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
    const scale = Math.min(box.width / SF.width, box.height / SF.height);
    await page.mouse.click(box.width / 2 + (1057 - 750) * scale, box.y + box.height / 2 + (487 - SF.height / 2) * scale);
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

test("live city buses use a separate moving layer, open details and share one route download", async ({ page }) => {
  const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));
  let routes = 0;
  const path = [[500, 540], [1000, 540]];
  await page.route("**/api/snapshot", (r) => r.fulfill({ json: snapshot }));
  await page.route("**/api/sf-vehicles?buses=1", (r) => r.fulfill({ json: { vehicles: [{
    id: "muni:1", mode: "bus", line: "38R", destination: "Ocean Beach", x: 750, y: 540, angle: 90,
    time: snapshot.generatedAt, previous: { x: 720, y: 540, angle: 90, time: snapshot.generatedAt - 150 },
  }] } }));
  await page.route("**/sf/rail.json", (r) => r.fulfill({ json: {
    routes: [], labels: [], stops: [{ name: "Center", lines: [], x: 750, y: 540 }],
  } }));
  await page.route("**/sf/bus.json", (r) => {
    routes++;
    return r.fulfill({ json: { routes: [{ line: "38R", name: "Geary Rapid", paths: [path, [[1000, 560], [500, 560]]] }] } });
  });
  await page.addInitScript(() => {
    localStorage.setItem("mapLighting", "night");
    let unmovedArtFrames = 0;
    // The only vehicle in this fixture is a bus. Observe its position
    // at medium zoom without depending on a particular sprite asset.
    const rotate = CanvasRenderingContext2D.prototype.rotate;
    CanvasRenderingContext2D.prototype.rotate = function (angle) {
      if (this.canvas.classList.contains("sf-vehicles")) {
        const x = String(this.getTransform().e);
        if (x !== this.canvas.dataset.bus) unmovedArtFrames++;
        this.canvas.dataset.bus = x;
        this.canvas.dataset.frames = String(unmovedArtFrames);
      }
      rotate.call(this, angle);
    };
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: Parameters<typeof draw>) {
      const img = args[0];
      if (this.canvas.classList.contains("sf-map") && img instanceof HTMLImageElement && img.src.endsWith("/sf/overview.jpg")) {
        unmovedArtFrames = 0;
      }
      return draw.apply(this, args);
    } as typeof draw;
  });
  await page.goto("/");
  await page.getByRole("button", { name: "All SF" }).tap();
  await page.getByLabel("Find a stop").selectOption({ label: "Center" });
  await page.getByRole("button", { name: "Close stop details" }).tap();
  const overlay = page.locator(".sf-vehicles");
  await expect(overlay).not.toHaveAttribute("data-bus");
  expect(routes).toBe(0);
  await page.getByRole("button", { name: "Zoom in", exact: true }).tap();
  await expect(overlay).toHaveAttribute("data-bus", /\d/);
  // Tile arrivals can repaint the art while zoom settles. Verify that
  // several consecutive moving frames reuse the same graded viewport.
  await expect.poll(async () => Number(await overlay.getAttribute("data-frames"))).toBeGreaterThan(4);
  const art = page.locator(".sf-map");
  const box = (await art.boundingBox())!;
  await page.touchscreen.tap(box.width / 2, box.y + box.height / 2);
  const card = page.locator(".sf .vcard");
  await expect(card).toContainText("38R");
  await expect(card).toContainText("Geary Rapid");
  await expect(card).toContainText("To Ocean Beach");
  await expect(card).toContainText("Live");
  await page.getByRole("button", { name: "Zoom out", exact: true }).tap();
  await expect(card).toBeVisible();
  const color = await card.locator(".vc-badge").evaluate((badge) => getComputedStyle(badge).backgroundColor);
  // Scale 2 hides bus symbols and the thin network, but both directions
  // of the chosen service stay highlighted in its badge color.
  const middle = await aboveCard(page);
  const routeColors = () => art.evaluate((canvas: HTMLCanvasElement, y) => {
    const ctx = canvas.getContext("2d")!;
    return [0, 40].map((dy) => {
      const { data } = ctx.getImageData(canvas.width / 2, (y + dy) * devicePixelRatio, 1, 1);
      return "rgb(" + data.slice(0, 3).join(", ") + ")";
    });
  }, middle);
  await expect.poll(routeColors).toEqual([color, color]);
  await page.locator(".sf .vc-close").tap();
  await expect(card).toBeHidden();
  await expect.poll(routeColors).not.toContain(color);
  for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Zoom in", exact: true }).tap();
  expect(routes).toBe(1);
});

test("station labels reclaim space after a vehicle leaves a stationary view", async ({ page }) => {
  const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));
  await page.clock.install();
  await page.route("**/api/snapshot", (r) => r.fulfill({ json: snapshot }));
  const vehicles = [{
    id: "muni:1", mode: "bus", line: "FBUS", x: 736, y: 535, angle: 90, time: snapshot.generatedAt,
  }];
  let polls = 0;
  await page.route("**/api/sf-vehicles?buses=1", (r) => r.fulfill({ json: { vehicles: ++polls === 1 ? vehicles : [] } }));
  await page.route("**/sf/rail.json", (r) => r.fulfill({ json: {
    routes: [], labels: [], stops: [{ name: "Center", major: true, lines: [], x: 750, y: 540 }],
  } }));
  await page.route("**/sf/bus.json", (r) => r.fulfill({ json: { routes: [] } }));
  await page.addInitScript(() => {
    const fill = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      if (text === "Center") this.canvas.dataset.side = x > this.canvas.clientWidth / 2 ? "right" : "left";
      if (text === "FBUS") this.canvas.dataset.fg = String(this.fillStyle);
      fill.call(this, text, x, y, maxWidth);
    };
  });
  await page.goto("/");
  await page.getByRole("button", { name: "All SF" }).tap();
  await page.getByLabel("Find a stop").selectOption({ label: "Center" });
  await page.getByRole("button", { name: "Close stop details" }).tap();
  await page.getByRole("button", { name: "Zoom in", exact: true }).tap();
  const stops = page.locator(".sf-stops");
  await expect(stops).toHaveAttribute("data-side", "right");
  await expect(page.locator(".sf-vehicles")).toHaveAttribute("data-fg", "#000000");
  const box = (await stops.boundingBox())!;
  await page.touchscreen.tap(box.width / 2 - 45, box.y + box.height / 2);
  await expect(page.locator(".sf .vc-badge")).toHaveCSS("background-color", "rgb(180, 154, 54)");
  await page.clock.fastForward(16_000);
  await expect(stops).toHaveAttribute("data-side", "left");
  await expect(page.locator(".sf .vcard")).toBeHidden();
  expect(polls).toBe(2);
});

test("a vehicle at the southern edge is only tappable on the illustrated side of the fog", async ({ page }) => {
  const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));
  await page.route("**/api/snapshot", (r) => r.fulfill({ json: snapshot }));
  await page.route("**/api/sf-vehicles?buses=1", (r) => r.fulfill({ json: { vehicles: [{
    id: "muni:1", line: "J", destination: "Balboa Park", x: 750, y: 1010, angle: 180, time: snapshot.generatedAt,
  }] } }));
  await page.route("**/sf/rail.json", (r) => r.fulfill({ json: {
    routes: [{ mode: "metro", line: "J", paths: [[[750, 800], [750, 1010]]] }], labels: [], stops: [],
  } }));
  await page.goto("/");
  await page.getByRole("button", { name: "All SF" }).tap();
  await page.getByRole("button", { name: /Fit all/ }).tap();
  const canvas = page.locator(".sf-map");
  const box = (await canvas.boundingBox())!;
  const tap = (y: number) => canvas.tap({ position: {
    x: box.width / 2, y: box.height / 2 + (y - SF.height / 2) * box.width / SF.width,
  } });
  const card = page.locator(".sf .vcard");
  await expect(async () => {
    await tap(1010);
    await expect(card).toBeVisible({ timeout: 400 });
  }).toPass({ timeout: 5000 });
  await page.locator(".sf .vc-close").tap();
  await tap(1033);
  await expect(card).toBeHidden();
});

test("Fit keeps the J shield legible and its heading pointer tappable", async ({ page }) => {
  const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/snapshot", (r) => r.fulfill({ json: snapshot }));
  await page.route("**/api/sf-vehicles?buses=1", (r) => r.fulfill({ json: { vehicles: [
    { id: "j", line: "J", x: 750, y: 516, angle: 90, time: snapshot.generatedAt },
  ] } }));
  await page.route("**/sf/rail.json", (r) => r.fulfill({ json: {
    routes: [{ mode: "metro", line: "J", paths: [[[600, 516], [900, 516]]] }], labels: [], stops: [],
  } }));
  await page.goto("/");
  await page.getByRole("button", { name: "All SF" }).tap();
  await page.getByRole("button", { name: /Fit all/ }).tap();
  const map = page.locator(".sf-map");
  const box = (await map.boundingBox())!;
  // Look inside the centered shield for both the J and its route color.
  // Tap the eastbound tip beyond the round body.
  await expect.poll(() => page.locator(".sf-vehicles").evaluate((canvas: HTMLCanvasElement) => {
    const data = canvas.getContext("2d")!.getImageData(canvas.width / 2 - 6 * devicePixelRatio,
      canvas.height / 2 - 6 * devicePixelRatio, 11 * devicePixelRatio, 12 * devicePixelRatio).data;
    let color = false, letter = false;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]! < 240) continue;
      color ||= data[i]! > 140 && data[i + 1]! < 130 && data[i + 2]! < 50;
      letter ||= data[i]! > 225 && data[i + 1]! > 225 && data[i + 2]! > 225;
    }
    return color && letter;
  })).toBe(true);
  await map.tap({ position: { x: box.width / 2 + 20, y: box.height / 2 } });
  await expect(page.locator(".sf .vc-badge")).toHaveText("J");
});

test("only fresh trains pulse at city scale and a selected BART line fades over the bay", async ({ page }) => {
  const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("mapLighting", "day"));
  const gray = png(512, 512, 3, Buffer.alloc(512 * 512 * 3, 120));
  await page.route(/\/sf\/.*\.(jpg|webp)$/, (r) => r.fulfill({ contentType: "image/png", body: gray }));
  await page.route("**/api/snapshot", (r) => r.fulfill({ json: snapshot }));
  await page.route("**/api/sf-vehicles?buses=1", (r) => r.fulfill({ json: { vehicles: [
    { id: "live", line: "Red", x: 1040, y: 540, angle: 90, time: snapshot.generatedAt },
    { id: "stale", line: "Red", x: 1090, y: 540, angle: 90, time: snapshot.generatedAt - 240 },
  ] } }));
  await page.route("**/sf/rail.json", (r) => r.fulfill({ json: {
    routes: [{ mode: "bart", line: "Red", paths: [[[900, 540], [1200, 540]], [[1200, 540], [900, 540]]] }],
    labels: [{ name: "MISSION", x: 1100, y: 680 }],
    stops: [{ name: "Ferry", lines: ["Red"], x: 1040, y: 540 }],
  } }));
  await page.goto("/");
  await page.getByRole("button", { name: "All SF" }).tap();
  await page.getByLabel("Find a stop").selectOption({ label: "Ferry" });
  await page.getByRole("button", { name: "Close stop details" }).tap();
  const overlay = page.locator(".sf-vehicles");
  const map = page.locator(".sf-map");
  let middle = (await map.boundingBox())!.height / 2;
  // A selected ring expands past the shield. Reduced motion keeps a fixed 19px ring.
  const rings = (radius = 19) => overlay.evaluate((canvas: HTMLCanvasElement, y) => {
    const ctx = canvas.getContext("2d")!;
    return [0, 100].map((dx) => {
      const { data } = ctx.getImageData(canvas.width / 2 + dx * devicePixelRatio, y * devicePixelRatio, 1, 1);
      return data[3]! > 0;
    });
  }, middle + radius);
  await expect.poll(() => rings()).toEqual([true, false]);
  // MISSION straddles the right edge of the vehicle card. Suppress the
  // entire word while open and restore it with the map back in the middle.
  const missionVisible = () => page.locator(".sf-stops").evaluate((canvas: HTMLCanvasElement, y) => {
    const ctx = canvas.getContext("2d")!;
    const { data } = ctx.getImageData(canvas.width / 2 + 65 * devicePixelRatio,
      (y + 270) * devicePixelRatio, 110 * devicePixelRatio, 20 * devicePixelRatio);
    return data.some((v) => v > 0);
  }, middle);
  await expect.poll(missionVisible).toBe(true);
  await map.tap();
  await expect(page.locator(".sf .vcard")).toContainText("BART Red Line");
  middle = await aboveCard(page);
  await expect.poll(missionVisible).toBe(false);
  await expect.poll(() => map.evaluate((canvas: HTMLCanvasElement, y) => {
    const ctx = canvas.getContext("2d")!;
    const rgb = (dx: number, dy: number) => Array.from(ctx.getImageData(
      canvas.width / 2 + dx * devicePixelRatio, (y + dy) * devicePixelRatio, 1, 1,
    ).data.slice(0, 3));
    // Solid red with a dark casing on land. Over gray water the two
    // directions must composite once at 32%, with no casing underneath.
    const bay = rgb(80, 0);
    const faded = [255, 0, 0].every((v, i) => Math.abs(bay[i]! - (.32 * v + .68 * 120)) <= 1);
    return [rgb(-80, 0), rgb(-80, 7), faded, rgb(80, 7)];
  }, middle)).toEqual([[255, 0, 0], [19, 47, 69], true, [120, 120, 120]]);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect.poll(() => rings(27), { intervals: [70] }).toEqual([false, false]);
  await expect.poll(() => rings(27), { intervals: [70] }).toEqual([true, false]);
  await page.locator(".sf .vc-close").tap();
  middle = (await map.boundingBox())!.height / 2;
  await expect.poll(missionVisible).toBe(true);
});

test("a selected bus stays marked at city scale while unrelated tracks hide until dismissal", async ({ page }) => {
  const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("mapLighting", "day"));
  const gray = png(512, 512, 3, Buffer.alloc(512 * 512 * 3, 120));
  await page.route(/\/sf\/.*\.(jpg|webp)$/, (r) => r.fulfill({ contentType: "image/png", body: gray }));
  await page.route("**/api/snapshot", (r) => r.fulfill({ json: snapshot }));
  await page.route("**/api/sf-vehicles?buses=1", (r) => r.fulfill({ json: { vehicles: [
    { id: "bus", mode: "bus", line: "9", destination: "Ferry Plaza", x: 750, y: 540, angle: 90, time: snapshot.generatedAt },
  ] } }));
  const path = (y: number) => [[[600, y], [900, y]]];
  await page.route("**/sf/rail.json", (r) => r.fulfill({ json: {
    routes: [{ mode: "metro", line: "J", paths: path(520) }, { mode: "bart", line: "Blue", paths: path(560) }],
    labels: [], stops: [{ name: "Center", lines: [], x: 750, y: 540 }],
  } }));
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/sf/bus.json", async (r) => {
    await pending;
    await r.fulfill({ json: { routes: [
      { line: "9", name: "San Bruno", paths: path(540) }, { line: "5", name: "Fulton", paths: path(550) },
    ] } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "All SF" }).tap();
  await page.getByLabel("Find a stop").selectOption({ label: "Center" });
  await page.getByRole("button", { name: "Close stop details" }).tap();
  const map = page.locator(".sf-map");
  const zoom = page.getByRole("button", { name: "Zoom in", exact: true });
  const out = page.getByRole("button", { name: "Zoom out", exact: true });
  const card = page.locator(".sf .vcard");
  /** Where the bus is: the middle of the map, or of the part above its card. */
  const busY = async () => await card.isVisible() ? aboveCard(page) : (await map.boundingBox())!.height / 2;
  const tapBus = async () => map.tap({ position: { x: (await map.boundingBox())!.width / 2, y: await busY() } });
  const tracks = async (scale: number) => map.evaluate((canvas: HTMLCanvasElement, { scale, y }) => {
    const ctx = canvas.getContext("2d")!;
    return [-20, 0, 10, 20].map((dy) => {
      const { data } = ctx.getImageData(canvas.width / 2, (y + scale * dy) * devicePixelRatio, 1, 1);
      return data[0] !== 120;
    });
  }, { scale, y: await busY() });
  const dot = async () => page.locator(".sf-vehicles").evaluate((canvas: HTMLCanvasElement, y) => {
    const ctx = canvas.getContext("2d")!;
    return [0, 8].map((dx) => Array.from(ctx.getImageData(canvas.width / 2 + dx * devicePixelRatio, y * devicePixelRatio, 1, 1).data));
  }, await busY());
  await zoom.tap();
  await expect.poll(() => dot().then(([center]) => center![3])).toBe(255);
  const shield = [0, 91, 149, 255];
  try {
    await tapBus();
    await expect.poll(async () => (await dot())[1]).toEqual(shield);
    // The marker is selected, but its route is still downloading. The
    // Metro and BART tracks must remain until the bus can replace them.
    await expect.poll(() => tracks(3.2)).toEqual([true, false, false, true]);
  } finally {
    release();
  }
  await expect(page.locator(".sf .vcard")).toContainText("San Bruno");
  await expect.poll(() => tracks(3.2)).toEqual([false, true, false, false]);
  await out.tap();
  await expect.poll(() => tracks(2)).toEqual([false, true, false, false]);
  await expect.poll(async () => (await dot())[1]).toEqual(shield);
  await tapBus();
  await expect(page.locator(".sf .vcard")).toBeVisible();
  for (let i = 0; i < 3; i++) await zoom.tap();
  await expect.poll(() => tracks(2 * 1.6 ** 3)).toEqual([false, true, false, false]);
  await expect.poll(async () => (await dot())[1]).not.toEqual(shield);
  await page.locator(".sf .vc-close").tap();
  await zoom.tap();
  await expect.poll(() => tracks(2 * 1.6 ** 4)).toEqual([true, true, true, true]);

  // Fit also moves the centered shield with the map.
  await tapBus();
  await expect(page.locator(".sf .vcard")).toContainText("San Bruno");
  await page.getByRole("button", { name: /Fit all/ }).tap();
  await expect(page.locator(".sf .vcard")).toContainText("San Bruno");
  await expect.poll(async () => page.locator(".sf-vehicles").evaluate((canvas: HTMLCanvasElement, middle) => {
    const y = middle * devicePixelRatio + (540 - 516) * canvas.width / 1500;
    return Array.from(canvas.getContext("2d")!.getImageData(canvas.width / 2 + 8 * devicePixelRatio, y, 1, 1).data);
  }, await busY())).toEqual(shield);

  // In a short landscape window the upper and lower card slots overlap.
  // The locator must be reachable on the map, not just painted under the card.
  await page.setViewportSize({ width: 667, height: 300 });
  await expect(card).toBeInViewport({ ratio: 1 });
  await expect.poll(() => page.locator(".sf-vehicles").evaluate((canvas: HTMLCanvasElement) => {
    const y = canvas.height * 540 / 1032;
    return Array.from(canvas.getContext("2d")!.getImageData(canvas.width / 2 + 8 * devicePixelRatio, y, 1, 1).data);
  })).toEqual(shield);
  await expect.poll(() => map.evaluate((canvas: HTMLCanvasElement) => {
    const box = canvas.getBoundingClientRect();
    const x = box.left + box.width / 2, y = box.top + box.height * 540 / 1032;
    return [y - 12, y, y + 12].every((py) => document.elementFromPoint(x, py) === canvas);
  })).toBe(true);
});

test("mode keys isolate vehicles and tracks, and restore the network after following", async ({ page }) => {
  const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));
  const services = [
    { mode: "metro", line: "J", y: 416 }, { mode: "bart", line: "Yellow", y: 616 },
  ];
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/snapshot", r => r.fulfill({ json: snapshot }));
  await page.route("**/api/sf-vehicles?buses=1", r => r.fulfill({ json: {
    vehicles: services.map(({ line, y }) => ({ id: line, line, x: 750, y, angle: 90, time: snapshot.generatedAt })),
  } }));
  await page.route("**/sf/rail.json", r => r.fulfill({ json: {
    routes: services.map(({ mode, line, y }) => ({ mode, line, paths: [[[400, y], [1100, y]]] })),
    labels: [], stops: [],
  } }));
  await page.goto("/");
  await page.getByRole("button", { name: "All SF" }).tap();
  await page.getByRole("button", { name: /Fit all/ }).tap();
  const overlay = page.locator(".sf-vehicles");
  const map = page.locator(".sf-map");
  const read = () => overlay.evaluate((canvas: HTMLCanvasElement) => {
    const ctx = canvas.getContext("2d")!;
    return [-100, 100].map(y => ctx.getImageData(canvas.width / 2, canvas.height / 2 + y * canvas.width / 1500, 1, 1).data[3]);
  });
  await expect.poll(read).toEqual([255, 255]);
  const key = page.locator(".sf-legend").getByRole("button", { name: "BART" });
  const tracks = () => map.evaluate((canvas: HTMLCanvasElement) => {
    const ctx = canvas.getContext("2d")!;
    return [-100, 100].map(y => [...ctx.getImageData(canvas.width / 2, canvas.height / 2 + y * canvas.width / 1500, 1, 1).data]);
  });
  const both = await tracks();
  await key.tap();
  await expect(key).toHaveAttribute("aria-pressed", "true");
  await expect.poll(read).toEqual([0, 255]);
  const filtered = await tracks();
  expect(filtered[0]).not.toEqual(both[0]);
  expect(filtered[1]).toEqual(both[1]);
  const rect = (await map.boundingBox())!;
  await map.tap({ position: { x: rect.width / 2, y: rect.height / 2 + 100 * rect.width / 1500 } });
  await expect(page.locator(".sf .vcard")).toContainText("BART Yellow");
  await page.locator(".sf .vc-close").tap();
  await expect.poll(read).toEqual([0, 255]);
  await key.tap();
  await expect(key).toHaveAttribute("aria-pressed", "false");
  await expect.poll(read).toEqual([255, 255]);
});

test("All SF opens first without a hidden location request, while Market links still open the corridor", async ({page}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "geolocation", {value: {
      getCurrentPosition: () => document.body.dataset.marketLocated = "yes",
      watchPosition: () => 1,
      clearWatch: () => {},
    }});
  });
  const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));
  await page.route("**/api/snapshot", r => r.fulfill({json: snapshot}));
  await page.route("**/api/sf-vehicles?buses=1", r => r.fulfill({json: {vehicles: []}}));
  await page.goto("/");
  const tabs = page.getByRole("group", {name:"Map coverage"}).getByRole("button");
  await expect(tabs).toHaveText(["All SF", "Market Street"]);
  await expect(tabs.first()).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".sf-map")).toBeVisible();
  await expect(page.locator("body")).not.toHaveAttribute("data-market-located", "yes");
  await tabs.last().tap();
  await expect(page.locator("#map")).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-market-located", "yes");
  await page.goto("/?from=powell&to=embarcadero");
  await expect(tabs.last()).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#map")).toBeVisible();
  await expect(page.locator(".sf-map")).toHaveCount(0);
});
