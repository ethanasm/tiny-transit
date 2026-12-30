// Served as /sw.js until the website opens (worker/src/front-door.ts). The page that a browser kept from
// an earlier visit would go on showing the map, so this clears what was kept, loads the page again and
// removes itself. A browser that kept nothing isn't reloaded, or it would go round in circles.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const kept = (await caches.keys()).filter((key) => key.startsWith("tt-"));
    await Promise.all(kept.map((key) => caches.delete(key)));
    await self.registration.unregister();
    if (!kept.length) return;
    for (const page of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) {
      if (new URL(page.url).pathname === "/") await page.navigate(page.url).catch(() => {});
    }
  })());
});
