import * as T from "./node_modules/three/build/three.module.min.js";

export const colors = {
  T: "#7f467a",
  F: "#097659",
  14: "#b83d2f",
  N: "#215e9b",
  Yellow: "#9b6700",
  Red: "#b94848",
};
const vector = (p) => new T.Vector3(...p.slice(0, 3));

// Batch static triangles into one draw per layer. Roof triangles and side
// walls share the footprint, including inner courtyards.
class Batch {
  vertices = [];
  colors = [];
  uv = [];
  triangle(a, b, c, color) {
    for (const p of [a, b, c]) {
      this.vertices.push(...p);
      this.colors.push(color.r, color.g, color.b);
      this.uv.push((p[0] + p[1]) / 14, p[2] / 12);
    }
  }
  add(scene, map = null) {
    const geometry = new T.BufferGeometry();
    for (const [key, array, size] of [
      ["position", this.vertices, 3],
      ["color", this.colors, 3],
      ["uv", this.uv, 2],
    ]) {
      geometry.setAttribute(key, new T.Float32BufferAttribute(array, size));
    }
    geometry.computeVertexNormals();
    const mesh = new T.Mesh(
      geometry,
      new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide, map }),
    );
    scene.add(mesh);
    return mesh;
  }
}

export function blocks(scene, data) {
  const batch = new Batch(),
    walls = new Batch();
  const spans = [];
  for (const { rings, base, top, id } of data) {
    const firstRoof = batch.vertices.length / 3;
    const firstWall = walls.vertices.length / 3;
    const tone = new T.Color(["#d5c7b8", "#d2d5cd", "#e3d1bc", "#bfcacf", "#dfd8c6"][parseInt(id) % 5]);
    const loops = rings.map((r) => r.map((p) => new T.Vector2(...p)));
    const roof = rings.flat().map(([x, y]) => [x, y, top]);
    for (const [a, b, c] of T.ShapeUtils.triangulateShape(loops[0], loops.slice(1))) {
      batch.triangle(roof[a], roof[b], roof[c], tone);
    }
    tone.multiplyScalar(0.84);
    for (const ring of rings) {
      ring.forEach(([x, y], i) => {
        const [u, v] = ring[(i + 1) % ring.length];
        walls.triangle([x, y, base], [u, v, base], [u, v, top], tone);
        walls.triangle([x, y, base], [u, v, top], [x, y, top], tone);
      });
    }
    spans.push({
      firstRoof,
      endRoof: batch.vertices.length / 3,
      firstWall,
      endWall: walls.vertices.length / 3,
    });
  }
  const roofCount = batch.vertices.length / 3;
  for (const key of ["vertices", "colors", "uv"]) batch[key] = batch[key].concat(walls[key]);
  const mesh = batch.add(scene);
  // Each wall spans the full height, including courtyard and roof edges.
  // Bound the actual float vertices so rounding cannot trim a silhouette.
  const positions = mesh.geometry.attributes.position.array;
  for (const span of spans) {
    span.firstWall += roofCount;
    span.endWall += roofCount;
    span.bounds = new T.Box3().setFromArray(positions.subarray(span.firstWall * 3, span.endWall * 3));
  }
  return { mesh, spans };
}

export function proxyTexture() {
  const pixels = new Uint8Array(16 * 16 * 4);
  for (let i = 0; i < 256; i++) {
    const value = i % 4 && (i >> 4) % 4 === 1 ? 194 : 255;
    pixels.set([value, value, value, 255], i * 4);
  }
  const texture = new T.DataTexture(pixels, 16, 16);
  texture.wrapS = texture.wrapT = T.RepeatWrapping;
  texture.generateMipmaps = true;
  texture.minFilter = T.LinearMipMapLinearFilter;
  texture.needsUpdate = true;
  return texture;
}

function ribbon(batch, points, width, color, lift, dashed = false, join = false) {
  let previous;
  for (let i = 1; i < points.length; i++) {
    const a = vector(points[i - 1]),
      b = vector(points[i]);
    if (dashed && i % 2 === 0) continue;
    const side = new T.Vector3(a.y - b.y, b.x - a.x, 0).setLength(width / 2);
    a.z += lift;
    b.z += lift;
    const corners = [a, b].flatMap((p) => [p.clone().add(side).toArray(), p.clone().sub(side).toArray()]);
    // Close the outside wedge between adjacent F segments on the bend.
    if (join && previous) {
      const turn = side.x * previous.side.y - side.y * previous.side.x;
      const k = turn > 0 ? 0 : 1;
      if (turn) batch.triangle(previous.corners[2 + k], a.toArray(), corners[k], color);
    }
    if (join) previous = { corners, side };
    batch.triangle(corners[0], corners[1], corners[2], color);
    batch.triangle(corners[2], corners[1], corners[3], color);
  }
}

