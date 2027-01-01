import test from "node:test";
import assert from "node:assert/strict";
import scene from "./data/scene.json" with { type: "json" };
import sample from "./data/recorded.json" with { type: "json" };
import { prepare, position, ingest, simulated } from "./transit.mjs";
import * as T from "./node_modules/three/build/three.module.min.js";
import { closeRange, detailLayers, retainDetail } from "./lod.mjs";
import { View, pitch, terrainPicker } from "./camera.mjs";

scene.routes.forEach(prepare);
const route = (id) => scene.routes.find((r) => r.id === id);
const at = (id, d) => position(route(id + "-outbound"), d);
const close = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol, a + " differs from " + b);

test("F goes SE, SW via Don Chee Way, NW up Steuart, then SW on Market", () => {
  for (const [s, heading] of [
    [700, 137],
    [764, 225],
    [865, 316],
    [980, 225],
  ]) {
    close(at("F", s).heading, heading, 2);
    assert.equal(at("F", s).level, "street");
  }
  close(at("14", 0).heading, 134, 2);
  close(at("14", 28).heading, 226, 2);
});

test("N descends through a portal, without switching to F or BART", () => {
  assert.equal(at("N", 165).level, "street");
  assert.equal(at("N", 330).level, "portal");
  assert.equal(at("N", 780).level, "metro");
  assert.ok(at("N", 780).at[2] < 0);
  assert.ok(at("Yellow", 540).at[2] < at("N", 780).at[2]);
  for (const { route } of simulated(scene.routes, true)) {
    assert.deepEqual(position(route, route.length + 300).at, route.points.at(-1).slice(0, 3));
  }
});

test("recorded original positions are direction-specific, estimates stay estimates", () => {
  const { fleet, rejected } = ingest(scene, sample);
  assert.equal(fleet.size, 11);
  assert.equal(rejected.unmatched, 49);
  assert.equal(rejected.stale, 0);
  const matches = [...fleet.values()];
  assert.equal(matches.filter((v) => v.source === "estimated").length, 2);
  assert.ok(matches.every((v) => v.error < 9));
  for (const fix of matches) {
    const raw = sample.vehicles.find((v) => v.id === fix.id);
    assert.equal(fix.time, raw.fixTime);
    assert.equal(fix.route.line, raw.line);
    assert.equal(fix.route.direction, raw.direction);
  }
});

test("sparse, stale, reversed, duplicate and reconnect reports", () => {
  const fix = { agency: "muni", line: "F", direction: "outbound", id: "test", source: "gps" };
  const report = (metres, fixTime) => {
    const [x, y] = at("F", metres).at;
    return {
      ...fix,
      fixTime,
      lon: scene.origin[1] + x / scene.scale[0],
      lat: scene.origin[0] + y / scene.scale[1],
    };
  };
  const snapshot = (...vehicles) => ({ generatedAt: 1000, vehicles });
  const { fleet } = ingest(scene, snapshot(report(800, 995), report(780, 990)));
  close(fleet.get("test").distance, 800);
  const earlier = ingest(scene, snapshot(report(650, 996)), fleet);
  assert.equal(earlier.rejected.older, 1);
  close(earlier.fleet.get("test").distance, 800);
  const stale = ingest(scene, snapshot(report(800, 995)), fleet, 1100);
  assert.ok(stale.fleet.get("test").stale);
  const resume = ingest(scene, snapshot(report(885, 1105)), stale.fleet, 1110);
  assert.equal(resume.fleet.get("test").stale, false);
  close(resume.fleet.get("test").distance, 885);
  const sparse = ingest(
    scene,
    snapshot({ ...fix, x: 1200, y: 1200 }, { ...report(700, 997), direction: null }),
  );
  assert.equal(sparse.fleet.size, 0);
});

test("zoom drives tilt and pointer anchors survive reversals, tilt and orbit", () => {
  globalThis.matchMedia = () => ({ matches: false });
  for (const [w, h] of [
    [390, 844],
    [1366, 768],
    [820, 1180],
  ]) {
    globalThis.innerWidth = w;
    globalThis.innerHeight = h;
    const view = new View();
    view.reset();
    const p = [w * 0.62, h * 0.46];
    const anchor = view.anchor(...p);
    const check = () => {
      const [x, y] = view.project(anchor.toArray());
      close(x, p[0]);
      close(y, p[1]);
    };
    for (const peak of [46, 28]) {
      view.maximum = peak;
      close(pitch(1.9, peak), 0);
      close(pitch(24 ** 0.5975, peak), peak / 2);
      close(pitch(24, peak), peak);
      for (const z of [1, 2.01, 1.99, 2.01, 3.99, 4.01, 3.99, 8, 12, 24, 12, 8, 4, 2, 1]) {
        view.move(p, p, z / view.zoom);
        close(view.tilt, pitch(z, peak));
        check();
      }
    }
    view.manual = true;
    for (const t of [0, 30, 60]) {
      view.tilt = t;
      view.update();
      const center = view.anchor(...p);
      for (let k = 0; k < 24; k++) view.move(p, p, 1, 15);
      close(view.bearing, 0);
      close(view.tilt, t);
      assert.ok(center.distanceTo(view.anchor(...p)) < 0.001);
    }
    view.reset();
    view.motion.matches = true;
    view.move(p, p, 8);
    assert.equal(view.tilt, 0);
    view.reference();
    view.camera.position.toArray().forEach((n, i) => close(n, [2490, 2245, 605][i]));
  }
});

