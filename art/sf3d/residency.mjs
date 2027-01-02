// Non-timed contact and lifetime checks. Count actual WebGL array uploads and
// deletes, independently of the renderer counters and the lifetime event log.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
const out = process.env.CAPTURES;
assert(out);
await mkdir(out, { recursive: true });
const b = await chromium.launch({ executablePath: process.env.CHROMIUM });
const origin = "http://127.0.0.1:" + (process.env.STUDY_PORT || 5174);
const errors = [];
try {
  for (const arm of ["local", "fast"])
    for (const light of ["day", "dusk"]) {
      const page = await b.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => {
        if (m.type() === "error") errors.push(m.text().slice(0, 400));
      });
      await page.route("**/*", (r) =>
        r
          .request()
          .url()
          .startsWith(origin + "/")
          ? r.continue()
          : r.abort(),
      );
      await page.addInitScript(() => {
        const gl = WebGL2RenderingContext.prototype;
        const known = new WeakSet();
        window.counts = { uploads: 0, deletes: 0 };
        const sub = gl.texSubImage3D,
          dispose = gl.deleteTexture;
        gl.texSubImage3D = function (...args) {
          if (args[0] === this.TEXTURE_2D_ARRAY && args[1] === 0) {
            known.add(this.getParameter(this.TEXTURE_BINDING_2D_ARRAY));
            window.counts.uploads++;
          }
          return sub.apply(this, args);
        };
        gl.deleteTexture = function (texture) {
          if (known.has(texture)) window.counts.deletes++;
          return dispose.call(this, texture);
        };
      });
      await page.goto(
        origin + "/?mode=incoming&step&profile&detail=always&surface=" + arm + "&light=" + light,
      );
      await page.waitForSelector("body[data-ready=detail]");
      await page.evaluate(() => {
        lab.tick(0);
        lab.followFirst();
        lab.restart();
        document.querySelector("#play").click();
      });
      const rows = [];
      async function step(zoom, dt, photo) {
        const row = await page.evaluate(
          ([zoom, dt]) => {
            const v = lab.view;
            v.zoom = zoom;
            v.center.set(1150, 1140, 0);
            v.update();
            const state = lab.tick(dt);
            const picker = document.querySelector("#search");
            const ctx = document.createElement("canvas").getContext("2d");
            ctx.font = getComputedStyle(picker).font;
            const direction = picker.selectedOptions[0].textContent;
            return {
              zoom,
              ...state,
              ...window.counts,
              direction,
              spare: picker.clientWidth - ctx.measureText(direction).width - 14 - 36,
            };
          },
          [zoom, dt],
        );
        assert(row.direction.includes("inbound") && row.spare > 0);
        rows.push(row);
        if (photo)
          await page.screenshot({ path: out + "/reversal-" + arm + "-" + light + "-" + photo + ".png" });
        return row;
      }
      const initial = await step(1, 0);
      assert.equal(initial.uploads, 0);
      const first = await step(8, 0.2, "first");
      assert.equal(first.textures, initial.textures + 1);
      for (const zoom of [5.6, 5.4, 5.7, 4.3, 3.5, 4.5, 5.8, 1.8, 1.2, 1.6, 3, 5.6]) await step(zoom, 0.12);
      const short = await step(8, 0.12, "short");
      assert.equal(short.uploads, 1);
      assert.equal(short.deletes, 0);
      for (let i = 0; i < 4; i++) await step(1, 0.24);
      const idle = await step(1, 0);
      assert.equal(idle.textures, initial.textures);
      assert.equal(idle.deletes, 1);
      const back = await step(8, 0.12, "back");
      assert.equal(back.uploads, 2);
      assert.equal(back.textures, first.textures);
      const log = await page.evaluate(() => ({
        events: lab.material.events,
        requests: performance.getEntriesByType("resource").filter((e) => e.name.endsWith(".png")).length,
        glError: document.querySelector("canvas").getContext("webgl2").getError(),
      }));
      assert.equal(log.requests, light === "day" ? 3 : 5);
      assert.equal(log.glError, 0);
      assert.deepEqual(errors, []);
      await writeFile(out + "/reversal-" + arm + "-" + light + ".json", JSON.stringify({ ...log, rows }));
      console.log(arm, light, short.direction, short.spare, "px spare", log);
      await page.close();
    }
} finally {
  await b.close();
}
