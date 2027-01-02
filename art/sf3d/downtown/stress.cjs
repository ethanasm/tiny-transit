const assert = require("node:assert/strict"),
  { chromium } = require("playwright");
(async () => {
  const origin = new URL(process.env.URL);
  assert.equal(origin.hostname, "127.0.0.1");
  origin.search = "?qa=1";
  const b = await chromium.launch({
    executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
    args: ["--enable-unsafe-swiftshader"],
  });
  const errors = [];
  async function page() {
    const p = await b.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    p.on("pageerror", (e) => errors.push(e.message));
    p.setDefaultTimeout(24000);
    return p;
  }
  try {
    let p = await page();
    if (process.env.HOST_URL) {
      const host = new URL(process.env.HOST_URL);
      assert.equal(host.hostname, "127.0.0.1");
      await p.goto(host.href);
      await p.waitForFunction(() => document.querySelector("main").hidden);
      await p.frameLocator("iframe").locator("#station").click();
      await p.frameLocator("iframe").locator("#entrances").waitFor();
      await p.evaluate(() => {
        const c = document.querySelector("iframe").contentDocument.querySelector("canvas");
        c.getContext("webgl2").getExtension("WEBGL_lose_context").loseContext();
      });
      await p.waitForFunction(
        () => !document.querySelector("iframe") && !document.querySelector("main").hidden,
      );
      console.log("PASS development host, load, station, context loss and flat rollback");
      await p.close();
      p = await page();
    }
    await p.addInitScript(() => {
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (k, ...rest) {
        return k === "webgl2" ? null : get.call(this, k, ...rest);
      };
    });
    await p.goto(origin.href);
    await p.waitForSelector('[data-ready="flat"]');
    assert.ok(await p.locator("#fallback img").isVisible());
    await p.close();
    console.log("PASS graphics unavailable");
    p = await page();
    await p.route("**/A01.glb", (r) => r.abort());
    await p.route("**/data/sample/**", (r) => r.abort());
    await p.goto(origin.href);
    await p.waitForSelector("[data-ready=yes]");
    await p.click("#station");
    await p.waitForFunction(() => downtown.stats.errors > 0);
    assert.ok(
      await p.evaluate(() => downtown.cards.slots[0].proxy.visible && downtown.cut.open && !downtown.sample),
    );
    await p.close();
    console.log("PASS missing model and finishes retain transit and proxy");
    p = await page();
    await p.goto(origin.href);
    await p.waitForSelector("[data-ready=yes]");
    await p.click("#play");
    const session = await p.context().newCDPSession(p);
    await p.click("#station");
    const event = (type, touchPoints) => session.send("Input.dispatchTouchEvent", { type, touchPoints });
    const points = (i) => [
      { x: 80 - i * 0.6, y: 380, id: 0 },
      { x: 230 + i * 1.6, y: 380, id: 1 },
    ];
    await event("touchStart", points(0));
    for (let i = 1; i <= 28; i++) await event("touchMove", points(i));
    await event("touchEnd", []);
    const pinch = await p.evaluate(() => downtown.view.zoom);
    assert.ok(pinch > 7);
    await event("touchStart", [{ x: 90, y: 360 }]);
    for (let i = 1; i <= 36; i++) await event("touchMove", [{ x: 90 + 4 * i, y: 360 + i }]);
    await event("touchEnd", []);
    await p.keyboard.press("Home");
    await p.waitForFunction(() => downtown.view.zoom === 1);
    for (let i = 0; i < 18; i++) await p.mouse.wheel(0, i % 2 ? 760 : -760);
    await p.keyboard.press("Home");
    await p.keyboard.press("+");
    assert.ok(await p.evaluate(() => downtown.view.zoom > 1));
    await p.keyboard.press("Home");
    console.log("PASS touch pinch, pan, wheel reversals and keyboard recovery", pinch);
    for (const name of ["Union Square", "Embarcadero", "Powell", "Montgomery", "Union Square"]) {
      await p.selectOption("#search", { label: name });
      await p.waitForFunction(() => downtown.cut.open);
    }
    await p.waitForFunction(() => downtown.cut.level === "central" && downtown.cut.window);
    await p.screenshot({ path: "union.png" });
    await p.click("#accessInfo summary");
    assert.equal(await p.locator("#doorList p").count(), 11);
    await p.click("#accessInfo summary");
    await p.click("#station");
    await p.selectOption("#entrances", "309820436");
    await p.evaluate(() =>
      downtown.cut.setOutages([
        {
          node: 309820436,
          verified: true,
          agency: "BART",
          status: "out",
          asOf: Date.now() - 500,
          expires: Date.now() + 5000,
        },
      ]),
    );
    await p.waitForSelector("#outage:visible");
    await p.evaluate(() =>
      downtown.cut.setOutages([
        {
          node: 309820436,
          verified: true,
          agency: "BART",
          status: "out",
          asOf: Date.now() - 5000,
          expires: Date.now() - 1000,
        },
      ]),
    );
    await p.waitForSelector("#outage", { state: "hidden" });
    console.log("PASS station changes, alternatives and synthetic outage expiry");
    await p.click("#train");
    await p.waitForFunction(() => downtown.state.follow);
    await p.click("#follow");
    await p.click("#play");
    assert.equal(await p.evaluate(() => downtown.state.follow), false);
    const track = await p.evaluate(() => {
      const a = downtown;
      return [100, 117, 145].map((t) => {
        a.seek(t);
        const v = a.selected;
        a.move(v.at[0], v.at[1], 20);
        a.controls();
        a.render();
        return [v.level, !!a.cut.open, a.cut.trains.includes(v.id)];
      });
    });
    assert.deepEqual(track, [
      ["metro", true, true],
      ["portal", true, true],
      ["street", false, false],
    ]);
    console.log("PASS follow exit, directed portal transition", track);
    await p.click("#home");
    await p.click("#streetcar");
    await p.click("#follow");
    await p.waitForFunction(() => downtown.state.follow);
    // Browser lifecycle events from Chromium, with a real foreground return.
    await session.send("Page.setWebLifecycleState", { state: "frozen" });
    await p.waitForTimeout(800);
    await session.send("Page.setWebLifecycleState", { state: "active" });
    await p.bringToFront();
    await p.waitForFunction(() => document.visibilityState === "visible" && downtown.state.time > 28);
    assert.ok(await p.evaluate(() => downtown.state.time < 50));
    await p.emulateMedia({ reducedMotion: "reduce" });
    await p.waitForFunction(
      () => !downtown.state.follow && !downtown.state.playing && downtown.view.tilt === 0,
    );
    await p.click("#station");
    await p.waitForSelector("#entrances:visible");
    await p.screenshot({ path: "reduced.png" });
    console.log("PASS background return, Reduce Motion and station list");
    await p.close();
    assert.deepEqual(errors, []);
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
