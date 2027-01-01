// Matched-camera regression for disappearing canopy and facade detail.
// Run against the local viewer, with optional CAPTURES outside the checkout.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { pitch } from "./camera.mjs";

const url = "http://127.0.0.1:" + (process.env.STUDY_PORT || 5174) + "/";
const output = process.env.CAPTURES;
if (output) await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM,
  args: ["--enable-unsafe-swiftshader"],
});
const frame = (page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
const target = "F-outbound-0";

async function drag(page, key) {
  await page.selectOption("#search", target);
  // Match the review's fixed 30° comparison, even in a reduced-motion session.
  await page.evaluate(() => {
    const v = lab.view;
    v.manual = true;
    v.tilt = 30;
    v.zoom = 12;
    v.update();
  });
  await page.waitForTimeout(750);
  await frame(page);
  const [x, y] = await page.evaluate(() => {
    for (let y = 310; y < 534; y += 30)
      for (let x = 110; x < 271; x += 20)
        if ([0, 2].every((dx) => document.elementFromPoint(x + dx, y) === document.querySelector("canvas")))
          return [x, y];
    throw Error("no bare map");
  });
  await page.mouse.move(x, y);
  await page.mouse.down();
  async function sample(phase) {
    const result = await page.evaluate(() => {
      const { crowns, facades, triangles } = lab.stats();
      const { center, zoom, tilt } = lab.view;
      return { crowns, facades, triangles, id: lab.selection, zoom, tilt, center: center.toArray() };
    });
    console.log(key, phase, JSON.stringify(result));
    const buffer = await page.screenshot({ path: output && output + "/" + key + "-" + phase + ".png" });
    return { result, buffer };
  }
  const before = await sample("before");
  assert.ok(before.result.crowns && before.result.facades);
  assert.equal(before.result.id, target);
  for (let i = 0; i < 2; i++) {
    for (let n = 0; n < 3; n++) {
      await page.mouse.move(x + 2, y);
      await page.mouse.move(x, y);
    }
    await frame(page);
    for (const phase of ["drag", "settled"]) {
      if (phase === "settled") await page.waitForTimeout(560);
      const { result, buffer } = await sample(phase + i);
      // Two ray/triangle intersections can differ by a few floating-point
      // units. Only the metric center has a tolerance. PNGs stay exact.
      const { center, ...rest } = result;
      const { center: origin, ...initial } = before.result;
      assert.ok(center.every((value, i) => Math.abs(value - origin[i]) < 1e-9));
      assert.deepEqual(rest, initial);
      assert.ok(buffer.equals(before.buffer), key + " " + phase + " pixels changed");
    }
  }
  await page.mouse.up();
  await page.click("#home");
}

async function reversals(page, key, reduced) {
  await page.selectOption("#search", target);
  await page.focus("#search");
  for (const near of [false, true]) {
    const rows = await page.evaluate(async (near) => {
      const view = lab.view;
      const x = innerWidth / 2,
        y = innerHeight / 2;
      const canvas = document.querySelector("canvas");
      function wheel(z) {
        canvas.dispatchEvent(
          new WheelEvent("wheel", {
            clientX: x,
            clientY: y,
            deltaY: -Math.log(z / view.zoom) / 0.002,
            cancelable: true,
          }),
        );
      }
      wheel(near ? 5 : 3);
      await new Promise((done) => setTimeout(done, 560));
      const anchor = view.anchor(x, y);
      const rows = [];
      for (let i = 0; i < 26; i++) {
        wheel(Boolean(i % 2) === near ? 4.01 : 3.99);
        await new Promise(requestAnimationFrame);
        const { flat, near: close } = lab.stats();
        const pin = document.querySelectorAll(".train")[lab.fleet.findIndex((v) => v.id === lab.selection)];
        rows.push({
          flat,
          close,
          id: lab.selection,
          zoom: view.zoom,
          tilt: view.tilt,
          drift: view.anchor(x, y).distanceTo(anchor),
          focus: document.activeElement.id,
          visible: !pin.hidden,
          label: pin.title === document.querySelector("#name").textContent,
        });
      }
      return rows;
    }, near);
    console.log(
      key,
      near ? "from above" : "from below",
      rows.length,
      Math.max(...rows.map((r) => r.drift)),
      "max drift (m)",
    );
    for (const [i, r] of rows.entries()) {
      assert.equal(r.id, target);
      assert.equal(r.focus, "search");
      assert.ok(r.visible && r.label);
      assert.equal(r.close, near);
      assert.equal(r.flat, reduced && !near);
      assert.ok(r.drift < 1e-6);
      assert.ok(Math.abs(r.zoom - (Boolean(i % 2) === near ? 4.01 : 3.99)) < 1e-6);
      assert.equal(r.tilt, reduced ? 0 : pitch(r.zoom));
    }
  }
  if (!reduced) {
    await page.click("#follow");
    await page.waitForFunction(() => lab.stats().crowns && lab.stats().facades);
    await page.click("#play");
    const tracked = await page.evaluate(async () => {
      const vehicle = lab.fleet.find((v) => v.id === lab.selection),
        start = vehicle.distance;
      for (let i = 0; i < 12; i++) {
        await new Promise(requestAnimationFrame);
        if (!lab.following || !lab.stats().crowns || !lab.stats().facades) return false;
      }
      return vehicle.distance > start;
    });
    assert.ok(tracked);
  }
  await page.click("#home");
  await frame(page);
  assert.deepEqual(
    await page.evaluate(() => [lab.selection, lab.view.zoom, lab.view.tilt, lab.stats().flat, lab.following]),
    [target, 1, 0, true, false],
  );
}

// An off-center wheel reversal at maximum pitch leaves the F just
// inside the map. Its badge needs more room than its projected center.
async function edgeBadge() {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: "reduce",
  });
  await page.goto(url + "?mode=dense");
  await page.waitForSelector("body[data-ready=detail]");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.selectOption("#search", target);
  await page.focus("#search");
  await page.evaluate(() => {
    lab.view.zoom = 1;
    lab.view.update();
  });
  for (const zoom of [12, 24, 23, 24, 12, 1]) {
    await page.evaluate((zoom) => {
      const v = lab.view,
        point = [202, 416];
      v.move(point, point, zoom / v.zoom);
    }, zoom);
    await frame(page);
    const state = await page.evaluate(() => {
      const index = lab.fleet.findIndex((v) => v.id === lab.selection);
      const pin = document.querySelectorAll(".train")[index];
      const rect = pin.getBoundingClientRect();
      const [x] = lab.view.project(lab.fleet[index].at);
      return {
        x,
        left: rect.left,
        right: rect.right,
        visible: !pin.hidden,
        focus: document.activeElement.id,
        id: lab.selection,
      };
    });
    assert.equal(state.id, target);
    assert.equal(state.focus, "search");
    assert.ok(state.visible && state.left >= 0 && state.right <= 390);
    if (zoom === 24) assert.ok(state.x > 0 && state.x < 20);
    console.log("edge badge", zoom, state.x, state.left, state.right);
  }
  await page.close();
}

