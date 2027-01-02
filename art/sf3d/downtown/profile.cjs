// QA-only. The app has no benchmark UI or device reporting service.
const { chromium } = require("playwright"),
  fs = require("node:fs"),
  assert = require("node:assert/strict");
async function profile(width) {
  const a = window.downtown,
    { gl, renderer, state, view, trip, cards, cut } = a;
  renderer.setAnimationLoop(null);
  const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(performance.now())));
  const round = (n) => Math.round(n * 1000) / 1000;
  const debug = gl.getExtension("WEBGL_debug_renderer_info");
  const device = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  const ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  const result = {
    revision: a.build.revision,
    width,
    height: innerHeight,
    dpr: devicePixelRatio,
    device,
    backend: /swiftshader|llvmpipe|lavapipe/i.test(device) ? "software" : "unverified",
    timerAvailable: !!ext,
    fields: [
      "callbackMs",
      "cpuSubmitMs",
      "gpuMs",
      "calls",
      "triangles",
      "liveLogicalBytes",
      "landmarkBytes",
      "window",
      "contextTiles",
    ],
    runs: [],
  };
  state.playing = false;
  state.follow = false;
  const queue = [];
  let disjoint = false;
  function drain() {
    if (!ext) return;
    disjoint ||= gl.getParameter(ext.GPU_DISJOINT_EXT);
    while (queue.length && gl.getQueryParameter(queue[0].q, gl.QUERY_RESULT_AVAILABLE)) {
      const { q, row } = queue.shift();
      if (!disjoint) row[2] = round(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
      gl.deleteQuery(q);
    }
  }
  const first = trip.items.find((v) => v.id === "muni:2194");
  async function phase(name, count, action) {
    const rows = [];
    let last = await frame();
    for (let i = 0; i < count; i++) {
      const row = [];
      const q = ext && action && queue.length < 8 ? gl.createQuery() : null;
      if (q) gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
      const before = performance.now();
      if (action) action(i);
      const cpu = performance.now() - before;
      if (q) gl.endQuery(ext.TIME_ELAPSED_EXT);
      const stat = a.stats;
      const now = await frame();
      row.push(
        round(now - last),
        action ? round(cpu) : null,
        null,
        action ? stat.calls : 0,
        action ? stat.triangles : 0,
        a.memory.buffers + a.memory.textures,
        stat.bytes,
        stat.section,
        stat.contextTiles,
      );
      if (q) queue.push({ q, row });
      rows.push(row);
      drain();
      last = now;
    }
    result.runs.push({ name, rows });
  }
  await phase("callback-only", 36);
  function move(i) {
    a.seek(5 + i * 0.3);
    const [x, y] = first.at;
    a.move(x + 40 * Math.sin(i / 7), y - 16, 9 + 3 * Math.cos(i / 5), 12 * Math.sin(i / 6));
    a.render();
  }
  a.select(null);
  await phase("loading", 20, move);
  let deadline = performance.now() + 30000;
  while (!a.sample || cards.inventory().pending.length) {
    if (performance.now() > deadline) throw Error("Assets failed to settle");
    move(0);
    await frame();
  }
  result.materialReady = !!a.sample;
  result.constrained = state.constrained;
  for (const open of [false, true, true, false]) {
    a.select(open ? first : null);
    move(0);
    await frame();
    await phase(open ? "open" : "closed", 36, move);
  }
  a.select(null);
  for (let cycle = 1; cycle <= 2; cycle++) {
    await phase("reverse-" + cycle, 15, (i) => {
      a.move(1700, 1680, [1, 8, 14, 6, 1][i % 5]);
      a.render();
    });
    let t = performance.now();
    do {
      a.controls();
      a.render();
      await frame();
    } while (
      (performance.now() - t < 700 || cards.inventory().bytes || cards.inventory().busy) &&
      performance.now() - t < 20000
    );
    if (cards.inventory().bytes) throw Error("Retirement did not finish");
    await phase("reload-" + cycle, 10, move);
    while (cards.inventory().pending.length) {
      if (performance.now() - t > 30000) throw Error("Reload timeout");
      move(1);
      await frame();
    }
  }
  for (let i = 0; i < 24 && queue.length; i++) {
    await frame();
    drain();
  }
  for (const { q } of queue) gl.deleteQuery(q);
  result.disjoint = disjoint;
  for (const run of result.runs) {
    if (disjoint) for (const row of run.rows) row[2] = null;
    const summary = (k) => {
      const vals = run.rows
        .map((r) => r[k])
        .filter((n) => n != null)
        .sort((x, y) => x - y);
      return vals.length
        ? {
            n: vals.length,
            p50: vals[Math.ceil(0.5 * vals.length) - 1],
            p95: vals[Math.ceil(0.95 * vals.length) - 1],
            p99: vals[Math.ceil(0.99 * vals.length) - 1],
            max: vals.at(-1),
          }
        : null;
    };
    run.callback = summary(0);
    run.cpu = summary(1);
    run.gpu = summary(2);
    run.stalls = run.rows.filter((r) => r[0] >= 100).length;
    run.missed60HzSlots = run.rows.reduce((n, r) => n + Math.max(0, Math.round(r[0] * 0.06) - 1), 0);
  }
  result.memory = { ...a.memory, physicalGPU: null, jsHeap: performance.memory?.usedJSHeapSize ?? null };
  result.loading = cards.inventory();
  result.events = cards.events;
  result.windows = cut.windows;
  return result;
}
(async () => {
  const origin = new URL(process.env.URL);
  assert.equal(origin.hostname, "127.0.0.1");
  origin.search = "?qa=1";
  const b = await chromium.launch({
    executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
    args: ["--enable-unsafe-swiftshader"],
  });
  try {
    for (const width of [390, 1280]) {
      const p = await b.newPage({
        viewport: { width, height: width === 390 ? 844 : 760 },
        isMobile: width === 390,
        hasTouch: width === 390,
      });
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      await p.goto(origin.href);
      await p.waitForFunction(() => window.downtown);
      const data = await p.evaluate(profile, width);
      fs.writeFileSync("timing-" + width + ".json", JSON.stringify(data));
      assert.deepEqual(errors, []);
      assert.equal(data.loading.errors, 0);
      for (const run of data.runs) {
        if (run.name === "open") assert.ok(run.rows.every((row) => row[7]));
        if (run.name === "closed") assert.ok(run.rows.every((row) => !row[7]));
        console.log(
          width,
          run.name,
          run.callback.p95,
          run.cpu?.p95,
          run.gpu?.p95,
          run.stalls,
          run.missed60HzSlots,
        );
      }
      console.log(width, data.device, data.memory.peak, data.loading.peak, data.loading.staged, data.windows);
      await p.close();
    }
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
