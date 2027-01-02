import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as T from "./node_modules/three/build/three.module.min.js";
import { blocks } from "./model.mjs";
import { lifetime, moduleFit, project } from "./surfaces.mjs";
import { terrainPicker } from "./camera.mjs";

const report = () => ({ attrBytes: 0, glass: 0, stone: 0, blank: 0 });

test("whole bays including short returns and odd diagonal widths", () => {
  assert.deepEqual(moduleFit(14, false), { bays: 4, repeats: 1 });
  assert.deepEqual(moduleFit(16, true), { bays: 8, repeats: 1 });
  assert.equal(moduleFit(0.7, true).bays, 0);
  assert.equal(moduleFit(12.83, false).bays, 4);
  assert.equal(moduleFit(13.03, true).bays, 7);
  const rows = [
    {
      rings: [
        [
          [0, 10],
          [10, 0],
          [16, 8],
          [0, 18],
        ],
      ],
      base: 0,
      top: 26,
      id: "5",
    },
  ];
  const batch = blocks(new T.Group(), rows);
  const { uv } = batch.mesh.geometry.attributes;
  const j = batch.spans[0].firstWall;
  assert.equal(uv.getX(j), uv.getX(j + 1));
  project(batch, rows, (x, y) => y / 2, report());
  assert.equal(uv.getX(j + 1) - uv.getX(j), 1);
  const { surface } = batch.mesh.geometry.attributes;
  for (let i = j; i < surface.count; i++) assert.equal(surface.getZ(i), 4);
});

test("full slice keeps positions, normals, corner heights, floors and roof scale", () => {
  const data = (name) => JSON.parse(readFileSync(new URL("data/" + name + ".json", import.meta.url)));
  const rows = data("blocks");
  const pick = terrainPicker(data("scene").terrain);
  const ray = new T.Ray(new T.Vector3(), new T.Vector3(0, 0, -1));
  const batch = blocks(new T.Group(), rows);
  const { position, normal, uv } = batch.mesh.geometry.attributes;
  const vertices = position.array.slice(),
    normals = normal.array.slice();
  const stats = report();
  project(
    batch,
    rows,
    (x, y) => {
      ray.origin.set(x, y, 1000);
      return pick(ray, 1, new T.Vector3(x, y, 0)).z;
    },
    stats,
  );
  assert.deepEqual(position.array, vertices);
  assert.deepEqual(normal.array, normals);
  assert(stats.stone > 0 && stats.glass > 0);
  const { surface } = batch.mesh.geometry.attributes;
  let edges = 0,
    corners = 0;
  for (const [index, span] of batch.spans.entries()) {
    const row = rows[index];
    for (let i = span.firstRoof; i < span.endRoof; i++) {
      assert.equal(uv.getX(i), position.getX(i) / 16);
      assert.equal(uv.getY(i), position.getY(i) / 16);
    }
    let j = span.firstWall;
    for (const ring of row.rings) {
      const start = j;
      for (let i = 0; i < ring.length; i++, j += 6) {
        const next = i === ring.length - 1 ? start : j + 6;
        assert.equal(position.getX(j + 1), position.getX(next));
        assert.equal(position.getY(j + 1), position.getY(next));
        assert.equal(uv.getY(j + 1), uv.getY(next));
        assert.equal(uv.getY(j + 2), uv.getY(next + 2));
        assert.equal(surface.getZ(j), surface.getZ(next));
        assert.equal(uv.getX(j), 0);
        assert.equal(uv.getX(j + 1), uv.getX(j + 2));
        if (surface.getX(j) < 3) {
          const bays = uv.getX(j + 1) * (surface.getX(j) === 1 ? 4 : 8);
          assert(Number.isInteger(bays) && bays > 0);
          assert(Math.abs((uv.getY(j + 2) - uv.getY(j)) * 16 - (row.top - row.base)) < 0.0001);
          edges++;
        }
        corners++;
      }
    }
    assert.equal(j, span.endWall);
  }
  console.log({ solids: rows.length, edges, corners, ...stats });
  assert.equal(edges, stats.stone + stats.glass);
  assert.equal(corners, edges + stats.blank);
});

test("keep across reversals and release only after settled overhead", () => {
  let uploads = 0,
    deletes = 0;
  const array = {
    dispose() {
      deletes++;
    },
  };
  const renderer = {
    initTexture(t) {
      assert.equal(t, array);
      assert(t.needsUpdate);
      uploads++;
    },
  };
  const report = { events: [] };
  const sample = lifetime(array, renderer, report);
  for (const [z, t] of [
    [1, 0],
    [3, 1],
    [8, 2],
    [1, 3],
    [2, 3.6],
    [3, 3.7],
    [1, 4],
    [1, 4.64],
    [8, 5],
  ])
    sample(z, t);
  assert.deepEqual([uploads, deletes], [1, 0]);
  sample(1, 6);
  sample(1, 6.66);
  sample(1, 9);
  assert.deepEqual([uploads, deletes], [1, 1]);
  sample(3.9, 10);
  sample(4, 11);
  sample(12, 12);
  assert.deepEqual([uploads, deletes], [2, 1]);
  assert.deepEqual(
    report.events.map((e) => e.type),
    ["upload", "dispose", "upload"],
  );
});