// Wheel over the actual stop label. Its surveyed height can differ from
// the triangulated ground, and its DOM center is rounded to a CSS pixel.
async function stopZoom(page, id, key) {
  await page.selectOption("#search", id);
  await page.focus("#search");
  await page.evaluate(() => {
    lab.view.zoom = 12;
    lab.view.update();
  });
  await frame(page);
  const read = () =>
    page.evaluate(() => {
      const v = lab.view;
      const [x, y, z] = lab.data.stops.find((s) => s.id === lab.selection).at;
      const projected = v.project([x, y, z * (0.04 + 0.96 * Math.min(1, v.tilt / 24))]);
      const badge =
        document.querySelector("#labels").children[document.querySelector("#search").selectedIndex - 1];
      const rect = badge.getBoundingClientRect();
      return {
        id: lab.selection,
        focus: document.activeElement.id,
        visible: !badge.hidden && badge.classList.contains("picked"),
        center: [rect.x + rect.width / 2, rect.y + rect.height / 2],
        point: projected.slice(0, 2),
        tilt: v.tilt,
      };
    });
  const ref = await read();
  await page.mouse.move(...ref.center);
  for (const zoom of [12, 16, 20, 24, 20, 16, 12]) {
    const prev = await page.evaluate(() => lab.view.zoom);
    if (Math.abs(zoom - prev) > 0.001) {
      await page.mouse.wheel(0, -Math.log(zoom / prev) / 0.002);
      await page.waitForFunction((z) => Math.abs(lab.view.zoom - z) < 0.001, zoom);
      await frame(page);
    }
    const current = await read();
    const drift = Math.hypot(...current.point.map((n, i) => n - ref.point[i]));
    console.log(key, id, zoom, current.tilt, current.center, drift, "CSS px drift");
    assert.ok(current.visible && current.id === id && current.focus === "search");
    assert.deepEqual(current.center, ref.center);
    assert.ok(Math.abs(current.tilt - (key.endsWith("-reduce") ? 0 : pitch(zoom))) < 0.001);
    assert.ok(drift < 1e-5);
    if (output && zoom === 24)
      await page.screenshot({ path: output + "/" + key + "-" + id.split(":")[1] + "-peak.png" });
  }
}

