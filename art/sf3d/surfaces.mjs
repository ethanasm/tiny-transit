import * as T from "./node_modules/three/build/three.module.min.js";

const files = ["stone", "stone-windows", "glass", "glass-windows", "roof"];
const now = () => performance.now();

// Use the original 512 px sources. Explicit uploads avoid expanding either mask to RGBA.
async function load(name, renderer) {
  const url = new URL("data/sample/tt-mat-" + name + "-v1.png", location.href);
  const start = now();
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw Error("Missing " + name);
  const blob = await res.blob();
  const received = now();
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: "none" });
  if (bitmap.width !== 512 || bitmap.height !== 512) throw Error(name);
  const decoded = now();
  const c = document.createElement("canvas");
  c.width = c.height = 512;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const rgba = ctx.getImageData(0, 0, 512, 512).data;
  const mask = name.endsWith("windows");
  const bytes = mask ? new Uint8Array(512 * 512) : new Uint8Array(rgba.buffer);
  if (mask) for (let i = 0; i < bytes.length; i++) bytes[i] = rgba[i * 4];
  const tex = new T.DataTexture(bytes, 512, 512, mask ? T.RedFormat : T.RGBAFormat);
  if (!mask) tex.colorSpace = T.SRGBColorSpace;
  tex.wrapS = tex.wrapT = T.RepeatWrapping;
  tex.flipY = true;
  tex.generateMipmaps = true;
  tex.magFilter = T.LinearFilter;
  tex.minFilter = T.LinearMipmapLinearFilter;
  tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  tex.needsUpdate = true;
  const prepared = now();
  renderer.initTexture(tex);
  const submitted = now();
  const entry = performance.getEntriesByName(url.href).at(-1);
  return {
    tex,
    info: {
      name,
      body: blob.size,
      transfer: entry?.transferSize ?? null,
      receiveMs: received - start,
      decodeMs: decoded - received,
      packMs: prepared - decoded,
      uploadSubmitMs: submitted - prepared,
      format: mask ? "R8" : "SRGB8_ALPHA8",
      cpuBytes: bytes.byteLength,
      estimatedMipBytes: 349525 * (mask ? 1 : 4),
      anisotropy: tex.anisotropy,
    },
  };
}

export function moduleFit(length, glass) {
  const width = glass ? 2 : 3.5;
  const bays = length < width * 0.75 ? 0 : Math.round(length / width);
  return { bays, repeats: bays / (glass ? 8 : 4) };
}

// Write UVs directly on the same non-indexed vertices before the D5 culling index is built.
// One horizontal datum per solid. Keep a blank base below the last complete 4 m storey.
export function project(batch, rows, height, report) {
  const { position, uv } = batch.mesh.geometry.attributes;
  const key = new T.BufferAttribute(new Float32Array(position.count * 3), 3);
  batch.mesh.geometry.setAttribute("surface", key);
  report.attrBytes += key.array.byteLength;
  batch.spans.forEach(({ firstRoof, endRoof, firstWall, endWall }, i) => {
    const { top, id } = rows[i];
    const glass = top - rows[i].base > 49 || parseInt(id) % 5 === 3;
    const seed = parseInt(id) % 997;
    for (let j = firstRoof; j < endRoof; j++) uv.setXY(j, position.getX(j) / 16, position.getY(j) / 16);
    const walls = [];
    let high = rows[i].base + 2;
    for (let j = firstWall; j < endWall; j += 6) {
      const x = position.getX(j),
        y = position.getY(j);
      const dx = position.getX(j + 1) - x,
        dy = position.getY(j + 1) - y;
      const length = Math.hypot(dx, dy);
      const n = Math.max(1, Math.ceil(length / 2));
      for (let k = 0; k <= n; k++) high = Math.max(high, height(x + (dx * k) / n, y + (dy * k) / n));
      walls.push({ j, length });
    }
    const floors = Math.max(0, Math.floor((top - high - 0.65) / 4));
    for (const { j, length } of walls) {
      const { bays, repeats } = moduleFit(length, glass);
      const kind = bays && floors ? (glass ? 2 : 1) : 3;
      report[kind === 3 ? "blank" : glass ? "glass" : "stone"]++;
      for (let k = 0; k < 6; k++) {
        const end = k === 1 || k === 2 || k === 4;
        uv.setXY(j + k, end ? repeats : 0, (position.getZ(j + k) - top) / 16);
        key.setXYZ(j + k, kind, seed + (j - firstWall) / 6, floors);
      }
    }
  });
}

