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
  const treeGroups = [...cells(trees, (p) => p)];
  let texture;
  const crowns = [];
  return function update(view, settings, defer) {
    roofs.visible = settings.blocks;
    const near = !defer && view.zoom >= 4 && view.tilt > 0;
    const material = near && settings.texture;
    if (material && !texture && trees.length) {
      texture = tiles[0].plain.clone();
      texture.map = proxyTexture();
    }
    const focus = new T.Vector2(view.center.x, view.center.y);
    for (const { mesh, plain, bounds } of tiles) {
      mesh.material = material && texture && bounds.distanceToPoint(focus) < 420 ? texture : plain;
      mesh.geometry.setDrawRange(0, view.tilt === 0 ? mesh.userData.roofCount : Infinity);
    }
    const showTrees = !defer && settings.canopies && view.zoom >= 4;
    if (showTrees && !crowns.length) {
      for (const group of treeGroups) crowns.push(canopies(map, group));
    }
    for (const mesh of crowns) {
      const { center, radius } = mesh.boundingSphere;
      mesh.visible = showTrees && Math.hypot(center.x - focus.x, center.y - focus.y) < 420 + radius;
    }
  };
}
