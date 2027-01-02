import * as T from "./node_modules/three/build/three.module.min.js";
import { blocks, canopies, proxyTexture } from "./model.mjs";

// Keep a single top-down rendering of the static survey. The dynamic
// fleet and interactive traces never enter this texture.
export function overview(scene, map, renderer) {
  const target = new T.WebGLRenderTarget(1536, 1536, {
    generateMipmaps: true,
    minFilter: T.LinearMipmapLinearFilter,
  });
  const camera = new T.OrthographicCamera(-840, 840, 840, -840, 1, 2000);
  camera.position.set(1560, 1600, 1000);
  const plane = new T.Mesh(new T.PlaneGeometry(1680, 1680), new T.MeshBasicMaterial({ map: target.texture }));
  plane.position.set(1560, 1600, 0);
  plane.visible = false;
  scene.add(plane);
  let valid = false;
  return {
    invalidate() {
      valid = false;
    },
    show(flat, fleet) {
      if (flat && !valid) {
        plane.visible = false;
        map.visible = true;
        fleet.visible = false;
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        renderer.setRenderTarget(null);
        fleet.visible = true;
        valid = true;
      }
      plane.visible = flat;
      map.visible = !flat;
    },
  };
}

// Batch nearby objects together so Three can reject entire cells outside
// the frustum. Do not cut a building or tree at cell edges.
function cells(rows, point) {
  const groups = new Map();
  for (const row of rows) {
    const [x, y] = point(row);
    const key = Math.floor(x / 210) + "," + Math.floor(y / 210);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups.values();
}

// Keep the existing representation through small reversals around 4×.
// Overhead cache and local detail must use the same decision.
export function closeRange(wasClose, zoom) {
  return wasClose ? zoom > 3.6 : zoom >= 4.4;
}

// A gesture can postpone new work but cannot evict a visible cell.
// Keep extra space around resident cells for panning and tracking.
export function retainDetail(active, distance, defer) {
  return active ? distance < 510 : !defer && distance < 420;
}

// Keep the original roof and wall order, material and depth tests. Only
// rewrite the tile's index buffer when a whole building enters or leaves
// the frustum. The overview camera always needs the complete roof list.
function buildingDrawList({ mesh, spans }) {
  const geometry = mesh.geometry;
  const count = geometry.attributes.position.count;
  const indices = count > 65535 ? new Uint32Array(count) : new Uint16Array(count);
  const index = new T.BufferAttribute(indices, 1).setUsage(T.DynamicDrawUsage);
  geometry.setIndex(index);
  let overhead;
  return function filter(frustum) {
    const flat = frustum === null;
    let changed = overhead !== flat;
    overhead = flat;
    for (const span of spans) {
      const visible = overhead || frustum.intersectsBox(span.bounds);
      if (visible !== span.visible) changed = true;
      span.visible = visible;
    }
    if (!changed) return;
    let n = 0;
    for (const span of spans) {
      if (!span.visible) continue;
      for (let i = span.firstRoof; i < span.endRoof; i++) indices[n++] = i;
    }
    if (!overhead) {
      for (const span of spans) {
        if (!span.visible) continue;
        for (let i = span.firstWall; i < span.endWall; i++) indices[n++] = i;
      }
    }
    mesh.visible = n > 0;
    geometry.setDrawRange(0, n);
    index.needsUpdate = true;
  };
}

export function detailLayers(map, rows, trees, sample) {
  const tiles = [];
  const roofs = new T.Group();
  map.add(roofs);
  for (const group of cells(rows, (b) => b.rings[0][0])) {
    const batch = blocks(roofs, group);
    sample?.apply(batch, group);
    const { mesh } = batch;
    mesh.geometry.computeBoundingBox();
    const { min, max } = mesh.geometry.boundingBox;
    tiles.push({ mesh, plain: mesh.material, bounds: new T.Box2(min, max), filter: buildingDrawList(batch) });
  }
  const treeGroups = [...cells(trees, (p) => p)].map((points) => ({
    points,
    bounds: new T.Box2().setFromPoints(points.map(([x, y]) => new T.Vector2(x, y))),
  }));
  const focus = new T.Vector2();
  const frustum = new T.Frustum();
  const projection = new T.Matrix4();
  let texture, revision;
  return function update(view, settings, near, defer) {
    const state = { deferred: false, crowns: 0, facades: 0, shaded: 0 };
    focus.set(view.center.x, view.center.y);
    function visible(cell, enabled) {
      const distance = cell.bounds.distanceToPoint(focus);
      cell.active = near && enabled && retainDetail(cell.active, distance, defer);
      if (near && enabled && !cell.active && distance < 420) state.deferred = true;
      return cell.active;
    }
    sample?.fade(view.zoom, focus);
    roofs.visible = settings.blocks;
    const moved = revision !== view.revision;
    revision = view.revision;
    if (moved && view.tilt !== 0) {
      // Transform the frustum into survey coordinates including scene Z scale.
      projection.makeScale(1, 1, view.heightScale).premultiply(view.projection);
      frustum.setFromProjectionMatrix(projection);
    }
    for (const tile of tiles) {
      const { mesh, plain } = tile;
      const textured = visible(tile, settings.blocks && settings.texture && view.tilt > 0);
      if (textured) state.facades++;
      const shaded = textured && (!sample?.within || sample.within(tile.bounds.distanceToPoint(focus)));
      if (shaded && !texture) {
        if (sample) texture = sample.material(plain);
        else {
          texture = plain.clone();
          texture.map = proxyTexture();
        }
      }
      if (shaded) state.shaded++;
      mesh.material = shaded ? texture : plain;
      if (moved) tile.filter(view.tilt === 0 ? null : frustum);
    }
    for (const group of treeGroups) {
      if (visible(group, settings.canopies)) {
        group.mesh ??= canopies(map, group.points);
        state.crowns += group.points.length;
      }
      if (group.mesh) group.mesh.visible = group.active;
    }
    return state;
  };
}
