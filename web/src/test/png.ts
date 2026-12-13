// Tests only: decode an 8-bit greyscale PNG (as the art pipeline writes occlusion.png) with node:zlib,
// so the tests can read the real mask without a canvas.
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";

export function readGreyPng(path: string): { width: number; height: number; pixels: Uint8Array } {
  const d = readFileSync(path);
  let width = 0;
  let height = 0;
  const idat: Buffer[] = [];
  for (let i = 8; i < d.length; ) {
    const n = d.readUInt32BE(i);
    const type = d.toString("ascii", i + 4, i + 8);
    if (type === "IHDR") {
      width = d.readUInt32BE(i + 8);
      height = d.readUInt32BE(i + 12);
      if (d[i + 16] !== 8 || d[i + 17] !== 0 || d[i + 20] !== 0) throw new Error("not 8-bit greyscale, non-interlaced");
    }
    if (type === "IDAT") idat.push(d.subarray(i + 8, i + 8 + n));
    i += 12 + n;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (width + 1)]!;
    const src = y * (width + 1) + 1;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const a = x ? pixels[row + x - 1]! : 0;
      const b = y ? pixels[row - width + x]! : 0;
      const c = x && y ? pixels[row - width + x - 1]! : 0;
      let pred = 0;
      if (f === 1) pred = a;
      else if (f === 2) pred = b;
      else if (f === 3) pred = (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      pixels[row + x] = (raw[src + x]! + pred) & 255;
    }
  }
  return { width, height, pixels };
}
