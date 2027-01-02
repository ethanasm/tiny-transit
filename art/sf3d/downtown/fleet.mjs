import * as T from "../node_modules/three/build/three.module.min.js";
import { position } from "../transit.mjs";
import { vehicles } from "../model.mjs";
// Recorded F cars use the approved PCC subclass cues. Bus bodies stay rigid.
// Instanced parts, a single draw per close symbol, no articulated simulation.
function surfaceCar(v, spec) {
  const bus = v.route.line === "14",
    yellow = v.id === "muni:1052";
  const L = spec.length,
    W = spec.width,
    body = bus ? 0xd9deda : yellow ? 0xf2ba35 : 0xbad1b7;
  const band = bus ? 0xb63931 : yellow ? 0x1f6949 : 0x155548;
  const parts = [],
    add = (...values) => parts.push(values);
  add(0, 0, 0.57, W * 0.82, L - 0.8, 0.54, 0x243842);
  add(0, 0, 1.36, W, L, 1.13, body);
  add(0, 0, 2.25, W * 0.96, L - 0.12, 0.98, 0x16343c);
  add(0, 0, 2.96, W * 0.96, L - 0.36, 0.39, 0xf5ead2);
  add(0, 0, 3.16, W * 0.75, L - 0.93, 0.17, bus ? 0xaebac0 : 0xf7eddc);
  const h = L / 2;
  for (const sign of [-1, 1]) {
    add(0, sign * h, 1.61, W, 0.12, 0.4, band);
    add(0, sign * (h - 0.05), 2.24, 0.12, 0.16, 1.08, body);
    add(0, sign * h, 2.8, W * 0.56, 0.12, 0.3, 0x142831);
    add(0, sign * (h + 0.07), 2.8, W * 0.32, 0.035, 0.1, 0xf8c146);
    add(sign * W * 0.5, 0, 1.61, 0.06, L, 0.33, band);
    for (let j = 0; j < 12; j++)
      add(sign * W * 0.481, ((j - 5.5) * (L - 0.55)) / 11, 2.25, 0.09, 0.13, 1, body);
    for (const end of [-1, 1]) {
      add(sign * W * 0.38, end * (h + 0.07), 1.36, 0.27, 0.06, 0.21, end === 1 ? 0xfffadc : 0xc03126);
      add(sign * W * 0.45, end * L * 0.32, 0.58, 0.26, 1.18, 0.77, 0x2b343b);
      add(W * 0.5, end * (h - 1.38), 1.7, 0.11, 1.18, 2.03, 0x274148);
      add(W * 0.51, end * (h - 1.38), 1.7, 0.13, 0.08, 2.03, body);
    }
  }
  if (bus) {
    add(0, 0, 3.43, 1.94, 5.55, 0.43, 0x8ea0a5);
    for (let j = 0; j < 6; j++) add(0, -1.1 + j * 0.24, 1.94, W + 0.04, 0.14, 2.35, 0x65727a);
  } else {
    add(0, -1.2, 3.31, 1.27, 2.78, 0.25, band);
    add(0, -3.62, 3.59, 0.11, 5.17, 0.1, 0x31454b);
  }
  const mesh = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshLambertMaterial(), parts.length);
  parts.forEach(([x, y, z, w, d, h, c], i) => {
    mesh.setMatrixAt(i, new T.Matrix4().makeScale(w, d, h).setPosition(x, y, z));
    mesh.setColorAt(i, new T.Color(c));
  });
  return mesh;
}
// One representative car per recorded observation, no invented consist.
// Combine all colored panels into one instanced draw per visible train.
function car(v, metrics) {
  const unit = new T.BoxGeometry(),
    bits = [],
    bart = v.level === "bart",
    spec = metrics[bart ? "BART" : "N"],
    length = spec.length;
  const accent = bart ? 0x269add : 0xc64035;
  function piece(x, y, z, w, d, h, c) {
    bits.push([x, y, z, w, d, h, c]);
  }
  piece(0, 0, 0.69, 2.65, length - 0.9, 0.82, 0x293843);
  piece(0, 0, 2.05, 3, length, 2.4, 0xe7e8dd);
  piece(0, 0, 3.24, 2.75, length - 0.22, 0.24, 0xb9c6c7);
  for (const s of [-1, 1]) {
    piece(0, (s * length) / 2, 2.49, 2.65, 0.14, 1.07, 0x193241);
    piece(0, (s * length) / 2, 1.78, 2.94, 0.12, 0.34, accent);
    piece(0, s * (length / 2 - 1.7), 3.39, 2.44, 2.12, 0.22, accent);
    piece(0, s * 3, 3.53, 1.89, 3.5, 0.42, 0x8a999b);
    for (let i = 0; i < 10; i++)
      piece(1.504 * s, ((i - 4.5) * (length - 1)) / 10, 2.37, 0.06, (length - 1) / 10 - 0.16, 1.09, 0x214357);
    piece(1.51 * s, 0, 1.54, 0.07, length, 0.39, accent);
    for (const t of [-1, 1]) {
      piece(1.54 * s, t * length * 0.29, 1.94, 0.06, 1.23, 2.06, 0x768c97);
      piece(1.58 * s, t * length * 0.29, 2.35, 0.06, 0.85, 0.95, 0x1b3346);
      piece(s, (t * length) / 2, 1.36, 0.42, 0.21, 0.25, t === 1 ? 0xffefbd : 0xef5343);
    }
  }
  const body = new T.InstancedMesh(unit, new T.MeshBasicMaterial(), bits.length);
  bits.forEach(([x, y, z, w, d, h, c], i) => {
    body.setMatrixAt(
      i,
      new T.Matrix4().makeScale((w * spec.width) / 3, d, h).setPosition((x * spec.width) / 3, y, z),
    );
    body.setColorAt(i, new T.Color(c));
  });
  return body;
}