test("an overlap keeps its segment, level and selection key through refresh", async () => {
  const { crossing } = await import("./transit.mjs");
  const reports = crossing(scene.routes).map((item) => {
    const {
      at: [x, y],
    } = position(item.route, item.distance);
    return {
      id: item.id,
      agency: item.route.line === "Yellow" ? "bart" : "muni",
      line: item.route.line,
      direction: item.route.direction,
      lat: scene.origin[0] + y / scene.scale[1],
      lon: scene.origin[1] + x / scene.scale[0],
      fixTime: 100,
      source: "gps",
    };
  });
  let last = new Map();
  for (const now of [100, 200, 201]) {
    const vehicles = reports.map((r) => ({ ...r, fixTime: now === 200 ? 100 : now }));
    last = ingest(scene, { generatedAt: now, vehicles }, last).fleet;
    assert.equal(last.size, 4);
    for (const [i, id] of ["F-outbound", "N-outbound", "Yellow-outbound", "T-outbound"].entries()) {
      const fix = last.get(id);
      assert.equal(fix.route.id, id);
      assert.equal(fix.stale, now === 200);
      assert.equal(position(fix.route, fix.distance).level, ["street", "metro", "bart", "central"][i]);
    }
  }
});

test("equal-time fixes never move a vehicle, switch tracks or revive stale data", () => {
  function fix(line, distance, fixTime, direction = "outbound") {
    const [x, y] = position(route(line + "-" + direction), distance).at;
    return {
      id: "one",
      agency: "muni",
      line,
      direction,
      fixTime,
      source: "gps",
      lon: scene.origin[1] + x / scene.scale[0],
      lat: scene.origin[0] + y / scene.scale[1],
    };
  }
  const read = (previous, ...vehicles) => ingest(scene, { generatedAt: 1001, vehicles }, previous);
  const first = fix("F", 800, 1000);
  const state = read(undefined, first).fleet;
  const same = read(state, first, first);
  assert.equal(same.rejected.conflicts, 0);
  assert.deepEqual(same.fleet, state);
  for (const other of [fix("F", 900, 1000), fix("F", 800, 1000, "inbound"), fix("N", 780, 1000)]) {
    for (const check of [read(state, other), read(undefined, first, other)]) {
      assert.deepEqual(check.fleet, state);
      assert.equal(check.rejected.conflicts, 1);
    }
  }
  assert.deepEqual(read(state, fix("F", 900, 999)).fleet, state);
  const stale = ingest(scene, { generatedAt: 1100, vehicles: [first] }, state).fleet;
  assert.equal(read(stale, first).fleet.get("one").stale, true);
  close(read(state, fix("F", 900, 1001)).fleet.get("one").distance, 900);
  const next = read(state, fix("N", 165, 1001)).fleet;
  const level = (f) => position(f.route, f.distance).level;
  assert.equal(level(next.get("one")), "street");
  assert.equal(level(read(next, fix("N", 780, 1001)).fleet.get("one")), "street");
  assert.equal(level(read(next, fix("N", 780, 1002)).fleet.get("one")), "metro");
});

test("the Steuart bends turn continuously through the former collision sites", () => {
  for (const [direction, distance] of [
    ["outbound", 821.5],
    ["inbound", 1698.6],
  ]) {
    const r = route("F-" + direction);
    let last = position(r, distance - 60).heading,
      peak = 0;
    for (let i = -599; i <= 600; i++) {
      const angle = position(r, distance + i / 10).heading;
      peak = Math.max(peak, Math.abs(((angle - last + 540) % 360) - 180));
      last = angle;
    }
    assert.ok(peak < 2, direction + " changed by " + peak + " degrees in 10 cm");
  }
});

test("N surface, portal and tunnel traces follow the directed vehicle level", async () => {
  const { dashFor } = await import("./trace.mjs");
  for (const [direction, distances] of [
    ["outbound", [165, 330, 780]],
    ["inbound", [2200, 2020, 1600]],
  ]) {
    const r = route("N-" + direction);
    assert.deepEqual(
      distances.map((d) => dashFor(position(r, d).level)),
      [[], [2, 4], [6, 4]],
    );
  }
});

