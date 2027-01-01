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

export function detailLayers(map, rows, trees) {
  const tiles = [];
  const roofs = new T.Group();
  map.add(roofs);
  for (const group of cells(rows, (b) => b.rings[0][0])) {
    const mesh = blocks(roofs, group);
    mesh.geometry.computeBoundingBox();
    const { min, max } = mesh.geometry.boundingBox;
    tiles.push({ mesh, plain: mesh.material, bounds: new T.Box2(min, max) });
  }
  const treeGroups = [...cells(trees, (p) => p)].map((points) => ({
    points,
    bounds: new T.Box2().setFromPoints(points.map(([x, y]) => new T.Vector2(x, y))),
  }));
  const focus = new T.Vector2();
  let texture;
  return function update(view, settings, near, defer) {
    const state = { deferred: false, crowns: 0, facades: 0 };
    focus.set(view.center.x, view.center.y);
    function visible(cell, enabled) {
      const distance = cell.bounds.distanceToPoint(focus);
      cell.active = near && enabled && retainDetail(cell.active, distance, defer);
      if (near && enabled && !cell.active && distance < 420) state.deferred = true;
      return cell.active;
    }
    roofs.visible = settings.blocks;
    for (const tile of tiles) {
      const { mesh, plain } = tile;
      const textured = visible(tile, settings.blocks && settings.texture && view.tilt > 0);
      if (textured && !texture) {
        texture = plain.clone();
        texture.map = proxyTexture();
      }
      if (textured) state.facades++;
      mesh.material = textured ? texture : plain;
      mesh.geometry.setDrawRange(0, view.tilt === 0 ? mesh.userData.roofCount : Infinity);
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
