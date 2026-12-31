// Renders every app icon from tools/icons/icon.svg with Playwright's Chromium:
// - web/public/icons/: the installed web app icons, the maskable icon and the PNG favicon
// - web/public/favicon.svg: the SVG favicon (the icon on a rounded tile)
// - ios/TinyTransit/Assets.xcassets/AppIcon.appiconset/: the iPhone icon, light, dark and tinted
// Change by hand too: the front page's bare mark (web/public/front/mark.svg) and the link preview (web/public/share.jpg).
// Run: npx tsx tools/icons/render-icons.ts  (only when the icon art changes; the outputs are committed)
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const here = import.meta.dirname;
const web = join(here, "../../web/public");
const ios = join(here, "../../ios/TinyTransit/Assets.xcassets/AppIcon.appiconset");
const source = await readFile(join(here, "icon.svg"), "utf8");
const dataUri = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;

/** The icon with its art scaled about the centre; the background still reaches the edges. */
const scaled = (svg: string, scale: number) => {
  if (!svg.includes('<g id="art"')) throw new Error('icon.svg has no <g id="art"');
  return svg.replace('<g id="art"', `<g id="art" transform="translate(512 512) scale(${scale}) translate(-512 -512)"`);
};
/** Swaps colours, and fails if the art no longer has one of them. */
const recolour = (svg: string, colours: Record<string, string>) =>
  Object.entries(colours).reduce((out, [from, to]) => {
    if (!out.includes(from)) throw new Error(`icon.svg has no ${from}`);
    return out.replaceAll(from, to);
  }, svg);
/** The same trails on black, for the iOS dark appearance. */
const night = (svg: string) => recolour(svg, { "#0b0d11": "#000000" });
/** White and grey on black, which iOS tints itself. */
const grey = (svg: string) =>
  recolour(svg, { "#0b0d11": "#000000", "#ffd08a": "#ffffff", "#fffaf0": "#ffffff", "#ff8a4d": "#8e8e8e", "#ff3b30": "#8e8e8e" });
/** The icon on a rounded tile with transparent corners, for browser tabs. */
const tile = (svg: string) =>
  svg
    .replace("<defs>", '<defs>\n    <clipPath id="tile"><rect width="1024" height="1024" rx="230"/></clipPath>')
    .replace(/(<\/defs>)([\s\S]*)(<\/svg>)/, '$1\n  <g clip-path="url(#tile)">$2</g>\n$3');

interface Icon {
  path: string;
  size: number;
  svg: string;
  /** Opaque output with no alpha channel (App Store icons must not have one). */
  opaque?: boolean;
}

const icons: Icon[] = [
  { path: join(web, "icons/apple-touch-icon.png"), size: 180, svg: source },
  { path: join(web, "icons/icon-192.png"), size: 192, svg: source },
  { path: join(web, "icons/icon-512.png"), size: 512, svg: source },
  // Android's safe zone is the central circle of 80% diameter; 0.8 keeps both trails inside it.
  { path: join(web, "icons/icon-maskable-512.png"), size: 512, svg: scaled(source, 0.8) },
  { path: join(web, "icons/favicon-32.png"), size: 32, svg: tile(source) },
  { path: join(ios, "AppIcon.png"), size: 1024, svg: source, opaque: true },
  { path: join(ios, "AppIcon-dark.png"), size: 1024, svg: night(source), opaque: true },
  { path: join(ios, "AppIcon-tinted.png"), size: 1024, svg: grey(source), opaque: true },
];

await mkdir(join(web, "icons"), { recursive: true });
await mkdir(ios, { recursive: true });
await writeFile(join(web, "favicon.svg"), tile(source));
console.log("wrote web/public/favicon.svg");

const browser = await chromium.launch();
try {
  for (const icon of icons) {
    const page = await browser.newPage({ viewport: { width: icon.size, height: icon.size } });
    const style = `display:block;width:${icon.size}px;height:${icon.size}px`;
    await page.setContent(`<body style="margin:0;background:${icon.opaque ? "#000" : "transparent"}"><img src="${dataUri(icon.svg)}" style="${style}"></body>`);
    // A string, because this tsconfig has no DOM types.
    await page.waitForFunction("document.images[0]?.complete && document.images[0].naturalWidth > 0");
    const png = await page.screenshot({ omitBackground: !icon.opaque });
    // Byte 25 is the PNG colour type: 2 is RGB, 6 is RGB with alpha.
    if (icon.opaque && png[25] !== 2) throw new Error(`${icon.path} has an alpha channel`);
    await writeFile(icon.path, png);
    await page.close();
    console.log(`wrote ${icon.path.slice(icon.path.indexOf(icon.path.includes("/ios/") ? "ios/" : "web/"))}`);
  }
} finally {
  await browser.close();
}
