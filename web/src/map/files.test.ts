import { describe, expect, it } from "vitest";
import { CHECK_EVERY, MAP_FILES, type MapFiles, readMapFiles, sameMapFiles, watchMapFiles } from "./files";

const files = (over: Partial<MapFiles> = {}): MapFiles => ({ manifest: '{"width":10}', extent: '{"rects":[]}', water: null, ...over });

describe("readMapFiles", () => {
  it("reads the manifest, the extent and the water description together, each checked with the server", async () => {
    const asked: [string, RequestCache][] = [];
    const got = await readMapFiles("/", undefined, async (url, init) => {
      asked.push([url, init.cache]);
      return { ok: true, text: async () => `text of ${url}` };
    });
    expect(asked).toEqual(MAP_FILES.map((p) => [`/${p}`, "no-cache"]));
    expect(got).toEqual({ manifest: "text of /map/manifest.json", extent: "text of /map/extent.json", water: "text of /map/water.json" });
  });

  it("a file the art does not ship is null, and the cache mode asked for is passed on", async () => {
    const modes: RequestCache[] = [];
    const got = await readMapFiles("/base/", "no-store", async (url, init) => {
      modes.push(init.cache);
      return url.endsWith("manifest.json") ? { ok: true, text: async () => "m" } : { ok: false, text: async () => "not found" };
    });
    expect(got).toEqual({ manifest: "m", extent: null, water: null });
    expect(modes).toEqual(["no-store", "no-store", "no-store"]);
  });

  it("rejects when the server cannot be reached", async () => {
    await expect(readMapFiles("/", "no-cache", async () => Promise.reject(new TypeError("offline")))).rejects.toThrow("offline");
  });
});

describe("sameMapFiles", () => {
  it("is the same map only when all three files are", () => {
    expect(sameMapFiles(files(), files())).toBe(true);
    expect(sameMapFiles(files(), files({ manifest: '{"width":11}' }))).toBe(false);
    expect(sameMapFiles(files(), files({ extent: null }))).toBe(false);
    expect(sameMapFiles(files(), files({ water: '{"path":"map/water.png","scale":4}' }))).toBe(false);
  });
});

describe("watchMapFiles", () => {
  function watch(now: MapFiles | (() => Promise<MapFiles>)) {
    const t = { ms: 0, reloads: 0, reads: 0 };
    const check = watchMapFiles({
      loaded: files(),
      read: async () => {
        t.reads++;
        return typeof now === "function" ? now() : now;
      },
      reload: () => t.reloads++,
      now: () => t.ms,
    });
    return { check, t };
  }

  it("leaves the page alone while the map is the one it was built from", async () => {
    const { check, t } = watch(files());
    expect(await check()).toBe(false);
    expect(t).toMatchObject({ reads: 1, reloads: 0 });
  });

  it("reloads the page once when the map has changed, and does not ask again", async () => {
    const { check, t } = watch(files({ extent: '{"rects":[[0,0,5,5]]}' }));
    expect(await check()).toBe(true);
    expect(t).toMatchObject({ reads: 1, reloads: 1 });
    t.ms += CHECK_EVERY * 2;
    expect(await check(true)).toBe(false);
    expect(t).toMatchObject({ reads: 1, reloads: 1 });
  });

  it("spaces unforced checks a minute apart; a forced one goes ahead", async () => {
    const { check, t } = watch(files());
    await check();
    t.ms += CHECK_EVERY - 1;
    await check();
    expect(t.reads).toBe(1);
    await check(true);
    expect(t.reads).toBe(2);
    t.ms += CHECK_EVERY;
    await check();
    expect(t.reads).toBe(3);
  });

  it("a read that fails changes nothing, and the next check still runs", async () => {
    let fail = true;
    const { check, t } = watch(async () => {
      if (fail) throw new TypeError("offline");
      return files({ manifest: "new" });
    });
    expect(await check()).toBe(false);
    expect(t.reloads).toBe(0);
    fail = false;
    expect(await check(true)).toBe(true);
    expect(t.reloads).toBe(1);
  });

  it("does not start a second read while one is under way", async () => {
    let release!: (f: MapFiles) => void;
    const { check, t } = watch(() => new Promise<MapFiles>((r) => (release = r)));
    const first = check(true);
    expect(await check(true)).toBe(false);
    release(files());
    expect(await first).toBe(false);
    expect(t.reads).toBe(1);
  });
});