test("close detail resists zoom reversals and keeps resident cells during gestures", () => {
  for (const start of [true, false]) {
    let near = start;
    for (let i = 0; i < 26; i++) {
      near = closeRange(near, i % 2 ? 3.99 : 4.01);
      assert.equal(near, start);
    }
  }
  assert.equal(closeRange(false, 4.4), true);
  assert.equal(closeRange(true, 3.6), false);
  assert.equal(retainDetail(false, 419, true), false);
  assert.equal(retainDetail(false, 419, false), true);
  assert.equal(retainDetail(true, 421, true), true);
  assert.equal(retainDetail(false, 421, false), false);
  assert.equal(retainDetail(true, 510, false), false);
});

test("zoom and orbit retain real survey points through flattening, grade changes and water", () => {
  globalThis.matchMedia = () => ({ matches: false });
  const pick = terrainPicker(scene.terrain);
  // Centroids on the actual triangles at Market & 3rd and the Ferry Building.
  const controls = [
    [
      [1160, 1120, 13.1],
      [1120, 1120, 13.92],
      [1120, 1160, 14.19],
    ],
    [
      [1960, 1920, 3],
      [2000, 1920, 2.85],
      [2000, 1880, 3],
    ],
  ].map((triangle) => [0, 1, 2].map((i) => triangle.reduce((total, p) => total + p[i], 0) / 3));
  controls.push([2320, 2290, 0]);
  for (const [w, h] of [
    [390, 844],
    [1366, 768],
  ]) {
    globalThis.innerWidth = w;
    globalThis.innerHeight = h;
    const v = new View();
    v.pickTerrain = pick;
    for (const point of controls) {
      v.reset();
      v.center.set(point[0] - 24, point[1] + 57, 0);
      v.update();
      let from = v.projectGround(point).slice(0, 2);
      const start = from;
      for (const [zoom, orbit] of [
        [1, 0],
        [3, 0],
        [5, 20],
        [8, 10],
        [12, 0],
        [24, 0],
        [12, 0],
        [8, -10],
        [5, -20],
        [3, 0],
        [1, 0],
      ]) {
        const to = [start[0] + zoom - 1, start[1] - zoom + 1];
        v.move(from, to, zoom / v.zoom, orbit);
        const p = v.anchor(...to).toArray();
        p.forEach((value, k) => close(value, point[k]));
        const [x, y, z] = point;
        const scale = 0.04 + 0.96 * Math.min(1, v.tilt / 24);
        const [px, py] = v.project([x, y, z * scale]);
        close(px, to[0]);
        close(py, to[1]);
        close(v.center.z, 0);
        from = to;
      }
    }
  }
});

test("a partial tile keeps complete buildings and restores every roof for the overview", () => {
  const map = new T.Group();
  const rows = [0, 40].map((x, i) => ({
    id: String(i),
    rings: [
      [
        [x, 0],
        [x + 20, 0],
        [x + 20, 20],
        [x, 20],
      ],
    ],
    base: 10,
    top: 80,
  }));
  const update = detailLayers(map, rows, []);
  const mesh = map.children[0].children[0];
  const { geometry } = mesh;
  const view = { center: new T.Vector3(), revision: 0, tilt: 20, heightScale: 1 };
  function draw(x, z = 100) {
    // Look down into a 10 m wide strip, with the far plane 95 m below.
    view.projection = new T.Matrix4()
      .makeOrthographic(x, x + 10, 15, 5, 1, 95)
      .multiply(new T.Matrix4().makeTranslation(0, 0, -z));
    view.revision++;
    update(view, { blocks: true }, true, false);
    return Array.from(geometry.index.array.slice(0, geometry.drawRange.count));
  }
  const left = draw(19);
  assert.equal(left.length, 30); // two roof triangles, eight walls
  assert.ok(left.every((i) => geometry.attributes.position.getX(i) <= 20));
  const version = geometry.index.version;
  assert.deepEqual(draw(18), left);
  assert.equal(geometry.index.version, version);
  const right = draw(38);
  assert.equal(right.length, 30);
  assert.ok(right.every((i) => geometry.attributes.position.getX(i) >= 40));
  assert.deepEqual(draw(61), []);
  assert.equal(mesh.visible, false);
  assert.deepEqual(draw(19, 150), left); // roof still in view
  view.heightScale = 0.5;
  assert.deepEqual(draw(19, 150), []);
  view.tilt = 0;
  assert.deepEqual(
    draw(61),
    Array.from({ length: 12 }, (_, i) => i),
  );
  assert.equal(mesh.visible, true);
  view.tilt = 20;
  assert.deepEqual(draw(19), left);
});
