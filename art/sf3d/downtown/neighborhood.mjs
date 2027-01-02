import * as T from "../node_modules/three/build/three.module.min.js";
import { lifetime } from "../surfaces.mjs";

const walls = ["brick-warehouse", "industrial-loft"];
const roofs = ["roof-dark-bur", "roof-pale-membrane"];
const size = 256;

// Downsample only in this development renderer. Pack window coverage into alpha
// after decoding the opaque facade so RGB survives even where coverage is zero.
async function pages() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const bytes = new Uint8Array(4 * size * size * 4);
  async function read(name) {
    const r = await fetch("data/neighborhood/" + name + ".png");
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
  for (const [layer, name] of [...walls, ...roofs].entries()) {
    const pixels = await read(name);
    if (layer < 2) {
      const mask = await read(name + "-windows");
      for (let i = 0; i < mask.length; i += 4) pixels[i + 3] = mask[i];
    }
    bytes.set(pixels, layer * pixels.length);
  }
  const array = new T.DataArrayTexture(bytes, size, size, 4);
  array.colorSpace = T.SRGBColorSpace;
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

// Extend the Downtown shader at the texture lookup. Preserve the pinned pilot,
// its vertex format, local floor limits, dusk hash, and one draw per batch.
export async function neighborhood(base, renderer) {
  const array = await pages();
  const report = { events: [], bytes: array.image.data.byteLength };
  const update = lifetime(array, renderer, report);
  return {
    ...base,
    neighborhood: report,
    residency(zoom, time) {
      base.residency(zoom, time);
      update(zoom, time);
    },
    apply(batch, rows) {
      base.apply(batch, rows);
      assign(batch, rows);
    },
    material(plain) {
      const m = base.material(plain),
        original = m.onBeforeCompile;
      m.customProgramCacheKey = () => "downtown-neighborhood-v1";
      m.onBeforeCompile = (s, r) => {
        original(s, r);
        s.uniforms.finishes = { value: array };
        const lookup = "vec4 texel=texture(pages,vec3(vLocal.x,-vLocal.y,min(kind,2.)));";
        if (!s.fragmentShader.includes(lookup)) throw Error("Unexpected pilot shader");
        s.fragmentShader =
          "uniform highp sampler2DArray finishes;\n" +
          s.fragmentShader
            .replace(
              lookup,
              `
          vec2 coord=vec2(vLocal.x,-vLocal.y);
          vec2 dx=dFdx(coord),dy=dFdy(coord);
          vec4 texel=kind>=4.?
            textureGrad(finishes,vec3(coord,kind-4.),dx,dy):
            textureGrad(pages,vec3(coord,min(kind,2.)),dx,dy);
          if(kind>=6.)kind=0.;
        `,
            )
            .replace("kind>1.5?8.:4.", "kind==5.?2.:(kind==2.?8.:4.)");
      };
      return m;
    },
  };
}
