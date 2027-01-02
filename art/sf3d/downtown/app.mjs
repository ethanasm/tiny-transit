import { neighborhood } from "./neighborhood.mjs";
import { makeDetail } from "./detail.mjs";
import * as T from "../node_modules/three/build/three.module.min.js";
import { View, gestures, terrainPicker } from "../camera.mjs";
import { ground, landmarks, colors } from "../model.mjs";
import { closeRange } from "../lod.mjs";
import { prepare, crossing, describe } from "../transit.mjs";
import { overlay } from "../trace.mjs";
import { surfaces } from "../surfaces.mjs";
import { recording as service, provenance, advance } from "./service.mjs";
import { fleet, railway } from "./fleet.mjs";
import { surround, reveal, overview } from "./city.mjs";
import { collection } from "./assets.mjs";
import { meter } from "../pilot/meter.mjs";
import { section } from "./section.mjs";

const $ = (id) => document.getElementById(id);
const text = (el, value) => {
  if (el.textContent !== value) el.textContent = value;
};
const inHost = window.parent !== window;
function fallback() {
  document.body.dataset.ready = "flat";
  $("fallback").hidden = false;
  for (const el of document.querySelectorAll("main > :not(#fallback)")) el.hidden = true;
  if (inHost) parent.postMessage("downtown-unavailable", location.origin);
}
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
  $("streetcar").disabled = !f;
  $("train").disabled = !trip.items.some((v) => v.id === "muni:2194" && !v.stale && v.knots.length > 1);
  if (!trip.items.length) text($("source"), "Recording · no usable positions");
  const scene = new T.Scene(),
    map = new T.Group(),
    bodies = new T.Group();
  const sun = new T.DirectionalLight(),
    sky = new T.AmbientLight();
  sun.position.set(0.674, -0.314, 0.669);
  scene.add(sun, sky, map, bodies);
  const architecture = new T.Group();
  map.add(architecture);
  const compress = reveal(architecture);
  const water = ground(map, data);
  water.scale.setScalar(1920 / 1680);
  water.position.set(1440, 1480, 0);
  const city = await surround(scene, data, () => {
    dirty = true;
  });
  // Match the approved local anchors even before the detailed mesh arrives.
  for (const [i, entry] of build.catalog.entries()) data.landmarks[i].at = entry.at;
  const proxies = landmarks(architecture, data.landmarks);
  const rail = railway(build.fleet);
  const drawFleet = fleet(bodies, build.fleet, rail);
  const plan = overview(scene, map, renderer);
  const trace = overlay();
  const cut = section(
    view,
    renderer,
    await load("stations"),
    trip,
    data,
    rail,
    () => {
      dirty = true;
    },
    choose,
  );
  let requested = false,
    loadingFinish = false;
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
    constrained: false,
  };
  const cards = collection(renderer, architecture, proxies, build.catalog, () => (dirty = true));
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
    b.onclick = () => choose(v, !!cut.find(v) || Boolean(v.route && !v.fixed && v.level !== "street"));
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
    city.lighting(n);
    plan.invalidate();
    dirty = true;
  }
  function controls() {
    cut.select(selected);
    $("play").disabled = view.motion.matches;
    $("selection").hidden = !selected;
    $("search").value = selected && !selected.fixed ? selected.id : "";
    text($("name"), selected ? label(selected) + (selected.held ? " · held" : "") : "");
    $("follow").hidden =
      !selected?.knots || selected.knots.length < 2 || selected.held || view.motion.matches;
    text($("follow"), state.follow ? "Exit Follow" : "Follow");
    text($("play"), state.playing ? "Pause" : state.time >= 155 ? "Replay" : "Play");
    text($("light"), state.night ? "Day" : "Dusk");
    $("fix").hidden = !selected?.knots;
    if (selected?.knots) {
      const last = selected.held ? selected.knots.at(-1).time : selected.time;
      text($("fix"), provenance(selected) + " · " + pacific.format(last * 1000) + " PT · single symbol");
    }
    text(
      $("status"),
      lost
        ? "Graphics interrupted"
        : cards.inventory().errors
          ? "Landmark unavailable · using simple view"
          : !detail
            ? "Loading façades…"
            : requested && !sample && !loadingFinish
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
  function choose(v, focus, level) {
    if (v?.future) {
      state.time = v.time - trip.epoch;
      trip.seek(state.time);
    }
    selected = v;
    $("accessInfo").open = false;
    state.follow = false;
    if (!v?.fixed) state.cross = false;
    const target = level ? cut.platform(v, level) : v;
    if (focus && v && (cut.find(v) || (v.route && v.level !== "street")))
      move(
        target.at[0],
        target.at[1] - (innerWidth < 760 && !v.route ? 38 : 0),
        v.route ? 36 : innerWidth < 760 ? 6.5 : 7.5,
      );
    else if (focus && v)
      move(v.at[0], v.at[1], v === data.landmarks[1] ? 4.8 : Math.max(7, Math.min(13, view.zoom)));
    cut.select(selected, level, true);
    controls();
  }
  function home() {
    $("accessInfo").open = false;

    state.follow = state.cross = false;
    selected = null;
    view.reset();
    controls();
  }
  let until = 0;
  function leave() {
    until = clock() + 140;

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
    if (view.motion.matches) return;
    const playNow = !state.playing;
    syncMotion();
    state.playing = playNow;
    controls();
  };
  $("light").onclick = () => {
    state.night = !state.night;
    controls();
  };
  $("ferry").onclick = () => {
    choose(data.landmarks[0]);
    ferry();
  };
  function ferry() {
    move(1995, 1940, innerWidth < 760 ? 7.6 : 5.6, 18);
  }
  $("station").onclick = () =>
    choose(
      stops.find((s) => s.name === "Embarcadero"),
      true,
    );
  $("train").onclick = () => {
    seek(5);
    choose(
      trip.items.find((v) => v.id === "muni:2194"),
      true,
    );
    state.follow = state.playing = !view.motion.matches;
    controls();
  };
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
  addEventListener("keydown", (e) => {
    if (e.target.matches("select,input,summary") || e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.key === "Escape") choose(null, false);
    if (e.key === "/") {
      e.preventDefault();
      $("search").focus();
    }
    const offset = { w: [0, 72], s: [0, -72], a: [72, 0], d: [-72, 0] }[e.key];
    if (offset) {
      leave();
      view.move([innerWidth / 2, innerHeight / 2], [innerWidth / 2 + offset[0], innerHeight / 2 + offset[1]]);
    }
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
    renderer.setAnimationLoop(null);
    fallback();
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
  let traces = -1,
    uiTop;
  const offsets = new Map();
  function labels() {
    const portal = selected?.level === "portal" && cut.open && !view.motion.matches;
    const opacity = portal ? String(1 - cut.strength) : "";
    if ($("trace").style.opacity !== opacity) $("trace").style.opacity = opacity;
    if (dirty || view.revision !== traces) {
      trace.clear();
      traces = view.revision;
      const active =
        cut.open && !portal ? null : (selected?.route ?? (!state.cross && view.zoom >= 5 ? f?.route : null));
      if (!cut.open || portal || view.motion.matches)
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
    const occupied = cut.annotate();
    // Place the selected train first. Reserve its full projection even if
    // the badge falls behind a control or the car is only partly on screen.
    const reserve = selected?.route?.line === "N" ? rail.bounds(selected, view) : null;
    if (!reserve) offsets.clear();
    if (dirty || uiTop == null) uiTop = document.querySelector("section").getBoundingClientRect().top;
    let count = 0;
    const priority = state.cross ? [...links, ...items.filter((v) => !v.fixed)] : items;
    for (const v of selected ? [selected, ...priority.filter((v) => v !== selected)] : priority) {
      const b = pins.get(v);
      if (
        (v.fixed && !state.cross) ||
        v.future ||
        (cut.open &&
          (v.name || (v.level === "portal" ? "metro" : v.level) !== cut.level || (v.held && selected !== v)))
      ) {
        b.hidden = true;
        continue;
      }
      const [ax, ay, z] = view.projectGround(v.at);
      const focus = v === selected;
      const line = v.route?.line;
      const w = v.fixed ? 98 : line ? 42 : v.name.length * 7 + 30;
      const badge = focus && line === "N" ? rail.badge(v, view) : null;
      const x0 = badge
        ? badge[0]
        : (cut.open || (v.route?.line === "N" && view.zoom >= 5)) && line
          ? -42
          : v.fixed
            ? [-60, 60, -60, 60][links.indexOf(v)]
            : 0;
      const y0 = badge
        ? badge[1]
        : v.fixed
          ? [-48, -48, 48, 48][links.indexOf(v)]
          : line && view.zoom > 5
            ? cut.open || v.route?.line === "N"
              ? -64
              : -36
            : v === data.landmarks[0] && view.zoom > 4
              ? view.projectGround([v.at[0], v.at[1], v.at[2] + 84])[1] - ay - 32
              : 0;
      const x = Math.round(Math.min(innerWidth - w / 2 - 5, Math.max(w / 2 + 5, ax + x0)));
      const left = x - w / 2;
      let y = Math.round(ay + y0);
      const unavailable = (cy) => {
        const top = cy - 17;
        return (
          top < 4 ||
          top > innerHeight - 44 ||
          (left < 401 && (top < 72 || top > uiTop - 42)) ||
          (left + w > innerWidth - 75 && top < 339) ||
          occupied.some(([a, t, width]) => left < a + width + 4 && left + w + 4 > a && Math.abs(top - t) < 41)
        );
      };
      let hidden = z > 1 || z < -1 || ax < 0 || ax > innerWidth || ay < 0 || ay > innerHeight;
      let stem;
      if (reserve && !focus && !hidden) {
        const { top, bottom, right, left: edge } = reserve;
        // Keep a chosen side until there is room to return to the anchor.
        const previous = offsets.get(v);
        const gap = previous ? 15 : 7;
        if (left < right + gap && left + w > edge - gap && y + 35 > top - gap && y - 35 < bottom + gap) {
          if (!v.name) hidden = true;
          else {
            const above = Math.floor(top - 42),
              below = Math.ceil(bottom + 42);
            const prefer = previous ?? (y - top < bottom - y ? -1 : 1);
            const side = [prefer, -prefer].find((dir) => {
              const cy = dir < 0 ? above : below;
              return Math.abs(cy - ay) <= 174 && !unavailable(cy);
            });
            if (side) {
              offsets.set(v, side);
              y = side < 0 ? above : below;
              // Clip the displaced label's line to the outside of the
              // reservation. Never draw a new line across the roof.
              stem = side < 0 ? Math.min(ay, top - 6) : Math.max(ay, bottom + 6);
            } else hidden = true;
          }
        } else offsets.delete(v);
      } else offsets.delete(v);
      hidden ||= unavailable(y);
      b.hidden = hidden;
      if (hidden) continue;
      occupied.push([left, y - 17, w]);
      count++;
      if (focus && reserve) {
        reserve.left = Math.min(reserve.left, ax, x - 22);
        reserve.right = Math.max(reserve.right, ax, x + 22);
        reserve.top = Math.min(reserve.top, ay, y - 22);
        reserve.bottom = Math.max(reserve.bottom, ay, y + 22);
      }
      if (stem !== undefined) trace.stem(x, stem, 0, y - stem, state.night ? "#fffcf1" : "#215961");
      if (line && (x0 || y0)) trace.stem(ax, ay, x - ax, y - ay, colors[line]);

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
  const pacific = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
  function render() {
    if (lost || document.hidden) return;
    paint();
    const before = clock();
    near = closeRange(near, view.zoom);
    if (detail && view.zoom >= 3 && !view.motion.matches && clock() >= until) void loadFinish();
    const beforeCut = cut.open;
    cut.prepareView(selected);
    if (beforeCut !== cut.open) dirty = true;
    const flat = view.tilt === 0 && !near;
    scene.scale.z = view.heightScale;
    city.update(view, before);
    const oldSerial = loadState.serial;
    loadState = cards.update(view, !flat, state.night);
    if (loadState.serial !== oldSerial) controls();
    sample?.residency(state.textured ? view.zoom : 1, before / 1000);
    if (!dirty && !state.playing && lastView === view.revision) return;
    const moved = lastView !== view.revision;
    lastView = view.revision;
    const gesture = clock() < until;
    settings.canopies = !state.constrained && !gesture && !cut.open;
    settings.texture = !!sample && !(gesture && state.constrained);
    const stats =
      detail && (dirty || moved)
        ? detail(view, settings, near && !flat, gesture)
        : { shaded: debug.facades, crowns: debug.crowns };
    compress(view, cut.strength, dirty || moved);
    plan.show(flat && !!detail, bodies, view.zoom);
    drawFleet(
      trip.items.filter((i) => !i.future && i.level === "street"),
      view,
    );
    renderer.render(scene, view.camera);
    const sceneTris = renderer.info.render.triangles,
      sceneCalls = renderer.info.render.calls;
    cut.render(selected);
    const visible = labels();
    debug = {
      flat,
      near,
      contextTiles: city.resident,
      overviewWeight: plan.weight,
      crowns: stats?.crowns ?? 0,
      constrained: state.constrained,
      section: cut.window ?? null,
      pins: visible,
      facades: stats?.shaded || 0,
      selectedVisible: !!selected && !pins.get(selected).hidden,
      triangles: sceneTris + (cut.window ? renderer.info.render.triangles : 0),
      calls: sceneCalls + (cut.window ? renderer.info.render.calls : 0),
      ...renderer.info.memory,
      ...loadState,
      submitMs: clock() - before,
    };
    text($("time"), pacific.format((trip.epoch + state.time) * 1000) + " PT");
    dirty = false;
    return debug;
  }
  function seek(time) {
    const old = selected?.held;
    const prior = selected?.knots && provenance(selected);
    state.time = time;
    trip.seek(time);
    for (const v of trip.items) {
      const title = label(v) + " · " + provenance(v);
      if (pins.get(v).title !== title) {
        pins.get(v).title = title;
        pins.get(v).setAttribute("aria-label", title);
      }
    }
    if (old !== selected?.held || (selected?.knots && prior !== provenance(selected))) {
      if (selected.held) state.follow = false;
      controls();
    }
    if (selected?.route && selected.level !== selected._level) {
      selected._level = selected.level;
      controls();
    }
  }
  let last = clock(),
    slow = 0,
    fast = 0,
    wasMoving = false;
  document.addEventListener("visibilitychange", () => {
    last = clock();
    dirty = true;
  });
  function budget(ms) {
    if (ms > 24) {
      slow++;
      fast = 0;
    } else if (ms < 19) {
      fast++;
      slow = 0;
    }
    if (!state.constrained && slow >= 10) {
      state.constrained = true;
      dirty = true;
    }
    if (state.constrained && fast >= 90) {
      state.constrained = false;
      dirty = true;
    }
  }
  function loop() {
    syncMotion();
    const now = clock(),
      dt = Math.max(0, (now - last) / 1000);
    last = now;
    if (document.hidden || lost) return;
    const moving = now < until;
    if (moving !== wasMoving) {
      dirty = true;
      wasMoving = moving;
    }
    if (state.playing || moving) budget(dt * 1000);
    if (state.playing) {
      seek(advance(state.time, dt));
      if (state.time >= 155) {
        state.follow = false;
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

  controls();
  render();
  renderer.setAnimationLoop(loop);

  async function loadFinish() {
    if (requested) return;
    requested = loadingFinish = true;
    try {
      const base = await surfaces(renderer, view.pickTerrain, true, "fast");
      try {
        sample = await neighborhood(base, renderer);
      } catch (error) {
        console.warn(error.message);
        sample = base;
      }
      sample.lighting(state.night);
    } catch (e) {
      console.warn(e.message);
    }
    loadingFinish = false;
    if (sample) {
      // Supply the atlas to the existing batches without duplicating geometry.
      detail.attach(sample);
    }
    controls();
  }
  detail = makeDetail(architecture, [...blocks, ...shared], trees);
  plan.invalidate();
  controls();
  const api = {
    view,
    cut,
    state,
    trip,
    build,
    cards,
    gl,
    memory,
    get sample() {
      return sample;
    },
    renderer,
    rail,
    move,
    seek,
    render,
    controls,
    select(v) {
      selected = v;
      $("accessInfo").open = false;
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
  if (location.hostname === "127.0.0.1" && location.search.includes("qa=1")) window.downtown = api;
  if (inHost) {
    addEventListener("message", (e) => {
      if (e.source === parent && e.origin === location.origin && e.data?.type === "downtown-outages")
        cut.setOutages(e.data.outages);
    });
    parent.postMessage("downtown-ready", location.origin);
  }

  document.body.dataset.ready = "yes";
}
start().catch((e) => {
  console.error(e);
  fallback();
});
