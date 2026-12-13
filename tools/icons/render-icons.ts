// Renders the app icons in web/public/icons/ from tools/icons/icon.svg with Playwright's Chromium.
// Run: npx tsx tools/icons/render-icons.ts  (only when the icon art changes; the PNGs are committed)
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const here = import.meta.dirname;
const out = join(here, "../../web/public/icons");
const dataUri = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
// Inline the sprite: a page set from a string cannot load file:// images.
const sprite = await readFile(join(here, "../../web/public/sprites/pcc.svg"), "utf8");
const source = (await readFile(join(here, "icon.svg"), "utf8")).replace("../../web/public/sprites/pcc.svg", dataUri(sprite));
/** The icon with its art scaled about the centre; the background and street still reach the edges. */
const iconAt = (scale: number) =>
  dataUri(source.replace('<g id="art">', `<g id="art" transform="translate(256 256) scale(${scale}) translate(-256 -256)">`));

/** name, pixel size, and art scale (maskable icons keep the streetcar inside the central safe zone). */
const icons: Array<[string, number, number]> = [
  ["apple-touch-icon.png", 180, 1],
  ["icon-192.png", 192, 1],
  ["icon-512.png", 512, 1],
  ["icon-maskable-512.png", 512, 0.78],
];

await mkdir(out, { recursive: true });
const browser = await chromium.launch();
try {
  for (const [name, size, scale] of icons) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent(`<body style="margin:0"><img src="${iconAt(scale)}" style="display:block;width:${size}px;height:${size}px"></body>`);
    // A string, because this tsconfig has no DOM types.
    await page.waitForFunction("document.images[0]?.complete && document.images[0].naturalWidth > 0");
    await page.screenshot({ path: join(out, name), omitBackground: false });
    await page.close();
    console.log(`wrote web/public/icons/${name}`);
  }
} finally {
  await browser.close();
}
