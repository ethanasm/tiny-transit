import * as T from "../node_modules/three/build/three.module.min.js";
import { View, gestures, terrainPicker } from "../camera.mjs";
import { ground, landmarks, vehicles, colors } from "../model.mjs";
import { overview, detailLayers, closeRange } from "../lod.mjs";
import { prepare, crossing, describe } from "../transit.mjs";
import { overlay } from "../trace.mjs";
import { surfaces } from "../surfaces.mjs";
import { service } from "./trip.mjs";
import { collection } from "./assets.mjs";
import { meter } from "./meter.mjs";
import { comparison } from "./compare.mjs";

const $ = (id) => document.getElementById(id);
const text = (el, value) => {
  if (el.textContent !== value) el.textContent = value;
};
const clock = () => performance.now();
async function load(name) {
  const r = await fetch("data/" + name + ".json");
  if (!r.ok) throw Error("Missing " + name);
  return r.json();
}
async function start() {
  const [data, recording, build, blocks, trees, shared] = await Promise.all(
    ["scene", "replay", "build", "blocks", "canopies", "shared"].map(load),
  );
  if (location.hostname === "127.0.0.1" && new URLSearchParams(location.search).has("mac")) {
    $("phone").hidden = false;
    $("phone").onclick = () => {
      $("code").src = "phone.svg";
      $("pair").showModal();
    };
  }
  const canvas = document.querySelector("canvas");
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false });
  if (!gl) throw Error("WebGL 2 unavailable on this browser");
  const memory = meter(gl);
  const renderer = new T.WebGLRenderer({ canvas, context: gl });
  const view = new View({ pitchScale: 1.38 });
  view.pickTerrain = terrainPicker(data.terrain);
  data.routes.forEach(prepare);
  const trip = service(data, recording);
  const f = trip.items.find((v) => v.id === "muni:1052");
  const scene = new T.Scene(),
    map = new T.Group(),
    bodies = new T.Group();
  const sun = new T.DirectionalLight(),
    sky = new T.AmbientLight();
  sun.position.set(0.674, -0.314, 0.669);
  scene.add(sun, sky, map, bodies);
  const water = ground(map, data);
  // Match the approved local anchors even before the detailed mesh arrives.
  for (const [i, entry] of build.catalog.entries()) data.landmarks[i].at = entry.at;
  const proxies = landmarks(map, data.landmarks);
  const drawFleet = vehicles(bodies);
  const plan = overview(scene, map, renderer);
  const trace = overlay();
  let dirty = true,
    lost = false,
    detail,
    sample,
    near = false,
    lastView = -1,
    debug = {},
    selected,
    lastLight;
  const state = {
    time: 26,
    playing: !view.motion.matches,
    night: false,
    textured: true,
    follow: false,
    cross: false,
    running: false,
  };
  const cards = collection(renderer, map, proxies, build.catalog, () => (dirty = true));
  const links = crossing(data.routes).map((v, i) => ({
    ...v,
    id: "level-" + i,
    ...atPoint(v),
    name: ["F · Street", "N · Metro", "Y · BART", "T · Subway"][i],
  }));
  function atPoint(v) {
    const p = v.route.points;
    let i = v.route.distances.findIndex((d) => d >= v.distance);
    const t = (v.distance - v.route.distances[i - 1]) / (v.route.distances[i] - v.route.distances[i - 1]);
    return {
      at: p[i].slice(0, 3).map((x, k) => p[i - 1][k] + (x - p[i - 1][k]) * t),
      level: p[i - 1][3],
      fixed: true,
    };
  }
  const stops = data.stops.filter((s, i, a) => a.findIndex((v) => v.name === s.name) === i);
  const sites = [...data.landmarks, ...stops.filter((s) => s.name !== "Ferry Building")];
  const items = [...trip.items, ...sites, ...links];
  const pins = new Map();
  const label = (v) => v.name || describe(v) + " · " + v.id.split(":")[1];

  for (const v of items) {
    const b = document.createElement("button");
    b.className = "pin";
    const line = v.route?.line;
    b.title = label(v);
    b.setAttribute("aria-label", label(v));
    const span = document.createElement("span");
    span.textContent = v.name || { Yellow: "Y", Red: "R" }[line] || line;
    b.append(span);
    if (line) {
      b.dataset.line = line;
      b.classList.add(v.fixed ? "level" : "train");
      b.style.setProperty("--line", colors[line]);
    }
    b.onclick = () => choose(v, false);
    $("labels").append(b);
    pins.set(v, b);
    if (!v.fixed)
      $("search").add(
        new Option(
          v.route
            ? v.route.line +
              " · " +
              v.id.split(":")[1] +
              " " +
              (v.route.direction === "inbound" ? "in" : "out")
            : v.name,
          v.id,
        ),
      );
  }
  view.sites = sites.map((v) => v.at);
  const settings = { blocks: true, texture: true, canopies: true };
  function paint() {
    if (lastLight === state.night) return;
    lastLight = state.night;
    const n = state.night;
    sun.color.set(n ? "#ffbe8c" : "#fff4dd");
    sun.intensity = n ? 0.76 : 2.15;
    sky.color.set(n ? "#bec8ff" : "#f4f7ff");
    sky.intensity = n ? 1.15 : 1.85;
    renderer.setClearColor(n ? "#353d60" : "#e5edea");
    water.material.color.set(n ? "#305879" : "#75afb9");
    document.body.dataset.night = String(n);
    sample?.lighting(n);
    plan.invalidate();
    dirty = true;
  }
  function controls() {
    $("selection").hidden = !selected;
    $("search").value = selected && !selected.fixed ? selected.id : "";
    text($("name"), selected ? label(selected) + (selected.held ? " · held" : "") : "");
    $("follow").hidden =
      !selected?.knots || selected.knots.length < 2 || selected.held || view.motion.matches;
    text($("follow"), state.follow ? "Exit Follow" : "Follow");
    text($("play"), state.playing ? "Pause" : state.time >= 155 ? "Replay" : "Play");
    text($("light"), state.night ? "Day" : "Dusk");
    text($("look"), state.textured ? "Simple" : "Textured");
    $("test").disabled = view.motion.matches || !sample;
    text(
      $("status"),
      lost
        ? "Graphics interrupted"
        : cards.inventory().errors
          ? "Landmark unavailable · using simple view"
          : !detail
            ? "Loading façades…"
            : !sample
              ? "Textures unavailable · simple buildings"
              : view.motion.matches
                ? "Reduce Motion · flat map"
                : state.cross
                  ? "Street above · dashed lines below ground"
                  : "",
    );
    dirty = true;
  }
  function move(e, n, z, bearing = 0) {
    view.center.set(e, n, 0);
    view.zoom = z;
    view.bearing = bearing;
    view.update();
  }
  function choose(v, focus) {
    if (state.running) return;
    if (v?.future) {
      state.time = v.time - trip.epoch;
      trip.seek(state.time);
    }
    selected = v;
    state.follow = false;
    if (!v?.fixed) state.cross = false;
    if (focus && v)
      move(v.at[0], v.at[1], v === data.landmarks[1] ? 4.8 : Math.max(7, Math.min(13, view.zoom)));
    controls();
  }
  function home() {
    if (state.running) return;
    state.follow = state.cross = false;
    if (selected?.fixed) selected = null;
    view.reset();
    controls();
  }
  function leave() {
    if (state.running) return;
    if (state.follow) {
      state.follow = false;
      controls();
    }
  }
  $("home").onclick = home;
  $("search").onchange = () =>
    choose(
      items.find((i) => i.id === $("search").value),
      true,
    );
  $("clear").onclick = () => choose(null, false);
  $("follow").onclick = () => {
    if (view.motion.matches || !selected?.knots || selected.held) return;
    state.follow = !state.follow;
    if (state.follow) {
      state.playing = true;
      move(...selected.at.slice(0, 2), Math.max(8, view.zoom), view.bearing);
    }
    controls();
  };
  $("play").onclick = () => {
    if (state.time >= 155) {
      seek(0);
      if (selected?.future) choose(null, false);
    }
    const requested = !state.playing;
    syncMotion();
    state.playing = requested;
    controls();
  };
  $("light").onclick = () => {
    state.night = !state.night;
    controls();
  };
  $("look").onclick = () => {
    state.textured = !state.textured;
    controls();
  };
  $("ferry").onclick = () => {
    choose(data.landmarks[0]);
    ferry();
  };
  function ferry() {
    move(1995, 1940, innerWidth < 760 ? 7.6 : 5.6, 18);
  }
  $("tower").onclick = () => {
    choose(data.landmarks[1]);
    move(1707, 1265, innerWidth < 760 ? 6 : 4.6, 180);
  };
  $("streetcar").onclick = () => {
    state.time = 28;
    trip.seek(state.time);
    choose(f);
    move(...f.at.slice(0, 2), 9, 6);
    state.playing = !view.motion.matches;
    controls();
  };
  $("cross").onclick = () => {
    choose(null);
    state.cross = true;
    move(919, 911, 9);
    controls();
  };
  for (const [key, scale, angle] of [
    ["plus", 1.4, 0],
    ["minus", 1 / 1.4, 0],
    ["left", 1, -15],
    ["right", 1, 15],
  ]) {
    $(key).onclick = () => {
      leave();
      const p = [innerWidth / 2, innerHeight / 2];
      view.move(p, p, scale, angle);
    };
  }
  gestures($("surface"), view, leave, home, () => {
    if (selected) choose(null, false);
  });
  function resize() {
    renderer.setSize(innerWidth, innerHeight, false);
    view.update();
    dirty = true;
  }
  addEventListener("resize", resize);
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    lost = true;
    controls();
  });
  canvas.addEventListener("webglcontextrestored", () => {
    lost = false;
    plan.invalidate();
    controls();
  });
  let reduced = view.motion.matches;
  function syncMotion() {
    if (reduced === view.motion.matches) return;
    reduced = view.motion.matches;
    if (reduced) state.playing = state.follow = false;
    view.update();
    controls();
  }
  view.motion.onchange = syncMotion;
  let traces = -1;
  function labels() {
    if (dirty || view.revision !== traces) {
      trace.clear();
      traces = view.revision;
      const active = selected?.route ?? (!state.cross && view.zoom >= 5 ? f.route : null);
      for (const r of data.routes) {
        if (
          r.line !== active?.line &&
          r.direction === "outbound" &&
          ["Yellow", "T", "N", "F"].includes(r.line)
        )
          trace.path(view, r, scene.scale.z, false);
      }
      if (active) trace.path(view, active, scene.scale.z, true);
    }
    trace.clearStems();
    const occupied = [];
    let count = 0;
    const priority = state.cross ? [...links, ...items.filter((v) => !v.fixed)] : items;
    for (const v of selected ? [selected, ...priority.filter((v) => v !== selected)] : priority) {
      const b = pins.get(v);
      if ((v.fixed && !state.cross) || v.future) {
        b.hidden = true;
        continue;
      }
      const [ax, ay, z] = view.projectGround(v.at);
      const focus = v === selected;
      const line = v.route?.line;
      const w = v.fixed ? 98 : line ? 42 : v.name.length * 7 + 30;
      const x0 = v.fixed ? [-60, 60, -60, 60][links.indexOf(v)] : 0;
      const y0 = v.fixed
        ? [-48, -48, 48, 48][links.indexOf(v)]
        : line && view.zoom > 5
          ? -36
          : v === data.landmarks[0] && view.zoom > 4
            ? view.projectGround([v.at[0], v.at[1], v.at[2] + 84])[1] - ay - 32
            : 0;
      const x = Math.round(Math.min(innerWidth - w / 2 - 5, Math.max(w / 2 + 5, ax + x0)));
      const y = Math.round(ay + y0);
      const left = x - w / 2,
        top = y - 17;
      const overlap = occupied.some(
        ([a, t, width]) => left < a + width + 4 && left + w + 4 > a && Math.abs(top - t) < 41,
      );
      const hidden =
        z > 1 ||
        z < -1 ||
        ax < 0 ||
        ax > innerWidth ||
        top < 4 ||
        top > innerHeight - 44 ||
        (left < 401 && (top < 72 || top > innerHeight - (selected ? 240 : 184))) ||
        (left + w > innerWidth - 75 && top < 339) ||
        overlap;
      b.hidden = hidden;
      if (hidden) continue;
      occupied.push([left, top, w]);
      count++;
      if (line && (x0 || y0)) trace.stem(ax, ay, x - ax, y - ay, colors[line]);
      if (line === "F" && !v.fixed && view.zoom >= 5) trace.streetcar(view, v);
      b.classList.toggle("picked", focus);
      if (line) b.style.borderStyle = v.level === "street" ? "solid" : "dashed";
      b.style.transform =
        "translate(" +
        x +
        "px," +
        y +
        "px) translate(-50%,-50%)" +
        (line === "F" && !v.fixed ? " rotate(45deg)" : "");
    }
    return count;
  }
  let loadState = {};
  function render() {
    if (lost || document.hidden) return;
    paint();
    const before = clock();
    near = closeRange(near, view.zoom);
    const flat = view.tilt === 0 && !near;
    scene.scale.z = view.heightScale;
    loadState = cards.update(view, !flat, state.night, state.reserve);
    sample?.residency(state.textured ? view.zoom : 1, before / 1000);
    if (!dirty && !state.playing && !state.running && lastView === view.revision) return;
    lastView = view.revision;
    settings.texture = state.textured && !!sample;
    const stats = detail?.(view, settings, near && !flat, false);
    plan.show(flat && !!detail, bodies);
    drawFleet(trip.items.filter((i) => !i.future && i.level === "street"));
    renderer.render(scene, view.camera);
    const visible = labels();
    debug = {
      flat,
      near,
      pins: visible,
      facades: stats?.shaded || 0,
      selectedVisible: !!selected && !pins.get(selected).hidden,
      triangles: renderer.info.render.triangles,
      calls: renderer.info.render.calls,
      ...renderer.info.memory,
      ...loadState,
      submitMs: clock() - before,
    };
    text($("time"), new Date((trip.epoch + state.time) * 1000).toISOString().slice(11, 19) + " UTC");
    dirty = false;
    return debug;
  }
  function seek(time) {
    const old = selected?.held;
    state.time = time;
    trip.seek(time);
    for (const v of trip.items) {
      const title = label(v);
      if (pins.get(v).title !== title) {
        pins.get(v).title = title;
        pins.get(v).setAttribute("aria-label", title);
      }
    }
    if (old !== selected?.held) {
      if (selected.held) state.follow = false;
      controls();
    }
    if (selected?.route && selected.level !== selected._level) {
      selected._level = selected.level;
      controls();
    }
  }
  let last = clock();
  function loop() {
    syncMotion();
    const now = clock(),
      dt = Math.min(0.25, (now - last) / 1000);
    last = now;
    if (document.hidden || state.running || lost) return;
    if (state.playing) {
      seek(Math.min(155, state.time + dt * 2));
      if (state.time >= 155) {
        state.playing = false;
        controls();
      }
    }
    if (state.follow && selected) {
      view.center.lerp(new T.Vector3(selected.at[0], selected.at[1], 0), 1 - Math.exp(-dt * 7));
      view.update();
    }
    render();
  }
  view.reset();
  resize();
  trip.seek(state.time);
  if (!view.motion.matches) ferry();
  controls();
  render();
  renderer.setAnimationLoop(loop);
  try {
    sample = await surfaces(renderer, view.pickTerrain, true, "fast");
    sample.lighting(state.night);
  } catch (e) {
    console.warn(e.message);
  }
  detail = detailLayers(map, [...blocks, ...shared], trees, sample);
  plan.invalidate();
  controls();
  const api = {
    view,
    state,
    trip,
    build,
    cards,
    gl,
    memory,
    sample,
    renderer,
    move,
    seek,
    render,
    controls,
    select(v) {
      selected = v;
      controls();
    },
    get selected() {
      return selected;
    },
    get lost() {
      return lost;
    },
    get stats() {
      return debug;
    },
    get links() {
      return links;
    },
  };
  window.pilot = api;
  comparison(api);
  document.body.dataset.ready = "yes";
}
start().catch((e) => {
  console.error(e);
  $("status").textContent = e.message;
});
