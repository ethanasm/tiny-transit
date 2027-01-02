import * as T from "../node_modules/three/build/three.module.min.js";
import { lifetime, project } from "../surfaces.mjs";

const walls = ["brick-warehouse", "industrial-loft"];
const roofs = ["roof-dark-bur", "roof-pale-membrane"];
const size = 256;

// Downsample only in this development renderer. Pack window coverage into alpha
// after decoding the opaque facade so RGB survives even where coverage is zero.
async function pages() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const bytes = new Uint8Array(7 * size * size * 4);
  const lookup = Uint8Array.from({ length: 256 }, (_, i) =>
    Math.round(255 * T.ColorManagement.colorSpaceToWorking(new T.Color(i / 255, 0, 0), T.SRGBColorSpace).r),
  );
  async function read(name, base) {
    const r = await fetch(
      base ? "data/sample/tt-mat-" + name + "-v1.png" : "data/neighborhood/" + name + ".png",
    );
    if (!r.ok) throw Error("Missing neighborhood texture " + name);
    const bitmap = await createImageBitmap(await r.blob(), { colorSpaceConversion: "none" });
    try {
      if (bitmap.width !== 512 || bitmap.height !== 512) throw Error("Wrong size " + name);
      ctx.drawImage(bitmap, 0, 0, size, size);
      return ctx.getImageData(0, 0, size, size).data;
    } finally {
      bitmap.close();
    }
  }
  for (const [layer, name] of ["roof", "stone", "glass", ...walls, ...roofs].entries()) {
    const pixels = await read(name, layer < 3);
    if (layer >= 1 && layer <= 4) {
      const mask = await read(name + "-windows", layer < 3);
      for (let i = 0; i < mask.length; i += 4) pixels[i + 3] = mask[i];
    }
    for (let i = 0; i < pixels.length; i += 4) {
      const offset = layer * pixels.length + i;
      bytes[offset] = lookup[pixels[i]];
      bytes[offset + 1] = lookup[pixels[i + 1]];
      bytes[offset + 2] = lookup[pixels[i + 2]];
      bytes[offset + 3] = pixels[i + 3];
    }
  }
  const array = new T.DataArrayTexture(bytes, size, size, 7);
  array.wrapS = array.wrapT = T.RepeatWrapping;
  array.generateMipmaps = true;
  array.minFilter = T.LinearMipmapLinearFilter;
  array.magFilter = T.LinearFilter;
  return array;
}

export function assign(batch, rows) {
  const { position, uv, surface } = batch.mesh.geometry.attributes;
  batch.spans.forEach(({ firstRoof, endRoof, firstWall, endWall }, i) => {
    const { wall, roof } = rows[i];
    const layer = roofs.indexOf(roof);
    if (layer >= 0) for (let j = firstRoof; j < endRoof; j++) surface.setX(j, 6 + layer);
    if (!wall) return;
    const [kind, bays, width] = {
      stone: [1, 4, 14],
      glass: [2, 8, 16],
      "brick-warehouse": [4, 4, 16],
      "industrial-loft": [5, 2, 16],
    }[wall];
    for (let j = firstWall; j < endWall; j += 6) {
      const length = Math.hypot(
        position.getX(j + 1) - position.getX(j),
        position.getY(j + 1) - position.getY(j),
      );
      const count = length < (0.75 * width) / bays ? 0 : Math.round((length * bays) / width);
      for (let k = 0; k < 6; k++) {
        uv.setX(j + k, [1, 2, 4].includes(k) ? count / bays : 0);
        surface.setX(j + k, count && surface.getZ(j) > 0 ? kind : 3);
      }
    }
  });
}

// One sampler for the complete close-range palette. Layers 0..2 retain
// the sample order. Kind 3 is the blank plinth, so 4..7 use layers 3..6.
export async function neighborhood(renderer, pick, nightMode) {
  const array = await pages();
  const report = {
    events: [],
    bytes: array.image.data.byteLength,
    attrBytes: 0,
    stone: 0,
    glass: 0,
    blank: 0,
  };
  const weight = { value: 0 },
    night = { value: Number(nightMode) };
  const ray = new T.Ray(new T.Vector3(), new T.Vector3(0, 0, -1)),
    floor = new T.Vector3();
  function height(x, y) {
    ray.origin.set(x, y, 1000);
    return pick(ray, 1, floor.set(x, y, 0)).z;
  }
  return {
    neighborhood: report,
    residency: lifetime(array, renderer, report),
    lighting(enabled) {
      night.value = Number(enabled);
    },
    fade(zoom) {
      weight.value = T.MathUtils.smoothstep(zoom, 4.4, 6.4);
    },
    within() {
      return weight.value > 0;
    },
    apply(batch, rows) {
      project(batch, rows, height, report, true);
      assign(batch, rows);
    },
    material(plain) {
      const m = plain.clone();
      m.customProgramCacheKey = () => "downtown-neighborhood-v2";
      m.onBeforeCompile = (s) => {
        Object.assign(s.uniforms, { pages: { value: array }, night, weight });
        const vars = "varying vec2 localUV; varying vec4 finish; varying vec2 cells;\n";
        s.vertexShader =
          vars +
          "attribute vec3 surface;\n" +
          s.vertexShader.replace(
            "#include <uv_vertex>",
            `
          localUV=uv;
          float parcel=floor(surface.y/1024.);
          float kind=surface.x;
          float page=kind<3.?kind:kind-1.;
          finish=vec4(page,mod(surface.y,1024.)+parcel,surface.z,fract(parcel*.618034)-.5);
          cells=vec2(kind==5.?2.:(kind==2.?8.:4.),kind==3.?0.:4.);
        `,
          );
        s.fragmentShader =
          vars +
          "uniform highp sampler2DArray pages; uniform float night,weight;\n" +
          s.fragmentShader.replace(
            "#include <color_fragment>",
            `
          #include <color_fragment>
          float page=round(finish.x);
          vec4 texel=texture(pages,vec3(localUV.x,-localUV.y,page));
          bool roof=page<0.5||page>4.5;
          float panes=cells.y<0.5||roof?0.:1.-smoothstep(finish.z-.02,finish.z+.02,-4.*localUV.y);
          vec3 base=diffuseColor.rgb;
          vec3 tone=texel.rgb*(.87+base*.22+vec3(.36,.23,.12)*finish.w);
          vec3 wall=mix(base*.84,tone,panes);
          diffuseColor.rgb=mix(base,roof?mix(base,texel.rgb*(.55+.70*base),.46):wall,weight);
          vec2 cell=floor(localUV*cells);
          float size=max(length(dFdx(localUV)*cells),length(dFdy(localUV)*cells));
          uint h=uint(round(finish.y))*2246822519u ^ uint(cell.x)*3266489917u ^ uint(max(0.,-cell.y))*668265263u;
          h=(h^(h>>16u))*2246822519u;
          float hash=float((h^(h>>13u))&65535u)/65536.;
          float on=step(.876,hash)*(1.-smoothstep(.10,.34,size));
          totalEmissiveRadiance+=vec3(.54,.30,.11)*on*texel.a*panes*weight*night;
        `,
          );
      };
      return m;
    },
  };
}
