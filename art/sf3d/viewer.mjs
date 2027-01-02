import * as T from "./node_modules/three/build/three.module.min.js";
import { overview, detailLayers, closeRange } from "./lod.mjs";
import { ground, landmarks, colors, vehicles } from "./model.mjs";
import { ingest, prepare, position, simulated, crossing, describe } from "./transit.mjs";
import { View, gestures, terrainPicker } from "./camera.mjs";

import { overlay } from "./trace.mjs";
const $ = (key) => document.getElementById(key);
const canvas = document.querySelector("canvas");
const params = new URLSearchParams(location.search);
const bundled = globalThis.localStudy;
const mode = bundled && params.get("mode") === "snapshot" ? "study" : params.get("mode") || "study";
if (bundled) {
  const note = document.createElement("div");
  note.className = "local";
  const link = document.createElement("a");
  link.href = "http://127.0.0.1:5174/";
  link.textContent = "Open localhost";
  function network() {
    note.replaceChildren(navigator.onLine ? "Local copy · " : "Offline · Local copy");
    if (navigator.onLine) note.append(link);
  }
  addEventListener("online", network);
  addEventListener("offline", network);
  network();
  document.querySelector("section").prepend(note);
}
const bare = mode === "bare";
const dense = ["dense", "incoming", "soak"].includes(mode);
const view = new View({ maximum: params.get("curve") === "gentle" ? 28 : 46, lab: params.has("lab") });
$("lab-tilt").hidden = !view.lab;
const scene = new T.Scene();
const status = $("status");
const retry = $("retry");
const clean = params.has("clean");
const deferDetail = params.get("detail") !== "always";
const profiling = params.has("profile");
const surface = params.get("surface");
const comparison =
  !bundled && mode === "incoming" && ["sample", "proxy", "sun", "linear", "fast", "local"].includes(surface);
if (comparison) document.body.classList.add("comparison");
const dusk = comparison && params.get("light") === "dusk";
const manualClock = comparison && params.has("step");
let seconds = 0;
if (clean) document.querySelectorAll("header,nav,section").forEach((el) => (el.hidden = true));

