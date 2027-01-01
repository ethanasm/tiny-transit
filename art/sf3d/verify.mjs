// Start the loopback viewer separately. No browser request leaves localhost.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import sample from "./data/recorded.json" with { type: "json" };

const output = process.env.CAPTURES;
if (output) await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM,
  args: ["--enable-unsafe-swiftshader"],
});
const url = "http://127.0.0.1:" + (process.env.STUDY_PORT || 5174) + "/";
const errors = [];
async function open(width, height) {
  const page = await browser.newPage({
    viewport: { width, height },
    isMobile: width < 1000,
    hasTouch: width < 1000,
  });
  page.setDefaultTimeout(60000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (r) => (r.request().url().startsWith(url) ? r.continue() : r.abort()));
  return page;
}
async function capture(page, key) {
  if (output) await page.screenshot({ path: output + "/" + key + ".png" });
}
const ready = (page) => page.waitForSelector("body[data-ready=detail]");
const state = (page) =>
  page.evaluate(() => ({
    zoom: lab.view.zoom,
    tilt: lab.view.tilt,
    bearing: lab.view.bearing,
    selection: lab.selection,
    following: lab.following,
    center: lab.view.center.toArray(),
  }));

// Do not dispatch a wheel or pinch over a control or a vehicle badge.
async function clearPoint(page) {
  const point = await page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    for (let y = Math.round(innerHeight * 0.43); y < innerHeight * 0.62; y += 20)
      for (let x = Math.round(innerWidth * 0.35); x < innerWidth * 0.65; x += 20)
        if ([-22, 0, 22].every((dx) => document.elementFromPoint(x + dx, y) === canvas)) return [x, y];
  });
  assert.ok(point);
  await page.mouse.move(...point);
  return point;
}
async function crossing(width, height) {
  const page = await open(width, height);
  await page.goto(url + "?mode=crossing");
  await ready(page);
  await page.waitForFunction(() => document.querySelectorAll(".train:not([hidden])").length === 4);
  await capture(page, width + "-market");
  if (width === 390) {
    await page.touchscreen.tap(width / 2, height / 2);
    await page.waitForSelector("#pick[open]");
    assert.equal((await state(page)).selection, undefined);
    await page.locator("#pick form button").tap();
  }
  const ids = ["F-outbound", "N-outbound", "Yellow-outbound", "T-outbound"];
  assert.deepEqual(await page.evaluate(() => lab.fleet.map((v) => v.level)), [
    "street",
    "metro",
    "bart",
    "central",
  ]);
  for (const [i, tilt] of [0, 30, 60, 0].entries()) {
    await page.evaluate((t) => {
      lab.view.manual = true;
      lab.view.tilt = t;
      lab.view.bearing = t * 3;
      lab.view.update();
    }, tilt);
    await page.waitForFunction((t) => document.querySelector("output").textContent === t + "°", tilt);
    const badge = page.locator(".train:visible").first();
    if (width === 390) await badge.tap();
    else {
      await badge.focus();
      await page.keyboard.press("Enter");
    }
    if (i === 0) await capture(page, width + "-choose");
    await page.locator("#choices button").nth(i).click();
    assert.equal((await state(page)).selection, ids[i]);
    await page.click("#follow");
    assert.equal((await state(page)).following, true);
    await capture(page, width + "-crossing-" + i);
    await page.click("#follow");
    assert.equal((await state(page)).selection, ids[i]);
  }
  await page.click("#home");
  assert.equal((await state(page)).selection, "T-outbound");
  await page.selectOption("#search", "N-outbound");
  await page.click("#follow");
  await page.click("#play");
  await page.waitForFunction(() => lab.fleet[1].distance > lab.fleet[1].start + 2);
  await capture(page, width + "-underground");
  await page.click("#minus");
  await page.click("#home");
  assert.equal((await state(page)).selection, "N-outbound");
  assert.equal((await state(page)).tilt, 0);
  await capture(page, width + "-return");
  console.log(width, "four-level crossing passed");
  await page.close();
}

