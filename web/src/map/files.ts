// The files that say what the map art is: its size and tiles (manifest.json), the part that is
// drawn (extent.json), the water mask (water.json), and a version the build writes that changes
// whenever anything under lidar/ does (version.json; see web/pwa/plugin.ts). The page reads them
// together when it starts.
//
// A page that stays open across a change of art, or comes back from the browser's back/forward
// cache after one, would go on asking for tiles with the old description in memory: the new art on
// the old grid, under the old limits, beside tiles it loaded before. The same goes for a page an
// old service worker served from its cache. So when the page is shown again, or a new service
// worker takes over, it reads the files again and loads itself afresh if they have changed.

export const MAP_FILES = ["lidar/manifest.json", "lidar/extent.json", "lidar/water.json", "lidar/version.json"] as const;

/**
 * Each file's text, or null where there is no such file. The site answers a path it does not have
 * with the page itself, and the dev server does the same, so text that is not JSON counts as no
 * file, like a 404.
 */
export interface MapFiles {
  manifest: string | null;
  extent: string | null;
  water: string | null;
  version: string | null;
}

type Fetcher = (url: string, init: { cache: RequestCache }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export interface ReadOptions {
  /**
   * Reject on an answer that is an error but not "no such file" (a 503, say), instead of reading it
   * as no file. For looking again later: a server in trouble must not pass for a change of map.
   */
  strict?: boolean;
  fetcher?: Fetcher;
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads them together. "no-cache" has the browser check each with the server where its own cache
 * would answer (a service worker in control answers from its precache, which holds the set it was
 * installed with). Rejects when the server cannot be reached.
 */
export async function readMapFiles(baseUrl: string, opts: ReadOptions = {}): Promise<MapFiles> {
  const fetcher = opts.fetcher ?? fetch;
  const [manifest, extent, water, version] = await Promise.all(
    MAP_FILES.map(async (path) => {
      const res = await fetcher(`${baseUrl}${path}`, { cache: "no-cache" });
      if (!res.ok) {
        if (opts.strict && res.status !== 404) throw new Error(`${path}: HTTP ${res.status}`);
        return null;
      }
      const text = await res.text();
      return isJson(text) ? text : null;
    }),
  );
  return { manifest: manifest ?? null, extent: extent ?? null, water: water ?? null, version: version ?? null };
}

export const sameMapFiles = (a: MapFiles, b: MapFiles) => a.manifest === b.manifest && a.extent === b.extent && a.water === b.water && a.version === b.version;

export interface MapWatch {
  /** The files this page was built from. */
  loaded: MapFiles;
  /** The files as they are now; rejects when they cannot be read. */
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
 * they are not the ones it was built from. Resolves to whether it reloaded. A read that fails, or
 * that finds no manifest (a page loaded now could not start), changes nothing and does not count
 * towards the spacing. `force` skips the spacing, for a moment that is itself the sign of a
 * change: a new service worker, a page restored from the back/forward cache. A forced check that
 * comes while another is reading runs after it.
 */
export function watchMapFiles(w: MapWatch): (force?: boolean) => Promise<boolean> {
  const now = w.now ?? (() => performance.now());
  let last = -Infinity;
  let busy = false;
  let again = false;
  let done = false;
  const check = async (force = false): Promise<boolean> => {
    if (done) return false;
    if (busy) {
      again ||= force;
      return false;
    }
    if (!force && now() - last < CHECK_EVERY) return false;
    busy = true;
    try {
      const fresh = await w.read();
      if (fresh.manifest === null) return false;
      last = now();
      if (sameMapFiles(w.loaded, fresh)) return false;
      done = true; // once is enough: the page is going away
      w.reload();
      return true;
    } catch {
      return false;
    } finally {
      busy = false;
      if (again && !done) {
        again = false;
        void check(true);
      }
    }
  };
  return check;
}

/**
 * Runs the check at the moments a page can find itself out of date: shown again after being in the
 * background, back on the network, restored from the back/forward cache, or taken over by a new
 * service worker. A page shown again also asks the browser to look for a new service worker, which
 * a page that is never navigated (an installed app, resumed for days) would otherwise not get.
 */
export function checkWhenShown(check: (force?: boolean) => Promise<boolean>): void {
  const workers = "serviceWorker" in navigator ? navigator.serviceWorker : null;
  const look = () => {
    if (document.visibilityState !== "visible") return;
    void check();
    workers
      ?.getRegistration()
      .then((r) => r?.update())
      .catch(() => undefined); // offline
  };
  document.addEventListener("visibilitychange", look);
  window.addEventListener("online", look);
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) void check(true);
  });
  workers?.addEventListener("controllerchange", () => void check(true));
}
