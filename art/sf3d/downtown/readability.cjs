// Chromium, scripted replay. Check the entire car against actual DOM rectangles
// independently of the renderer's collision helper, including the short leader.
const { chromium } = require("playwright"),
  assert = require("node:assert/strict");
const url = new URL(process.env.URL);
assert.equal(url.hostname, "127.0.0.1");
url.search = "?qa=1";
function measure() {
  const a = downtown,
    v = a.selected,
    b = a.rail.inspect(v);
  if (!b) throw Error("Missing selected rail body");
  const corners = [],
    { length, width } = a.build.fleet.N;
  for (const x of [-width * 0.54, width * 0.54])
    for (const y of [-length / 2 - 0.07, length / 2 + 0.07])
      for (const z of [0.28, 3.74]) {
        const c = Math.cos(b.heading),
          s = Math.sin(b.heading);
        corners.push(a.view.projectGround([b.at[0] + x * c - y * s, b.at[1] + x * s + y * c, b.at[2] + z]));
      }
  const badge = document.querySelector(".pin.train.picked:not([hidden])");
  if (!badge) throw Error("Missing selected badge");
  const br = badge.getBoundingClientRect();
  const pts = [...corners, a.view.projectGround(v.at), [br.left, br.top], [br.right, br.bottom]];
  const xs = pts.map((p) => p[0]),
    ys = pts.map((p) => p[1]);
  const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  let stop = null;
  const overlaps = [];
  for (const button of document.querySelectorAll(".pin:not([hidden]):not(.picked)")) {
    const r = button.getBoundingClientRect();
    const gap = Math.max(box[0] - r.right, r.left - box[2], box[1] - r.bottom, r.top - box[3]);
    if (gap < 3) overlaps.push(button.title);
    if (button.title.includes("Folsom")) {
      stop = {
        gap: Math.round(gap),
        y: Math.round(r.top),
        hit: document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest("button") === button,
      };
    }
  }
  return { t: a.state.time, zoom: a.view.zoom, id: b.id, box: box.map(Math.round), stop, overlaps };
}
async function run(browser, width) {
  const mobile = width === 390;
  const p = await browser.newPage({
    viewport: { width, height: mobile ? 844 : 760 },
    isMobile: mobile,
    hasTouch: mobile,
  });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text().slice(0, 250));
  });
  await p.goto(url.href);
  await p.waitForSelector("[data-ready=yes]");
  await p.click("#train");
  await p.waitForFunction(() => downtown.sample);
  await p.evaluate(() => {
    const a = downtown;
    a.renderer.setAnimationLoop(null);
    a.state.playing = false;
  });
  const sample = (t, z) =>
    p.evaluate(
      ([t, z]) => {
        const a = downtown;
        a.seek(t);
        a.move(...a.selected.at.slice(0, 2), z);
        a.controls();
        a.render();
      },
      [t, z],
    );
  const shot = (label) => p.screenshot({ path: width + "-" + label + ".jpg" });
  const check = async (tag, stopRequired) => {
    const s = await p.evaluate(measure);
    console.log(width, tag, JSON.stringify(s));
    assert.deepEqual(s.overlaps, []);
    if (stopRequired) assert(s.stop?.hit, "Folsom must stay tappable");
    return s;
  };
  const zoom = await p.evaluate(() => downtown.view.zoom);
  for (const light of ["day", "dusk"]) {
    if (light === "dusk") await p.click("#light");
    for (const z of [zoom, 20]) {
      const tag = light + "-" + z;
      let seen = false,
        prev = null;
      for (const t of [140, 145, 148, 149, 150, 151, 152, 153, 154, 154.5, 155]) {
        await sample(t, z);
        const s = await check(tag, t === 155);
        if (seen) assert(s.stop, "label disappeared during approach");
        if (prev && s.stop && t >= 153) assert(Math.abs(s.stop.y - prev.y) < 95, "unexpected jump");
        seen = !!s.stop;
        prev = s.stop;
      }
      await shot(tag);
      await p.locator("canvas").first().focus();
      await p.keyboard.press("d");
      await p.evaluate(() => {
        downtown.render();
      });
      await check(tag + "-panned", true);
      await p.evaluate(() => {
        const a = downtown;
        if (a.state.follow || a.state.time !== 155) throw Error("pan or finish");
        document.getElementById("play").click();
        if (a.state.time !== 0 || !a.state.playing) throw Error("Replay did not restart");
        document.getElementById("play").click();
        document.getElementById("train").click();
        document.getElementById("play").click();
        if (!a.state.follow) throw Error("Ride N did not follow");
      });
      await sample(155, z);
      await check(tag + "-replay", true);
    }
  }
  const stop = p.locator(".pin[title*='Folsom']:visible").first();
  if (mobile) await stop.tap();
  else await stop.click();
  assert.match(await p.innerText("#name"), /Folsom/);
  await p.click("#station");
  await p.selectOption("#entrances", "309820436");
  assert.equal(await p.evaluate(() => downtown.cut.node), 309820436);
  await p.evaluate(() => {
    const a = downtown;
    a.select(null);
    a.move(1660, 1025, 14);
    a.render();
  });
  const report = await p.evaluate(() => downtown.sample.neighborhood);
  assert.equal(report?.bytes, 1835008);
  assert.equal(report.events[0].type, "upload");
  await shot("loft-dusk");
  await p.click("#light");
  await p.evaluate(() => {
    downtown.render();
  });
  await shot("loft-day");
  await p.evaluate(() => {
    const a = downtown;
    a.move(1440, 1480, 1);
    a.render();
  });
  await p.waitForTimeout(750);
  await p.evaluate(() => {
    downtown.render();
  });
  assert.equal(await p.evaluate(() => downtown.sample.neighborhood.events.at(-1).type), "dispose");
  assert.deepEqual(errors, []);
  console.log(width, "PASS approach, end, pan, replay, stop hit, A1, materials and overhead release");
  await p.close();
}
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
    args: ["--enable-unsafe-swiftshader"],
  });
  try {
    for (const width of [390, 1280]) await run(browser, width);
    const p = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await p.route("**/data/neighborhood/*", (r) => r.abort());
    await p.goto(url.href);
    await p.waitForSelector("[data-ready=yes]");
    await p.click("#station");
    await p.waitForFunction(() => downtown.sample && downtown.cut.open);
    assert.equal(await p.evaluate(() => !!downtown.sample.neighborhood), false);
    console.log("PASS missing optional textures retain base sample and station");
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
