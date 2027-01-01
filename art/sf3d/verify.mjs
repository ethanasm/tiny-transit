// Start the loopback viewer separately. No browser request leaves localhost.
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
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
  assert.ok((await state(page)).tilt > 0);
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
  assert.equal(await page.locator("#camera").count(), 0);
  assert.ok(await page.locator("#tilt").isHidden());
  await page.locator("canvas[tabindex]").focus();
  const point = await clearPoint(page);
  const ground = await page.evaluate(([x, y]) => lab.view.anchor(x, y).toArray(), point);
  await page.mouse.wheel(0, -700);
  await page.waitForFunction(() => lab.view.tilt > 0);
  const projected = await page.evaluate((p) => lab.view.projectGround(p), ground);
  const drift = Math.hypot(projected[0] - point[0], projected[1] - point[1]);
  assert.ok(drift < 1);
  const zooms = [];
  for (const key of ["+", "-", "+", "-", "+", "-"]) {
    await page.keyboard.press(key);
    const s = await state(page);
    zooms.push([s.zoom, s.tilt]);
  }
  await capture(page, width + "-zoom");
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
    const [px, py] = await page.evaluate((p) => lab.view.projectGround(p), anchor);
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
  await page.goto(url + "?lab");
  await ready(page);
  assert.ok(await page.locator("#tilt").isVisible());
  await page.locator("#tilt").evaluate((e) => {
    e.value = "30";
    e.dispatchEvent(new Event("input"));
  });
  await page.keyboard.press("+");
  assert.equal((await state(page)).tilt, 30);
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

async function outage(reduced) {
  const page = await open(390, 844);
  if (reduced) await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    const original = performance.now.bind(performance);
    window.extra = 0;
    performance.now = () => original() + window.extra;
  });
  let calls = 0;
  const vehicle = sample.vehicles.find((v) => v.line === "F" && v.direction === "outbound");
  const time = Math.floor(Date.now() / 1000) - 5;
  await page.route("**/api/snapshot", (r) => {
    calls++;
    if (calls === 2) return r.abort("internetdisconnected");
    if (calls === 4) return r.fulfill({ status: 402, body: "" });
    return r.fulfill({
      json: { generatedAt: time + calls, vehicles: [{ ...vehicle, fixTime: time + calls }] },
    });
  });
  await page.goto(url + "?mode=snapshot");
  await ready(page);
  await page.waitForFunction(() => lab.fleet.length === 1);
  await page.selectOption("#search", vehicle.id);
  if (!reduced) await page.click("#follow");
  assert.equal((await state(page)).following, !reduced);
  const tick = async (ms) => page.evaluate((v) => (window.extra += v), ms);
  for (const [ms, word, stale] of [
    [17000, "unavailable", true],
    [32000, "1 matched", false],
    [17000, "402", true],
  ]) {
    await tick(ms);
    await page.waitForFunction((word) => document.querySelector("#status").textContent.includes(word), word);
    const s = await state(page);
    assert.equal(s.selection, vehicle.id);
    assert.equal(s.following, false);
    assert.equal(await page.locator("#follow").isHidden(), stale || reduced);
    assert.equal((await page.innerText("#name")).includes("stale"), stale);
    await capture(page, "signal-" + (reduced ? "reduced" : "normal") + "-" + calls);
  }
  await tick(240000);
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
  assert.equal(calls, 4);
  console.log("outage, reconnect, 402 and no automatic follow or retries passed", { reduced, calls });
  await page.close();
}

