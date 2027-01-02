const assert = require("node:assert/strict"),
  { chromium } = require("playwright");
(async () => {
  if (new URL(process.env.URL).hostname !== "127.0.0.1") throw Error("Loopback only");
  const browser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    args: ["--enable-unsafe-swiftshader"],
  });
  const errors = [];
  try {
    for (const [width, height] of [
      [1280, 760],
      [390, 844],
    ]) {
      const mobile = width === 390,
        p = await browser.newPage({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile });
      p.setDefaultTimeout(45000);
      p.on("pageerror", (e) => {
        errors.push(e.message);
        console.error(e);
      });
      p.on("console", (msg) => {
        if (msg.type() === "error") errors.push(msg.text().slice(0, 180));
      });
      p.on("response", (r) => {
        if (!r.ok()) errors.push(r.status());
      });
      await p.goto(process.env.URL + "?qa=1");
      await p.waitForSelector("[data-ready=yes]");
      const click = (id) => p.click("#" + id),
        pick = (label) => p.selectOption("#search", { label });
      const tick = async () =>
        p.evaluate(() => {
          downtown.controls();
          downtown.render();
        });
      const area = async () =>
        p.evaluate(() => [
          downtown.view.zoom,
          downtown.view.tilt,
          downtown.view.bearing,
          !!downtown.cut.open,
        ]);
      const shot = async (name) => {
        await p.waitForTimeout(260);
        await p.screenshot({ path: (mobile ? "m" : "d") + name + ".png" });
      };
      await click("play");
      assert.deepEqual(await area(), [1, 0, 0, false]);
      await shot("flat");
      await click("plus");
      await tick();
      assert.ok(
        await p.evaluate(
          () =>
            downtown.stats.flat &&
            downtown.view.zoom > 1 &&
            downtown.stats.overviewWeight > 0 &&
            downtown.stats.overviewWeight < 1,
        ),
      );
      await shot("transition");
      await click("home");
      await click("station");
      await p.waitForFunction(() => downtown.cards.inventory().visible.length === 3);
      assert.equal(await p.locator("#entrances option").count(), 8);
      assert.equal(await p.evaluate(() => downtown.cut.level), "metro");
      await shot("emb");
      const markers = await p.evaluate(() =>
        [...document.querySelectorAll(".entrance:not([hidden])")].map((b) => [
          b.title,
          document
            .elementFromPoint(b.getBoundingClientRect().x + 25, b.getBoundingClientRect().y + 20)
            ?.closest("button") === b,
        ]),
      );
      console.log(width, "Embarcadero", markers);
      assert(markers.every((a) => a[1]));
      const lift = p.locator(".entrance[data-type=Elevator]:visible").first();
      mobile ? await lift.tap() : await lift.click();
      await p.waitForFunction(() => document.querySelector("#readout").innerText.includes("Status unknown"));
      await click("bart");
      await tick();
      assert.equal(await p.evaluate(() => downtown.cut.level), "bart");
      await shot("bart");
      await click("train");
      await click("play");
      await tick();
      assert.equal(await p.evaluate(() => downtown.selected.id), "muni:2194");
      assert.equal(await p.evaluate(() => downtown.cut.level), "metro");
      await shot("rail");
      await click("light");
      await shot("dusk");
      await pick("Montgomery");
      await tick();
      assert.equal(await p.locator("#entrances option").count(), 9);
      await p.selectOption("#entrances", "1419794065");
      await tick();
      assert.match(await p.innerText("#readout"), /A1 · Stairs/);
      await shot("mont");
      await pick("Powell");
      await tick();
      assert.equal(await p.locator("#entrances option").count(), 12);
      await shot("powell");
      await click("central");
      await tick();
      assert.equal(await p.evaluate(() => downtown.cut.level), "central");
      await shot("central");
      await p.selectOption("#entrances", "5318199030");
      await tick();
      assert.match(await p.innerText("#readout"), /Escalator and stairs/);
      await click("clear");
      await click("ferry");
      await tick();
      await shot("ferry");
      await click("streetcar");
      await click("play");
      await tick();
      await p.evaluate(() => {
        const a = downtown;
        a.seek(45);
        const [x, y] = a.selected.at;
        a.move(x, y, 28, 28);
        a.controls();
        a.render();
      });
      await shot("pcc");
      await click("light");
      await click("cross");
      await tick();
      await shot("layers");
      await pick("Transamerica Pyramid");
      await tick();
      await shot("pyramid");
      await click("home");
      await tick();
      assert.deepEqual(await area(), [1, 0, 0, false]);
      await p.emulateMedia({ reducedMotion: "reduce" });
      await p.waitForFunction(() => downtown.view.motion.matches);
      await click("station");
      await tick();
      assert.equal((await area())[1], 0);
      assert.equal(await p.evaluate(() => downtown.cards.inventory().errors), 0);
      assert.equal(await p.locator("#test,#look,#run,#save").count(), 0);
      console.log(
        width,
        "PASS overview, three landmark loads, station levels, entrance list, unknown status, train, dusk, home, reduced motion",
      );
      await p.close();
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
