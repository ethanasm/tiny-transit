// Same simulation time and geography at every index, independent of device cadence.
const $ = (k) => document.getElementById(k);
const now = () => performance.now();
const next = () => new Promise((resolve) => requestAnimationFrame(() => resolve(now())));
const ease = (t) => t * t * (3 - 2 * t);
const dims = () => [innerWidth, innerHeight, devicePixelRatio];
const heap = () => performance.memory?.usedJSHeapSize ?? null;
const round = (n) => Math.round(n * 1000) / 1000;
export function summary(rows) {
  const a = rows.map((r) => r[0]).sort((x, y) => x - y);
  const pct = (p) => a[Math.ceil(a.length * p) - 1];
  return {
    frames: a.length,
    fps: round((1000 * a.length) / a.reduce((s, n) => s + n, 0)),
    p50: pct(0.5),
    p95: pct(0.95),
    p99: pct(0.99),
    max: a.at(-1),
    stalls: a.filter((n) => n >= 100).length,
    byPhase: Object.fromEntries(
      [...new Set(rows.map((r) => r[1]))].map((phase) => {
        const times = rows
          .filter((r) => r[1] === phase)
          .map((r) => r[0])
          .sort((x, y) => x - y);
        return [
          phase,
          {
            frames: times.length,
            p95: times[Math.ceil(times.length * 0.95) - 1],
            stalls: times.filter((v) => v >= 100).length,
          },
        ];
      }),
    ),
  };
}
function graphics(gl) {
  const ext = gl.getExtension("WEBGL_debug_renderer_info");
  const renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null;
  const software = /swiftshader|llvmpipe|software|softpipe|lavapipe/i.test(renderer || "");
  return {
    renderer,
    masked: gl.getParameter(gl.RENDERER),
    webgl: gl.getParameter(gl.VERSION),
    classification: software
      ? "software"
      : renderer && /metal|adreno|nvidia|radeon|intel/i.test(renderer)
        ? "hardware indicated"
        : "unverified",
    actualGpuBytes: null,
  };
}
function step(api, t) {
  const { view: v, state: s, trip } = api;
  api.seek(26 + 86 * t);
  const [x, y] = trip.items[0].at;
  let z,
    b = 0,
    blend = 1,
    phase;
  s.follow = false;
  if (t < 0.23) {
    phase = "approach";
    blend = ease(t / 0.23);
    z = 8 ** blend;
  } else if (t < 0.41) {
    phase = "follow";
    s.follow = true;
    z = 8;
  } else if (t < 0.57) {
    phase = "exit-close";
    z = 8 * 1.7 ** ease((t - 0.41) / 0.16);
  } else if (t < 0.7) {
    phase = "reverse";
    z = 13.6 / (13.6 / 3) ** ease((t - 0.57) / 0.13);
  } else if (t < 0.82) {
    phase = "return-close";
    z = 3 * (8 / 3) ** ease((t - 0.7) / 0.12);
  } else if (t < 0.87) {
    phase = "follow-again";
    s.follow = true;
    z = 8;
  } else {
    phase = "exit-flat";
    blend = 1 - ease(Math.min(1, (t - 0.87) / 0.12));
    z = 8 ** blend;
  }
  if (t > 0.41 && t < 0.82) b = 25 * Math.sin((Math.PI * (t - 0.41)) / 0.41);
  api.move(1560 + (x - 1560) * blend, 1600 + (y - 1600) * blend, z, b);
  const d = api.render();
  if (!d || (t > 0.23 && t < 0.87 && !d.selectedVisible)) throw Error("F badge or frame unavailable");
  if (t === 1 && (!d.flat || v.bearing !== 0 || v.zoom !== 1 || v.center.x !== 1560 || v.center.y !== 1600))
    throw Error("Overview failed to recover");
  return {
    phase,
    d,
    key: [
      s.time,
      v.zoom,
      v.tilt,
      v.bearing,
      v.center.x,
      v.center.y,
      +s.follow,
      d.triangles,
      d.visible.join("+"),
      ...trip.items.map((v) => v.distance),
    ],
  };
}
export function comparison(api) {
  const { state: s, view: v, trip, cards, sample } = api;
  let cancel = null,
    report;
  function abort(reason) {
    if (s.running) cancel = reason;
  }
  $("cancel").onclick = () => abort("Canceled");
  addEventListener("resize", () => abort("Viewport changed"));
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) abort("Backgrounded");
  });
  addEventListener("pagehide", () => abort("Backgrounded"));
  addEventListener(
    "keydown",
    (e) => {
      if (s.running) {
        if (e.key === "Escape") abort("Canceled");
        e.stopImmediatePropagation();
      }
    },
    true,
  );
  function check() {
    if (
      cancel ||
      document.hidden ||
      api.lost ||
      v.motion.matches ||
      dims().some((n, i) => n !== report.viewport[i])
    )
      throw Error(cancel || "Interrupted or reduced motion");
    if (cards.inventory().errors) throw Error("Asset failure");
  }
  async function run(smoke = false) {
    if (s.running || !sample || v.motion.matches) return;
    const saved = { ...s },
      cam = [v.center.x, v.center.y, v.zoom, v.bearing],
      selection = api.selected;
    const count = smoke ? 48 : 1080,
      pairs = smoke ? 1 : 3;
    report = {
      version: 1,
      build: api.build,
      started: new Date().toISOString(),
      gpu: graphics(api.gl),
      agent: navigator.userAgent,
      viewport: dims(),
      buffer: [api.gl.drawingBufferWidth, api.gl.drawingBufferHeight],
      smoke,
      framesPerTrial: count,
      pairs,
      complete: false,
      heapStart: heap(),
      trials: [],
      service: {
        kind: "Recorded point and stop forecast interpolation",
        epoch: trip.epoch,
        ids: trip.items.map((v) => v.id),
        rejected: trip.rejected,
      },
      fields: [
        "dtMs",
        "phase",
        "step",
        "calls",
        "triangles",
        "textures",
        "geometries",
        "submitMs",
        "facades",
        "landmarkEstimatedBytes",
        "retiringEstimate",
        "visibleLandmarks",
        "visiblePins",
        "bufferBytes",
        "textureBytes",
      ],
      pathFields: [
        "replaySeconds",
        "zoom",
        "tilt",
        "bearing",
        "east",
        "north",
        "follow",
        "triangles",
        "landmarks",
        "distancesInServiceOrder...",
      ],
      loading: [],
      path: [],
    };
    let wake;
    s.running = true;
    s.cross = s.follow = s.playing = false;
    document.body.classList.add("running");
    $("progress").hidden = false;
    $("results").hidden = true;
    const bar = document.querySelector("progress");
    bar.value = 0;
    $("trial").textContent = "Checking loading";
    cancel = null;
    const start = now();
    api.select(trip.items[0]);
    try {
      try {
        wake = await navigator.wakeLock?.request("screen");
      } catch {}
      check();
      s.textured = true;
      // Probe the normal lazy loader separately. Make a short reversal and
      // an extended one, measuring actual callback gaps until retirement.
      for (const [name, z, minMs] of [
        ["close", 8, 0],
        ["reverse", 1, 100],
        ["close-again", 8, 0],
        ["release", 1, 680],
        ["reload", 8, 0],
      ]) {
        const since = now();
        let d;
        do {
          check();
          const frameStart = now();
          api.move(1880, 1710, z);
          d = api.render();
          await next();
          check();
          report.loading.push([
            name,
            round(now() - frameStart),
            d.bytes,
            d.active,
            d.retiring,
            d.staged,
            d.pending,
            d.textures,
            api.memory.buffers,
            api.memory.textures,
          ]);
          if (now() - since > 20000) throw Error("Loading timeout");
        } while (
          now() - since < minMs ||
          d.busy ||
          (z === 8 && d.visible.length !== 2) ||
          (name === "release" && d.bytes)
        );
      }
      s.reserve = true;
      for (const night of [false, true])
        for (let pair = 0; pair < pairs; pair++) {
          const swap = (pair + Number(night)) % 2;
          for (const textured of swap ? [true, false] : [false, true]) {
            check();
            Object.assign(s, { night, textured });
            const label = (night ? "Dusk" : "Day") + " · " + (textured ? "Textured" : "Simple");
            $("trial").textContent = label + " " + (pair + 1) + "/" + pairs;
            const rows = [];
            // Prime static overview in the specified light. Cold upload steps
            // on the approach remain in the measured rows.
            step(api, 0);
            await next();
            check();
            let last = await next(),
              firstFlat,
              exited,
              recovery;
            for (let i = 1; i <= count; i++) {
              check();
              const { phase, d, key } = step(api, i / count);
              if (report.path.length < i) report.path.push(key);
              else if (key.some((n, k) => n !== report.path[i - 1][k]))
                throw Error("Camera, fleet or geometry changed at " + i);
              if (phase === "exit-flat") {
                exited ??= last;
                if (d.flat) firstFlat ??= last;
              }
              const ts = await next();
              if (firstFlat != null) recovery ??= ts;
              rows.push([
                round(ts - last),
                phase,
                i,
                d.calls,
                d.triangles,
                d.textures,
                d.geometries,
                round(d.submitMs),
                d.facades,
                d.bytes,
                d.retiring,
                d.visible,
                d.pins,
                api.memory.buffers,
                api.memory.textures,
              ]);
              last = ts;
              if (i % 12 === 0) bar.value = (report.trials.length + i / count) / (pairs * 4);
            }
            check();
            const stats = summary(rows);
            report.trials.push({
              pair: pair + 1,
              night,
              textured,
              stats,
              rows,
              firstFlatFrameMs: round(recovery - firstFlat),
              exitToFlatMs: round(recovery - exited),
              final: [v.zoom, v.tilt, v.bearing, v.center.x, v.center.y],
              heap: heap(),
            });
          }
        }
      report.complete = true;
    } catch (e) {
      report.interruption = e.message;
    } finally {
      wake?.release().catch(() => {});
      report.durationMs = round(now() - start);
      report.heapEnd = heap();
      report.webglAllocationCounters = { ...api.memory };
      report.landmarks = { ...cards.inventory(), events: [...cards.events] };
      report.materials = JSON.parse(JSON.stringify(sample.report));
      report.resources = performance
        .getEntriesByType("resource")
        .filter((e) => e.name.startsWith(location.origin + "/"))
        .map((e) => [e.name.split("/").pop(), e.transferSize, e.decodedBodySize, round(e.duration)]);
      report.loadingSummary = report.loading.length && summary(report.loading.map(([key, ms]) => [ms, key]));
      report.loadingFields = [
        "phase",
        "dtMs",
        "estimatedBytes",
        "active",
        "retiring",
        "stagingHighWater",
        "pending",
        "textures",
        "bufferBytes",
        "textureBytes",
      ];
      Object.assign(s, saved, { reserve: false });
      if (v.motion.matches) s.playing = s.follow = false;
      api.seek(saved.time);
      api.select(selection);
      api.move(...cam);
      document.body.classList.remove("running");
      $("progress").hidden = true;
      $("results").hidden = false;
      $("score").textContent = report.complete
        ? report.trials.length + " runs · " + report.gpu.classification
        : "Incomplete · " + report.interruption;
      api.controls();
      api.render();
    }
    return report;
  }
  $("test").onclick = () => $("about").showModal();
  $("about").onclose = () => {
    if ($("about").returnValue === "run") void run();
    $("about").returnValue = "";
  };
  $("save").onclick = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(report)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "Tiny-Transit-" + (report.smoke ? "smoke-" : "") + Date.now() + ".json";
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };
  api.smoke = () => run(true);
}
