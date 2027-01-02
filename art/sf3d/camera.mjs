import * as T from "./node_modules/three/build/three.module.min.js";

const rad = Math.PI / 180;
const horizontal = new T.Plane(new T.Vector3(0, 0, 1), 0);
const ray = new T.Raycaster();
const clamp = (x, min, max) => Math.min(max, Math.max(min, x));

// The same pinch scale always produces the same pitch, including on
// reversal. There is no independent animation on pointer release.
export function pitch(zoom, maximum = 46) {
  const u = Math.log(zoom) / Math.log(24);
  const t = clamp((u - 0.215) / (0.98 - 0.215), 0, 1);
  return maximum * t * t * (3 - 2 * t);
}

// The compiler clips each triangle to one 40 m survey square. Index the
// physical terrain once, independent of the render batches and detail level.
export function terrainPicker({ vertices, indices }) {
  const size = 40;
  const points = vertices.map((p) => new T.Vector3(...p));
  const bounds = new T.Box3().setFromPoints(points);
  const cells = new Map();
  for (let i = 0; i < indices.length; i += 3) {
    const a = points[indices[i]],
      b = points[indices[i + 1]],
      c = points[indices[i + 2]];
    const x = Math.floor((a.x + b.x + c.x) / (3 * size));
    const y = Math.floor((a.y + b.y + c.y) / (3 * size));
    const key = x + "," + y;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push([a, b, c]);
  }

  // Limit the search to the ray segment between the highest terrain and
  // sea level. Test in survey coordinates so pitch can change the Z scale.
  const local = new T.Ray(),
    top = new T.Vector3(),
    hit = new T.Vector3();
  return (world, scale, water) => {
    local.copy(world);
    local.origin.z /= scale;
    local.direction.z /= scale;
    local.at(Math.max(0, (bounds.max.z - local.origin.z) / local.direction.z), top);
    const firstX = Math.floor(Math.max(bounds.min.x, Math.min(water.x, top.x)) / size);
    const lastX = Math.floor(Math.min(bounds.max.x, Math.max(water.x, top.x)) / size);
    const firstY = Math.floor(Math.max(bounds.min.y, Math.min(water.y, top.y)) / size);
    const lastY = Math.floor(Math.min(bounds.max.y, Math.max(water.y, top.y)) / size);
    const nearest = water.clone();
    for (let x = firstX; x <= lastX; x++)
      for (let y = firstY; y <= lastY; y++) {
        const triangles = cells.get(x + "," + y);
        if (!triangles) continue;
        for (const [a, b, c] of triangles) {
          if (local.intersectTriangle(a, b, c, false, hit) && hit.z > nearest.z) nearest.copy(hit);
        }
      }
    return nearest;
  };
}

export class View {
  camera = new T.PerspectiveCamera(46.5, 1, 1, 12000);
  center = new T.Vector3();
  projection = new T.Matrix4();
  sites = [];
  motion = matchMedia("(prefers-reduced-motion: reduce)");
  constructor({ maximum = 46, lab = false, pitchScale = 1 } = {}) {
    this.maximum = maximum;
    this.pitchScale = pitchScale;
    this.lab = lab;
  }
  reset() {
    this.center.set(1560, 1600, 0);
    this.zoom = 1;
    this.tilt = 0;
    this.bearing = 0;
    this.manual = this.lab;
    this.preset = false;
    this.update();
  }
  get fit() {
    const usable = Math.min(innerWidth - 42, innerHeight - (innerWidth > 1180 ? 80 : 240));
    return (1680 * innerHeight) / (Math.max(140, usable) * 2 * Math.tan((46.5 * rad) / 2));
  }
  revision = 0;
  update() {
    if (!this.manual) this.tilt = this.motion.matches ? 0 : pitch(this.zoom ** this.pitchScale, this.maximum);
    this.revision++;
    const c = this.camera;
    const b = this.bearing * rad,
      t = this.tilt * rad;
    c.aspect = innerWidth / innerHeight;
    // Keep centimetre-scale street offsets distinguishable even at the
    // flattened overview, where the eye can be several kilometres away.
    c.near = Math.max(0.5, (this.fit / this.zoom) * 0.08);
    c.updateProjectionMatrix();
    c.position
      .set(-Math.sin(b) * Math.sin(t), -Math.cos(b) * Math.sin(t), Math.cos(t))
      .multiplyScalar(this.fit / this.zoom)
      .add(this.center);
    c.up.set(Math.sin(b), Math.cos(b), 0);
    c.lookAt(this.center);
    c.updateMatrixWorld();
    this.projection.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse);
  }
  reference() {
    this.preset = true;
    this.center.set(1825, 1815, 40);
    this.zoom = this.fit / Math.hypot(665, 430, 565);
    this.bearing = 180 + Math.atan2(665, 430) / rad;
    this.tilt = Math.atan2(Math.hypot(665, 430), 565) / rad;
    this.manual = true;
    this.update();
  }
  project([x, y, z]) {
    // One combined camera transform per view change for all paths and pins.
    const m = this.projection.elements;
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    return [
      ((1 + (m[0] * x + m[4] * y + m[8] * z + m[12]) / w) * innerWidth) / 2,
      ((1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w) * innerHeight) / 2,
      (m[2] * x + m[6] * y + m[10] * z + m[14]) / w,
    ];
  }
  get heightScale() {
    return 0.04 + 0.96 * Math.min(1, this.tilt / 24);
  }
  projectGround([x, y, z]) {
    return this.project([x, y, z * this.heightScale]);
  }
  rayAt(x, y) {
    ray.setFromCamera({ x: (x / innerWidth) * 2 - 1, y: 1 - (y / innerHeight) * 2 }, this.camera);
    return ray.ray;
  }
  // Return unscaled survey coordinates. Open water and points beyond
  // the bounded mesh stay on the sea-level plane.
  anchor(x, y) {
    const line = this.rayAt(x, y);
    horizontal.constant = 0;
    const water = line.intersectPlane(horizontal, new T.Vector3());
    return water && this.pickTerrain ? this.pickTerrain(line, this.heightScale, water) : water;
  }
  move(from, to, scale = 1, orbit = 0, target) {
    let [x, y] = to;
    if (!target) {
      // Stops have independently sampled elevations. Keep the fractional
      // pixel offset when input lands on the rounded center of a label.
      for (const site of this.sites) {
        const [sx, sy] = this.projectGround(site);
        if (Math.abs(sx - from[0]) <= 0.5 && Math.abs(sy - from[1]) <= 0.5) {
          target = new T.Vector3(...site);
          x += sx - from[0];
          y += sy - from[1];
          break;
        }
      }
      target ??= this.anchor(...from);
    }
    this.zoom = clamp(this.zoom * scale, 1, 64);
    this.bearing = (this.bearing + orbit + 360) % 360;
    this.update();
    if (!target) return;
    // Intersect the new ray at the original point's new rendered height.
    // A second terrain pick could land on a different slope or water.
    horizontal.constant = -target.z * this.heightScale;
    const after = this.rayAt(x, y).intersectPlane(horizontal, new T.Vector3());
    if (!after) return;
    this.center.x += target.x - after.x;
    this.center.y += target.y - after.y;
    this.update();
  }
}

