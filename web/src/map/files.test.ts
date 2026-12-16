import { describe, expect, it } from "vitest";
import { CHECK_EVERY, MAP_FILES, type MapFiles, readMapFiles, sameMapFiles, watchMapFiles } from "./files";

const files = (over: Partial<MapFiles> = {}): MapFiles => ({ manifest: '{"width":10}', extent: '{"rects":[]}', water: null, version: null, ...over });
const answer = (text: string, status = 200) => ({ ok: status >= 200 && status < 300, status, text: async () => text });

describe("readMapFiles", () => {
  it("reads the manifest, the extent, the water description and the art's version together, each checked with the server", async () => {
    const asked: [string, RequestCache][] = [];
    const got = await readMapFiles("/", {
      fetcher: async (url, init) => {
        asked.push([url, init.cache]);
        return answer(JSON.stringify(url));
      },
    });
    expect(asked).toEqual(MAP_FILES.map((p) => [`/${p}`, "no-cache"]));
    expect(got).toEqual({ manifest: '"/lidar/manifest.json"', extent: '"/lidar/extent.json"', water: '"/lidar/water.json"', version: '"/lidar/version.json"' });
  });

  it("a file the art does not ship is null: an error answer, or the page sent in its place", async () => {
    const got = await readMapFiles("/base/", {
      fetcher: async (url) => (url.endsWith("manifest.json") ? answer("{}") : url.endsWith("extent.json") ? answer("not found", 404) : url.endsWith("water.json") ? answer("<!doctype html>") : answer("busy", 503)),
    });
    expect(got).toEqual({ manifest: "{}", extent: null, water: null, version: null });
  });

  it("read strictly, a server in trouble is a failed read, not a missing file; a 404 is still a missing file", async () => {
    const trouble = (status: number) => readMapFiles("/", { strict: true, fetcher: async (url) => (url.endsWith("extent.json") ? answer("no", status) : answer("{}")) });
    await expect(trouble(503)).rejects.toThrow("lidar/extent.json: HTTP 503");
    expect(await trouble(404)).toEqual({ manifest: "{}", extent: null, water: "{}", version: "{}" });
  });

  it("rejects when the server cannot be reached", async () => {
    await expect(readMapFiles("/", { fetcher: async () => Promise.reject(new TypeError("offline")) })).rejects.toThrow("offline");
  });
});

describe("sameMapFiles", () => {
  it("is the same map only when all four files are", () => {
    expect(sameMapFiles(files(), files())).toBe(true);
    expect(sameMapFiles(files(), files({ manifest: '{"width":11}' }))).toBe(false);
    expect(sameMapFiles(files(), files({ extent: null }))).toBe(false);
    expect(sameMapFiles(files(), files({ water: '{"path":"lidar/water.png","scale":4}' }))).toBe(false);
    // The same descriptions, but something else under lidar/ changed: a repainted tile.
    expect(sameMapFiles(files({ version: '{"art":"a"}' }), files({ version: '{"art":"b"}' }))).toBe(false);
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

  it("a read that fails changes nothing and does not use up the minute", async () => {
    let fail = true;
    const { check, t } = watch(async () => {
      if (fail) throw new TypeError("offline");
      return files({ manifest: '{"width":11}' });
    });
    expect(await check()).toBe(false);
    expect(t.reloads).toBe(0);
    fail = false;
    expect(await check()).toBe(true); // unforced, straight after
    expect(t.reloads).toBe(1);
  });

  it("does not reload to a map with no manifest: a page loaded now could not start", async () => {
    let now = files({ manifest: null });
    const { check, t } = watch(async () => now);
    expect(await check()).toBe(false);
    expect(t.reloads).toBe(0);
    // Not counted as having looked, either.
    now = files({ manifest: '{"width":11}' });
    expect(await check()).toBe(true);
  });

  it("does not start a second read while one is under way, and a forced check that comes meanwhile runs after it", async () => {
    const waiting: Array<(f: MapFiles) => void> = [];
    const { check, t } = watch(() => new Promise<MapFiles>((r) => waiting.push(r)));
    const first = check();
    expect(await check()).toBe(false); // unforced: dropped
    expect(await check(true)).toBe(false); // forced: kept for later
    expect(t.reads).toBe(1);
    waiting[0]!(files());
    expect(await first).toBe(false);
    await Promise.resolve();
    expect(t.reads).toBe(2);
    waiting[1]!(files({ version: '{"art":"b"}' }));
    await new Promise((r) => setTimeout(r));
    expect(t.reloads).toBe(1);
  });
});