// One instance per observed run. Move it between the two scene passes,
// preserving geometric dimensions, chord heading and the rail contact point.
export function railway(metrics) {
  const bodies = new Map(),
    mouths = new Map();
  function exposure(item) {
    if (!item?.route || item.level !== "portal") return 1;
    const route = item.route;
    if (!mouths.has(route)) {
      const edges = [];
      for (let i = 1; i < route.points.length; i++) {
        const a = route.points[i - 1][3],
          b = route.points[i][3];
        if ((a === "street" && b === "portal") || (a === "portal" && b === "street"))
          edges.push(route.distances[i]);
      }
      mouths.set(route, edges);
    }
    const gap = Math.min(...mouths.get(route).map((d) => Math.abs(d - item.distance)));
    return T.MathUtils.smoothstep(gap, 0, 24);
  }
  return {
    exposure,
    reset() {
      for (const model of bodies.values()) model.visible = false;
    },
    place(item, parent) {
      if (!bodies.has(item)) bodies.set(item, car(item, metrics));
      const model = bodies.get(item);
      if (model.parent !== parent) parent.add(model);
      const a = position(item.route, item.distance - 6).at,
        b = position(item.route, item.distance + 6).at;
      model.visible = true;
      model.position.set(...item.at);
      // Ease into the street ribbon's visual clearance over the last 24 m.
      model.position.z += 1.25 * (item.level === "street" ? 1 : 1 - exposure(item));
      model.rotation.z = -Math.atan2(b[0] - a[0], b[1] - a[1]);
    },
    visibleIn(parent) {
      return [...bodies].filter(([, mesh]) => mesh.visible && mesh.parent === parent).map(([v]) => v.id);
    },
    // Use the actual instance extents, including roof fittings and cab ends.
    // The local matrix already includes the portal's changing rail clearance.
    bounds(item, view) {
      const mesh = bodies.get(item);
      if (!mesh?.visible) return null;
      if (!mesh.boundingBox) mesh.computeBoundingBox();
      const { min, max } = mesh.boundingBox;
      const point = new T.Vector3();
      let left = Infinity,
        top = Infinity,
        right = -Infinity,
        bottom = -Infinity;
      for (let i = 0; i < 8; i++) {
        point
          .set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z)
          .applyMatrix4(mesh.matrix);
        const [x, y] = view.projectGround(point.toArray());
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
      return { left, top, right, bottom };
    },
    // Offset the picked badge perpendicular to the projected car, even on turns.
    badge(item, view) {
      const mesh = bodies.get(item);
      if (!mesh?.visible) return null;
      const angle = mesh.rotation.z,
        [x, y, z] = item.at;
      const [a, b] = view.projectGround(item.at);
      const [u, v] = view.projectGround([x - 6 * Math.sin(angle), y + 6 * Math.cos(angle), z]);
      const scale = 78 / Math.max(1, Math.hypot(u - a, v - b));
      return [(b - v) * scale, (u - a) * scale];
    },
    inspect(item) {
      const mesh = bodies.get(item);
      return mesh?.visible
        ? {
            id: mesh.id,
            instances: mesh.count,
            at: mesh.position.toArray(),
            heading: mesh.rotation.z,
            paint: Array.from(mesh.instanceColor.array.slice(15, 18)),
          }
        : null;
    },
  };
}
export function fleet(root, metrics, rail) {
  const simple = vehicles(root),
    models = new Map();
  return (items, view) => {
    rail.reset();
    for (const mesh of models.values()) mesh.visible = false;
    const far = [];
    for (const item of items) {
      const [x, y, z] = item.at;
      if (item.route.line === "N" && view.zoom >= 5 && !view.motion.matches) {
        rail.place(item, root);
        continue;
      }
      const spec = metrics[item.route.line === "14" ? "14" : item.id.split(":")[1]];
      if (!spec || view.zoom < 6 || view.motion.matches) {
        far.push(item);
        continue;
      }
      const [u, v] = view.projectGround(item.at);
      if (u < -200 || u > innerWidth + 200 || v < -200 || v > innerHeight + 200) continue;
      if (!models.has(item)) {
        const model = surfaceCar(item, spec);
        root.add(model);
        models.set(item, model);
      }
      const model = models.get(item);
      model.visible = true;
      model.position.set(x, y, z + 1.25);
      model.rotation.z = (-item.heading * Math.PI) / 180;
    }
    simple(far);
  };
}
