// Vite plugin that writes dist/sw.js: the service worker in web/pwa/sw.js with its precache list
// and cache versions filled in from the build output and web/public. It also writes
// dist/lidar/version.json, which names the map art, so a page can tell that the art has changed.
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { Plugin } from "vite";

// Cache the shell and small map layers at install. Fetch tiles on first use.
// Static documents are reached through their own URLs outside the app shell.
const isLidar = (path: string) => path.startsWith("lidar/");
const isCity = (path: string) => path.startsWith("sf/");
const SHELL_MAP_FILES = ["manifest.json", "extent.json", "water.json", "water.png", "windows.json", "occlusion.json", "occlusion.png"];
/** Only for crawlers, link previews and iOS, so not worth a rider's download. */
const NOT_FOR_RIDERS = ["_headers", ".well-known/apple-app-site-association", "robots.txt", "share.jpg", "fonts/hanken-grotesk-LICENSE.txt"];
/** The new home has it beside its name. */
const LOGO = "front/mark.svg";
/** The stops and the tracks, without which neither map can open. */
const RAIL = "sf/rail.json";
/** Shown only to people who haven't subscribed, and fetched when it is: the demo and the front page. */
const isDemo = (path: string) => path.startsWith("demo/") || (path.startsWith("front/") && path !== LOGO) || ["front.css", "help.css"].includes(path);
/** Parts of Metro Board, which nobody gets without asking for it. */
const isUnreleased = (name: string) => /^assets\/board-/.test(name);
/** The page that a shared ride's link opens. It is for people without the app, and needs the network anyway. */
const isRide = (name: string) => name === "r.html" || /^assets\/(ride-page|(day|dusk)(-tall)?)-/.test(name);
const isShellPublicFile = (path: string) =>
  !isDemo(path) && !NOT_FOR_RIDERS.includes(path) && !path.endsWith(".html") &&
  (!isCity(path) || path === RAIL) && (!isLidar(path) || SHELL_MAP_FILES.includes(path.slice("lidar/".length)));

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && e.name !== ".DS_Store")
    .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join("/"))
    .sort();
}

/** Keep the original LiDAR version format for upgrades from Market-only builds. */
function addFile(hash: ReturnType<typeof createHash>, name: string, body: string | Uint8Array) {
  hash.update(name).update("\0").update(body).update("\0");
}

function hashOf(files: Array<[string, string | Uint8Array]>): string {
  const h = createHash("sha256");
  for (const [name, body] of files) addFile(h, name, body);
  return h.digest("hex").slice(0, 12);
}

/** The built file that names the art. Not in web/public: the build writes it. */
export const ART_VERSION_FILE = "lidar/version.json";

/** A name for the art that changes when the map changes: a repainted tile, a new mask, a new description. */
export function artVersion(publicFiles: Array<[string, Uint8Array]>): string {
  return hashOf(publicFiles.filter(([path]) => isLidar(path)));
}

/** What dist/lidar/version.json holds. The page compares its text with the one it started with (web/src/map/files.ts). */
const versionText = (art: string) => `${JSON.stringify({ art })}\n`;
export const artVersionFile = (publicFiles: Array<[string, Uint8Array]>) => versionText(artVersion(publicFiles));

export interface ServiceWorkerInputs {
  /** Build output: file name to contents, as Rollup reports it. */
  bundle: Array<[string, string | Uint8Array]>;
  /** web/public: path relative to it, to contents. */
  publicFiles: Array<[string, Uint8Array]>;
  template: string;
  /** In production only shell files are retained after hashing the art in batches. */
  versions?: { lidar: string; sf: string };
}

/** The service worker source for one build. Pure, so it can be tested without a build. */
export function serviceWorkerSource({ bundle, publicFiles, template, versions }: ServiceWorkerInputs): string {
  const built = bundle.filter(([name]) => !name.endsWith(".map") && name !== "sw.js" && !isUnreleased(name) && !isRide(name));
  const shellPublic = publicFiles.filter(([path]) => isShellPublicFile(path));
  // The page is cached as "/": Cloudflare redirects /index.html to /, and a browser refuses a
  // redirected response for a navigation.
  const url = (name: string) => (name === "index.html" ? "/" : `/${name}`);
  const precache = ["/", ...built.map(([n]) => url(n)), ...shellPublic.map(([p]) => `/${p}`), `/${ART_VERSION_FILE}`];
  const unique = [...new Set(precache)];
  const art = versions?.lidar ?? artVersion(publicFiles);
  const sf = versions?.sf ?? hashOf(publicFiles.filter(([path]) => isCity(path)));
  const shell = `tt-shell-${hashOf([["sw.js", template], ...built, ...shellPublic, [ART_VERSION_FILE, art]])}`;
  const map = `tt-map-${art}`;
  // An HTTP 200 containing fallback HTML must fail the install instead of
  // permanently replacing a mask or description in the offline shell.
  const checksum = (data: string | Uint8Array) => "sha256-" + createHash("sha256").update(data).digest("base64");
  const integrity = Object.fromEntries(shellPublic
    .filter(([path]) => isLidar(path))
    .map(([path, data]) => [url(path), checksum(data)]));
  integrity[url(ART_VERSION_FILE)] = checksum(versionText(art));
  return template
    .replace("__TT_INTEGRITY__", JSON.stringify(integrity))
    .replace("__TT_SHELL_VERSION__", JSON.stringify(shell))
    .replace("__TT_MAP_VERSION__", JSON.stringify(map))
    .replace("__TT_CITY_VERSION__", JSON.stringify(`tt-sf-${sf}`))
    .replace("__TT_PRECACHE__", JSON.stringify(unique));
}

export function serviceWorker(): Plugin {
  let publicDir = "";
  let outDir = "";
  return {
    name: "tiny-transit:service-worker",
    apply: "build",
    configResolved(config) {
      publicDir = config.publicDir;
      outDir = join(config.root, config.build.outDir);
    },
    async writeBundle(_options, bundle) {
      const built = Object.values(bundle).map((f): [string, string | Uint8Array] => [f.fileName, f.type === "chunk" ? f.code : f.source]);
      const paths = publicDir ? await listFiles(publicDir) : [];
      // Hash in sorted order, releasing tile buffers after each batch.
      const lidar = createHash("sha256");
      const sf = createHash("sha256");
      const publicFiles: ServiceWorkerInputs["publicFiles"] = [];
      for (let i = 0; i < paths.length; i += 32) {
        const names = paths.slice(i, i + 32);
        const bytes = await Promise.all(names.map((path) => readFile(join(publicDir, path))));
        names.forEach((path, j) => {
          const body = bytes[j]!;
          if (isLidar(path)) addFile(lidar, path, body);
          if (isCity(path)) addFile(sf, path, body);
          if (isShellPublicFile(path)) publicFiles.push([path, body]);
        });
      }
      const versions = { lidar: lidar.digest("hex").slice(0, 12), sf: sf.digest("hex").slice(0, 12) };
      const template = await readFile(join(import.meta.dirname, "sw.js"), "utf8");
      await writeFile(join(outDir, "sw.js"), serviceWorkerSource({ bundle: built, publicFiles, template, versions }));
      await writeFile(join(outDir, ART_VERSION_FILE), versionText(versions.lidar));
    },
  };
}