// Assign whole triangles to coarse cells, including long road segments.
// Each cell's actual bounds drive Three's frustum culling at rider zoom.
export function ground(scene, data) {
  const cells = new Map();
  const batch = {
    triangle(a, b, c, color) {
      const key = Math.floor(a[0] / 420) + "," + Math.floor(a[1] / 420);
      if (!cells.has(key)) cells.set(key, new Batch());
      cells.get(key).triangle(a, b, c, color);
    },
  };
  const { vertices, indices } = data.terrain;
  const sand = new T.Color("#e6dec9");
  for (let i = 0; i < indices.length; i += 3) {
    batch.triangle(vertices[indices[i]], vertices[indices[i + 1]], vertices[indices[i + 2]], sand);
  }
  for (const road of data.roads) {
    ribbon(batch, road.points, road.width, new T.Color("#a2a8a8"), 0.55);
  }
  const routes = new Batch();
  for (const { line, direction, points } of data.routes) {
    if (direction !== "outbound" || line === "Red") continue;
    ribbon(
      routes,
      points,
      line === "F" ? 6 : 4,
      new T.Color(colors[line]),
      1.2,
      line === "Yellow",
      line === "F",
    );
  }
  for (const cell of cells.values()) cell.add(scene);
  routes.add(scene);
  // Underground paths remain at their real level. The badge is the
  // discoverable surface indicator, independent of depth occlusion.
  const water = new T.Mesh(new T.PlaneGeometry(1680, 1680), new T.MeshBasicMaterial({ color: "#75afb9" }));
  water.position.set(1560, 1600, 0);
  scene.add(water);
  return water;
}

export function landmarks(scene, sites) {
  const [ferry, salesforce, pyramid] = sites.map(({ at }) => {
    const group = new T.Group();
    group.position.set(...at);
    scene.add(group);
    return group;
  });
  function part(group, geometry, color, z, x = 0, y = 0) {
    const mesh = new T.Mesh(geometry, new T.MeshLambertMaterial({ color }));
    mesh.position.set(x, y, z);
    group.add(mesh);
    return mesh;
  }
  function taper(group, bottom, top, z, h, color, sides = 24) {
    return part(group, new T.CylinderGeometry(top, bottom, h, sides).rotateX(Math.PI / 2), color, z + h / 2);
  }
  ferry.rotation.z = 0.67;
  part(ferry, new T.BoxGeometry(49, 201, 17), "#e7d4b2", 6, 20);
  part(ferry, new T.BoxGeometry(50, 202, 3), "#b86f4e", 15, 20);
  part(ferry, new T.BoxGeometry(8, 177, 4), "#a2bfba", 18, 20);
  part(ferry, new T.BoxGeometry(14, 14, 43), "#e7d4b2", 36);
  part(ferry, new T.BoxGeometry(16, 16, 3), "#fff3d6", 56);
  taper(ferry, 8, 5, 57, 11, "#e5c69e", 8);
  taper(ferry, 5, 1, 68, 6.7, "#39786e", 8);
  for (const side of [-1, 1]) {
    const clock = part(ferry, new T.CircleGeometry(4, 24), "#fffdf1", 48, side * 7.1);
    clock.rotation.y = (side * Math.PI) / 2;
  }
  taper(salesforce, 27, 23, -2, 282, "#a7c3cb");
  taper(salesforce, 23, 17, 280, 35, "#b7d4dc");
  taper(salesforce, 17, 13, 315, 11, "#e6f1ef");
  taper(pyramid, 38, 5, -2, 205, "#ede5d5", 4).rotation.z = Math.PI / 4;
  taper(pyramid, 5, 0, 203, 57, "#f7f4ec", 4).rotation.z = Math.PI / 4;
  return { ferry, salesforce, pyramid };
}

// One instanced box per rigid body, second batch for the roof.
export function vehicles(scene) {
  const batches = [0, 1].map(() => {
    const mesh = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshLambertMaterial(), 128);
    mesh.frustumCulled = false;
    mesh.count = 0;
    scene.add(mesh);
    return mesh;
  });
  const obj = new T.Object3D();
  return (fleet) => {
    batches.forEach((mesh, roof) => {
      mesh.count = Math.min(fleet.length, mesh.instanceMatrix.count);
      for (let i = 0; i < mesh.count; i++) {
        const {
          at,
          heading,
          route: { line },
        } = fleet[i];
        obj.position.set(...at);
        obj.position.z += roof ? 4.4 : 2.8;
        obj.rotation.z = (-heading * Math.PI) / 180;
        obj.scale.set(roof ? 2 : 2.7, (line === "14" ? 12 : 17) - (roof ? 3 : 0), roof ? 0.45 : 3);
        obj.updateMatrix();
        mesh.setMatrixAt(i, obj.matrix);
        mesh.setColorAt(i, new T.Color(roof ? "#fff5df" : colors[line]));
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    });
  };
}

// The survey gives plan positions only. These identical crowns are a
// draw-cost proxy, not an estimate of tree dimensions or condition.
export function canopies(scene, points) {
  const mesh = new T.InstancedMesh(
    new T.IcosahedronGeometry(3, 0),
    new T.MeshLambertMaterial({ color: "#768b67" }),
    points.length,
  );
  const matrix = new T.Matrix4();
  points.forEach(([x, y, z], i) => mesh.setMatrixAt(i, matrix.makeTranslation(x, y, z + 6)));
  mesh.computeBoundingSphere();
  scene.add(mesh);
  return mesh;
}
