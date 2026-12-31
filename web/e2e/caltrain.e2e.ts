import { readFileSync } from "node:fs";
import { expect, openBoard, test } from "./page";

const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));

test("Caltrain badges, vehicle details and station arrivals distinguish service patterns", async ({ page }) => {
  const vehicles = [
    { x: 1074.71, y: 665.01, angle: 7, service: "Local" },
    { x: 1063.01, y: 748.39, angle: 8, service: "Limited" },
    { x: 1047.57, y: 852.53, angle: 7, service: "Express" },
    { x: 1033, y: 905, angle: 10 },
  ].map((fix, i) => ({ ...fix, id: "caltrain:" + i, line: "Caltrain", destination: "San Francisco", time: snapshot.generatedAt }));
  await page.route("**/api/snapshot", r => r.fulfill({ json: snapshot }));
  await page.route("**/api/sf-vehicles?buses=1", r => r.fulfill({ json: { vehicles } }));
  // Record the actual badge text and tap its position on the map.
  await page.addInitScript(() => {
    const proto = CanvasRenderingContext2D.prototype;
    const stroke = proto.stroke;
    proto.stroke = function (...args: [] | [Path2D]) {
      if (this.canvas.classList.contains("sf-map") && typeof this.strokeStyle === "string"
        && ["#c82032", "#a00f43"].includes(this.strokeStyle)) {
        this.canvas.dataset.highlight = this.strokeStyle;
      }
      return Reflect.apply(stroke, this, args);
    };
    const fill = proto.fillText;
    proto.fillText = function (...args: Parameters<typeof fill>) {
      if (this.canvas.classList.contains("sf-vehicles") && args[0].startsWith("CT")) {
        const { e, f } = this.getTransform();
        const marks = JSON.parse(this.canvas.dataset.marks ?? "{}");
        marks[args[0]] = { x: e * this.canvas.clientWidth / this.canvas.width, y: f * this.canvas.clientHeight / this.canvas.height };
        this.canvas.dataset.marks = JSON.stringify(marks);
      }
      return fill.apply(this, args);
    };
  });
  await page.goto("/");
  const overlay = page.locator(".sf-vehicles");
  await expect(overlay).toHaveAttribute("data-marks", /"CT"/);
  const marks = JSON.parse((await overlay.getAttribute("data-marks"))!);
  expect(Object.keys(marks).sort()).toEqual(["CT", "CT•", "CT›", "CT»"].sort());
  await page.locator(".sf-map").tap({ position: marks["CT»"] });
  await expect(page.locator(".sf .vcard h2")).toHaveText("Caltrain Express");
  await expect(page.locator(".sf .vc-badge")).toHaveText("CT»");
  await expect(page.locator(".sf .vc-badge")).toHaveCSS("background-color", "rgb(160, 15, 67)");
  const map = page.locator(".sf-map");
  await expect(map).toHaveAttribute("data-highlight", "#a00f43");
  vehicles[2]!.service = "Local";
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.locator(".sf .vcard h2")).toHaveText("Caltrain Local");
  await expect(map).toHaveAttribute("data-highlight", "#c82032");
  vehicles[2]!.service = "Express";
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(map).toHaveAttribute("data-highlight", "#a00f43");
  await page.locator(".sf .vc-close").tap();
  await openBoard(page, "22nd Street");
  const board = page.locator(".sf-arrivals");
  await expect(board.locator(".ln")).toHaveText(["CT•", "CT›", "CT»", "CT"]);
  for (const service of ["Local", "Limited", "Express"]) {
    await expect(board.locator(".dep-sub").filter({ hasText: service })).toHaveCount(1);
    await expect(board.getByLabel(`San Francisco, Caltrain ${service} · Northbound: `)).toHaveCount(1);
  }
  await page.getByRole("button", { name: "Close stop details" }).tap();
  await page.locator(".sf-where:visible").tap();
  const dlg = page.getByRole("dialog", { name: "Plan a trip" });
  await dlg.getByRole("textbox", { name: "To", exact: true }).fill("Caltrain");
  const fourth = dlg.locator(".pk-sec.search .pk-place", { hasText: "4th & King" });
  await expect(fourth.locator(".pk-badge")).toHaveText(["N", "T", "Caltrain"]);
  await expect(fourth.locator('[data-badge="pill"]')).toHaveText("Caltrain");
  await expect(fourth).toHaveAccessibleDescription("N Judah, T Third, Caltrain");
  await expect(dlg.locator(".pk-sec.search .pk-place", { hasText: "22nd Street" }).locator(".pk-detail")).toHaveText("Caltrain");
});

test("the first server clock sync restores trains aged out by a fast device clock", async ({ page }) => {
  const time = Math.floor(Date.now() / 1000) - 3600;
  const train = { id: "ct", line: "Caltrain", x: 1074.71, y: 665.01, angle: 7, time };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/snapshot", async r => {
    await gate;
    await r.fulfill({ json: { ...snapshot, generatedAt: time } });
  });
  let reports = 0;
  await page.route("**/api/sf-vehicles?buses=1", r => {
    reports++;
    return r.fulfill({ json: { vehicles: [train] } });
  });
  const drawn = () => page.locator(".sf-vehicles").evaluate((c: HTMLCanvasElement) =>
    c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data.some(v => v > 0));
  try {
    const report = page.waitForResponse("**/api/sf-vehicles?buses=1");
    await page.goto("/");
    await (await report).finished();
    await expect(page.locator(".sf-status")).toBeHidden();
    expect(await drawn()).toBe(false);
  } finally {
    release();
  }
  await expect.poll(drawn).toBe(true);
  expect(reports).toBe(1);
});
