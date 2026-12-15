import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { artVersion, artVersionFile, serviceWorkerSource } from "./plugin";

const template = readFileSync(join(import.meta.dirname, "sw.js"), "utf8");
const bytes = (s: string) => new TextEncoder().encode(s);

const source = serviceWorkerSource({
  template,
  bundle: [
    ["index.html", "<html>"],
    ["assets/index-abc.js", "js"],
    ["assets/index-abc.js.map", "{}"],
  ],
  publicFiles: [
    ["_headers", bytes("/sw.js")],
    ["icons/icon-192.png", bytes("png")],
    ["manifest.webmanifest", bytes("{}")],
    ["lidar/manifest.json", bytes("{}")],
    ["lidar/occlusion.png", bytes("png")],
    ["lidar/water.png", bytes("png")],
    ["lidar/windows.json", bytes("{}")],
    ["lidar/z0/0_0.jpg", bytes("jpg")],
    ["map/extent.json", bytes("{}")],
    ["map/manifest.json", bytes("{}")],
    ["map/occlusion.png", bytes("png")],
    ["map/water.json", bytes("{}")],
    ["map/water.png", bytes("png")],
    ["map/windows.json", bytes("{}")],
    ["map/z0/0_0.jpg", bytes("jpg")],
    ["sprites/bus.svg", bytes("<svg>")],
  ],
});

type Listener = (event: FakeFetchEvent) => void;
interface FakeFetchEvent {
  request: { method: string; url: string; mode: string };
  respondWith: (r: unknown) => void;
  waitUntil: (p: unknown) => void;
}

/** Runs the worker against a fake `self` and reports which strategy, if any, answered a request. */
function loadWorker() {
  const listeners = new Map<string, Listener>();
  const self = {
    location: { origin: "https://tiny-transit.ethanasm.me" },
    addEventListener: (type: string, f: Listener) => listeners.set(type, f),
  };
  new Function("self", "caches", "fetch", source)(self, {}, () => Promise.reject(new Error("no network in tests")));
  const fetchListener = listeners.get("fetch");
  if (!fetchListener) throw new Error("no fetch listener");
  return (path: string, { method = "GET", mode = "cors", origin = self.location.origin } = {}) => {
    let answered = false;
    fetchListener({
      request: { method, url: origin + path, mode },
      respondWith: (r) => {
        answered = true;
        (r as Promise<unknown>).catch(() => undefined);
      },
      waitUntil: () => undefined,
    });
    return answered;
  };
}

describe("service worker source", () => {
  it("precaches the page, built files, shell public files, Classic map descriptions and masks, and the art version", () => {
    const precache = JSON.parse(/const PRECACHE = (.*);/.exec(source)?.[1] ?? "[]") as string[];
    expect(precache).toEqual([
      "/",
      "/assets/index-abc.js",
      "/icons/icon-192.png",
      "/manifest.webmanifest",
      "/map/extent.json",
      "/map/manifest.json",
      "/map/occlusion.png",
      "/map/water.json",
      "/map/water.png",
      "/map/windows.json",
      "/sprites/bus.svg",
      "/map/version.json",
    ]);
  });

  it("versions both sets of map tiles independently of sprites", () => {
    const files = (tile: string, sprite = "<svg>"): Array<[string, Uint8Array]> => [
      ["map/manifest.json", bytes("{}")],
      ["map/z0/0_0.jpg", bytes(tile)],
      ["sprites/bus.svg", bytes(sprite)],
    ];
    expect(artVersion([...files("jpg"), ["lidar/z0/0_0.jpg", bytes("jpg")]])).not.toBe(artVersion(files("jpg")));
    expect(artVersion(files("jpg"))).toMatch(/^[0-9a-f]{12}$/);
    expect(artVersion(files("jpg2"))).not.toEqual(artVersion(files("jpg")));
    expect(artVersion(files("jpg", "<svg/>"))).toEqual(artVersion(files("jpg")));
    // The file the page reads, and the map cache's name, carry the same version.
    expect(JSON.parse(artVersionFile(files("jpg")))).toEqual({ art: artVersion(files("jpg")) });
    const built = serviceWorkerSource({ template, bundle: [], publicFiles: files("jpg") });
    expect(/const MAP = "(.*)";/.exec(built)?.[1]).toBe(`tt-map-${artVersion(files("jpg"))}`);
  });

  it("names a new shell cache when a built file changes, and keeps the map cache", () => {
    const changed = serviceWorkerSource({ template, bundle: [["assets/index-abc.js", "js2"]], publicFiles: [["map/z0/0_0.jpg", bytes("jpg")]] });
    const same = serviceWorkerSource({ template, bundle: [["assets/index-abc.js", "js"]], publicFiles: [["map/z0/0_0.jpg", bytes("jpg")]] });
    const shell = (s: string) => /const SHELL = "(.*)";/.exec(s)?.[1];
    const map = (s: string) => /const MAP = "(.*)";/.exec(s)?.[1];
    expect(shell(changed)).not.toEqual(shell(same));
    expect(map(changed)).toEqual(map(same));
  });

  it("versions the shell's art description when LiDAR art changes", () => {
    const build = (art: string) =>
      serviceWorkerSource({ template, bundle: [], publicFiles: [["lidar/windows.json", bytes(art)]] });
    const shell = (s: string) => /const SHELL = "(.*)";/.exec(s)?.[1];
    expect(shell(build("updated"))).not.toEqual(shell(build("original")));
  });

  it("caches the page as / and never as /index.html, which Cloudflare redirects", () => {
    expect(source).not.toContain('"/index.html"');
  });

  it("names a new shell cache when the service worker itself changes", () => {
    const inputs = { bundle: [["assets/index-abc.js", "js"]] as Array<[string, string]>, publicFiles: [] };
    const shell = (s: string) => /const SHELL = "(.*)";/.exec(s)?.[1];
    expect(shell(serviceWorkerSource({ ...inputs, template }))).not.toEqual(
      shell(serviceWorkerSource({ ...inputs, template: `${template}\n// changed` })),
    );
  });

  it("leaves no placeholder behind", () => {
    expect(source).not.toMatch(/__TT_/);
  });
});

