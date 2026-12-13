// The files that say what the map art is: its size and tiles (manifest.json), the part that is
// drawn (extent.json) and the water mask (water.json). The page reads them together when it starts.
//
// A page that stays open across a change of art, or comes back from the browser's back/forward
// cache after one, would go on asking for tiles with the old description in memory: the new art on
// the old grid, under the old limits. The same goes for a page an old service worker served from
// its cache. So when the page is shown again, or a new service worker takes over, it reads the
// files again and loads itself afresh if they have changed.

export const MAP_FILES = ["map/manifest.json", "map/extent.json", "map/water.json"] as const;

/** Each file's text as the server gave it, or null where it answered with an error (the art ships no such file). */
export interface MapFiles {
  manifest: string | null;
  extent: string | null;
  water: string | null;
}

type Fetcher = (url: string, init: { cache: RequestCache }) => Promise<{ ok: boolean; text(): Promise<string> }>;

/**
 * Reads the three together. "no-cache" has the browser check each with the server even where a
 * cache would answer by itself; "no-store" leaves the cache out. Rejects when the server cannot be
 * reached.
 */
export async function readMapFiles(baseUrl: string, cache: RequestCache = "no-cache", fetcher: Fetcher = fetch): Promise<MapFiles> {
  const [manifest, extent, water] = await Promise.all(
    MAP_FILES.map(async (path) => {
      const res = await fetcher(`${baseUrl}${path}`, { cache });
      return res.ok ? await res.text() : null;
    }),
  );
  return { manifest: manifest ?? null, extent: extent ?? null, water: water ?? null };
}

export const sameMapFiles = (a: MapFiles, b: MapFiles) => a.manifest === b.manifest && a.extent === b.extent && a.water === b.water;

export interface MapWatch {
  /** The files this page was built from. */
  loaded: MapFiles;
  /** The files as they are now. */
  read: () => Promise<MapFiles>;
  /** Load the page afresh. */
  reload: () => void;
  /** Milliseconds, for spacing the checks out. */
  now?: () => number;
}

/** At most one unforced check in this many ms: coming back to the tab is frequent, a change of art is not. */
export const CHECK_EVERY = 60_000;

/**
 * Returns a check to run when the page is shown again: it reads the files and reloads the page if
 * they are not the ones it was built from. Resolves to whether it reloaded. A read that fails (no
 * connection) changes nothing. `force` skips the spacing, for a moment that is itself the sign of
 * a change: a new service worker, a page restored from the back/forward cache.
 */
export function watchMapFiles(w: MapWatch): (force?: boolean) => Promise<boolean> {
  const now = w.now ?? (() => performance.now());
  let last = -Infinity;
  let busy = false;
  let done = false;
  return async (force = false) => {
    if (done || busy || (!force && now() - last < CHECK_EVERY)) return false;
    busy = true;
    last = now();
    try {
      if (sameMapFiles(w.loaded, await w.read())) return false;
      done = true; // once is enough: the page is going away
      w.reload();
      return true;
    } catch {
      return false;
    } finally {
      busy = false;
    }
  };
}

/**
 * Runs the check at the moments a page can find itself out of date: shown again after being in the
 * background, restored from the back/forward cache, or taken over by a new service worker. A page
 * shown again also asks the browser to look for a new service worker, which a page that is never
 * navigated (an installed app, resumed for days) would otherwise not get.
 */
export function checkWhenShown(check: (force?: boolean) => Promise<boolean>): void {
  const workers = "serviceWorker" in navigator ? navigator.serviceWorker : null;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    void check();
    workers
      ?.getRegistration()
      .then((r) => r?.update())
      .catch(() => undefined); // offline
  });
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) void check(true);
  });
  workers?.addEventListener("controllerchange", () => void check(true));
}