async function offline() {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const context = page.context();
  const requested = [];
  page.on("request", (r) => {
    if (!r.url().startsWith("file:")) requested.push(r.url());
  });
  await context.setOffline(true);
  // A browser with no prior install cannot obtain even the HTTP shell.
  const cold = await browser.newPage();
  await cold.context().setOffline(true);
  await assert.rejects(cold.goto(url), /ERR_INTERNET_DISCONNECTED/);
  await cold.close();
  // Load the real bytes into a blank page, including where browser policy
  // disables file: navigation. Nothing is served, intercepted or pre-cached.
  await page.setContent(await readFile(new URL("data/offline.html", import.meta.url), "utf8"));
  await ready(page);

  assert.match(await page.innerText(".local"), /Offline/);
  await page.selectOption("#search", "F-outbound-0");
  await page.click("#home");
  assert.equal((await state(page)).selection, "F-outbound-0");
  assert.deepEqual(requested, []);
  await capture(page, "offline-file");
  await context.setOffline(false);
  await page.waitForSelector(".local a");
  assert.equal(await page.getAttribute(".local a", "href"), "http://127.0.0.1:5174/");
  if (url === "http://127.0.0.1:5174/") await page.click(".local a");
  else await page.goto(url);
  await ready(page);
  assert.equal(page.url(), url);
  assert.equal((await state(page)).tilt, 0);
  assert.ok(requested.every((u) => u.startsWith(url) && !u.includes("/api/")));
  await capture(page, "online-again");
  console.log("cold HTTP unavailable, embedded document, no network, explicit localhost return passed");
  await page.close();
}

// Exercise the real frame update. Change only the simulated start offset
// to avoid waiting several minutes for each crossing.
async function portal(direction, reduced) {
  const page = await open(390, 844);
  if (reduced) await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    const original = CanvasRenderingContext2D.prototype.setLineDash;
    window.patterns = new Set();
    CanvasRenderingContext2D.prototype.setLineDash = function (pattern) {
      if (this.canvas.id === "trace") window.patterns.add(pattern.join(","));
      return original.call(this, pattern);
    };
  });
  const outbound = direction === "outbound";
  const id = "N-" + direction + "-0";
  await page.goto(url + (outbound ? "" : "?mode=dense"));
  await ready(page);
  await page.selectOption("#search", id);
  if (!reduced) await page.click("#follow");
  await page.focus("#search");
  await page.evaluate(() => {
    const picker = document.querySelector("#search");
    window.option = picker.selectedOptions[0];
    window.pin = document.querySelector("#labels").children[picker.selectedIndex - 1];
    patterns.clear();
  });
  const samples = outbound
    ? [
        [175, "Surface"],
        [345, "Portal"],
        [799, "Muni Metro"],
      ]
    : [
        [1600, "Muni Metro"],
        [2020, "Portal"],
        [2200, "Surface"],
      ];
  for (const [target, label] of samples) {
    await page.evaluate((target) => {
      const n = lab.fleet.find((x) => x.id === lab.selection);
      n.start += target - n.distance;
      lab.view.update();
    }, target);
    await page.waitForFunction(
      (target) => Math.abs(lab.fleet.find((x) => x.id === lab.selection)?.distance - target) < 10,
      target,
    );
    const expected = "N · " + label + " · " + direction;
    const current = await page.evaluate(() => {
      const picker = document.querySelector("#search");
      return {
        names: [
          document.querySelector("#name").textContent,
          option.text,
          pin.getAttribute("aria-label"),
          pin.title,
        ],
        retained:
          picker.selectedOptions[0] === option && document.activeElement === picker && pin.isConnected,
        id: lab.selection,
        following: lab.following,
        hidden: document.querySelector("#follow").hidden,
      };
    });
    assert.deepEqual(current, {
      names: Array(4).fill(expected),
      retained: true,
      id,
      following: !reduced,
      hidden: reduced,
    });
    console.log("portal", direction, reduced, target, current.names);
  }
  // Reduced motion doesn't follow the car. Bring all three spans into
  // the viewport before checking what the actual trace canvas stroked.
  await page.evaluate(() => patterns.clear());
  await page.click("#home");
  await page.waitForFunction(() => lab.view.zoom === 1 && patterns.size > 0);
  assert.deepEqual(await page.evaluate(() => [...patterns].sort()), ["", "2,4", "6,4"]);
  const reset = await state(page);
  assert.equal(reset.selection, id);
  assert.equal(reset.following, false);
  assert.equal(reset.zoom, 1);
  assert.equal(reset.tilt, 0);
  assert.equal(await page.inputValue("#search"), id);
  await page.close();
}