export function gestures(surface, view, interrupt, reset, tapMap) {
  const touches = new Map();
  function span() {
    const [a, b] = touches.values();
    if (!b) return { mid: a, size: 1, angle: 0 };
    return {
      mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
      size: Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1])),
      angle: Math.atan2(a[1] - b[1], a[0] - b[0]) / rad,
    };
  }
  // The surface outlives every pin, including during a snapshot rebuild.
  // Capture there from the first contact, regardless of its starting layer.
  let tap, ground;
  surface.onpointerdown = (e) => {
    if (e.button !== 0) return;
    surface.setPointerCapture(e.pointerId);
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    ground = null;
    tap =
      touches.size === 1 && e.isPrimary
        ? { x: e.clientX, y: e.clientY, pin: e.target.closest(".pin") }
        : null;
    if (touches.size === 2) interrupt();
  };
  function moved(e) {
    return Math.hypot(e.clientX - tap.x, e.clientY - tap.y) >= 4;
  }
  surface.onpointermove = (e) => {
    if (!touches.has(e.pointerId)) return;
    if (tap && moved(e)) tap = null;
    interrupt();
    const a = span();
    // Keep one physical point as the fingers cross labels or the midpoint
    // moves. Re-anchor only when a contact joins or leaves the gesture.
    ground ??= view.anchor(...a.mid);
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    const b = span();
    view.move(a.mid, b.mid, b.size / a.size, a.angle - b.angle, ground);
  };
  function finish(e) {
    if (!touches.delete(e.pointerId)) return;
    ground = null;
    if (e.type !== "pointerup" || (tap && moved(e))) tap = null;
  }
  surface.onlostpointercapture = surface.onpointercancel = surface.onpointerup = finish;
  // Wait for click so a touch release cannot also activate a newly opened
  // crossing dialog. Keyboard and assistive activation go to the button.
  surface.addEventListener(
    "click",
    (e) => {
      if (e.detail === 0) return;
      e.stopPropagation();
      e.preventDefault();
      const start = tap;
      tap = null;
      if (!start || touches.size) return;
      if (!start.pin) tapMap(start.x, start.y);
      else if (start.pin.isConnected && !start.pin.hidden) start.pin.click();
    },
    true,
  );
  surface.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      interrupt();
      const p = [e.clientX, e.clientY];
      view.move(p, p, Math.exp(-e.deltaY * 0.002));
    },
    { capture: true, passive: false },
  );
  window.addEventListener("keydown", (e) => {
    if (e.target.matches("select,input") || e.ctrlKey || e.metaKey || e.altKey) return;
    const mid = [innerWidth / 2, innerHeight / 2];
    if (e.key === "Home") reset();
    else if (["+", "=", "-"].includes(e.key)) {
      interrupt();
      view.move(mid, mid, e.key === "-" ? 0.8 : 1.25);
    } else if (
      e.key === "ArrowLeft" ||
      e.key === "ArrowRight" ||
      (view.lab && ["ArrowUp", "ArrowDown"].includes(e.key))
    ) {
      interrupt();
      if (e.key === "ArrowLeft" || e.key === "ArrowRight")
        view.move(mid, mid, 1, e.key === "ArrowLeft" ? -5 : 5);
      else {
        view.manual = true;
        view.tilt = clamp(view.tilt + (e.key === "ArrowUp" ? 5 : -5), 0, 60);
        view.update();
      }
    } else return;
    e.preventDefault();
  });
}
