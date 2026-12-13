// Registers the service worker (dist/sw.js, built by web/pwa/plugin.ts) in production builds only,
// so the dev server and the phone tests never run against a cached shell.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch((err: unknown) => console.warn("service worker:", err));
  });
}
