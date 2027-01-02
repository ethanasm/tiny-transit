import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepare, match, position } from "../transit.mjs";
import { recording, provenance, advance } from "./service.mjs";
import { windowFor } from "./section.mjs";
import { terrainPicker } from "../camera.mjs";
import { Ray, Vector3 } from "../node_modules/three/build/three.module.min.js";
const read = (k) => JSON.parse(readFileSync(process.argv[2] + "/data/" + k + ".json"));
const scene = read("scene"),
  source = read("replay"),
  stations = read("stations");
scene.routes.forEach(prepare);
test("source counts, classes and landing coverage", () => {
  const doors = stations.flatMap((s) => s.doors);
  assert.equal(doors.length, 26);
  const pick = terrainPicker(scene.terrain);
  assert.deepEqual(
    ["Escalator and stairs", "Stairs", "Elevator", "Entrance"].map(
      (k) => doors.filter((e) => e.kind === k).length,
    ),
    [18, 3, 4, 1],
  );
  assert.equal(doors.filter((e) => e.landing).length, 21);
  for (const [x, y, z] of [
    ...stations.flatMap((s) => s.ring),
    ...doors.flatMap((e) => [e.at, e.landing].filter(Boolean)),
  ]) {
    const hit = pick(new Ray(new Vector3(x, y, 500), new Vector3(0, 0, -1)), 1, new Vector3(x, y, 0));
    assert.ok(hit.z > 0 && Math.abs(hit.z - z) < 4);
  }
});
test("12 unambiguous observations and directed line registration", () => {
  const trip = recording(scene, source);
  assert.equal(trip.items.length, 12);
  let n = 0,
    worst = 0,
    portalGap = 0;
  for (let t = 0; t <= 155; t++) {
    trip.seek(t);
    for (const v of trip.items) {
      if (v.future || v.level === "street") continue;
      const r = scene.routes.find(
        (r) =>
          r.line === { metro: "N", portal: "N", central: "T", bart: "Yellow" }[v.level] &&
          r.direction === "outbound",
      );
      assert.ok(r, v.id + " " + v.level + " " + t);
      const segment = windowFor(r, v.at, v.level === "portal" ? "metro" : v.level);
      assert.ok(segment && segment.route.length <= 384.01);
      const error = match(segment.route, ...v.at).error;
      const own = windowFor(v.route, v.at, v.level === "portal" ? "metro" : v.level);
      assert.ok(match(own.route, ...v.at).error < 1e-6);
      if (v.level === "portal") {
        portalGap = Math.max(portalGap, error);
        assert.ok(error < 0.5);
      } else {
        worst = Math.max(worst, error);
        assert.ok(error < 0.15);
      }
      assert.equal(position(v.route, v.distance).level, v.level);
      n++;
    }
  }
  console.log("underground samples", n, "max shared bore gap m", worst, "opposite portal gap m", portalGap);
});
test("duplicate ID, stale feed, unassigned and missing predictions", () => {
  const clone = () => structuredClone(source);
  const first = recording(scene, source).items[0];
  assert.equal(first.id, "muni:1052");
  const d = clone();
  d.vehicles.push({ ...d.vehicles.find((v) => v.id === first.id), direction: null });
  assert.ok(!recording(scene, d).items.some((v) => v.id === first.id));
  const stale = recording(scene, source, source.generatedAt + 120);
  stale.seek(50);
  assert.ok(stale.items.every((v) => v.held && v.stale && v.distance === v.knots[0].distance));
  const gap = clone();
  gap.trips = [];
  const last = recording(scene, gap);
  last.seek(120);
  assert.ok(last.items.every((v) => v.held && v.distance === v.knots[0].distance));
  const wrong = clone();
  wrong.trips.find((t) => t.tripId === first.tripId).vehicleId = "muni:other";
  assert.equal(recording(scene, wrong).items[0].knots.length, 1);
  assert.equal(recording(scene, { ...source, vehicles: [] }).items.length, 0);
});
test("elapsed time invariant at 30, 60 and 120 Hz, bounded holds and estimates", () => {
  for (const hz of [30, 60, 120]) {
    let t = 0;
    for (let i = 0; i < hz * 10; i++) t = advance(t, 1 / hz);
    assert.ok(Math.abs(t - 20) < 1e-8);
  }
  const trip = recording(scene, source);
  trip.seek(0);
  assert.match(provenance(trip.items[0]), /GPS/);
  trip.seek(15);
  assert.match(provenance(trip.items[0]), /estimate/);
  trip.seek(155);
  assert.ok(trip.items[0].held);
  const d = trip.items[0].distance;
  trip.seek(900);
  assert.equal(trip.items[0].distance, d);
  assert.ok(trip.items.find((v) => v.id === "muni:2133").knots.length === 1);
});
test("cut follows source vertices and stays local", () => {
  for (const s of stations) {
    const level = s.names.length > 1 ? "central" : "metro";
    const r = scene.routes.find((r) => r.line === (level === "central" ? "T" : "N"));
    const at = scene.stops.find((v) => v.name === s.names.at(-1)).at;
    const section = windowFor(r, at, level);
    assert.ok(section && section.route.points.every((pt) => r.points.includes(pt)));
    assert.equal(windowFor(r, [-1000, -1000], level), null);
  }
});
