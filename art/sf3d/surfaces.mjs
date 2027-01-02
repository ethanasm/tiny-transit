import * as T from "./node_modules/three/build/three.module.min.js";

const files = ["stone", "stone-windows", "glass", "glass-windows", "roof"];
const now = () => performance.now();

// Use the original 512 px sources. Explicit uploads avoid expanding either mask to RGBA.
async function load(name, renderer, anisotropy, stageOnly) {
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
  if (stageOnly)
    return {
      bytes,
      info: {
        name,
        body: blob.size,
        transfer: performance.getEntriesByName(url.href).at(-1)?.transferSize ?? null,
        receiveMs: received - start,
        decodeMs: decoded - received,
        packMs: now() - decoded,
      },
    };
  const tex = new T.DataTexture(bytes, 512, 512, mask ? T.RedFormat : T.RGBAFormat);
  if (!mask) tex.colorSpace = T.SRGBColorSpace;
  tex.wrapS = tex.wrapT = T.RepeatWrapping;
  tex.flipY = true;
  tex.generateMipmaps = true;
  tex.magFilter = T.LinearFilter;
  tex.minFilter = T.LinearMipmapLinearFilter;
  tex.anisotropy = Math.min(anisotropy, renderer.capabilities.getMaxAnisotropy());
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
export function project(batch, rows, height, report, parcel = false) {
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
        key.setXYZ(j + k, kind, (parcel ? seed * 1024 : seed) + (j - firstWall) / 6, floors);
      }
    }
  });
}

function fragment(lit) {
  return `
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

    float floorDepth = -4.0*p.y;
    float panes = kind > 2.5 ? 0.0 : 1.0-smoothstep(vSurface.z-0.02,vSurface.z+0.02,floorDepth);
    vec3 albedo = mix(base * 0.84, wall * (0.87 + base*0.22), panes);
    diffuseColor.rgb = mix(base,albedo,weight);
    ${
      lit
        ? `float mask = glass ? textureGrad(maskGlass,p,dx,dy).r : textureGrad(maskStone,p,dx,dy).r;
    // Distant windows fade before a bay becomes subpixel. Only eligible panes emit.
    vec2 cell=floor(p*vec2(count,4.0));
    float size=max(length(dx*vec2(count,4.0)),length(dy*vec2(count,4.0)));
    uint h=uint(round(vSurface.y))*2246822519u ^ uint(cell.x)*3266489917u ^ uint(-cell.y)*668265263u;
    h=(h^(h>>16u))*2246822519u;
    float hash=float((h^(h>>13u))&65535u)/65536.0;
    float on=step(.876,hash)*(1.0-smoothstep(.10,.34,size));
    totalEmissiveRadiance += vec3(.54,.30,.11)*on*mask*panes*weight*night;`
        : ""
    }
  }
`;
}

// Same five source PNGs. The daytime paths have no mask fetch or emissive shader.
// The two intermediate controls keep v1's wall projection and sampler layout.

export async function surfaces(renderer, pick, dusk, variant = "sample") {
  const fast = ["fast", "local"].includes(variant);
  const local = variant === "local";
  const lit = dusk || variant === "sample";
  const inputs = lit ? files : files.filter((n) => !n.endsWith("windows"));
  const begin = now();
  const textures = await Promise.all(
    inputs.map((name) => load(name, renderer, variant === "linear" ? 1 : 4, fast)),
  );
  const report = {
    files: textures.map((x) => x.info),
    loadMs: now() - begin,
    projectMs: 0,
    attrBytes: 0,
    glass: 0,
    stone: 0,
    blank: 0,
  };
  const array = fast ? prepareArray(textures, dusk, report) : null;
  const residency = fast ? lifetime(array, renderer, report) : null;
  const night = { value: Number(dusk) };
  const center = { value: new T.Vector2() };
  const ray = new T.Ray(new T.Vector3(), new T.Vector3(0, 0, -1)),
    floor = new T.Vector3();
  const height = (x, y) => {
    ray.origin.set(x, y, 1000);
    return pick(ray, 1, floor.set(x, y, 0)).z;
  };
  const weight = { value: 0 };
  return {
    report,
    residency,
    lighting(enabled) {
      night.value = Number(enabled);
    },
    within(distance) {
      return !fast || (weight.value > 0 && (!local || distance < 170));
    },
    apply(batch, rows) {
      const t = now();
      project(batch, rows, height, report, fast);
      report.projectMs += now() - t;
    },
    material(plain) {
      const m = plain.clone();
      m.customProgramCacheKey = () => variant + "-" + dusk;
      if (fast) {
        m.onBeforeCompile = (s) => arrayShader(s, array, center, weight, dusk, local, night);
        return m;
      }
      m.onBeforeCompile = (s) => {
        for (const [i, key] of (lit
          ? ["tileStone", "maskStone", "tileGlass", "maskGlass", "tileRoof"]
          : ["tileStone", "tileGlass", "tileRoof"]
        ).entries())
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
          s.fragmentShader.replace(
            "#include <color_fragment>",
            "#include <color_fragment>\n" + fragment(lit),
          );
      };
      return m;
    },
    fade(zoom, focus) {
      center.value.copy(focus);
      weight.value = local ? T.MathUtils.smoothstep(zoom, 5.5, 7.8) : T.MathUtils.smoothstep(zoom, 4.4, 6.4);
    },
  };
}

