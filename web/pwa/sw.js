// Tiny Transit service worker. web/pwa/plugin.ts fills in the constants at build time.
//
// - The app shell (page, scripts, styles, sprites, icons, map manifest) is cached at install, so the
//   page opens at once from the home screen. A new deploy has a new SHELL version and replaces it.
// - Map tiles and LiDAR artwork are cached on first use in a cache named for the map art's hash.
// - /api/static is served from cache and refreshed in the background.
// - Live data (/api/snapshot and anything else under /api/) is never answered by this worker.
const SHELL = __TT_SHELL_VERSION__;
const MAP = __TT_MAP_VERSION__;
const PRECACHE = __TT_PRECACHE__;
const OPTIONAL_ART = __TT_OPTIONAL_ART__;
// Earlier workers cached these files without checking their contents.
const VERIFIED = MAP + "-verified";
const DATA = "tt-data";
const OURS = /^tt-(shell|map)-/;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((cache) => cache.addAll(PRECACHE.map((path) => new Request(path, { cache: "reload" }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => OURS.test(k) && k !== SHELL && k !== MAP && k !== VERIFIED).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/** How a GET for this same-origin path is answered: "network" means the worker stays out of it. */
function strategyFor(path, mode) {
  if (path === "/api/static") return "stale-while-revalidate";
  if (path.startsWith("/api/")) return "network";
  if (mode === "navigate") return "shell";
  if (PRECACHE.includes(path)) return "precache";
  if (path.startsWith("/map/") || path.startsWith("/lidar/")) return "map";
  return "network";
}

async function fromCache(cacheName, request, key) {
  const hit = await caches.match(key ?? request, { cacheName });
  return hit ?? fetch(request);
}

async function matches(response, expected) {
  const digest = await crypto.subtle.digest("SHA-256", await response.clone().arrayBuffer());
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("") === expected;
}

async function cacheFirst(cacheName, request) {
  const expected = OPTIONAL_ART[new URL(request.url).pathname];
  const cache = await caches.open(expected ? VERIFIED : cacheName);
  const hit = await cache.match(request);
  if (hit) return hit;
  // Migrate old, valid files without requiring connectivity. Ignore stale
  // responses so an upgrade also recovers from a previously cached HTML page.
  if (expected) {
    const old = await caches.match(request, { cacheName });
    if (old && await matches(old, expected)) {
      await cache.put(request, old.clone()).catch(() => {});
      return old;
    }
  }
  const response = await fetch(request);
  if (!response.ok) return response;
  if (expected && !(await matches(response, expected))) return Response.error();
  await cache.put(request, response.clone()).catch(() => {});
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
    case "precache":
      event.respondWith(fromCache(SHELL, request, url.pathname));
      return;
    case "map":
      event.respondWith(cacheFirst(MAP, request));
      return;
    case "stale-while-revalidate":
      event.respondWith(staleWhileRevalidate(event));
      return;
    default:
      return;
  }
});