async function load(file) {
  if (bundled) return bundled[file];
  const response = await fetch("data/" + file + ".json", { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Error(file + " " + response.status);
  return response.json();
}

function failure(message, action) {
  status.textContent = message;
  retry.hidden = false;
  retry.onclick = () => {
    retry.hidden = true;
    action();
  };
}

async function start() {
  const data = await load("scene");
  data.routes.forEach(prepare);
  view.pickTerrain = terrainPicker(data.terrain);
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false });
  if (!gl) {
    status.textContent = "WebGL 2 unavailable. Open the regular map instead.";
    return;
  }
  const renderer = new T.WebGLRenderer({ canvas, context: gl });
  // Fixed low-resolution stress comparison, independent of the CSS overlays.
  if (params.has("economy")) renderer.setPixelRatio(0.6);
  renderer.setClearColor("#e5edea");
  const sun = new T.DirectionalLight("#fff4dd", 2.15);
  sun.position.set(0.674, -0.314, 0.669);
  if (dusk) {
    sun.intensity = 0.76;
    sun.color.set("#ffbe8c");
    renderer.setClearColor("#686c88");
  }
  scene.add(sun, new T.AmbientLight(dusk ? "#bec8ff" : "#f4f7ff", dusk ? 1.15 : 1.85));
  const map = new T.Group(),
    bodies = new T.Group();
  scene.add(map, bodies);
  const water = ground(map, data);
  landmarks(map, data.landmarks);
  const drawFleet = vehicles(bodies);
  const plan = overview(scene, map, renderer);
  const settings = { blocks: true, texture: dense, canopies: dense };
  const trace = overlay();
  let traces = true;
  const stacked = () => $("source").value === "Crossing";
  function chooseLevel() {
    const panel = $("choices");
    panel.replaceChildren();
    for (const item of fleet) {
      const choice = document.createElement("button");
      choice.textContent = describe(item);
      choice.onclick = () => {
        select(item);
        $("pick").close();
      };
      panel.append(choice);
    }
    $("pick").showModal();
  }
  let dirty = true;
  let sample;
  let layer,
    lost = false;
  const resize = () => {
    dirty = true;
    renderer.setSize(innerWidth, innerHeight, false);
    if (view.preset) view.reference();
    else view.update();
  };
  view.reset();
  resize();
  window.addEventListener("resize", resize);
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    lost = true;
    status.textContent = "Graphics interrupted. Waiting for recovery…";
  });
  canvas.addEventListener("webglcontextrestored", () => {
    plan.invalidate();
    lost = false;
    dirty = true;
    status.textContent = "";
  });
  const clock = () => (manualClock ? seconds : performance.now() / 1000);
  let reduced = view.motion.matches;
  let fleet = [],
    selected,
    following = false,
    playing = !reduced;
  let elapsed = 0,
    last = clock(),
    incomingAt = 0,
    ingestions = 0,
    recording,
    observed = new Map();
  const stops = data.stops.filter((s, i, list) => list.findIndex((other) => other.name === s.name) === i);
  const sites = [...stops, ...data.landmarks];
  view.sites = sites.map((site) => site.at);
  const nodes = new Map();
  const search = $("search");
  function rebuild() {
    dirty = true;
    $("labels").replaceChildren();
    nodes.clear();
    search.length = 1;
    for (const item of [...fleet, ...sites]) {
      const label = describe(item);
      const button = document.createElement("button");
      button.className = "pin";
      button.title = label;
      button.setAttribute("aria-label", label);
      button.textContent = item.route
        ? (item.source === "estimated" ? "~" : "") +
          (item.route.line === "Yellow" ? "Y" : item.route.line === "Red" ? "R" : item.route.line)
        : label;
      if (item.route) {
        button.classList.add("train");
        button.dataset.line = item.route.line;
        const text = document.createElement("span");
        text.textContent = button.textContent;
        button.replaceChildren(text);
        button.style.setProperty("--line", colors[item.route.line]);
        button.classList.toggle("stale", !!item.stale);
      }
      button.onclick = () => (stacked() && item.route ? chooseLevel() : select(item));
      $("labels").append(button);
      const option = new Option(label, item.id);
      nodes.set(item, { button, option });
      search.add(option);
    }
  }
  function stopFollow() {
    following = false;
    $("follow").textContent = "Follow";
  }
  function select(item) {
    dirty = true;
    stopFollow();
    selected = item;
    $("selection").hidden = !item;
    search.value = item?.id ?? "";
    if (!item) return;
    updateSelection();
  }
  function updateSelection() {
    if (!selected) return;
    if (selected.stale || view.motion.matches) stopFollow();
    $("name").textContent = describe(selected) + (selected.stale ? " · stale" : "");
    $("follow").hidden = !selected.route || !!selected.stale || view.motion.matches;
  }
  function follow() {
    leavePreset();
    if (!selected?.route || selected.stale || view.motion.matches) return;
    following = !following;
    $("follow").textContent = following ? "Stop" : "Follow";
    if (following) {
      view.zoom = Math.max(view.zoom, 8);
      view.center.set(selected.at[0], selected.at[1], 0);
      view.update();
    }
  }
  function leavePreset() {
    if (!view.preset) return;
    view.preset = false;
    view.manual = view.lab;
  }
  function reset() {
    stopFollow();
    view.reset();
  }
  function advance() {
    for (const item of fleet) {
      const previous = item.level;
      Object.assign(item, position(item.route, item.distance));
      const pin = nodes.get(item);
      if (pin && item.level !== previous) {
        // Keep both DOM nodes alive. Rebuilding the picker here would
        // discard its selection and move focus off a keyboard user's pin.
        const label = describe(item);
        pin.option.text = pin.button.title = label;
        pin.button.setAttribute("aria-label", label);
        if (item === selected) updateSelection();
      }
    }
  }
  function replaceFleet(items) {
    if (selected?.route) select();
    fleet = items;
    advance();
    rebuild();
    if (selected) search.value = selected.id;
  }
  function simulation() {
    if (status.textContent.startsWith("Simulated overlap")) status.textContent = "";

    elapsed = 0;
    replaceFleet(bare ? [] : simulated(data.routes, dense));
    $("play").hidden = bare;
    $("play").textContent = playing ? "Pause" : "Play";
    $("readout").title = "Engineering motion only";
  }
  async function changeSource() {
    if (stacked()) {
      reset();
      playing = false;
      elapsed = 0;
      replaceFleet(crossing(data.routes));
      $("play").hidden = false;
      $("play").textContent = "Play";
      status.textContent = "Simulated overlap · Tap a badge to choose a level.";
      view.center.set(919, 911, 0);
      view.zoom = 2.5;
      view.update();
      return;
    }

    if ($("source").value === "Simulation") return simulation();
    try {
      recording ??= await load("recorded");
      if ($("source").value !== "Recording") return;
      const { fleet: matches, rejected } = ingest(data, recording);
      replaceFleet([...matches.values()]);
      $("play").hidden = true;
      status.textContent = "";
      $("readout").title = JSON.stringify(rejected);
    } catch {
      $("source").value = "Simulation";
      failure("Recording unavailable. Showing simulation.", () => {
        $("source").value = "Recording";
        changeSource();
      });
    }
  }
  simulation();
  $("source").onchange = changeSource;
  if (mode === "crossing") {
    $("source").value = "Crossing";
    changeSource();
  }
  $("clear").onclick = () => select();
  $("follow").onclick = follow;
  search.onchange = () => {
    leavePreset();
    const item = [...nodes.keys()].find((v) => v.id === search.value);
    select(item);
    if (!item) return;
    view.center.set(item.at[0], item.at[1], 0);
    view.zoom = Math.max(view.zoom, 5);
    view.update();
  };
  $("play").onclick = () => {
    // Honor the button the user pressed even if a transition is pending.
    const requested = !playing;
    syncMotion();
    if (elapsed >= 360) {
      stopFollow();
      elapsed = 0;
    }
    playing = requested;
    $("play").textContent = playing ? "Pause" : "Play";
  };
  $("home").onclick = reset;
  $("tilt").oninput = () => {
    if (!view.lab) return;
    leavePreset();
    view.manual = true;
    view.tilt = +$("tilt").value;
    view.update();
  };
  for (const [key, scale, angle] of [
    ["plus", 1.4, 0],
    ["minus", 1 / 1.4, 0],
    ["left", 1, -15],
    ["right", 1, 15],
  ]) {
    $(key).onclick = () => {
      leavePreset();
      stopFollow();
      const p = [innerWidth / 2, innerHeight / 2];
      view.move(p, p, scale, angle);
    };
  }
  gestures(
    $("surface"),
    view,
    () => {
      leavePreset();
      stopFollow();
    },
    reset,
    (x, y) => {
      if (stacked() && trace.hit(x, y)) chooseLevel();
    },
  );
  // The query can change before (or without) a change notification.
  // Apply each transition once so a late event cannot undo explicit Play.
  function syncMotion() {
    const next = view.motion.matches;
    if (next === reduced) return;
    reduced = next;
    if (reduced) {
      playing = false;
      $("play").textContent = elapsed >= 360 ? "Restart" : "Play";
    }
    if (!view.manual) view.update();
    updateSelection(); // Stops Follow and updates its visibility without clearing selection.
  }
  view.motion.onchange = syncMotion;
  let showLabels = !clean,
    traceVersion = -1;
  const offsets = { F: [-29, -26], N: [29, -26], Yellow: [-29, 26], T: [29, 26] };
  const timings = {};
  let traceRedraws = 0;
  function labels() {
    const start = profiling && performance.now();
    // Badge stems move independently of the selected track.
    const redraw = traceVersion !== view.revision;
    if (redraw) trace.clear();
    traceVersion = view.revision;
    const projectTrace = (route, selected) => trace.path(view, route, scene.scale.z, selected);
    if (redraw && !clean && traces && !bare) {
      traceRedraws++;
      if (selected?.route) projectTrace(selected.route, true);
      else
        for (const r of data.routes) {
          if (r.direction === "outbound" && ["Yellow", "T", "N", "F"].includes(r.line))
            projectTrace(r, false);
        }
    }
    const pinsStart = profiling && performance.now();
    trace.clearStems();

    const occupied = [];
    const items = [...nodes.keys()];
    if (selected) items.unshift(...items.splice(items.indexOf(selected), 1));
    for (const item of items) {
      const pin = nodes.get(item);
      const { button } = pin;
      const [ax, ay, z] = pin.projected ?? view.projectGround(item.at);
      const [dx, dy] =
        stacked() && item.route ? offsets[item.route.line] : item.route && view.zoom > 6 ? [0, -32] : [0, 0];
      // A selected vehicle can still be on the map while the rotated badge
      // would straddle its edge. Move just the badge and keep its leader
      // attached to the projected vehicle.
      const inset = 26;
      const x =
        item === selected && item.route && ax >= 0 && ax <= innerWidth
          ? Math.max(inset, Math.min(innerWidth - inset, ax + dx))
          : ax + dx;
      const y = ay + dy;
      const width = item.route ? 40 : item.name.length * 7 + 28;
      const left = x - width / 2,
        top = y - 15;

      const panel = left < 394 && (top < 80 || top > innerHeight - (selected ? 222 : 170));
      const hidden =
        !showLabels ||
        z > 1 ||
        z < -1 ||
        left < 0 ||
        left + width > innerWidth ||
        top < 0 ||
        top > innerHeight - 48 ||
        panel ||
        (left + width > innerWidth - 76 && top < 340) ||
        occupied.some(([a, b, w]) => left < a + w + 5 && left + width + 5 > a && Math.abs(top - b) < 43);
      if (button.hidden !== hidden) button.hidden = hidden;
      if (hidden) continue;
      if (x !== ax || dy) trace.stem(ax, ay, x - ax, dy, colors[item.route.line]);
      occupied.push([left, top, width]);
      button.classList.toggle("dim", !!selected?.route && item !== selected && !!item.route);

      button.classList.toggle("picked", item === selected);
      const underground = item.level && item.level !== "street";
      button.style.borderStyle = underground ? "dashed" : "";
      if (pin.x !== Math.round(x) || pin.y !== Math.round(y)) {
        pin.x = Math.round(x);
        pin.y = Math.round(y);
        button.style.transform =
          `translate(${pin.x}px, ${pin.y}px) translate(-50%, -50%)` +
          (item.route?.line === "F" ? " rotate(45deg)" : "");
      }
    }
    if (profiling) {
      timings.traceMs = pinsStart - start;
      timings.labelsMs = performance.now() - pinsStart;
      timings.visiblePins = occupied.length;
    }
  }

  // Reprocess the pinned recording on a timer to measure incoming snapshot
  // cost. It is one observation, never advanced to the wall clock.
  if (mode === "incoming" || mode === "soak") recording = await load("recorded");
  let nextPoll = 0,
    failures = 0,
    loading = false;
  // A developer may serve this directory beside an authorized, same-origin
  // snapshot reader. Never proxy, collect credentials or fall back to replay.
  async function receive() {
    loading = true;
    try {
      const response = await fetch("/api/snapshot", { cache: "no-store", signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw Error("HTTP " + response.status);
      const snapshot = await response.json();
      if (!Number.isFinite(snapshot.generatedAt) || !Array.isArray(snapshot.vehicles))
        throw Error("invalid snapshot");
      const oldId = selected?.route && selected.id;
      const result = ingest(data, snapshot, observed, Date.now() / 1000);
      // Retain a selected missing report as stale briefly, never switch
      // to another vehicle when a response is sparse.
      if (oldId && !result.fleet.has(oldId) && Date.now() / 1000 - selected.time < 240) {
        result.fleet.set(oldId, { ...selected, stale: true });
      }
      observed = result.fleet;
      fleet = [...observed.values()];
      advance();
      rebuild();
      if (oldId) {
        const next = observed.get(oldId);
        if (next?.route !== selected.route) stopFollow();
        selected = next;
        if (!selected) select();
      }
      updateSelection();
      search.value = selected?.id ?? "";
      status.textContent =
        "Snapshot " +
        new Date(snapshot.generatedAt * 1000).toISOString() +
        " · " +
        fleet.length +
        " matched · " +
        fleet.filter((v) => v.stale).length +
        " stale";
      failures = 0;
    } catch (error) {
      stopFollow();
      for (const item of fleet) {
        item.stale = true;
        nodes.get(item).button.classList.add("stale");
      }
      updateSelection();
      dirty = true;
      status.textContent = "Snapshot unavailable (" + error.message + "). Last positions stale.";
      failures++;
      if (/HTTP (401|402|403|404)/.test(error.message)) nextPoll = Infinity;
    } finally {
      loading = false;
      nextPoll = Math.max(nextPoll, clock() + Math.min(120, 15 * 2 ** failures));
    }
  }
  const connected = mode === "snapshot";
  if (connected) {
    replaceFleet([]);
    $("source").add(new Option("Snapshot", "Snapshot"));
    $("source").value = "Snapshot";
    $("source").disabled = $("play").hidden = true;
  }
  const setText = (node, text) => {
    if (node.textContent !== text) node.textContent = text;
  };
  let renderedView = -1,
    settleAt = 0;
  let flat = false;
  let near = false;
  let detailStats = { deferred: false, crowns: 0, facades: 0 };
  function frame() {
    const now = clock(),
      dt = Math.min(now - last, 0.25);
    last = now;
    syncMotion();
    if (lost || document.hidden) return;
    sample?.residency?.(view.zoom, now);
    if (connected) {
      if (!loading && now >= nextPoll) void receive();
      const utc = Date.now() / 1000;
      for (const item of fleet)
        if (!item.stale && utc - item.time > 90) {
          item.stale = true;
          nodes.get(item).button.classList.add("stale");
          updateSelection();
          status.textContent = "No recent fix. Older positions marked stale.";
          dirty = true;
        }
    }
    if (recording && now >= incomingAt) {
      observed = ingest(data, recording, observed).fleet;
      ingestions++;
      incomingAt = now + 15;
    }
    // Check for user camera changes before the follow step below. Tracking
    // alone should not keep close-up detail suspended indefinitely.
    if (deferDetail && renderedView !== -1 && renderedView !== view.revision && !view.preset)
      settleAt = now + 0.2;
    if (settleAt && now >= settleAt) {
      settleAt = 0;
      dirty = true;
    }
    // A still map only needs a redraw when content or camera state changes.
    const moving = playing && fleet.length && ($("source").value === "Simulation" || stacked());
    if (dirty) traceVersion = -1;
    if (!dirty && !moving && !following && renderedView === view.revision) return;
    dirty = false;
    if ($("source").value === "Simulation" || stacked()) {
      if (playing) elapsed += dt;
      if (elapsed >= 360) {
        playing = false;
        $("play").textContent = "Restart";
      }
      for (const item of fleet) item.distance = Math.min(item.route.length, item.start + elapsed * 6);
      advance();
    }
    if (following && selected) {
      view.center.lerp(new T.Vector3(selected.at[0], selected.at[1], 0), 1 - Math.exp(-dt * 7));
      view.update();
    }
    // Flatten the massing continuously at overhead scale. Tall roofs must
    // not shift across the streets while riders are navigating flat.
    scene.scale.z = view.heightScale;
    renderedView = view.revision;
    const renderStart = profiling && performance.now();
    near = closeRange(near, view.zoom);
    flat = view.tilt === 0 && !near && (bare || !!layer);
    if (layer) detailStats = layer(view, settings, near, settleAt > 0);
    plan.show(flat, bodies);
    drawFleet(
      fleet.filter((item) => {
        const projected = view.projectGround(item.at);
        nodes.get(item).projected = projected;
        if (flat && item.level !== "street") return false;
        const [x, y, z] = projected;
        const pad = 18 * view.zoom;
        return z >= -1 && z <= 1 && x >= -pad && x <= innerWidth + pad && y >= -pad && y <= innerHeight + pad;
      }),
    );
    renderer.render(scene, view.camera);
    if (profiling) timings.submitMs = performance.now() - renderStart;
    labels();
    setText(document.querySelector("output"), Math.round(view.tilt) + "°");
    if (document.activeElement !== $("tilt")) $("tilt").value = view.tilt;
    setText(
      $("readout"),
      $("source").value === "Recording" && recording
        ? new Date(recording.generatedAt * 1000).toISOString().slice(0, 16).replace("T", " ") + "Z"
        : view.zoom.toFixed(1) + "× · " + Math.round(view.bearing) + "°",
    );
  }
  window.lab = {
    view,
    data,
    get fleet() {
      return fleet;
    },
    get selection() {
      return selected?.id;
    },
    get following() {
      return following;
    },
    restart() {
      elapsed = 0;
      playing = true;
      stopFollow();
      reset();
    },
    followFirst() {
      select(fleet.find((v) => v.route.line === "F"));
      follow();
    },
    stats: () => ({
      calls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      ...(profiling ? { ...timings, flat, near, ...detailStats, traceRedraws } : {}),
      matched: observed.size,
      ingestions,
    }),
    layers(next) {
      dirty = true;
      Object.assign(settings, next);
      traces = next.traces !== false;
      water.visible = next.water;
      showLabels = next.labels;
      if (next.fleet && !fleet.length) simulation();
      if (!next.fleet) replaceFleet([]);
      plan.invalidate();
    },
  };
  if (params.has("reference")) view.reference();
  status.textContent = "";
  frame();
  if (manualClock) {
    window.lab.tick = (dt = 1 / 60) => {
      seconds += dt;
      frame();
      if (lost || document.hidden || view.motion.matches) throw Error("Interrupted or reduced motion");
      return { seconds, textures: renderer.info.memory.textures };
    };
  } else renderer.setAnimationLoop(frame);
  document.body.dataset.ready = "coarse";
  async function detail() {
    try {
      const rows = await load("blocks");
      const trees = dense ? await load("canopies") : [];

      if (comparison && surface !== "proxy") {
        const { surfaces } = await import("./surfaces.mjs");
        sample = await surfaces(renderer, view.pickTerrain, dusk, surface);
        window.lab.material = sample.report;
      }
      layer = detailLayers(map, rows, trees, sample);
      plan.invalidate();
      dirty = true;
      if (!connected && !lost && !stacked()) status.textContent = "";
      document.body.dataset.ready = "detail";
    } catch (e) {
      console.error(e);
      failure("Detail unavailable. Routes still work.", detail);
    }
  }
  if (!bare) requestAnimationFrame(() => requestAnimationFrame(detail));
}
start().catch((error) => {
  console.error(error);
  failure("Map unavailable. Check the local data files and connection.", () => location.reload());
});