async function detailSwitch() {
  const page = await open(390, 844);
  await page.goto(url + "?mode=dense&profile");
  await ready(page);
  await page.click("#play");
  await page.selectOption("#search", "N-outbound-0");
  await page.evaluate(() => {
    const v = lab.view;
    v.zoom = 12;
    v.update();
  });
  await page.waitForFunction(() => lab.stats().crowns && lab.stats().facades && !lab.stats().deferred);
  await page.waitForTimeout(350);
  assert.equal((await state(page)).selection, "N-outbound-0");
  const count = await page.evaluate(() => lab.stats().traceRedraws);
  await page.click("#play");
  await page.waitForTimeout(350);
  assert.equal(await page.evaluate(() => lab.stats().traceRedraws), count);
  await page.click("#home");
  await page.waitForFunction(() => lab.stats().flat);
  assert.equal((await state(page)).selection, "N-outbound-0");
  console.log("detail restored from pause, static trace reused, overhead recovered");
  await page.close();
}

// Check preference changes during tracking, including a missed notification
// and a duplicate delivered after the rider explicitly resumes playback.
async function motionDuringFollow(initial) {
  const page = await open(390, 844);
  await page.emulateMedia({ reducedMotion: initial });
  await page.goto(url + "?mode=dense&profile");
  await ready(page);
  const id = "F-inbound-0";
  await page.selectOption("#search", id);
  const play = page.locator("#play");
  const follow = page.locator("#follow");
  const distance = () => page.evaluate(() => lab.fleet.find((v) => v.id === lab.selection).distance);
  if (initial === "reduce") {
    assert.equal(await play.innerText(), "Play");
    assert.ok(await follow.isHidden());
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await follow.waitFor({ state: "visible" });
    assert.equal(await play.innerText(), "Play");
  }
  for (const suppress of [true, false]) {
    if ((await play.innerText()) === "Play") await play.click();
    await follow.click();
    await page.waitForFunction(() => lab.following && lab.view.tilt > 0);
    const start = await distance();
    await page.waitForFunction((d) => lab.fleet.find((v) => v.id === lab.selection).distance > d, start);
    if (suppress) {
      await page.evaluate(() => {
        const block = (event) => event.stopImmediatePropagation();
        lab.view.motion.addEventListener("change", block, true);
        window.unblock = () => lab.view.motion.removeEventListener("change", block, true);
      });
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.waitForFunction(() => lab.view.motion.matches && lab.view.tilt === 0);
    const paused = await state(page);
    assert.equal(paused.following, false);
    assert.equal(paused.selection, id);
    assert.equal(await page.inputValue("#search"), id);
    assert.equal(await play.innerText(), "Play");
    assert.ok(await follow.isHidden());
    const stopped = await distance();
    await page.waitForTimeout(900);
    assert.equal(await distance(), stopped);
    assert.deepEqual(await state(page), paused);

    await play.click();
    await page.evaluate(() => {
      window.unblock?.();
      lab.view.motion.dispatchEvent(new Event("change"));
    });
    await page.waitForFunction((d) => lab.fleet.find((v) => v.id === lab.selection).distance > d, stopped);
    assert.equal(await play.innerText(), "Pause");
    assert.deepEqual(await state(page), paused);
    await play.click();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await follow.waitFor({ state: "visible" });
    assert.equal(await play.innerText(), "Play");
    assert.equal(await follow.innerText(), "Follow");
    assert.equal((await state(page)).following, false);
    assert.equal(await page.inputValue("#search"), id);
    console.log("Reduce Motion during Follow passed", { initial, suppress, stopped });
  }
  await page.close();
}

try {
  for (const initial of ["no-preference", "reduce"]) await motionDuringFollow(initial);
  for (const direction of ["outbound", "inbound"]) {
    await portal(direction, false);
    await portal(direction, true);
  }
  await detailSwitch();
  await offline();
  await outage(false);
  await outage(true);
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
