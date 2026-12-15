// Vite plugin that writes dist/sw.js: the service worker in web/pwa/sw.js with its precache list
// and cache versions filled in from the build output and web/public. It also writes
// dist/map/version.json, which names the map art, so a page can tell that the art has changed.
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { Plugin } from "vite";

/**
 * Files under web/public that go in the shell cache. The Classic map's descriptions and masks are
 * needed before the worker controls the first visit. Map tiles and all LiDAR artwork are cached on
 * first use. Cloudflare reads _headers separately.
 */
const isArt = (path: string) => path.startsWith("map/") || path.startsWith("lidar/");
const SHELL_MAP_FILES = ["manifest.json", "extent.json", "water.json", "water.png", "windows.json", "occlusion.json", "occlusion.png"];
const isShellPublicFile = (path: string) =>
  path !== "_headers" &&
  !path.startsWith("lidar/") &&
  (!path.startsWith("map/") || SHELL_MAP_FILES.includes(path.slice("map/".length)));

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && e.name !== ".DS_Store")
    .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join("/"))
    .sort();
}

/** A short hash of these files' names and contents, in order. */
function hashOf(files: Array<[string, string | Uint8Array]>): string {
  const h = createHash("sha256");
  for (const [name, body] of files) h.update(name).update("\0").update(body).update("\0");
  return h.digest("hex").slice(0, 12);
}

/** The built file that names the art. Not in web/public: the build writes it. */
export const ART_VERSION_FILE = "map/version.json";

/** A name for the art that changes when either style changes: a repainted tile, a new mask, a new description. */
export function artVersion(publicFiles: Array<[string, Uint8Array]>): string {
  return hashOf(publicFiles.filter(([path]) => isArt(path)));
}

/** What dist/map/version.json holds. The page compares its text with the one it started with (web/src/map/files.ts). */
export const artVersionFile = (publicFiles: Array<[string, Uint8Array]>) => `${JSON.stringify({ art: artVersion(publicFiles) })}\n`;

export interface ServiceWorkerInputs {
  /** Build output: file name to contents, as Rollup reports it. */
  bundle: Array<[string, string | Uint8Array]>;
  /** web/public: path relative to it, to contents. */
  publicFiles: Array<[string, Uint8Array]>;
  template: string;
}

/** The service worker source for one build. Pure, so it can be tested without a build. */
export function serviceWorkerSource({ bundle, publicFiles, template }: ServiceWorkerInputs): string {
  const built = bundle.filter(([name]) => !name.endsWith(".map") && name !== "sw.js");
  const shellPublic = publicFiles.filter(([path]) => isShellPublicFile(path));
  // The page is cached as "/": Cloudflare redirects /index.html to /, and a browser refuses a
  // redirected response for a navigation.
  const url = (name: string) => (name === "index.html" ? "/" : `/${name}`);
  // The art's version goes in the shell with the Classic map's descriptions.
  const precache = ["/", ...built.map(([n]) => url(n)), ...shellPublic.map(([p]) => `/${p}`), `/${ART_VERSION_FILE}`];
  const unique = [...new Set(precache)];
  const art = artVersion(publicFiles);
  const shell = `tt-shell-${hashOf([["sw.js", template], ...built, ...shellPublic, [ART_VERSION_FILE, art]])}`;
  const map = `tt-map-${art}`;
  // Only the small set of style descriptors and masks needs a per-file check.
  // The host can answer a missing file with the app shell and HTTP 200.
  const optional = Object.fromEntries(publicFiles
    .filter(([path]) => path.startsWith("lidar/") && SHELL_MAP_FILES.includes(path.slice(6)))
    .map(([path, data]) => [url(path), createHash("sha256").update(data).digest("hex")]));
  return template
    .replace("__TT_OPTIONAL_ART__", JSON.stringify(optional))
    .replace("__TT_SHELL_VERSION__", JSON.stringify(shell))
    .replace("__TT_MAP_VERSION__", JSON.stringify(map))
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
      const publicFiles = await Promise.all(paths.map(async (p): Promise<[string, Uint8Array]> => [p, await readFile(join(publicDir, p))]));
      const template = await readFile(join(import.meta.dirname, "sw.js"), "utf8");
      await writeFile(join(outDir, "sw.js"), serviceWorkerSource({ bundle: built, publicFiles, template }));
      await writeFile(join(outDir, ART_VERSION_FILE), artVersionFile(publicFiles));
    },
  };
}
