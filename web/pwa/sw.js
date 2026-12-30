// Tiny Transit service worker. web/pwa/plugin.ts fills in the constants at build time.
//
// - The app shell (page, scripts, styles, sprites, icons, map manifest) is cached at install, so the
//   page opens at once from the home screen. A new deploy has a new SHELL version and replaces it.
// - Market and All SF have independent on-demand tile caches, versioned by their respective art.
// - /api/static is served from cache and refreshed in the background.
// - Live data (/api/snapshot and anything else under /api/) is never answered by this worker.
const SHELL = __TT_SHELL_VERSION__;
const MAP = __TT_MAP_VERSION__;
const CITY = __TT_CITY_VERSION__;
const PRECACHE = __TT_PRECACHE__;
const INTEGRITY = __TT_INTEGRITY__;
const DATA = "tt-data";
const OURS = /^tt-(shell|map|sf)-/;

// At / someone signed out gets the front page (worker/src/front-door.ts). ?demo is always the map's page.
async function keepPage(cache) {
  const page = await fetch("/?demo", { cache: "reload" });
  if (!page.ok) throw new Error(`page: HTTP ${page.status}`);
  await cache.put("/", page);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((cache) => Promise.all([
        cache.addAll(PRECACHE.filter((path) => path !== "/").map((path) => new Request(path, { cache: "reload", integrity: INTEGRITY[path] }))),
        keepPage(cache),
      ]))
      .then(() => self.skipWaiting()),
  );
});

// The previous release hashed both maps together. Only this pair of
// versions has byte-identical survey tiles. Never reuse them for new art.
async function retainSurveyTiles(keys) {
  const oldName = "tt-map-6e780c7a4dc4";
  if (MAP !== "tt-map-107fd892f605" || !keys.includes(oldName)) return;
  const previous = await caches.open(oldName);
  const current = await caches.open(MAP);
  const tiles = (await previous.keys()).filter((request) => {
    const url = new URL(request.url);
    return url.origin === self.location.origin && /^\/lidar\/z[0-9]+\/[0-9]+_[0-9]+\.jpg$/.test(url.pathname);
  });
  // Bound memory use when a rider has explored the entire map.
  for (let i = 0; i < tiles.length; i += 8) {
    await Promise.all(tiles.slice(i, i + 8).map(async (request) => {
      const response = await previous.match(request);
      if (response?.ok && response.headers.get("Content-Type")?.startsWith("image/jpeg")) {
        await current.put(request, response).catch(() => {});
      }
    }));
  }
}

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await retainSurveyTiles(keys).catch(() => {});
    await Promise.all(keys.filter((k) => OURS.test(k) && k !== SHELL && k !== MAP && k !== CITY).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

/** How a GET for this same-origin path is answered: "network" means the worker stays out of it. */
function strategyFor(path, mode) {
  if (path === "/api/static") return "stale-while-revalidate";
  if (path.startsWith("/api/")) return "network";
  if (mode === "navigate") return path === "/" ? "shell" : "network";
  // Pages still open during the upgrade check this URL when claimed. A
  // missing manifest would leave them stuck until the next manual reload.
  if (path === "/map/manifest.json") return "upgrade";
  if (PRECACHE.includes(path)) return "precache";
  if (path.startsWith("/lidar/") || path.startsWith("/sf/")) return "map";
  return "network";
}

async function fromCache(cacheName, request, key) {
  const hit = await caches.match(key ?? request, { cacheName });
  return hit ?? fetch(request);
}

async function cacheTile(request, path) {
  const cache = await caches.open(path.startsWith("/sf/") ? CITY : MAP);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  const type = path.endsWith(".json") ? "application/json" : "image/";
  if (response.ok && response.headers.get("Content-Type")?.startsWith(type)) {
    await cache.put(request, response.clone()).catch(() => {});
  }
  return response;
}

async function staleWhileRevalidate(event) {
  const cache = await caches.open(DATA);
  const hit = await cache.match(event.request);
  const refresh = fetch(event.request).then(async (response) => {
    if (response.ok) await cache.put(event.request, response.clone());
    return response;
  });
  if (hit) {
    event.waitUntil(refresh.catch(() => undefined));
    return hit;
  }
  return refresh;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  switch (strategyFor(url.pathname, request.mode)) {
    case "shell":
      event.respondWith(fromCache(SHELL, request, "/"));
      return;
    case "upgrade":
      event.respondWith(fromCache(SHELL, request, "/lidar/manifest.json"));
      return;
    case "precache":
      event.respondWith(fromCache(SHELL, request, url.pathname));
      return;
    case "map":
      event.respondWith(cacheTile(request, url.pathname));
      return;
    case "stale-while-revalidate":
      event.respondWith(staleWhileRevalidate(event));
      return;
    default:
      return;
  }
});