async function journey(width, height) {
  const page = await open(width, height);
  const start = Date.now();
  await page.goto(url);
  await ready(page);
  assert.equal((await state(page)).tilt, 0);
  assert.equal((await state(page)).bearing, 0);
  await capture(page, width + "-overview");
  await page.selectOption("#search", { label: "Embarcadero" });
  assert.equal((await state(page)).selection, "bart:EMBR");
  await capture(page, width + "-station");
  await page.click("#home");
  await page.selectOption("#search", "F-outbound-0");
  await page.click("#plus");
  assert.equal((await state(page)).tilt, 0);
  await capture(page, width + "-vehicle");
  await page.click("#follow");
  assert.ok((await state(page)).following);
  await capture(page, width + "-follow");
  const [x, y] = await clearPoint(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 50, y + 70, { steps: 4 });
  await page.mouse.up();
  assert.equal((await state(page)).following, false);
  await capture(page, width + "-pan");
  await clearPoint(page);
  await page.mouse.wheel(0, 1600);
  await page.waitForFunction(() => lab.view.zoom < 2);
  await capture(page, width + "-out");
  await page.click("#home");
  assert.equal((await state(page)).selection, "F-outbound-0");
  assert.equal((await state(page)).zoom, 1);
  await capture(page, width + "-reset");
  console.log("journey", width, Date.now() - start, "ms including screenshots");
  await page.selectOption("#camera", "Gentle");
  await page.locator("canvas[tabindex]").focus();
  const point = await clearPoint(page);
  const ground = await page.evaluate(([x, y]) => lab.view.anchor(x, y).toArray(), point);
  await page.mouse.wheel(0, -700);
  await page.waitForFunction(() => lab.view.tilt > 0);
  const projected = await page.evaluate((p) => lab.view.project(p), ground);
  const drift = Math.hypot(projected[0] - point[0], projected[1] - point[1]);
  assert.ok(drift < 1);
  const zooms = [];
  for (const key of ["+", "-", "+", "-", "+", "-"]) {
    await page.keyboard.press(key);
    const s = await state(page);
    zooms.push([s.zoom, s.tilt]);
  }
  await capture(page, width + "-gentle");
  await page.locator("#tilt").evaluate((e) => {
    e.value = "30";
    e.dispatchEvent(new Event("input"));
  });
  await page.keyboard.press("+");
  assert.equal((await state(page)).tilt, 30);
  await page.click("#home");
  if (width < 1000) {
    const session = await page.context().newCDPSession(page);
    const mid = await clearPoint(page);
    const [x, y] = mid;
    const anchor = await page.evaluate((p) => lab.view.anchor(...p).toArray(), mid);
    for (const gap of [22, 42, 68, 84]) {
      await session.send("Input.dispatchTouchEvent", {
        type: gap === 22 ? "touchStart" : "touchMove",
        touchPoints: [
          { x: x - gap, y },
          { x: x + gap, y },
        ],
      });
    }
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    const [px, py] = await page.evaluate((p) => lab.view.project(p), anchor);
    console.log("pinch", width, (await state(page)).zoom, Math.hypot(px - x, py - y));
    assert.ok((await state(page)).zoom > 3);
    assert.ok(Math.hypot(px - x, py - y) < 1);
  }
  console.log("camera", width, drift, zooms);
  await page.click("#home");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForFunction(() => document.querySelector("#play").textContent === "Play");
  await clearPoint(page);
  await page.mouse.wheel(0, -1000);
  await page.waitForFunction(() => lab.view.zoom > 5);
  assert.equal((await state(page)).tilt, 0);
  assert.ok(await page.locator("#follow").isHidden());
  await page.click("#home");
  await page.selectOption("#source", "Recording");
  await page.waitForFunction(() => lab.fleet.length === 11);
  await capture(page, width + "-recorded");
  assert.equal(await page.evaluate(() => lab.fleet.filter((v) => v.source === "estimated").length), 2);
  await page.close();
}

async function recovery() {
  const page = await open(390, 844);
  await page.route("**/blocks.json", async (r) => {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await r.abort();
  });
  await page.goto(url);
  await page.waitForSelector("body[data-ready=coarse]");
  await page.selectOption("#search", "F-outbound-0");
  await page.waitForSelector("#retry:visible");
  await capture(page, "missing-detail");
  await page.unroute("**/blocks.json");
  await page.click("#retry");
  await ready(page);
  const before = await state(page);
  await page.evaluate(() => {
    window.loss = document.querySelector("canvas").getContext("webgl2").getExtension("WEBGL_lose_context");
    loss.loseContext();
  });
  await page.waitForFunction(() => document.querySelector("#status").textContent.includes("interrupted"));
  await page.evaluate(() => loss.restoreContext());
  await page.waitForFunction(() => !document.querySelector("#status").textContent);
  assert.deepEqual(await state(page), before);
  await capture(page, "recovered");
  await page.route("**/scene.json", (r) => r.abort());
  await page.reload();
  await page.waitForSelector("#retry:visible");
  await page.unroute("**/scene.json");
  await page.click("#retry");
  await ready(page);
  console.log("missing base, slow detail, retry and context restoration passed");
  await page.close();
}

async function refresh() {
  const page = await open(390, 844);
  let calls = 0;
  // Exercise the real read path against an explicitly simulated response.
  const vehicle = sample.vehicles.find((v) => v.line === "F" && v.direction === "outbound");
  await page.route("**/api/snapshot", (r) => {
    calls++;
    const now = Math.floor(Date.now() / 1000);
    const json = { generatedAt: now, vehicles: calls === 2 ? [] : [{ ...vehicle, fixTime: now }] };
    return r.fulfill({ json });
  });
  await page.goto(url + "?mode=snapshot");
  await ready(page);
  await page.waitForFunction(() => lab.fleet.length === 1);
  await page.selectOption("#search", vehicle.id);
  const before = await state(page);
  await page.waitForFunction(() => lab.fleet[0]?.stale);
  assert.deepEqual(await state(page), before);
  await page.waitForFunction(() => lab.fleet[0]?.stale === false);
  assert.deepEqual(await state(page), before);
  console.log("simulated sparse refresh and reconnect", calls);
  await page.close();
}

try {
  await crossing(390, 844);
  await crossing(1366, 768);
  await recovery();
  await refresh();
  for (const size of [
    [390, 844],
    [1366, 768],
    [820, 1180],
  ])
    await journey(...size);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
