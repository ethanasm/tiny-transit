// Run against the local study. Use browser touch input, including actual
// hit testing and pointer capture.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { pitch } from "./camera.mjs";

const output = process.env.CAPTURES;
if (output) await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM,
  args: ["--enable-unsafe-swiftshader"],
});
const url = "http://127.0.0.1:" + (process.env.STUDY_PORT || 5174) + "/?mode=dense&profile";
const station = "muni:15678",
  vehicle = "F-outbound-0";
const frame = (page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );

async function check(width, height) {
  const page = await browser.newPage({
    viewport: { width, height },
    isMobile: true,
    hasTouch: true,
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(60000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const session = await page.context().newCDPSession(page);
  const touch = (type, points = []) =>
    session.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: points.map(([x, y], i) => ({ x, y, id: i + 1 })),
    });
  await page.goto(url);
  await page.waitForSelector("body[data-ready=detail]");

  async function prepare(id) {
    await page.selectOption("#search", id);
    await page.evaluate(() => {
      lab.view.zoom = 2;
      lab.view.bearing = 0;
      lab.view.update();
    });
    await frame(page);
  }
  async function contacts(kind) {
    return page.evaluate((kind) => {
      const pin =
        document.querySelector("#labels").children[document.querySelector("#search").selectedIndex - 1];
      const r = pin.getBoundingClientRect();
      const x = Math.round(r.left + r.width / 2),
        y = Math.round(r.top + r.height / 2);
      const gap = pin.classList.contains("train") ? 10 : 37;
      // A nearby badge can cover one of the control points on wider maps.
      // Keep the same span, and verify both hit targets before dispatch.
      for (const dx of [0, 5, -5, 10, -10, 40, -40, 70, -70, 90, -90]) {
        for (const direction of [-1, 1]) {
          const pair =
            kind === "labels"
              ? [
                  [x - gap, y],
                  [x + gap, y],
                ]
              : kind === "mixed"
                ? [
                    [x + dx, y],
                    [x + dx, y + direction * 90],
                  ]
                : [
                    [x + dx, y + direction * 50],
                    [x + dx, y + direction * 140],
                  ];
          const hits = pair.map(([px, py]) => document.elementFromPoint(px, py));
          if (
            !hits.every((el, i) =>
              kind === "labels" || (kind === "mixed" && i === 0)
                ? el?.closest(".pin") === pin
                : el === document.querySelector("canvas"),
            )
          )
            continue;
          const mid = pair[0].map((n, i) => (n + pair[1][i]) / 2);
          return { pair, mid, ground: lab.view.anchor(...mid).toArray() };
        }
      }
      throw Error("Could not hit " + kind + " for " + lab.selection);
    }, kind);
  }
  const state = () =>
    page.evaluate(() => [lab.selection, lab.following, document.querySelector("#pick").open]);
  for (const reduced of [false, true]) {
    await page.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
    for (const id of [station, vehicle]) {
      for (const kind of ["map", "mixed", "labels"]) {
        await prepare(id);
        const { pair, mid, ground } = await contacts(kind);
        const samples = [];
        for (const [index, scale] of [1, 1.5, 2, 1.5, 1].entries()) {
          const points = pair.map((p) => p.map((n, i) => mid[i] + scale * (n - mid[i])));
          await touch(index ? "touchMove" : "touchStart", points);
          await frame(page);
          const sample = await page.evaluate(
            ({ mid, ground }) => {
              const v = lab.view,
                [x, y] = v.projectGround(ground);
              return {
                zoom: v.zoom,
                tilt: v.tilt,
                drift: Math.hypot(x - mid[0], y - mid[1]),
                id: lab.selection,
              };
            },
            { mid, ground },
          );
          samples.push(sample);
          assert.equal(sample.id, id);
          assert.ok(Math.abs(sample.zoom - 2 * scale) < 0.001);
          assert.ok(Math.abs(sample.tilt - (reduced ? 0 : pitch(2 * scale))) < 0.001);
          assert.ok(sample.drift < 0.01);
          if (output && scale === 2 && !reduced)
            await page.screenshot({
              path:
                output +
                "/touch-" +
                width +
                "-" +
                (id === station ? "station" : "vehicle") +
                "-" +
                kind +
                ".png",
            });
        }
        await touch("touchEnd");
        await frame(page);
        assert.deepEqual(await state(), [id, false, false]);
        console.log(JSON.stringify({ width, reduced, id, kind, pair, samples }));
      }
    }

    // A source refresh replaces every button while a finger is down.
    // Continue across the label with the map contact listed first.
    await prepare(station);
    const { pair } = await contacts("mixed");
    const old = await page.locator(".pin.picked:visible").elementHandle();
    await touch("touchStart", [pair[1], pair[0]]);
    await page.selectOption("#source", "Simulation");
    assert.equal(await old.evaluate((el) => el.isConnected), false);
    const [x, y] = pair[0];
    await touch("touchMove", [
      [x, y - 120],
      [x, y + 60],
    ]);
    await frame(page);
    assert.ok(Math.abs((await page.evaluate(() => lab.view.zoom)) - 4) < 0.001);
    await touch("touchCancel");
    await frame(page);
    assert.deepEqual(await state(), [station, false, false]);

    // Neither a drag nor a multi-contact tap should select a vehicle.
    await prepare(vehicle);
    await page.click("#clear");
    await frame(page);
    const pin = page.locator('.train:visible[data-line="F"]').first();
    const pairOnVehicle = await pin.evaluate((el) => {
      const box = el.getBoundingClientRect(),
        x = Math.round(box.x + box.width / 2),
        y = Math.round(box.y + box.height / 2);
      return [
        [x - 8, y],
        [x + 8, y],
      ];
    });
    await touch("touchStart", pairOnVehicle);
    await touch("touchEnd");
    await frame(page);
    assert.deepEqual(await state(), [undefined, false, false]);
    await touch("touchStart", [pairOnVehicle[0]]);
    await touch("touchMove", [[pairOnVehicle[0][0] + 12, pairOnVehicle[0][1]]]);
    await touch("touchEnd");
    await frame(page);
    assert.deepEqual(await state(), [undefined, false, false]);
    await pin.tap();
    assert.ok((await state())[0]?.startsWith("F-"));
    if (!reduced) {
      await page.tap("#follow");
      assert.ok((await state())[1]);
      await frame(page);
      const { pair } = await contacts("labels");
      await touch("touchStart", pair);
      await touch("touchCancel");
      await frame(page);
      assert.equal((await state())[1], false);
    }
    await prepare(station);
    await page.click("#clear");
    await frame(page);
    const button = page.locator(".pin:visible").first();
    const expected = await button.evaluate(
      (el) => document.querySelector("#search").options[1 + [...el.parentNode.children].indexOf(el)].value,
    );
    await button.focus();
    await page.keyboard.press("Enter");
    assert.deepEqual(await state(), [expected, false, false]);
    await page.tap("#plus");
    assert.ok(Math.abs((await page.evaluate(() => lab.view.zoom)) - 2.8) < 0.001);
    await page.tap("#home");
    assert.equal(await page.evaluate(() => lab.view.zoom), 1);
    console.log(width, reduced, "replacement, cancellation, taps, keyboard and controls passed");
  }
  await page.goto(url.replace("dense", "bare"));
  await page.waitForSelector("body[data-ready]");
  await prepare(station);
  // Keep the unselected station clear of neighboring labels for this tap.
  await page.evaluate(() => {
    lab.view.zoom = 12;
    lab.view.update();
  });
  await page.click("#clear");
  await frame(page);
  await page.locator(".pin").filter({ hasText: "Kearny" }).tap();
  assert.deepEqual(await state(), [station, false, false]);
  await page.goto(url.replace("dense", "crossing"));
  await page.waitForSelector("body[data-ready=detail]");
  await frame(page);
  const badge = page.locator(".train:visible").first();
  const box = await badge.boundingBox();
  const center = [box.x + box.width / 2, box.y + box.height / 2];
  await touch("touchStart", [center, [center[0] + 60, center[1]]]);
  await touch("touchEnd");
  await frame(page);
  assert.deepEqual(await state(), [undefined, false, false]);
  await badge.tap();
  await page.waitForSelector("#pick[open]");
  assert.equal(await page.locator("#choices button").count(), 4);
  assert.deepEqual(errors, []);
  await page.close();
}
try {
  await check(1024, 768);
  await check(390, 844);
} finally {
  await browser.close();
}
