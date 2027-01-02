import { createHash } from "node:crypto";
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
    [".well-known/apple-app-site-association", bytes("{}")],
    ["robots.txt", bytes("User-agent: *")],
    ["share.jpg", bytes("jpg")],
    ["design.css", bytes("css")],
    ["fonts/hanken-grotesk-LICENSE.txt", bytes("OFL")],
    ["fonts/hanken-grotesk.woff2", bytes("font")],
    ["front.css", bytes("css")],
    ["front/lights.json", bytes("{}")],
    ["front/mark.svg", bytes("<svg>")],
    ["404.html", bytes("<html>")],
    ["icons/icon-192.png", bytes("png")],
    ["manifest.webmanifest", bytes("{}")],
    ["privacy.html", bytes("<html>")],
    ["lidar/occlusion.json", bytes("{}")],
    ["lidar/extent.json", bytes("{}")],
    ["lidar/manifest.json", bytes("{}")],
    ["lidar/occlusion.png", bytes("png")],
    ["lidar/water.json", bytes("{}")],
    ["lidar/water.png", bytes("png")],
    ["lidar/windows.json", bytes("{}")],
    ["lidar/z0/0_0.jpg", bytes("jpg")],
    ["sprites/bus.svg", bytes("<svg>")],
    ["sf/rail.json", bytes("{}")],
    ["sf/bus.json", bytes("{}")],
    ["sf/detail.json", bytes("{}")],
    ["sf/z6/0_0.webp", bytes("tile")],
    ["sf/overview.jpg", bytes("overview")],
    ["sf/z3/1_2.jpg", bytes("detail")],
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
  it("precaches the page, built files, shell public files, map descriptions and masks, and the art version", () => {
    const precache = JSON.parse(/const PRECACHE = (.*);/.exec(source)?.[1] ?? "[]") as string[];
    expect(precache).toEqual([
      "/",
      "/assets/index-abc.js",
      "/design.css",
      "/fonts/hanken-grotesk.woff2",
      "/front/mark.svg",
      "/icons/icon-192.png",
      "/manifest.webmanifest",
      "/lidar/occlusion.json",
      "/lidar/extent.json",
      "/lidar/manifest.json",
      "/lidar/occlusion.png",
      "/lidar/water.json",
      "/lidar/water.png",
      "/lidar/windows.json",
      "/sprites/bus.svg",
      "/sf/rail.json",
      "/lidar/version.json",
    ]);
  });

  it("versions map tiles independently of sprites", () => {
    const files = (tile: string, sprite = "<svg>"): Array<[string, Uint8Array]> => [
      ["lidar/manifest.json", bytes("{}")],
      ["lidar/z0/0_0.jpg", bytes(tile)],
      ["sprites/bus.svg", bytes(sprite)],
    ];
    expect(artVersion(files("jpg"))).toMatch(/^[0-9a-f]{12}$/);
    expect(artVersion(files("jpg2"))).not.toEqual(artVersion(files("jpg")));
    expect(artVersion(files("jpg", "<svg/>"))).toEqual(artVersion(files("jpg")));
    // The file the page reads, and the map cache's name, carry the same version.
    expect(JSON.parse(artVersionFile(files("jpg")))).toEqual({ art: artVersion(files("jpg")) });
    const built = serviceWorkerSource({ template, bundle: [], publicFiles: files("jpg") });
    expect(/const MAP = "(.*)";/.exec(built)?.[1]).toBe(`tt-map-${artVersion(files("jpg"))}`);
  });

  it("keeps offline Market Street tiles across an All SF install or update", () => {
    const build = (tile?: string) => {
      const files: Array<[string, Uint8Array]> = [["lidar/z0/0_0.jpg", bytes("market")]];
      if (tile) files.push(["sf/z6/0_0.webp", bytes(tile)]);
      const source = serviceWorkerSource({ template, bundle: [], publicFiles: files });
      return {
        map: /const MAP = "(.*)";/.exec(source)![1],
        city: /const CITY = "(.*)";/.exec(source)![1],
        version: artVersionFile(files),
      };
    };
    const old = build();
    const first = build("city");
    const updated = build("updated");
    expect(first.map).toBe(old.map);
    expect(updated.map).toBe(old.map);
    expect(updated.version).toBe(old.version);
    expect(updated.city).toMatch(/^tt-sf-[0-9a-f]{12}$/);
    expect(updated.city).not.toBe(first.city);
  });

  it("names a new shell cache when a built file changes, and keeps the map cache", () => {
    const changed = serviceWorkerSource({ template, bundle: [["assets/index-abc.js", "js2"]], publicFiles: [["lidar/z0/0_0.jpg", bytes("jpg")]] });
    const same = serviceWorkerSource({ template, bundle: [["assets/index-abc.js", "js"]], publicFiles: [["lidar/z0/0_0.jpg", bytes("jpg")]] });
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
  it("requires matching checksums for descriptions, masks and the art version before taking control", async () => {
    const requests: Request[] = [];
    let installation: Promise<unknown> | undefined;
    let skippedWaiting = false;
    const self = {
      addEventListener: (type: string, listener: (event: { waitUntil: (promise: Promise<unknown>) => void }) => void) => {
        if (type === "install") listener({ waitUntil: (promise) => { installation = promise; } });
      },
      skipWaiting: () => { skippedWaiting = true; },
    };
    const kept = new Map<string, unknown>();
    const caches = {
      open: async () => ({ addAll: async (items: Request[]) => { requests.push(...items); }, put: async (key: string, page: Response) => { kept.set(key, await page.text()); } }),
    };
    const fetch = async (path: string) => new Response(path === "/?demo" ? "the map" : "the front page");
    const request = function (path: string, init: RequestInit) {
      return new Request(new URL(path, "https://tiny-transit.ethanasm.me"), init);
    };
    new Function("self", "caches", "Request", "fetch", source)(self, caches, request, fetch);
    await installation;
    expect(skippedWaiting).toBe(true);
    // Someone signed out gets another page at /, which must not be kept as the map's.
    expect([...kept]).toEqual([["/", "the map"]]);
    expect(requests.some((r) => new URL(r.url).pathname === "/")).toBe(false);
    const art = /const MAP = "tt-map-(.*)";/.exec(source)![1]!;
    const versionHash = createHash("sha256").update(`${JSON.stringify({ art })}\n`).digest("base64");
    expect(requests.find((r) => r.url.endsWith("/lidar/version.json"))?.integrity).toBe("sha256-" + versionHash);
    for (const path of ["manifest.json", "extent.json", "windows.json", "water.json", "water.png", "occlusion.json", "occlusion.png"]) {
      const expected = createHash("sha256").update(path.endsWith(".png") ? "png" : "{}").digest("base64");
      expect(requests.find((r) => r.url.endsWith("/lidar/" + path))?.integrity).toBe("sha256-" + expected);
    }
  });

  it.each(["107fd892f605", "later-art"])("preserves offline tiles only on a matching upgrade to %s", async (version) => {
    const old = "tt-map-6e780c7a4dc4";
    const origin = "https://transit.test";
    const paths = ["/lidar/z2/0_0.jpg", "/map/z2/0_0.jpg", "/lidar/z1/1_1.jpg", "/lidar/windows.json"];
    const requests = paths.map((path) => new Request(origin + path));
    const kept: string[] = [];
    const previous = {
      keys: async () => requests,
      match: async (request: Request) => new Response("payload", {
        headers: { "Content-Type": request === requests[2] ? "text/html" : "image/jpeg" },
      }),
    };
    const current = { put: async (request: Request) => { kept.push(request.url); } };
    const deleted: string[] = [];
    const caches = {
      keys: async () => [old],
      open: async (key: string) => key === old ? previous : current,
      delete: async (key: string) => deleted.push(key),
    };
    let activation: Promise<unknown> | undefined;
    const self = {
      location: { origin }, clients: { claim: () => undefined },
      addEventListener(type: string, listener: (e: {waitUntil(p: Promise<unknown>): void}) => void) {
        if (type === "activate") listener({ waitUntil: (p) => { activation = p; } });
      },
    };
    new Function("self", "caches", source.replace(/const MAP = ".*?";/, `const MAP = "tt-map-${version}";`))(self, caches);
    await activation;
    expect(kept).toEqual(version === "107fd892f605" ? [requests[0]!.url] : []);
    expect(deleted).toEqual([old]);
  });

  it("removes old shells, tiles and verified layers, keeping current art and static transit data", async () => {
    const shell = /const SHELL = "(.*)";/.exec(source)![1]!;
    const map = /const MAP = "(.*)";/.exec(source)![1]!;
    const city = /const CITY = "(.*)";/.exec(source)![1]!;
    const old = ["tt-shell-prior", "tt-map-prior", "tt-map-prior-verified", "tt-sf-prior"];
    const kept = [shell, map, city, "tt-data", "unrelated"];
    const names = new Set([...old, ...kept]);
    let activation: Promise<unknown> | undefined;
    let claimed = false;
    const self = {
      addEventListener(type: string, listener: (event: { waitUntil: (promise: Promise<unknown>) => void }) => void) {
        if (type === "activate") listener({ waitUntil: (promise) => { activation = promise; } });
      },
      clients: { claim: () => { claimed = true; } },
    };
    const caches = { keys: async () => [...names], delete: async (key: string) => names.delete(key) };
    new Function("self", "caches", source)(self, caches);
    await activation;
    expect(claimed).toBe(true);
    expect([...names]).toEqual(kept);
  });

  it("lets already open pages see the new manifest when the worker takes over", async () => {
    let listener!: Listener;
    const origin = "https://tiny-transit.ethanasm.me";
    const self = {
      location: { origin },
      addEventListener(type: string, fn: Listener) { if (type === "fetch") listener = fn; },
    };
    const caches = {
      match: async (path: string) => path === "/lidar/manifest.json" ? new Response("current") : undefined,
    };
    new Function("self", "caches", source)(self, caches);
    let response: Promise<Response> | undefined;
    listener({
      request: { method: "GET", url: origin + "/map/manifest.json", mode: "cors" },
      respondWith: (r) => { response = r as Promise<Response>; },
      waitUntil: () => undefined,
    });
    expect(await (await response)?.text()).toBe("current");
  });
});

