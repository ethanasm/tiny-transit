import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
const out = process.env.CAPTURES;
assert(out);
await mkdir(out, { recursive: true });
const b = await chromium.launch({ executablePath: process.env.CHROMIUM });
const origin = "http://127.0.0.1:" + (process.env.STUDY_PORT || 5174);
const errors = [];
async function open(width, light, surface) {
  const p = await b.newPage({
    viewport: { width, height: width === 390 ? 844 : 820 },
    isMobile: width === 390,
    hasTouch: width === 390,
  });
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text().slice(0, 400));
  });
  await p.route("**/*", (r) =>
    r
      .request()
      .url()
      .startsWith(origin + "/")
      ? r.continue()
      : r.abort(),
  );
  const url = origin + "/?mode=incoming&detail=always&profile&step&surface=" + surface + "&light=" + light;
  await p.goto(url);
  await p.waitForSelector("body[data-ready=detail]");
  return p;
}
try {
  for (const width of [390, 1366]) {
    for (const light of ["day", "dusk"]) {
      const pair = [];
      for (const surface of light === "day" ? ["proxy", "sample"] : ["sample", "proxy"]) {
        const name = width + "-" + light + "-" + surface;
        const p = await open(width, light, surface);
        if (!process.env.STILLS) {
          const result = await p.evaluate(
            async (n) => (await import("./replay.mjs")).trial(window, n),
            Number(process.env.STEPS || 120),
          );
          pair.push(result.rows.map((r) => r.slice(1, 12)));
          console.log(name, result.gpu.renderer, result.summary);
          await writeFile(out + "/" + name + ".json", JSON.stringify(result));
        } else {
          await p.evaluate(async () => (window.advance = (await import("./replay.mjs")).path(window, 100)));
          for (const [key, i] of Object.entries({
            home: 0,
            rise: 29,
            follow: 40,
            close: 60,
            turn: 61,
            return: 75,
            resume: 80,
            exit: 84,
            flat: 100,
          })) {
            await p.evaluate((i) => {
              for (let j = window.lastStep ?? 0; j <= i; j++) advance(j);
              window.lastStep = i + 1;
            }, i);
            await p.screenshot({ path: out + "/" + name + "-" + key + ".png" });
            if (key === "close") {
              // Shift and restore by 2 cm at fixed time. Review sub-pixel flicker separately.
              for (const [suffix, delta] of [
                ["shift", 0.02],
                ["repeat", -0.02],
              ]) {
                await p.evaluate((dx) => {
                  lab.view.center.x += dx;
                  lab.view.update();
                  lab.tick(0);
                }, delta);
                await p.screenshot({ path: out + "/" + name + "-" + suffix + ".png" });
              }
            }
          }
          console.log(name, "captured");
        }
        await p.close();
        assert.deepEqual(errors, []);
      }
      if (pair.length) assert.deepEqual(pair[0], pair[1]);
    }
  }
} finally {
  await b.close();
}
