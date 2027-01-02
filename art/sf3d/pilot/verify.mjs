import assert from "node:assert/strict";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { chromium } from "playwright";
const [url, out, mode = "all"] = process.argv.slice(2);
const base = new URL(url);
assert.equal(base.hostname, "127.0.0.1");
await mkdir(out, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM,
  args: ["--enable-unsafe-swiftshader"],
});
const errors = [];
async function page(width) {
  const p = await browser.newPage({
    viewport: { width, height: width === 390 ? 844 : 720 },
    isMobile: width === 390,
    hasTouch: width === 390,
  });
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("console", (m) => {
    if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text().slice(0, 260));
  });
  await p.route("**/*", (r) => {
    const u = new URL(r.request().url());
    if (u.protocol === "blob:" || (u.origin === base.origin && u.pathname.startsWith(base.pathname)))
      return r.continue();
    errors.push("outside preview " + u.pathname);
    return r.abort();
  });
  return p;
}
async function ready(p) {
  await p.goto(url);
  await p.waitForFunction(() => !!window.pilot);
}
async function check(width) {
  const p = await page(width);
  await ready(p);
  const snap = async (name) => p.screenshot({ path: out + "/" + width + "-" + name + ".png" });
  const click = async (id) => p.locator("#" + id).click();
  await p.waitForFunction(() => pilot.stats.visible.includes("A01"));
  await click("play");
  const test = await p.evaluate(() => {
    const { trip, links, view, build, cards } = pilot;
    const transforms = cards.slots
      .filter((s) => s.group)
      .map((s) => {
        const forward = s.group.localToWorld(s.group.position.clone().set(1, 0, 0)).sub(s.group.position);
        return [
          s.spec.id,
          s.group.position.toArray(),
          (Math.atan2(forward.y, forward.x) * 180) / Math.PI,
          s.handle.triangles,
        ];
      });
    const [v] = trip.items;
    const samples = [27, 42, 55, 84, 108].map((t) => {
      trip.seek(t);
      return [v.heading, ...v.at];
    });
    trip.seek(pilot.state.time);
    return {
      epoch: trip.epoch,
      service: trip.items.length,
      turn: samples,
      id: v.id,
      stops: v.knots.slice(1, 3),
      levels: links.map((v) => v.level),
      transforms,
      revision: build.revision,
      overflow: document.documentElement.scrollWidth - innerWidth,
    };
  });
  assert.equal(test.service, 11);
  assert.equal(test.id, "muni:1052");
  assert.deepEqual(
    test.stops.map((s) => s.id),
    ["muni:14727", "muni:14513"],
  );
  assert(test.turn[1][0] > 45 && test.turn[2][0] > 300);
  assert.deepEqual(test.levels, ["street", "metro", "bart", "central"]);
  assert.equal(test.overflow, 0);
  const ferry = test.transforms.find((t) => t[0] === "A01");
  assert.deepEqual(ferry[1], [2010.94, 1991.03, 1.72]);
  assert(Math.abs(ferry[2] + 53.53) < 0.001 && ferry[3] === 3280);
  await snap("ferry");
  await click("streetcar");
  await click("follow");
  await p.waitForFunction(() => pilot.state.follow && pilot.stats.selectedVisible);
  await snap("follow");
  await click("follow");
  assert(await p.evaluate(() => !pilot.state.follow && pilot.selected.id === "muni:1052"));
  await click("follow");
  await p.mouse.move(width / 2, 400);
  await p.mouse.down();
  await p.mouse.move(width / 2 - 41, 380, { steps: 3 });
  await p.mouse.up();
  assert(await p.evaluate(() => !pilot.state.follow && pilot.selected.id === "muni:1052"));
  await click("light");
  await click("cross");
  await p.waitForFunction(() => document.querySelectorAll(".level:not([hidden])").length === 4);
  await snap("crossing");
  await click("tower");
  await p.waitForFunction(() => pilot.stats.visible.includes("A02"));
  const tower = await p.evaluate(() => {
    const { group, handle } = pilot.cards.slots[1];
    return [group.position.toArray(), handle.triangles, pilot.stats.facades];
  });
  assert.deepEqual(tower.slice(0, 2), [[1707.55, 1357.2, 5.48], 3540]);
  assert(tower[2] > 0);
  await snap("tower");
  await click("home");
  await p.waitForFunction(() => pilot.stats.flat && pilot.view.zoom === 1);
  const anchor = await p.evaluate(() => {
    const { view: v } = pilot;
    const mid = [innerWidth / 2, innerHeight / 2];
    const q = v.anchor(...mid);
    const errors = [];
    for (const zoom of [2, 4, 8, 14, 8, 4, 2, 1]) {
      v.move(mid, mid, zoom / v.zoom, 0, q);
      const [x, y] = v.projectGround(q.toArray());
      errors.push(Math.hypot(x - mid[0], y - mid[1]));
    }
    return Math.max(...errors);
  });
  assert(anchor < 0.01);
  await click("home");
  await click("clear");
  await snap("flat");
  await click("streetcar");
  await click("follow");
  await p.emulateMedia({ reducedMotion: "reduce" });
  await p.waitForFunction(
    () =>
      !pilot.state.follow &&
      !pilot.state.playing &&
      pilot.view.tilt === 0 &&
      document.querySelector("#test").disabled,
  );
  assert.equal(await p.evaluate(() => pilot.selected.id), "muni:1052");
  await snap("reduced");
  await p.emulateMedia({ reducedMotion: "no-preference" });
  await p.waitForFunction(() => !document.querySelector("#test").disabled);
  await click("test");
  await click("run");
  await click("cancel");
  await p.waitForFunction(
    () => !pilot.state.running && document.querySelector("#score").textContent.includes("Canceled"),
  );
  console.log(width, JSON.stringify({ ...test, tower, anchor, reduced: true, canceled: true }));
  await p.close();
}
async function timing(width) {
  const p = await page(width);
  await ready(p);
  await p.waitForFunction(() => pilot.stats.visible.includes("A01"));
  const ok = await p.evaluate(async () => {
    const r = await pilot.smoke();
    return r.interruption || r.complete;
  });
  assert.equal(ok, true);
  const waiting = p.waitForEvent("download");
  await p.locator("#save").click();
  const file = out + "/" + width + "-export.json";
  await (await waiting).saveAs(file);
  const r = JSON.parse(await readFile(file));
  assert.equal(r.trials.length, 4);
  assert.equal(r.path.length, 48);
  assert(r.smoke && r.complete && r.landmarks.errors === 0);
  assert(r.landmarks.events.some((e) => e.type === "dispose" && e.holdMs >= 650));
  assert(r.landmarks.events.some((e) => e.type === "retired"));
  assert(r.loading.some((l) => l[0] === "release" && l[2] === 0));
  assert(r.loading.some((l) => l[0] === "reload" && l[3] > 6000000));
  for (const t of r.trials) {
    assert.equal(t.rows.length, 48);
    assert.deepEqual(t.final, [1, 0, 0, 1560, 1600]);
    assert(t.firstFlatFrameMs > 0);
    assert.equal(
      t.rows.some((v) => v[8] > 0),
      t.textured,
    );
    assert.equal(t.stats.stalls, t.rows.filter((v) => v[0] >= 100).length);
    assert.equal(t.stats.p95, t.rows.map((v) => v[0]).sort((a, b) => a - b)[45]);
    assert(t.rows.every((v, i) => v[4] === r.path[i][7]));
  }
  console.log(
    width,
    "downloaded",
    r.build.revision,
    r.gpu.classification,
    JSON.stringify(r.trials.map((t) => [t.night, t.textured, t.stats.p95, t.stats.stalls])),
    JSON.stringify(r.webglAllocationCounters),
  );
  await p.close();
}
async function fallback() {
  const p = await page(390);
  let allow;
  const delay = new Promise((r) => (allow = r));
  await p.route("**/A01.glb", async (route) => {
    await delay;
    await route.continue();
  });
  await ready(p);
  await p.locator("#home").click();
  await p.waitForFunction(() => pilot.stats.flat);
  allow();
  await p.waitForFunction(() => pilot.cards.inventory().stale > 0);
  assert(await p.evaluate(() => pilot.cards.slots[0].proxy.visible && !pilot.cards.slots[0].group));
  await p.route("**/A01.glb", (r) => r.fulfill({ status: 404, body: "absent" }));
  await p.locator("#ferry").click();
  await p.waitForFunction(() => pilot.cards.inventory().errors === 1);
  assert(await p.evaluate(() => pilot.cards.slots[0].proxy.visible && !pilot.cards.slots[0].group));
  await p.close();
  console.log("superseded and missing model retain proxy");
}
try {
  if (mode === "all" || mode === "ui") {
    for (const w of [390, 1280]) await check(w);
    await fallback();
  }
  if (mode === "all" || mode === "timing") for (const w of [390, 1280]) await timing(w);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
