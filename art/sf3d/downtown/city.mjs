import * as T from "../node_modules/three/build/three.module.min.js";
// Same All SF projection as shared/src/city-places.ts. This low resolution
// surround is context only. Only the survey patch is elevated or pickable.
export async function surround(scene, data, refresh) {
  const [lat, lon] = data.origin,
    [ex, ny] = data.scale;
  const img = await new T.TextureLoader().loadAsync("data/city.jpg");
  img.colorSpace = T.SRGBColorSpace;
  img.generateMipmaps = false;
  img.minFilter = T.LinearFilter;
  const city = new T.Mesh(new T.PlaneGeometry(0.186 * ex, 0.141 * ny), new T.MeshBasicMaterial({ map: img }));
  city.position.set((-122.526 + 0.093 - lon) * ex, (37.84 - 0.0705 - lat) * ny, -1);
  scene.add(city);
  const tiles = [];
  // Existing All SF level 2 tiles continue the base art past the 3D boundary.
  // Delay requests until the first foreground callback, independent of startup.
  const width = (0.186 * ex * 128) / 1500,
    height = (0.141 * ny * 128) / 1080;
  const loader = new T.TextureLoader();
  for (let x = 6; x < 10; x++)
    for (let y = 1; y < 5; y++) {
      const tile = new T.Mesh(new T.PlaneGeometry(width, height), new T.MeshBasicMaterial());
      tile.position.set(
        (-122.526 - lon) * ex + (x + 0.5) * width,
        (37.84 - lat) * ny - (y + 0.5) * height,
        -0.5,
      );
      tile.visible = false;
      tile.userData.url = "data/context/" + x + "_" + y + ".jpg";
      scene.add(tile);
      tiles.push(tile);
    }
  const patch = new T.Box2(new T.Vector2(...data.bounds.slice(0, 2)), new T.Vector2(...data.bounds.slice(2)));
  const ground = new T.Plane(new T.Vector3(0, 0, 1), 0.5);
  const cover = new T.Box2(),
    point = new T.Vector3();
  let revision = -1;
  const deferred = new Map();
  let cityReleased = false;
  function show(mesh, visible, now) {
    mesh.visible = visible;
    const texture = mesh.material.map;
    if (visible) {
      deferred.delete(mesh);
      if (mesh === city) cityReleased = false;
    } else if (texture && !deferred.has(mesh) && !(mesh === city && cityReleased))
      deferred.set(mesh, now + 650);
  }
  function update(view, now) {
    // Unproject the viewport to avoid drawing tiles hidden behind the
    // detailed survey. Use the original city art until each tile is ready.
    if (view.revision !== revision) {
      revision = view.revision;
      cover.makeEmpty();
      for (const x of [0, innerWidth])
        for (const y of [0, innerHeight]) {
          const ray = view.rayAt(x, y);
          ray.intersectPlane(ground, point);
          cover.expandByPoint(point);
        }
      const behind = view.tilt > 0 && patch.containsBox(cover);
      show(city, !behind, now);
      for (const tile of tiles) {
        const { x, y } = tile.position;
        const wanted =
          !behind &&
          x + width / 2 >= cover.min.x &&
          x - width / 2 <= cover.max.x &&
          y + height / 2 >= cover.min.y &&
          y - height / 2 <= cover.max.y;
        const info = tile.userData;
        info.wanted = wanted;
        show(tile, wanted && !!tile.material.map, now);
        if (!wanted || tile.material.map || info.loading || info.failed) continue;
        info.loading = true;
        loader.load(
          info.url,
          (tex) => {
            info.loading = false;
            if (!info.wanted) {
              tex.dispose();
              return;
            }
            tex.colorSpace = T.SRGBColorSpace;
            tex.generateMipmaps = false;
            tex.minFilter = T.LinearFilter;
            tile.material.map = tex;
            tile.material.needsUpdate = true;
            tile.visible = true;
            refresh();
          },
          undefined,
          () => {
            info.failed = true;
            info.loading = false;
          },
        );
      }
    }
    for (const [mesh, deadline] of deferred)
      if (deadline <= now) {
        deferred.delete(mesh);
        mesh.material.map?.dispose();
        if (mesh !== city) mesh.material.map = null;
        else {
          img.needsUpdate = true;
          cityReleased = true;
        }
      }
  }
  return {
    update,
    get resident() {
      return tiles.filter((t) => t.material.map).length;
    },
    lighting(n) {
      for (const obj of [city, ...tiles]) obj.material.color.set(n ? 0x898fb3 : 0xffffff);
    },
  };
}
// Compress upper stories locally in a section, keeping footprints, ground
// vertices, road elevations and access annotations in their own coordinates.
export function reveal(architecture) {
  const tagged = new WeakSet(),
    focus = new T.Vector3();
  function patch(material) {
    if (tagged.has(material)) return;
    tagged.add(material);
    const compile = material.onBeforeCompile,
      key = material.customProgramCacheKey();
    material.customProgramCacheKey = () => key + "-downtown";
    material.onBeforeCompile = function (shader, renderer) {
      compile.call(this, shader, renderer);
      shader.uniforms.sectionCenter = { value: focus };
      shader.vertexShader =
        "uniform vec3 sectionCenter;\n" +
        shader.vertexShader.replace(
          "#include <project_vertex>",
          `
      #include <project_vertex>
      if(sectionCenter.z>0.0){
        vec4 placed=vec4(transformed,1.);
        #ifdef USE_INSTANCING
          placed=instanceMatrix*placed;
        #endif
        vec4 worldSection=modelMatrix*placed;
        float strength=1.-smoothstep(345.,550.,distance(worldSection.xy,sectionCenter.xy));
        worldSection.z-=max(worldSection.z-15.,0.)*.97*strength*sectionCenter.z;
        gl_Position=projectionMatrix*viewMatrix*worldSection;
      }`,
        );
    };
    material.needsUpdate = true;
  }
  return (view, enabled, refresh) => {
    focus.set(view.center.x, view.center.y, Number(enabled));
    if (refresh)
      architecture.traverse((obj) => {
        if (obj.material) patch(obj.material);
      });
  };
}
// Keep a single top-down rendering of the static survey. The dynamic
// fleet and interactive traces never enter this texture.
export function overview(scene, map, renderer) {
  const target = new T.WebGLRenderTarget(1024, 1024, {
    generateMipmaps: true,
    minFilter: T.LinearMipmapLinearFilter,
  });
  const camera = new T.OrthographicCamera(-960, 960, 960, -960, 1, 2000);
  camera.position.set(1440, 1480, 1000);
  const plane = new T.Mesh(
    new T.PlaneGeometry(1920, 1920),
    new T.MeshBasicMaterial({ map: target.texture, transparent: true, depthWrite: false }),
  );
  plane.position.set(1440, 1480, 0);
  plane.visible = false;
  scene.add(plane);
  let valid = false;
  return {
    get weight() {
      return plane.visible ? plane.material.opacity : 0;
    },
    invalidate() {
      valid = false;
    },
    show(flat, fleet, zoom) {
      if (flat && zoom <= 1.001) {
        map.visible = plane.visible = false;
        return;
      }
      plane.material.opacity = Math.min(1, (zoom - 1) / 0.55);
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