describe("service worker installation", () => {
  it("installs the Classic shell when LiDAR artwork is unavailable", async () => {
    const origin = "https://tiny-transit.ethanasm.me";
    const cached = new Set<string>();
    let installation: Promise<unknown> | undefined;
    let skippedWaiting = false;
    const self = {
      addEventListener: (type: string, listener: (event: { waitUntil: (promise: Promise<unknown>) => void }) => void) => {
        if (type === "install") listener({ waitUntil: (promise) => { installation = promise; } });
      },
      skipWaiting: () => { skippedWaiting = true; },
    };
    const caches = {
      open: async () => ({
        addAll: async (requests: Request[]) => {
          const paths = requests.map(({ url }) => new URL(url).pathname);
          if (paths.some((path) => path.startsWith("/lidar/"))) throw new Error("LiDAR artwork unavailable");
          for (const path of paths) cached.add(path);
        },
      }),
    };
    const request = function (path: string, init: RequestInit) {
      return new Request(new URL(path, origin), init);
    };
    new Function("self", "caches", "Request", source)(self, caches, request);

    expect(installation).toBeDefined();
    await installation;
    expect(skippedWaiting).toBe(true);
    expect(cached).toContain("/");
    expect(cached).toContain("/map/manifest.json");
    expect(cached).toContain("/map/windows.json");
  });
});

describe("optional artwork", () => {
  it.each([
    { old: "<html>old app</html>", requests: 3 },
    { old: "{}", requests: 0 },
  ])("migrates valid artwork and retries incorrect responses with cached $old", async ({ old, requests }) => {
    const origin = "https://tiny-transit.ethanasm.me";
    let listener!: Listener;
    const self = {
      location: { origin },
      addEventListener(type: string, fn: Listener) { if (type === "fetch") listener = fn; },
    };
    let cached: Response | undefined;
    const legacy = new Response(old);
    const caches = {
      match: async () => legacy.clone(),
      open: async (name: string) => ({
        match: async () => name.endsWith("-verified") ? cached?.clone() : legacy.clone(),
        put: async (_: unknown, response: Response) => { cached = response; },
      }),
    };
    const bodies = ["<html>app</html>", '{"wrong":true}', "{}"];
    let count = 0;
    new Function("self", "caches", "fetch", source)(self, caches, async () => new Response(bodies[count++]));
    const load = () => new Promise<Response>((resolve) => listener({
      request: { method: "GET", url: origin + "/lidar/windows.json", mode: "cors" },
      respondWith: (response) => resolve(response as Promise<Response>),
      waitUntil: () => undefined,
    }));
    if (requests) {
      expect((await load()).ok).toBe(false);
      expect((await load()).ok).toBe(false);
    }
    expect(await (await load()).text()).toBe("{}");
    expect(await (await load()).text()).toBe("{}");
    expect(count).toBe(requests);
  });
});

describe("service worker routing", () => {
  const answers = loadWorker();

  it("never answers live data", () => {
    expect(answers("/api/snapshot")).toBe(false);
    expect(answers("/api/snapshot?t=1")).toBe(false);
    expect(answers("/api/anything-else")).toBe(false);
  });

  it("answers the shell, sprites, map tiles and static data", () => {
    expect(answers("/", { mode: "navigate" })).toBe(true);
    expect(answers("/assets/index-abc.js")).toBe(true);
    expect(answers("/sprites/bus.svg")).toBe(true);
    expect(answers("/map/z0/0_0.jpg")).toBe(true);
    expect(answers("/lidar/manifest.json")).toBe(true);
    expect(answers("/lidar/windows.json")).toBe(true);
    expect(answers("/lidar/z0/0_0.jpg")).toBe(true);
    expect(answers("/api/static")).toBe(true);
  });

  it("stays out of other requests", () => {
    expect(answers("/api/static", { method: "POST" })).toBe(false);
    expect(answers("/sprites/bus.svg", { origin: "https://example.com" })).toBe(false);
    expect(answers("/unknown.txt")).toBe(false);
  });
});
