// Deterministic 18-second simulation, paced one step per browser callback.
// Use single steps separately for screenshots so no readback enters a timed trace.
const raf = (w) => new Promise((resolve) => w.requestAnimationFrame(() => resolve(performance.now())));
const ease = (t) => t * t * (3 - 2 * t);
export function path(w, n) {
  const l = w.lab,
    v = l.view;
  const canvas = w.document.querySelector("canvas");
  const wheel = (z) =>
    canvas.dispatchEvent(
      new w.WheelEvent("wheel", {
        clientX: w.innerWidth / 2,
        clientY: w.innerHeight / 2,
        deltaY: -Math.log(z / v.zoom) / 0.002,
        cancelable: true,
      }),
    );
  let anchor;
  return (i) => {
    const t = i / n;
    const phase =
      t <= 0.3
        ? "rise"
        : t <= 0.4
          ? "follow"
          : t <= 0.6
            ? "exit-in"
            : t <= 0.75
              ? "orbit"
              : t <= 0.8
                ? "follow-again"
                : "exit-out";
    if (i === 0) {
      l.restart();
      l.followFirst();
      l.restart();
    }
    if (t <= 0.3) {
      const s = ease(t / 0.3);
      const at = l.fleet.find((x) => x.id === l.selection).at;
      v.center.set(1560 + (at[0] - 1560) * s, 1600 + (at[1] - 1600) * s, 0);
      v.zoom = 8 ** s;
    } else if (t <= 0.4 || (t > 0.75 && t <= 0.8)) {
      if (!l.following) l.followFirst();
    } else if (t <= 0.75) {
      const s = ease((t - 0.4) / 0.35);
      const z = t <= 0.6 ? 8 * 2.25 ** ease((t - 0.4) / 0.2) : 18 / 2.25 ** ease((t - 0.6) / 0.15);
      wheel(z);
      v.bearing = 52 * Math.sin(s * Math.PI);
      // Rejoin the moving vehicle smoothly before resuming Follow.
      const at = l.fleet.find((x) => x.id === l.selection).at;
      v.center.set(at[0], at[1], 0);
    } else {
      anchor ??= v.center.clone();
      const s = ease((t - 0.8) / 0.2);
      wheel(8 ** (1 - s));
      v.bearing = 0;
      v.center.set(anchor.x + (1560 - anchor.x) * s, anchor.y + (1600 - anchor.y) * s, 0);
    }
    v.update();
    const state = l.tick(i === 0 ? 0 : 18 / n);
    const stats = l.stats();
    if (
      l.following !== phase.startsWith("follow") ||
      l.selection !== "F-inbound-0" ||
      l.fleet.length !== 48 ||
      stats.matched !== 11
    )
      throw Error("Fleet, replay or Follow mismatch at " + i);
    if (t > 0.3 && t <= 0.8 && !w.document.querySelector(".train.picked:not([hidden])"))
      throw Error("F badge hidden at " + i);
    if (
      i === n &&
      (!stats.flat ||
        v.zoom !== 1 ||
        v.tilt !== 0 ||
        v.bearing !== 0 ||
        v.center.x !== 1560 ||
        v.center.y !== 1600 ||
        stats.ingestions < 2)
    )
      throw Error("Incomplete recovery");
    return [
      phase,
      v.zoom,
      v.tilt,
      v.bearing,
      v.center.x,
      v.center.y,
      stats.calls,
      stats.triangles,
      stats.visiblePins,
      stats.facades,
      stats.ingestions,
      state.textures,
      stats.submitMs,
    ];
  };
}
export function summarize(rows) {
  const sorted = rows.map((r) => r[0]).sort((a, b) => a - b);
  const pct = (p) => sorted[Math.ceil(sorted.length * p) - 1];
  const mean = (k) => rows.reduce((a, r) => a + r[k], 0) / rows.length;
  return {
    fps: 1000 / mean(0),
    p95: pct(0.95),
    p99: pct(0.99),
    worst: sorted.at(-1),
    stalls: sorted.filter((t) => t >= 100).length,
    calls: mean(7),
    triangles: mean(8),
    peakTextures: Math.max(...rows.map((r) => r[12])),
  };
}
export async function trial(w, n = 1080) {
  const canvas = w.document.querySelector("canvas");
  const gl = canvas.getContext("webgl2");
  const debug = gl.getExtension("WEBGL_debug_renderer_info");
  const strict = w.document
    .createElement("canvas")
    .getContext("webgl2", { failIfMajorPerformanceCaveat: true });
  const gpu = {
    renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null,
    masked: gl.getParameter(gl.RENDERER),
    webgl: gl.getParameter(gl.VERSION),
    strictContext: !!strict,
  };
  strict?.getExtension("WEBGL_lose_context")?.loseContext();
  const step = path(w, n);
  const size = [
    w.innerWidth,
    w.innerHeight,
    w.devicePixelRatio,
    gl.drawingBufferWidth,
    gl.drawingBufferHeight,
  ];
  step(0);
  for (let i = 0; i < 8; i++) await raf(w);
  const rows = [];
  let interrupted = false;
  const background = () => {
    interrupted = true;
  };
  w.document.addEventListener("visibilitychange", background);
  let previous = await raf(w);
  for (let i = 1; i <= n; i++) {
    const sample = step(i);
    const time = await raf(w);
    if (interrupted || size[0] !== w.innerWidth || size[1] !== w.innerHeight || gl.isContextLost())
      throw Error("Interrupted");
    rows.push([
      time - previous,
      ...sample,
      w.performance.memory?.usedJSHeapSize ?? null,
      w.lab.stats().shaded,
    ]);
    previous = time;
  }
  w.document.removeEventListener("visibilitychange", background);
  if (gl.getError() !== gl.NO_ERROR) throw Error("WebGL error");
  const close = rows.filter((r) => r[10] > 0);
  if (!close.length) throw Error("No close-up frames");
  const resources = w.performance.getEntriesByType("resource");
  return {
    gpu,
    size,
    summary: summarize(rows),
    close: summarize(close),
    orbitDescent: summarize(rows.filter((r) => r[1] === "orbit")),
    descent: summarize(rows.filter((r) => r[1] === "exit-out")),
    pitchingDown: summarize(rows.filter((r) => r[1] === "exit-out" && r[3] > 0)),
    finalTextures: rows.at(-1)[12],
    material: w.lab.material ?? null,
    resources: resources.map((r) => [
      r.name.split("/").at(-1),
      r.transferSize ?? null,
      r.decodedBodySize ?? null,
    ]),
    columns:
      "dtMs phase zoom tilt bearing x y calls triangles pins facades ingestions textures submitMs jsHeapBytes shadedTiles".split(
        " ",
      ),
    rows,
  };
}
