const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const url = process.env.URL;
assert.equal(new URL(url).hostname, "127.0.0.1");

async function run(browser, width) {
  const mobile = width === 390,
    viewport = { width, height: mobile ? 844 : 760 };
  const p = await browser.newPage({ viewport, isMobile: mobile, hasTouch: true });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(url + "?qa=1");
  await p.waitForSelector("[data-ready=yes]");
  const shot = (label) => p.screenshot({ path: width + "-" + label + ".jpg" });
  const read = () =>
    p.evaluate(() => {
      const a = downtown,
        $ = (id) => document.getElementById(id);
      return {
        heading: $("name").textContent,
        search: $("search").selectedOptions[0].label,
        readout: $("readout").textContent,
        value: $("entrances").value,
        node: a.cut.node,
        outage: !$("outage").hidden,
        level: a.cut.level,
        at: a.view.center.toArray(),
      };
    });
  const outages = (ms) =>
    p.evaluate(
      (ms) =>
        downtown.cut.setOutages(
          ms
            ? [
                {
                  node: 309820436,
                  verified: true,
                  agency: "BART",
                  status: "out",
                  asOf: Date.now() - 100,
                  expires: Date.now() + ms,
                },
              ]
            : [],
        ),
      ms,
    );
  const choose = (name) => p.selectOption("#search", { label: name });
  const render = () =>
    p.evaluate(() => {
      downtown.render();
    });
  // Real expiry while the replay is paused, with the browser still delivering frames.
  await p.evaluate(() => {
    if (downtown.state.playing) document.getElementById("play").click();
  });
  await choose("Embarcadero");
  await p.selectOption("#entrances", "309820436");
  await outages(1800);
  assert.equal((await read()).outage, true);
  await p.waitForSelector("#outage", { state: "hidden", timeout: 7000 });
  assert.match((await read()).readout, /Status unknown/);
  console.log(width, "PASS natural expiry");
  // Let the actual Follow loop cross once before the exact frozen samples below.
  await p.evaluate(() => {
    const a = downtown;
    document.getElementById("train").click();
    a.seek(122);
    a.move(...a.selected.at.slice(0, 2), 36);
    a.controls();
    a.render();
  });
  await p.waitForFunction(
    () =>
      downtown.selected.level === "street" &&
      downtown.state.follow &&
      downtown.rail.inspect(downtown.selected),
  );
  await p.evaluate(() => document.getElementById("play").click());
  console.log(width, "PASS playing Follow crossed portal");
  // Freeze all map renders. Even an arbitrarily late native picker event must be harmless.
  await p.evaluate(() => downtown.renderer.setAnimationLoop(null));
  const activate = (id) => (mobile ? p.tap("#" + id) : p.locator("#" + id).press("Enter"));
  for (const outage of [false, true]) {
    await outages(outage ? 60000 : 0);
    await choose("Union Square");
    await render();
    for (const forward of [true, false]) {
      const expected = forward ? "Embarcadero" : "Union Square";
      const id = forward ? 309820436 : 1677844637;
      await p.evaluate(() => {
        window.oldPicker = document.getElementById("entrances");
      });
      if (forward) await activate("station");
      else await choose(expected);
      assert.deepEqual(
        await p.evaluate(() => [
          oldPicker.isConnected,
          document.getElementById("entrances").options[1].value,
        ]),
        [false, String(id)],
      );
      await p.selectOption("#entrances", { index: 1 });
      const s = await read();
      assert.equal(s.heading, expected);
      assert.equal(s.search, expected);
      assert.equal(s.node, id);
      assert.equal(s.value, String(id));
      assert.equal(s.outage, forward && outage);
      assert.match(s.readout, forward && outage ? /See outage/ : /Status unknown/);
      assert.deepEqual(s.at, forward ? [1786.24, 1788.55, 3] : [872.92, 917.46, 12.92]);
      await p.evaluate(() => {
        oldPicker.selectedIndex = 2;
        oldPicker.dispatchEvent(new Event("change"));
      });
      assert.deepEqual(await read(), s);
      await render();
      assert.deepEqual(await read(), s);
      console.log(width, "PASS frozen frames", outage, s);
    }
  }
  await outages(0);
  for (const reduced of [false, true]) {
    await p.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
    await p.waitForFunction((r) => downtown.view.motion.matches === r, reduced);
    await choose("Union Square");
    await activate("bart");
    await render();
    for (const [level, name, at] of [
      ["bart", "Powell", [833.41, 833.36, 11.46]],
      ["central", "Union Square", [865.88, 1066.6, 17.43]],
      ["metro", "Powell", [812.29, 790.47, 11.33]],
    ]) {
      if (level !== "bart") await activate(level);
      await render();
      const s = await read();
      assert.deepEqual([s.heading, s.search, s.level, s.node], [name, name, level, null]);
      assert.equal(s.at[0], at[0]);
      if (level === "central") {
        await p.selectOption("#entrances", "12799054507");
        await render();
        await p.setViewportSize({ width: viewport.height, height: width });
        await render();
        assert.equal((await read()).node, 12799054507);
        await p.setViewportSize(viewport);
        await render();
      } else await p.selectOption("#entrances", "1677844637");
      await p.selectOption("#entrances", "");
      await render();
      const reset = await read();
      assert.deepEqual(
        [reset.heading, reset.search, reset.level, reset.node, reset.at],
        [name, name, level, null, at],
      );
      if (!reduced) await shot("reset-" + level);
      console.log(width, "PASS level reset", { reduced, level, name, at });
    }
  }
  await p.emulateMedia({ reducedMotion: "no-preference" });
  await p.waitForFunction(() => !downtown.view.motion.matches);
  const surface = () =>
    p.evaluate(() => {
      const a = downtown;
      a.controls();
      a.render();
      const c = document.getElementById("trace");
      const trace = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      return {
        at: a.view.center.toArray(),
        open: a.cut.open,
        section: a.stats.section,
        strength: a.cut.strength,
        pins: a.stats.pins,
        facades: a.stats.facades,
        ink: new Uint32Array(trace.buffer).reduce((n, i) => n + Number(i !== 0), 0),
      };
    });
  const pan = async (key, n) => {
    await p.locator("canvas").first().focus();
    for (let i = 0; i < n; i++) await p.keyboard.press(key);
    await p.waitForTimeout(200);
    return surface();
  };
  for (const [out, back, n] of [
    ["w", "s", mobile ? 6 : 14],
    ["s", "w", mobile ? 6 : 14],
  ]) {
    await activate("station");
    await render();
    assert((await surface()).open);
    const away = await pan(out, n);
    console.log(width, "pan", out, away);
    assert.deepEqual([away.open, away.section, away.strength], [false, null, 0]);
    if (out === "w") {
      assert(away.ink > 0 && away.pins > 0);
      await shot("away");
    }
    const restored = await pan(back, n);
    assert(restored.open && restored.section);
    assert.equal((await read()).heading, "Embarcadero");
    const again = await pan(out, n);
    await activate("clear");
    const clear = await surface();
    assert.deepEqual(again, clear);
    console.log(width, "PASS pan return and unchanged surface on clear", out, clear);
  }
  await activate("train");
  await activate("play");
  let first;
  for (const night of [false, true]) {
    if (night) await activate("light");
    for (const t of [121, 123.74, 123.77, 123.74]) {
      const s = await p.evaluate((t) => {
        const a = downtown;
        a.seek(t);
        const v = a.selected;
        a.move(...v.at.slice(0, 2), 36);
        a.controls();
        a.render();
        return {
          t,
          night: a.state.night,
          follow: a.state.follow,
          id: v.id,
          level: v.level,
          open: a.cut.open,
          strength: a.cut.strength,
          car: a.rail.inspect(v),
          length: a.build.fleet.N.length,
        };
      }, t);
      console.log(width, "rail", JSON.stringify(s));
      const underground = t < 123.76;
      assert.deepEqual(
        [s.id, s.night, s.follow, s.level, s.open, s.length],
        ["muni:2194", night, true, underground ? "portal" : "street", underground, 22.86],
      );
      assert(s.car && s.car.instances > 1);
      if (t === 121) {
        assert(s.strength > 0 && s.strength < 1);
        continue;
      }
      first ??= s.car;
      assert.deepEqual([s.car.id, s.car.paint, s.car.instances], [first.id, first.paint, first.instances]);
      assert(Math.hypot(...s.car.at.map((x, i) => x - first.at[i])) < 0.25);
      assert(Math.abs(s.car.heading - first.heading) < 0.02);
      assert(s.strength < 0.001);
      await shot((night ? "dusk-" : "day-") + s.level);
    }
  }
  assert.deepEqual(errors, []);
  console.log(width, "PASS rail forward/reverse, Follow selected, day and dusk, no page errors");
  await p.close();
}
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
    args: ["--enable-unsafe-swiftshader"],
  });
  try {
    for (const width of [390, 1280]) await run(browser, width);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