async function pinchGround(page, key) {
  await page.click("#home");
  await page.evaluate(() => {
    const v = lab.view;
    v.center.set(1140, 1130, 0);
    v.zoom = 3;
    v.update();
  });
  await frame(page);
  const [x, y, ground] = await page.evaluate(() => {
    const x = innerWidth / 2 + 34,
      y = innerHeight / 2 - 65;
    return [x, y, lab.view.anchor(x, y).toArray()];
  });
  assert.ok(ground[2] > 1);
  const session = await page.context().newCDPSession(page);
  for (const [index, gap] of [20, 36, 60, 80, 60, 36, 20].entries()) {
    await session.send("Input.dispatchTouchEvent", {
      type: index === 0 ? "touchStart" : "touchMove",
      touchPoints: [
        { x: x - gap, y },
        { x: x + gap, y },
      ],
    });
    await frame(page);
    const sample = await page.evaluate(([gx, gy, gz]) => {
      const v = lab.view;
      const [px, py] = v.project([gx, gy, gz * (0.04 + 0.96 * Math.min(1, v.tilt / 24))]);
      return { px, py, zoom: v.zoom, tilt: v.tilt, id: lab.selection };
    }, ground);
    const drift = Math.hypot(sample.px - x, sample.py - y);
    console.log(key, "pinch", ground, sample.zoom, sample.tilt, drift, "CSS px drift");
    assert.ok(Math.abs(sample.zoom - (3 * gap) / 20) < 0.001);
    assert.ok(drift < 0.01);
    assert.ok(Math.abs(sample.tilt - (key.endsWith("-reduce") ? 0 : pitch(sample.zoom))) < 0.001);
    assert.equal(sample.id, "muni:17283");
  }
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await session.detach();
}

async function elevation(width, height) {
  const page = await browser.newPage({
    viewport: { width, height },
    hasTouch: true,
    isMobile: width === 390,
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(60000);
  await page.goto(url + "?mode=dense&profile");
  await page.waitForSelector("body[data-ready=detail]");
  for (const motion of ["no-preference", "reduce"]) {
    await page.emulateMedia({ reducedMotion: motion });
    const key = width + "-" + motion;
    for (const stop of ["muni:15678", "muni:17283"]) await stopZoom(page, stop, key);
    await pinchGround(page, key);
  }
  await page.close();
}

try {
  await edgeBadge();
  for (const [width, height] of [
    [390, 844],
    [1366, 768],
  ]) {
    await elevation(width, height);
    for (const reduced of [true, false]) {
      const key = width + (reduced ? "-reduced" : "-ordinary");
      const page = await browser.newPage({
        viewport: { width, height },
        isMobile: width === 390,
        hasTouch: width === 390,
        reducedMotion: reduced ? "reduce" : "no-preference",
      });
      await page.goto(url + "?mode=dense&profile");
      await page.waitForSelector("body[data-ready=detail]");
      if (!reduced) await page.click("#play");
      await drag(page, key);
      await reversals(page, key, reduced);
      await page.close();
    }
  }
} finally {
  await browser.close();
}