// Convert sRGB once at import. A linear mask can share the unused fourth byte
// of each opaque color texel. Top-down PNG rows are flipped by the shader.
function prepareArray(inputs, dusk, report) {
  const start = now();
  const lookup = Uint8Array.from({ length: 256 }, (_, i) =>
    Math.round(255 * T.ColorManagement.colorSpaceToWorking(new T.Color(i / 255, 0, 0), T.SRGBColorSpace).r),
  );
  const planes = Object.fromEntries(inputs.map((x) => [x.info.name, x.bytes]));
  const data = new Uint8Array(3 * 512 * 512 * 4);
  for (const [index, key] of ["roof", "stone", "glass"].entries()) {
    const rgb = planes[key],
      mask = planes[key + "-windows"];
    let j = index * rgb.length;
    for (let i = 0; i < rgb.length; i += 4) {
      data[j++] = lookup[rgb[i]];
      data[j++] = lookup[rgb[i + 1]];
      data[j++] = lookup[rgb[i + 2]];
      data[j++] = dusk && mask ? mask[i / 4] : 0;
    }
  }
  // Release staging buffers. Retain only the array bytes for subsequent visits.
  inputs.length = 0;
  const array = new T.DataArrayTexture(data, 512, 512, 3);
  array.wrapS = array.wrapT = T.RepeatWrapping;
  array.generateMipmaps = true;
  array.magFilter = T.LinearFilter;
  array.minFilter = T.LinearMipmapLinearFilter;
  Object.assign(report, {
    arrayMs: now() - start,
    cpuBytes: data.byteLength,
    estimatedMipBytes: 349525 * 3 * 4,
    events: [],
  });
  return array;
}

export function lifetime(array, renderer, report) {
  let resident = false,
    since = null;
  return (zoom, seconds) => {
    if (zoom > 2) since = null;
    if (!resident && zoom >= 4) {
      const start = now();
      array.needsUpdate = true;
      renderer.initTexture(array);
      report.events.push({ type: "upload", seconds, zoom, ms: now() - start });
      resident = true;
    } else if (resident && zoom <= 2) {
      since ??= seconds;
      if (seconds - since >= 0.65) {
        array.dispose();
        report.events.push({ type: "dispose", seconds, zoom });
        resident = false;
      }
    }
  };
}

function arrayShader(s, array, center, weight, dusk, local, night) {
  Object.assign(s.uniforms, { pages: { value: array }, focus: center, weight, night });
  const vars = "varying vec2 vLocal; varying vec3 vSurface; varying vec2 vMix;\n";
  s.vertexShader =
    vars +
    "attribute vec3 surface; uniform vec2 focus; uniform float weight;\n" +
    s.vertexShader.replace(
      "#include <uv_vertex>",
      `
   vLocal=uv;
   float parcel=floor(surface.y/1024.);
   vSurface=vec3(surface.x,mod(surface.y,1024.)+parcel,surface.z);
   float radius=${local ? "1.-smoothstep(95.,170.,distance(position.xy,focus))" : "1."};
   vMix=vec2(radius*weight,fract(parcel*.618034)-.5);
 `,
    );
  const light = dusk
    ? `
    vec2 span=vec2(kind>1.5?8.:4.,4.);
    vec2 cell=floor(vLocal*span);
    float size=max(length(dFdx(vLocal)*span),length(dFdy(vLocal)*span));
    uint h=uint(round(vSurface.y))*2246822519u ^ uint(cell.x)*3266489917u ^ uint(max(0.,-cell.y))*668265263u;
    h=(h^(h>>16u))*2246822519u;
    float hash=float((h^(h>>13u))&65535u)/65536.;
    float on=step(.876,hash)*(1.-smoothstep(.10,.34,size));
    totalEmissiveRadiance+=vec3(.54,.30,.11)*on*texel.a*panes*vMix.x*night;
 `
    : "";
  s.fragmentShader =
    vars +
    "uniform highp sampler2DArray pages; uniform float night;\n" +
    s.fragmentShader.replace(
      "#include <color_fragment>",
      `
    #include <color_fragment>
    float kind=round(vSurface.x);
    vec4 texel=texture(pages,vec3(vLocal.x,-vLocal.y,min(kind,2.)));
    vec3 base=diffuseColor.rgb;
    float panes=kind==3.?0.:1.-smoothstep(vSurface.z-.02,vSurface.z+.02,-4.*vLocal.y);
    vec3 tone=texel.rgb*(.87+base*.22+vec3(.36,.23,.12)*vMix.y);
    vec3 wall=mix(base*.84,tone,panes);
    vec3 roof=mix(base,texel.rgb*(.55+.70*base),.46);
    diffuseColor.rgb=mix(base,kind==0.?roof:wall,vMix.x);
    ${light}
 `,
    );
}