const fragment = `
  vec2 p = vLocal;
  vec2 dx = dFdx(p), dy = dFdy(p);
  float kind = vSurface.x;
  vec3 base = diffuseColor.rgb;
  if (kind < 0.5) {
    // Retain the D5 parcel variation on low-contrast roofs.
    vec3 roof = textureGrad(tileRoof,p,dx,dy).rgb;
    diffuseColor.rgb = mix(base, roof * (0.55 + 0.70*base), weight * 0.46);
  } else {
    bool glass = kind > 1.5;
    float count = glass ? 8.0 : 4.0;
    vec3 wall = glass ? textureGrad(tileGlass,p,dx,dy).rgb : textureGrad(tileStone,p,dx,dy).rgb;
    float mask = glass ? textureGrad(maskGlass,p,dx,dy).r : textureGrad(maskStone,p,dx,dy).r;
    float floorDepth = -4.0*p.y;
    float panes = kind > 2.5 ? 0.0 : 1.0-smoothstep(vSurface.z-0.02,vSurface.z+0.02,floorDepth);
    vec3 albedo = mix(base * 0.84, wall * (0.87 + base*0.22), panes);
    diffuseColor.rgb = mix(base,albedo,weight);
    // Distant windows fade before a bay becomes subpixel. Only eligible panes emit.
    vec2 cell=floor(p*vec2(count,4.0));
    float size=max(length(dx*vec2(count,4.0)),length(dy*vec2(count,4.0)));
    uint h=uint(round(vSurface.y))*2246822519u ^ uint(cell.x)*3266489917u ^ uint(-cell.y)*668265263u;
    h=(h^(h>>16u))*2246822519u;
    float hash=float((h^(h>>13u))&65535u)/65536.0;
    float on=step(.876,hash)*(1.0-smoothstep(.10,.34,size));
    totalEmissiveRadiance += vec3(.54,.30,.11)*on*mask*panes*weight*night;
  }
`;

export async function surfaces(renderer, pick, dusk) {
  const begin = now();
  const textures = await Promise.all(files.map((name) => load(name, renderer)));
  const report = {
    files: textures.map((x) => x.info),
    loadMs: now() - begin,
    projectMs: 0,
    attrBytes: 0,
    glass: 0,
    stone: 0,
    blank: 0,
  };
  const ray = new T.Ray(new T.Vector3(), new T.Vector3(0, 0, -1)),
    floor = new T.Vector3();
  const height = (x, y) => {
    ray.origin.set(x, y, 1000);
    return pick(ray, 1, floor.set(x, y, 0)).z;
  };
  const weight = { value: 0 };
  return {
    report,
    apply(batch, rows) {
      const t = now();
      project(batch, rows, height, report);
      report.projectMs += now() - t;
    },
    material(plain) {
      const m = plain.clone();
      m.customProgramCacheKey = () => "wall-v1";
      m.onBeforeCompile = (s) => {
        for (const [i, key] of ["tileStone", "maskStone", "tileGlass", "maskGlass", "tileRoof"].entries())
          s.uniforms[key] = { value: textures[i].tex };
        s.uniforms.weight = weight;
        s.uniforms.night = { value: Number(dusk) };
        const vars = "varying vec2 vLocal; varying vec3 vSurface;\n";
        s.vertexShader =
          vars +
          "attribute vec3 surface;\n" +
          s.vertexShader.replace("#include <uv_vertex>", "vLocal = uv; vSurface = surface;");
        s.fragmentShader =
          vars +
          "uniform sampler2D tileStone, maskStone, tileGlass, maskGlass, tileRoof; uniform float weight, night;\n" +
          s.fragmentShader.replace("#include <color_fragment>", "#include <color_fragment>\n" + fragment);
      };
      return m;
    },
    fade(zoom) {
      weight.value = T.MathUtils.smoothstep(zoom, 4.4, 6.4);
    },
  };
}
