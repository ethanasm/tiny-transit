import * as T from "../node_modules/three/build/three.module.min.js";
import { GLTFLoader } from "../node_modules/three/examples/jsm/loaders/GLTFLoader.js";

const clock = () => performance.now();
const imageBytes = 512 * 512 * 4;
const mips = 349525 * 4;
function resources(group) {
  const shapes = new Set(),
    materials = new Set(),
    images = new Set();
  group.traverse((o) => {
    if (!o.isMesh) return;
    shapes.add(o.geometry);
    materials.add(o.material);
    images.add(o.material.map);
    if (o.material.emissiveMap) {
      o.material.emissiveMap.colorSpace = T.NoColorSpace;
      images.add(o.material.emissiveMap);
    }
  });
  const streams = new Set();
  let triangles = 0;
  for (const g of shapes) {
    triangles += g.index.count / 3;
    for (const a of [g.index, ...Object.values(g.attributes)]) streams.add(a.array);
  }
  const geometry = [...streams].reduce((a, b) => a + b.byteLength, 0);
  return {
    triangles,
    geometry,
    images: images.size,
    estimate: geometry + mips * images.size,
    staging: geometry + imageBytes * images.size,
    light(night) {
      for (const m of materials)
        if (m.emissiveMap)
          m.emissive
            .fromArray(m.userData.duskEmissiveFactor ?? [1, 0.72, 0.4])
            .multiplyScalar(night ? 0.62 : 0);
    },
    upload(renderer) {
      for (const tex of images) renderer.initTexture(tex);
    },
    dispose() {
      for (const g of shapes) g.dispose();
      for (const m of materials) m.dispose();
      for (const t of images) {
        t.dispose();
        t.image.close?.();
      }
    },
  };
}

// Each slot owns either its proxy, one resident instance, or a retiring
// instance. A fence prevents reupload on rapid reverse until prior work ends.
export function collection(renderer, map, proxies, catalog, changed) {
  const gl = renderer.getContext(),
    loader = new GLTFLoader();
  const slots = catalog.map((spec, i) => ({
    spec,
    proxy: [proxies.ferry, proxies.salesforce, proxies.pyramid][i],
  }));
  const events = [];
  let peak = 0,
    staged = 0,
    serial = 0,
    busy = false,
    stale = 0,
    errors = 0,
    night = false;
  const record = (s, type, values = {}) => {
    events.push({ id: s.spec.id, type, ms: clock(), ...values });
    if (events.length > 256) events.shift();
  };
  function inventory() {
    let bytes = 0,
      active = 0,
      retiring = 0;
    for (const s of slots) {
      const value = s.handle?.estimate || s.outgoing || 0;
      bytes += value;
      if (s.fence) retiring += value;
      if (s.group?.visible) active += value;
    }
    peak = Math.max(peak, bytes);
    return {
      bytes,
      active,
      retiring,
      peak,
      staged,
      stale,
      errors,
      busy,
      serial,
      visible: slots.filter((s) => s.group?.visible).map((s) => s.spec.id),
      pending: slots.filter((s) => s.wanted && !s.group?.visible).map((s) => s.spec.id),
    };
  }
  async function acquire(s) {
    busy = true;
    const generation = s.generation;
    const start = clock();
    let handle;
    const outdated = () => generation !== s.generation || !(s.wanted || s.reserved);
    try {
      const url = new URL("data/" + s.spec.id + ".glb", location.href);
      const res = await fetch(url);
      if (!res.ok) throw Error("Missing " + s.spec.id);
      const blob = await res.arrayBuffer();
      if (blob.byteLength !== s.spec.bytes) throw Error("Truncated " + s.spec.id);
      const received = clock();
      if (outdated()) {
        stale++;
        record(s, "discard-read");
        return;
      }
      const { scene: group } = await loader.parseAsync(blob, "");
      handle = resources(group);
      const decoded = clock();
      staged = Math.max(staged, blob.byteLength + handle.staging);
      if (handle.triangles !== s.spec.triangles || handle.images !== 2) throw Error("Unexpected payload");
      if (outdated()) {
        stale++;
        record(s, "discard-decode");
        return;
      }
      const { at, yaw } = s.spec;
      group.position.set(...at);
      group.rotation.set(Math.PI / 2, 0, T.MathUtils.degToRad(yaw), "ZXY");
      handle.light(night);
      handle.upload(renderer);
      group.visible = false;
      map.add(group);
      Object.assign(s, { group, handle });
      record(s, "ready", {
        body: blob.byteLength,
        transfer: performance.getEntriesByName(url.href).at(-1)?.transferSize ?? null,
        readMs: received - start,
        decodeMs: decoded - received,
        submitTexturesMs: clock() - decoded,
        geometry: handle.geometry,
        stagingBytes: handle.staging + blob.byteLength,
        estimate: handle.estimate,
      });
      handle = null;
    } catch (error) {
      s.failed = true;
      errors++;
      record(s, "fallback", { reason: error.message });
    } finally {
      handle?.dispose();
      busy = false;
      serial++;
      changed();
    }
  }
  function release(s) {
    s.handle.dispose();
    map.remove(s.group);
    s.handle = s.group = null;
    s.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    record(s, "dispose", { holdMs: clock() - s.since });
  }
  function update(view, on, dusk, reserve = false) {
    night = dusk;
    const now = clock();
    for (const s of slots) {
      const [e, n] = s.spec.at;
      const distance = Math.hypot(view.center.x - e, view.center.y - n);
      s.reserved = reserve;
      const wanted =
        on && view.tilt > 0 && view.zoom >= (s.wanted ? 3.6 : 4.4) && distance < (s.wanted ? 720 : 600);
      if (wanted !== s.wanted) {
        s.generation = (s.generation || 0) + 1;
        s.wanted = wanted;
        if (wanted) {
          s.since = null;
          s.failed = false;
        } else {
          s.since = now;
        }
      }
      if (s.fence) {
        const state = gl.clientWaitSync(s.fence, 0, 0);
        if (state === gl.TIMEOUT_EXPIRED) continue;
        if (state === gl.WAIT_FAILED) {
          s.failed = true;
          errors++;
        }
        gl.deleteSync(s.fence);
        s.fence = null;
        record(s, "retired", { delayMs: now - s.since });
        s.outgoing = 0;
      }
      if (s.group) {
        s.group.visible = wanted;
        s.proxy.visible = !wanted;
        s.handle.light(dusk);
        if (!wanted && !reserve && now - s.since >= 650) {
          s.outgoing = s.handle.estimate;
          release(s);
          if (!s.fence) {
            s.outgoing = 0;
            s.failed = true;
            errors++;
          }
        }
      }
      if ((wanted || reserve) && !s.group && !s.fence && !s.failed && !busy) void acquire(s);
    }
    return inventory();
  }
  return { update, inventory, events, slots };
}
