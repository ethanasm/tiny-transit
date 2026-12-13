// Renders every app icon from tools/icons/icon.svg with Playwright's Chromium:
// - web/public/icons/: the installed web app icons, the maskable icon and the PNG favicon
// - web/public/favicon.svg: the SVG favicon (the icon on a rounded tile)
// - ios/TinyTransit/Assets.xcassets/AppIcon.appiconset/: the iPhone icon, light, dark and tinted
// Run: npx tsx tools/icons/render-icons.ts  (only when the icon art changes; the outputs are committed)
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const here = import.meta.dirname;
const web = join(here, "../../web/public");
const ios = join(here, "../../ios/TinyTransit/Assets.xcassets/AppIcon.appiconset");
const source = await readFile(join(here, "icon.svg"), "utf8");
const dataUri = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;

/** The icon with its art scaled about the centre; the sky and the ground band still reach the edges. */
const scaled = (svg: string, scale: number) =>
  svg.replace('<g id="art">', `<g id="art" transform="translate(256 256) scale(${scale}) translate(-256 -256)">`);
/** The same scene at night, for the iOS dark appearance. */
const night = (svg: string) => svg.replace('stop-color="#2b2f6b"', 'stop-color="#0d0f2a"').replace('stop-color="#f08a5d"', 'stop-color="#4a2f5c"');
/** The icon on a rounded tile with transparent corners, for browser tabs. */
const tile = (svg: string) =>
  svg
    .replace("<defs>", '<defs>\n    <clipPath id="tile"><rect width="512" height="512" rx="104"/></clipPath>')
    .replace(/(<\/defs>)([\s\S]*)(<\/svg>)/, '$1\n  <g clip-path="url(#tile)">$2</g>\n$3');

interface Icon {
  path: string;
  size: number;
  svg: string;
  /** Opaque output with no alpha channel (App Store icons must not have one). */
  opaque?: boolean;
  filter?: string;
}

const icons: Icon[] = [
  { path: join(web, "icons/apple-touch-icon.png"), size: 180, svg: source },
  { path: join(web, "icons/icon-192.png"), size: 192, svg: source },
  { path: join(web, "icons/icon-512.png"), size: 512, svg: source },
  // Android's safe zone is the central circle of 80% diameter; 0.8 keeps both train faces inside it.
  { path: join(web, "icons/icon-maskable-512.png"), size: 512, svg: scaled(source, 0.8) },
  { path: join(web, "icons/favicon-32.png"), size: 32, svg: tile(source) },
  { path: join(ios, "AppIcon.png"), size: 1024, svg: source, opaque: true },
  { path: join(ios, "AppIcon-dark.png"), size: 1024, svg: night(source), opaque: true },
  { path: join(ios, "AppIcon-tinted.png"), size: 1024, svg: night(source), opaque: true, filter: "grayscale(1)" },
];

await mkdir(join(web, "icons"), { recursive: true });
await mkdir(ios, { recursive: true });
await writeFile(join(web, "favicon.svg"), tile(source));
console.log("wrote web/public/favicon.svg");

const browser = await chromium.launch();
try {
  for (const icon of icons) {
    const page = await browser.newPage({ viewport: { width: icon.size, height: icon.size } });
    const style = `display:block;width:${icon.size}px;height:${icon.size}px;${icon.filter ? `filter:${icon.filter}` : ""}`;
    await page.setContent(`<body style="margin:0;background:${icon.opaque ? "#000" : "transparent"}"><img src="${dataUri(icon.svg)}" style="${style}"></body>`);
    // A string, because this tsconfig has no DOM types.
    await page.waitForFunction("document.images[0]?.complete && document.images[0].naturalWidth > 0");
    if (icon.opaque) {
      // Through JPEG and back with sips: PNG screenshots always carry an alpha channel.
      const jpeg = `${icon.path}.jpg`;
      await page.screenshot({ path: jpeg, type: "jpeg", quality: 100 });
      execFileSync("sips", ["-s", "format", "png", jpeg, "--out", icon.path], { stdio: "ignore" });
      execFileSync("rm", [jpeg]);
    } else {
      await page.screenshot({ path: icon.path, omitBackground: true });
    }
    await page.close();
    console.log(`wrote ${icon.path.slice(icon.path.indexOf(icon.path.includes("/ios/") ? "ios/" : "web/"))}`);
  }
} finally {
  await browser.close();
}
