import * as T from "../node_modules/three/build/three.module.min.js";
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
export function fleet(root, metrics) {
  const simple = vehicles(root),
    models = new Map();
  return (items, view) => {
    for (const mesh of models.values()) mesh.visible = false;
    const far = [];
    for (const item of items) {
      const [x, y, z] = item.at;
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