describe("service worker routing", () => {
  const answers = loadWorker();

  it("never answers live data", () => {
    expect(answers("/api/sf-vehicles")).toBe(false);
    expect(answers("/api/snapshot")).toBe(false);
    expect(answers("/api/snapshot?t=1")).toBe(false);
    expect(answers("/api/anything-else")).toBe(false);
  });

  it("answers the shell, sprites, map tiles and static data", () => {
    expect(answers("/", { mode: "navigate" })).toBe(true);
    expect(answers("/assets/index-abc.js")).toBe(true);
    expect(answers("/sprites/bus.svg")).toBe(true);
    expect(answers("/lidar/manifest.json")).toBe(true);
    expect(answers("/lidar/windows.json")).toBe(true);
    expect(answers("/lidar/z0/0_0.jpg")).toBe(true);
    expect(answers("/sf/overview.jpg")).toBe(true);
    expect(answers("/sf/rail.json")).toBe(true);
    expect(answers("/sf/bus.json")).toBe(true);
    expect(answers("/sf/detail.json")).toBe(true);
    expect(answers("/sf/z6/0_0.webp")).toBe(true);
    expect(answers("/sf/z3/1_2.jpg")).toBe(true);
    expect(answers("/api/static")).toBe(true);
  });

  it("stores survey tiles and the sparse index separately from Market tiles", async () => {
    const origin = "https://tiny-transit.ethanasm.me";
    let fetchListener!: Listener;
    const self = {
      location: { origin },
      addEventListener(type: string, fn: Listener) { if (type === "fetch") fetchListener = fn; },
    };
    const stored = new Map<string, string>();
    const caches = {
      open: async (name: string) => ({
        match: async () => undefined,
        put: async (request: { url: string }) => { stored.set(new URL(request.url).pathname, name); },
      }),
    };
    const fetch = async (request: { url: string }) => new Response("", {
      headers: { "Content-Type": request.url.endsWith(".json") ? "application/json" : "image/webp" },
    });
    new Function("self", "caches", "fetch", source)(self, caches, fetch);
    for (const path of ["/sf/detail.json", "/sf/bus.json", "/sf/z6/0_0.webp", "/lidar/z0/0_0.jpg"]) {
      let response: unknown;
      fetchListener({
        request: { method: "GET", url: origin + path, mode: "cors" },
        respondWith: (r) => { response = r; },
        waitUntil: () => undefined,
      });
      await response;
    }
    expect(stored.get("/lidar/z0/0_0.jpg")).toMatch(/^tt-map-/);
    expect(stored.get("/sf/detail.json")).toMatch(/^tt-sf-/);
    expect(stored.get("/sf/bus.json")).toBe(stored.get("/sf/detail.json"));
    expect(stored.get("/sf/z6/0_0.webp")).toBe(stored.get("/sf/detail.json"));
  });

  it("stays out of other requests", () => {
    expect(answers("/api/static", { method: "POST" })).toBe(false);
    expect(answers("/sprites/bus.svg", { origin: "https://example.com" })).toBe(false);
    expect(answers("/unknown.txt")).toBe(false);
    expect(answers("/map/z0/0_0.jpg")).toBe(false);
    expect(answers("/privacy", { mode: "navigate" })).toBe(false);
    expect(answers("/support.html", { mode: "navigate" })).toBe(false);
  });
});
