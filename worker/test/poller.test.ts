import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Snapshot, StaticData } from "../../shared/src/contract";
import { encodeFeed } from "../../shared/src/testing/rt-encode";
import { decodeFeed } from "../../shared/src/gtfsrt";
import type { TripIndex } from "../../shared/src/lines";
import { type Health, memoryStore, Poller, type PollerState } from "../src/poller";
import { handleApi } from "../src/router";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const staticData: StaticData = JSON.parse(readFileSync(new URL("../../shared/data/static.json", import.meta.url), "utf8"));
const index: TripIndex = JSON.parse(readFileSync(new URL("../../shared/data/trip-index.json", import.meta.url), "utf8"));
const FEEDS = { vp: fixture("muni_vp.pb"), tu: fixture("muni_tu.pb"), bart: fixture("bart_tu.pb") };
const T = decodeFeed(FEEDS.vp).timestamp + 5;
// BART was recorded four minutes before Muni. A second header replaces the first, so this makes it current.
FEEDS.bart = new Uint8Array([...FEEDS.bart, ...encodeFeed(T - 5, {})]);
const sfVehicles = async () => ({ vehicles: [] });
const health = async (): Promise<Health> => { throw new Error("not under test"); };
const TOKEN = "tok-3f9a1c-secret";

// One Caltrain approaching 4th & King and another too far south to show.
const CT = encodeFeed(T, { vehicles: [
  { vehicleId: "101", lat: 37.77639, lon: -122.394992, timestamp: T - 5, bearing: 10 },
] });
const RG = encodeFeed(T, { vehicles: [
  { vehicleId: "CT:101", trip: { routeId: "CT:Local Weekday", tripId: "CT:101" }, lat: 37.77639, lon: -122.394992, timestamp: T - 5, bearing: 10 },
  { vehicleId: "GG:101", bearing: 117, lat: 37.785626, lon: -122.42121, timestamp: T - 3, trip: { routeId: "GG:101", tripId: "GG:1" } },
  { vehicleId: "SM:101", lat: 37.757615, lon: -122.407019, timestamp: T - 4, trip: { routeId: "SM:292", tripId: "SM:1" } },
  { vehicleId: "CT:103", lat: 37.65594, lon: -122.40598, timestamp: T - 3 },
] });

type Mode = "ok" | "429" | "garbage" | "throw";

function stubFetch() {
  const calls: string[] = [];
  const state = { ct: "ok" as Mode, muni: "ok" as Mode, bart: "ok" as Mode };
  const fetch = async (url: string): Promise<Response> => {
    calls.push(url);
    const is511 = url.startsWith("https://api.511.org/");
    const agency = new URL(url).searchParams.get("agency");
    const ct = agency === "CT" || agency === "RG";
    const mode = ct ? state.ct : is511 ? state.muni : state.bart;
    if (mode === "throw") throw new Error(`connect failed for ${url}`);
    if (mode === "429") return new Response("Too Many Requests", { status: 429 });
    if (mode === "garbage") return new Response("<html>maintenance</html>", { status: 200 });
    const body = agency === "CT" ? CT : ct ? RG : url.includes("vehiclepositions") ? FEEDS.vp : url.includes("tripupdates") ? FEEDS.tu : FEEDS.bart;
    return new Response(body.slice(), { status: 200 });
  };
  return { fetch, calls, state, count511: () => calls.filter((u) => u.startsWith("https://api.511.org/")).length };
}

describe("Poller", () => {
  let net: ReturnType<typeof stubFetch>;
  let logs: string[];
  let store: ReturnType<typeof memoryStore>;
  const make = () => new Poller({ fetch: (url) => net.fetch(url), token: TOKEN, staticData, index, store, log: (l) => logs.push(l) });
  beforeEach(() => {
    net = stubFetch();
    logs = [];
    store = memoryStore();
  });

  it("builds a fresh snapshot from all three feeds", async () => {
    const s = await make().snapshot(T);
    expect(net.count511()).toBe(2);
    expect(net.calls.some((u) => u.startsWith("https://api.bart.gov/"))).toBe(true);
    expect(s.generatedAt).toBe(T);
    expect(s.stale).toEqual({ muni: false, bart: false });
    expect(s.fetchedAt).toEqual({ muniPositions: T, muniTrips: T, bart: T });
    expect(s.vehicles.filter((v) => v.agency === "muni").length).toBeGreaterThanOrEqual(30);
    expect(s.trips.some((t) => t.agency === "bart")).toBe(true);
    expect(s.trips.some((t) => t.agency === "muni" && t.vehicleOnTrip)).toBe(true);
  });

  it("shares requests across views, including concurrent starts, without changing the snapshot", async () => {
    const p = make();
    const [old, city] = await Promise.all([p.snapshot(T), p.sfVehicles(T, true)]);
    expect(net.calls).toHaveLength(4);
    expect(net.calls.filter((u) => u.includes("vehiclepositions") && u.includes("agency=RG"))).toHaveLength(1);
    expect(old.fetchedAt).toEqual({ muniPositions: T, muniTrips: T, bart: T });
    expect(old.vehicles.every((v) => v.agency === "muni" || v.agency === "bart")).toBe(true);
    expect(city.vehicles.some((v) => v.line === "N" && v.x < 200)).toBe(true);
    expect(city.vehicles.some((v) => v.line === "Green" && v.y > 670)).toBe(true);
    expect(city.vehicles.filter((v) => v.line === "Caltrain")).toMatchObject([{ time: T - 5 }]);
    expect(city.vehicles.filter(v => v.id.startsWith("ggt:") || v.id.startsWith("samtrans:")))
      .toMatchObject([{ line: "GG:101" }, { line: "SM:292" }]);
    expect((await p.sfVehicles(T)).vehicles.every(v => v.mode !== "bus")).toBe(true);
    expect(city.vehicles.every((v) => v.angle >= 0 && v.angle < 360)).toBe(true);
    expect(city.vehicles.some((v) => v.mode === "bus" && v.line === "38" && v.x < 200)).toBe(true);
    expect(city.vehicles.every((v) => v.id && v.destination)).toBe(true);
    // The stopped Powell–Hyde car reports 0° on a southbound trip.
    const cable = city.vehicles.find((v) => v.id === "muni:19");
    expect(cable?.destination).toBe("Market & Powell");
    expect(cable?.angle).toBeGreaterThan(150);
    expect(cable?.angle).toBeLessThan(190);
    expect(new Set(city.vehicles.map((v) => v.id)).size).toBe(city.vehicles.length);
    expect(city.vehicles.find((v) => v.line === "Caltrain")?.id).toBe("caltrain:101");
    expect(city.vehicles.find((v) => v.line === "Green")?.id).toMatch(/^bart:/);
    expect(city.vehicles.find((v) => v.line === "N")?.mode).toBeUndefined();
    expect(await make().sfVehicles(T, true)).toEqual(city);
    expect(net.calls).toHaveLength(4);
  });

  it("lists the BART trains that can't be drawn yet apart from the ones on the map", async () => {
    const city = await make().sfVehicles(T);
    const upcoming = city.upcoming!;
    expect(upcoming.length).toBeGreaterThan(0);
    const drawn = new Set(city.vehicles.map((v) => v.id));
    for (const t of upcoming) {
      expect(t.id).toMatch(/^bart:/);
      expect(drawn.has(t.id)).toBe(false);
      expect(t).not.toHaveProperty("x");
      expect([0, 1]).toContain(t.direction);
      expect(Math.min(...Object.values(t.stops)) - T).toBeLessThanOrEqual(3600);
    }
    // Between them they have every trip that Market Street's snapshot has in the next hour.
    const trips = (await make().snapshot(T)).trips.filter((t) => t.agency === "bart" && t.stops[0]!.arrive - T <= 3600);
    const listed = new Set([...drawn, ...upcoming.map((t) => t.id)]);
    expect(trips.length).toBeGreaterThan(0);
    expect(trips.filter((t) => !listed.has(`bart:${t.tripId}`))).toEqual([]);
    // Eastbound trains reach Embarcadero last, and the others first.
    for (const { direction, stops } of upcoming) {
      if (stops.Embarcadero === undefined || stops.Montgomery === undefined) continue;
      expect(stops.Embarcadero > stops.Montgomery).toBe(direction === 0);
    }
  });

  it.each(["cached", "cold"])("returns a %s corridor snapshot while Caltrain is stalled", async (start) => {
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const fetch = net.fetch;
    net.fetch = async (url) => {
      if (url.includes("agency=RG")) {
        started.resolve();
        await resume.promise;
      }
      return fetch(url);
    };
    const p = make();
    if (start === "cached") await p.snapshot(T);
    const city = p.sfVehicles(T);
    await started.promise;
    try {
      const market = await p.snapshot(T);
      expect(market.fetchedAt).toEqual({ muniPositions: T, muniTrips: T, bart: T });
      expect(net.count511()).toBe(2);
      expect(store.peek()?.positionBudget.requests).toHaveLength(2);
    } finally {
      resume.resolve();
    }
    expect((await city).vehicles.some((v) => v.line === "Caltrain")).toBe(true);
    expect(net.count511()).toBe(3);
    expect((await make().snapshot(T)).stale.muni).toBe(false);
    expect(net.calls).toHaveLength(4);
  });

  it("lets city vehicles through while the corridor waits for Muni trip updates", async () => {
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const fetch = net.fetch;
    net.fetch = async (url) => {
      if (url.includes("tripupdates")) {
        started.resolve();
        await resume.promise;
      }
      return fetch(url);
    };
    const p = make();
    const market = p.snapshot(T);
    await started.promise;
    try {
      const city = await p.sfVehicles(T);
      expect(city.vehicles.some((v) => v.line === "N")).toBe(true);
      expect(city.vehicles.some((v) => v.line === "Caltrain")).toBe(true);
    } finally {
      resume.resolve();
    }
    expect((await market).stale.muni).toBe(false);
    expect(net.calls).toHaveLength(4);
  });

  describe("when a feed is slow", () => {
    let resume: PromiseWithResolvers<void>;
    const stall = (match: string) => {
      resume = Promise.withResolvers<void>();
      const fetch = net.fetch;
      net.fetch = async (url) => {
        if (url.includes(match)) await resume.promise;
        return fetch(url);
      };
    };
    const pending = async (p: Promise<unknown>, ms: number) => {
      let settled = false;
      void p.finally(() => (settled = true));
      await vi.advanceTimersByTimeAsync(ms);
      return !settled;
    };
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it.each(["corridor", "city"])("answers a %s visit with the last good data after a second, and finishes in the background", async (view) => {
      const p = make();
      await p.snapshot(T);
      await p.sfVehicles(T);
      stall("tripupdate.aspx");
      const visit = (now: number) => (view === "city" ? p.sfVehicles(now) : p.snapshot(now));
      const first = visit(T + 20);
      expect(await pending(first, 900)).toBe(true);
      expect(await pending(first, 100)).toBe(false);
      expect((await first).vehicles.some((v) => v.id.startsWith("bart"))).toBe(true);
      const calls = net.calls.length;
      // Someone arriving during the same refresh joins it, and waits no longer.
      const second = visit(T + 22);
      expect(await pending(second, 1000)).toBe(false);
      expect(store.peek()?.ok.bart).toBe(T);
      resume.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(net.calls).toHaveLength(calls + 1);
      expect(store.peek()?.ok.bart).toBe(T + 20);
      expect((await p.snapshot(T + 25)).fetchedAt.bart).toBe(T + 20);
    });

    it("does not start a feed again while it is still being fetched", async () => {
      const p = make();
      await p.snapshot(T);
      stall("tripupdate.aspx");
      for (const s of [20, 40, 60]) {
        void p.snapshot(T + s);
        await vi.advanceTimersByTimeAsync(1000);
      }
      expect(net.calls.filter((u) => u.includes("tripupdate.aspx"))).toHaveLength(1);
      resume.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(net.calls.filter((u) => u.includes("tripupdate.aspx"))).toHaveLength(2);
      expect(logs.filter((l) => l.includes("feed_slow"))).toHaveLength(1);
    });

    it("waits a second for Muni's predictions only for a screen that won't ask again soon", async () => {
      const p = make();
      await p.sfVehicles(T);
      stall("tripupdates");
      const fetched = () => net.calls.filter((u) => u.includes("tripupdates")).length;
      const before = fetched();
      const map = p.sfVehicles(T + 300, true);
      expect(await pending(map, 500)).toBe(false);
      const board = p.sfVehicles(T + 300, true, true);
      expect(await pending(board, 400)).toBe(true);
      expect(await pending(board, 600)).toBe(false);
      resume.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(fetched()).toBe(before + 1);
    });

    it("waits for a slow regional feed only on the first visit in a while", async () => {
      const p = make();
      stall("agency=RG");
      const first = p.sfVehicles(T, true);
      expect(await pending(first, 5000)).toBe(true);
      resume.resolve();
      expect((await first).vehicles.some((v) => v.line === "GG:101")).toBe(true);
      stall("agency=RG");
      const next = p.sfVehicles(T + 180, true);
      expect(await pending(next, 1000)).toBe(false);
      expect((await next).vehicles.some((v) => v.line === "GG:101")).toBe(true);
      resume.resolve();
    });

    it("waits for fresh data after a quiet spell, even if the last attempt failed", async () => {
      const p = make();
      await p.snapshot(T);
      net.state.bart = "429";
      await p.snapshot(T + 100);
      net.state.bart = "ok";
      stall("tripupdate.aspx");
      const visit = p.snapshot(T + 40_000);
      expect(await pending(visit, 1200)).toBe(true);
      resume.resolve();
      expect((await visit).fetchedAt.bart).toBe(T + 40_000);
    });

    it("logs a refresh that cannot be saved after the visit was answered", async () => {
      const p = make();
      await p.snapshot(T);
      stall("tripupdate.aspx");
      const visit = p.snapshot(T + 20);
      await vi.advanceTimersByTimeAsync(1000);
      await visit;
      store.save = async () => { throw new Error("disk"); };
      resume.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(logs.some((l) => l.includes("refresh_failed") && l.includes("bart"))).toBe(true);
    });

    it("still refreshes the other feeds while one is stalled", async () => {
      const p = make();
      await p.snapshot(T);
      stall("tripupdate.aspx");
      const first = p.snapshot(T + 80);
      await vi.advanceTimersByTimeAsync(1000);
      await first;
      const second = p.snapshot(T + 90);
      await vi.advanceTimersByTimeAsync(1000);
      expect((await second).fetchedAt.muniPositions).toBe(T + 90);
      expect(net.count511()).toBe(3);
      resume.resolve();
    });

    it.each([["there is no data yet", null], ["the data is too old to show", 600]])("waits for the refresh when %s", async (_, age) => {
      const p = make();
      if (age !== null) await p.snapshot(T);
      stall("vehiclepositions");
      const now = T + (age ?? 0);
      const visit = p.snapshot(now);
      expect(await pending(visit, 5000)).toBe(true);
      resume.resolve();
      expect((await visit).fetchedAt.muniPositions).toBe(now);
    });

    it("does not keep waiting in full for a feed that is down", async () => {
      net.state.bart = "429";
      const p = make();
      await p.snapshot(T);
      stall("tripupdate.aspx");
      const visit = p.snapshot(T + 20);
      expect(await pending(visit, 1000)).toBe(false);
      expect((await visit).stale.bart).toBe(true);
      resume.resolve();
    });
  });

  it("opts into buses per request without spending another feed call or caching either response", async () => {
    const p = make();
    const get = async (query: string) => {
      const res = await handleApi(new Request("http://x/api/sf-vehicles" + query), {
        sfVehicles: (buses) => p.sfVehicles(T, buses), snapshot: () => p.snapshot(T), health, staticJson: "{}",
      });
      expect(res?.status).toBe(200);
      expect(res?.headers.get("cache-control")).toBe("no-store");
      return (await res!.json() as { vehicles: { id: string; mode?: string }[] }).vehicles;
    };
    const installed = await get("");
    const all = await get("?buses=1");
    expect(all.length).toBeGreaterThan(installed.length);
    expect(all.filter((v) => v.mode !== "bus")).toEqual(installed);
    expect(await get("?buses=regional")).toMatchObject([
      { id: "ggt:101", line: "GG:101", lat: expect.closeTo(37.785626, 4), lon: expect.closeTo(-122.42121, 4), bearing: 117 },
      { id: "samtrans:101", line: "SM:292", lat: expect.closeTo(37.757615, 4), lon: expect.closeTo(-122.407019, 4), bearing: expect.any(Number) },
    ]);
    expect(await get("?buses=0")).toEqual(installed);
    expect(await get("")).toEqual(installed);
    expect(net.count511()).toBe(3);
    expect(net.calls).toHaveLength(4);
  });

  describe("health", () => {
    const check = async (p: Poller, now: number) => {
      const res = await handleApi(new Request("http://x/api/health", { method: "HEAD" }), {
        sfVehicles, snapshot: () => p.snapshot(now), health: () => p.health(now), staticJson: "{}",
      });
      expect(res!.headers.get("cache-control")).toBe("no-store");
      return { code: res!.status, ...(await p.health(now)) };
    };

    it("reports what the last fetches found without fetching anything", async () => {
      const p = make();
      expect(await check(p, T)).toMatchObject({ code: 200, status: "ok", feeds: { bart: { status: "idle", lastGood: null } } });
      expect(net.calls).toHaveLength(0);
      await p.snapshot(T);
      const spent = net.calls.length;
      expect(await check(p, T + 60)).toMatchObject({ code: 200, status: "ok", feeds: { muniTrips: { status: "ok", lastGood: T } } });
      expect(net.calls).toHaveLength(spent);
    });

    it("forgives a short failure, then is degraded with one agency out and down with both", async () => {
      const p = make();
      await p.snapshot(T);
      net.state.muni = "429";
      await p.snapshot(T + 300);
      expect(await check(p, T + 300)).toMatchObject({ code: 200, status: "ok" });
      await p.snapshot(T + 1200);
      expect(await check(p, T + 1200)).toMatchObject({
        code: 200, status: "degraded",
        feeds: { muniPositions: { status: "failing", lastGood: T }, muniTrips: { status: "failing" }, bart: { status: "ok" } },
      });
      net.state.bart = "throw";
      await p.snapshot(T + 1500);
      await p.snapshot(T + 2400);
      expect(await check(p, T + 2400)).toMatchObject({ code: 503, status: "down" });
      net.state.muni = net.state.bart = "ok";
      await p.snapshot(T + 2700);
      expect((await check(p, T + 2700)).code).toBe(200);
    });

    it("does not call it down over failures from before a quiet spell", async () => {
      const p = make();
      await p.snapshot(T);
      const night = T + 8 * 3600;
      net.state.muni = net.state.bart = "throw";
      await p.snapshot(night);
      expect(await check(p, night + 60)).toMatchObject({ code: 200, status: "ok" });
      await p.snapshot(night + 900);
      expect((await check(p, night + 900)).code).toBe(503);
      // Nobody has asked for half an hour, then one visit fails.
      expect(await check(p, night + 2701)).toMatchObject({ code: 200, feeds: { bart: { status: "idle" } } });
      const visit = p.snapshot(night + 2701);
      expect(await p.health(night + 2701)).toMatchObject({ status: "ok" });
      await visit;
      expect(await check(p, night + 2701)).toMatchObject({ code: 200, status: "ok" });
    });

    it("counts a failure to save as a failure", async () => {
      store.save = async () => { throw new Error("disk full"); };
      const p = make();
      await expect(p.snapshot(T)).rejects.toThrow();
      await expect(p.snapshot(T + 900)).rejects.toThrow();
      expect((await check(p, T + 900)).code).toBe(503);
    });

    it("answers 503 when the poller itself fails", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const res = await handleApi(new Request("http://x/api/health"), { sfVehicles, snapshot: () => make().snapshot(T), health, staticJson: "{}" });
      expect(res!.status).toBe(503);
      expect(await res!.json()).toEqual({ status: "down" });
      expect(error).toHaveBeenCalledOnce();
      error.mockRestore();
    });
  });

  it("shares trip updates with a city view and preserves Caltrain only while fresh enough to display", async () => {
    const p = make();
    const res = await handleApi(new Request("http://x/api/sf-vehicles"), {
      sfVehicles: (buses) => p.sfVehicles(T, buses), snapshot: () => p.snapshot(T), health, staticJson: "{}",
    });
    expect(res?.status).toBe(200);
    expect(res?.headers.get("cache-control")).toBe("no-store");
    expect(await res?.json()).toEqual(await p.sfVehicles(T));
    expect(net.calls.filter((u) => u.includes("tripupdates"))).toHaveLength(1);
    expect(net.count511()).toBe(3);
    await p.sfVehicles(T + 149);
    expect(net.count511()).toBe(3);
    await p.sfVehicles(T + 150);
    expect(net.count511()).toBe(4);
    net.state.ct = "429";
    const failed = await p.sfVehicles(T + 180);
    expect(net.count511()).toBe(5);
    expect(failed.vehicles.find((v) => v.line === "Caltrain")?.time).toBe(T - 5);
    const old = await p.snapshot(T + 181);
    expect(old.stale.muni).toBe(false);
    expect(net.count511()).toBe(5);
    expect((await p.sfVehicles(T + 600)).vehicles).toEqual([]);
    expect((await p.sfVehicles(T + 600, "regional")).vehicles).toEqual([]);
  });

  it("gives All SF the times Market Street shows, and drops them when they are too old", async () => {
    const p = make();
    const market = await p.snapshot(T);
    const city = (await p.sfVehicles(T)).vehicles;
    const names = new Map(staticData.places.map((x) => [x.id, x.name]));
    let checked = 0;
    for (const trip of market.trips.filter((t) => t.agency === "muni" && t.vehicleOnTrip)) {
      const stops = city.find((v) => v.id === trip.vehicleId)?.stops;
      if (!stops) continue;
      for (const stop of trip.stops.filter((x) => x.stopId.startsWith("muni:1") && ["powell", "church", "castro"].includes(x.placeId))) {
        const at = stops[names.get(stop.placeId)!];
        if (at !== undefined && trip.line !== "F") (expect(at).toBe(stop.arrive), checked++);
      }
    }
    expect(checked).toBeGreaterThan(20);
    net.state.muni = "429";
    const predicted = async (age: number) => {
      const state = store.peek()!;
      await store.save({ ...state, cityTripsTime: T - age });
      return (await make().sfVehicles(T)).vehicles.some((v) => v.id.startsWith("muni:") && v.stops);
    };
    expect(await predicted(599)).toBe(true);
    expect(await predicted(600)).toBe(false);
  });

  it("doesn't use predictions that were already old when they were fetched", async () => {
    const made = decodeFeed(FEEDS.tu).timestamp;
    const predicted = async (now: number) => {
      const vp = encodeFeed(now, { vehicles: decodeFeed(FEEDS.vp).entities.flatMap(({ vehicle: v }) => v?.position && v.trip ? [{
        vehicleId: v.vehicleId, lat: v.position.lat, lon: v.position.lon, bearing: v.position.bearing ?? 0, timestamp: now - 5,
        trip: { routeId: v.trip.routeId, tripId: v.trip.tripId, directionId: v.trip.directionId ?? 0 },
      }] : []) });
      const fetch = async (url: string) => (url.includes("agency=SF") && url.includes("vehiclepositions") ? new Response(vp.slice()) : net.fetch(url));
      const p = new Poller({ fetch, token: TOKEN, staticData, index, store: memoryStore(), log: () => {} });
      await p.snapshot(now);
      const muni = (await p.sfVehicles(now)).vehicles.filter((v) => v.id.startsWith("muni:"));
      expect(muni.length).toBeGreaterThan(50);
      return muni.filter((v) => v.stops).length;
    };
    expect(await predicted(made + 60)).toBeGreaterThan(50);
    expect(await predicted(made + 2400)).toBe(0);
  });

  it("keeps showing All SF's trains while Muni's predictions are slow", async () => {
    const fetch = net.fetch;
    net.fetch = async (url) => (url.includes("tripupdates") ? new Promise<Response>(() => {}) : fetch(url));
    const { vehicles } = await make().sfVehicles(T);
    expect(vehicles.some((v) => v.line === "N")).toBe(true);
    expect(vehicles.some((v) => v.id.startsWith("muni:") && v.stops)).toBe(false);
  });

  it("survives failing to save Muni's predictions, which All SF doesn't wait for", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    const inner = memoryStore();
    const failing = { ...inner, load: () => inner.load(), save: async (s: PollerState) => {
      if (s.ok.muniTrips !== null) throw new Error("disk");
      return inner.save(s);
    } };
    const p = new Poller({ fetch: net.fetch, token: TOKEN, staticData, index, store: failing, log: () => {} });
    await p.sfVehicles(T).catch(() => {});
    await new Promise((r) => setTimeout(r, 20));
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it("uses the next reserved slot for direct Caltrain recovery before resuming regional data", async () => {
    const p = make();
    await p.sfVehicles(T, true);
    net.state.ct = "429";
    const cached = await p.sfVehicles(T + 180, true);
    expect(cached.vehicles.some(v => v.line === "GG:101")).toBe(true);
    net.state.ct = "ok";
    const recovered = await make().sfVehicles(T + 360, true);
    expect(recovered.vehicles.some(v => v.id === "caltrain:101")).toBe(true);
    await make().sfVehicles(T + 540, true);
    const calls = net.calls.map(url => new URL(url).searchParams.get("agency"));
    expect(calls.filter(a => a === "RG" || a === "CT")).toEqual(["RG", "RG", "CT", "RG"]);
  });

  it.each(["expired", "absent", "outside SF"])("handles %s Caltrain reports independently of regional buses", async kind => {
    await make().sfVehicles(T, true);
    const time = T + 180;
    const train = { vehicleId: "CT:101", lat: kind === "outside SF" ? 37.65 : 37.77639,
      lon: -122.394992, timestamp: kind === "expired" ? time - 1800 : time - 10 };
    const regional = encodeFeed(time, { vehicles: [
      ...(kind === "absent" ? [] : [train]),
      { vehicleId: "GG:21", lat: 37.785626, lon: -122.42121, timestamp: time - 2,
        trip: { routeId: "GG:101", tripId: "GG:123" } },
    ] });
    const original = net.fetch;
    const agencies: string[] = [];
    net.fetch = async url => {
      const id = new URL(url).searchParams.get("agency");
      if (id === "RG" || id === "CT") agencies.push(id);
      return id === "RG" ? new Response(regional.slice()) : original(url);
    };
    const result = await make().sfVehicles(time, true);
    expect(result.vehicles.some(v => v.id === "ggt:21")).toBe(true);
    expect(result.vehicles.find(v => v.id === "caltrain:101")?.time)
      .toBe(kind === "outside SF" ? undefined : T - 5);
    await make().sfVehicles(time + 180, true);
    expect(agencies).toEqual(["RG", kind === "outside SF" ? "RG" : "CT"]);
  });

  it("does not fetch again until a feed is due", async () => {
    const p = make();
    await p.snapshot(T);
    await p.snapshot(T + 10);
    expect(net.calls).toHaveLength(3);
    await p.snapshot(T + 20);
    expect(net.calls).toHaveLength(4); // BART only
    expect(net.count511()).toBe(2);
  });

  it("sends the position of every Muni train on its way to the corridor", async () => {
    const s = await make().snapshot(T);
    const sent = new Set(s.vehicles.map((v) => v.id));
    const coming = s.trips.filter((t) => t.agency === "muni" && t.vehicleOnTrip && "JKLMN".includes(t.line));
    expect(coming.length).toBeGreaterThan(10);
    for (const t of coming) expect(sent.has(t.vehicleId!), t.tripId).toBe(true);
  });

  it("keeps the last good Muni data and flags it stale when 511 answers 429", async () => {
    const p = make();
    const good = await p.snapshot(T);
    net.state.muni = "429";
    const s = await p.snapshot(T + 100);
    expect(s.stale.muni).toBe(true);
    expect(s.stale.bart).toBe(false);
    const ids = (x: Snapshot) => x.vehicles.filter((v) => v.agency === "muni").map((v) => v.id).sort();
    expect(ids(s)).toEqual(ids(good));
    expect(s.fetchedAt.muniPositions).toBe(T);
    const res = await handleApi(new Request("http://x/api/snapshot"), { sfVehicles, snapshot: async () => s, health, staticJson: "{}" });
    expect(res!.status).toBe(200);
    expect(res!.headers.get("cache-control")).toBe("no-store");
  });

  it("treats a body that does not decode like a failed fetch, and never logs the token", async () => {
    const p = make();
    await p.snapshot(T);
    net.state.muni = "garbage";
    net.state.bart = "throw";
    const s = await p.snapshot(T + 300);
    expect(s.stale).toEqual({ muni: true, bart: true });
    expect(s.vehicles.some((v) => v.agency === "muni")).toBe(true);
    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) expect(line).not.toContain(TOKEN);
  });

  it("never logs the token when the network error message carries the URL", async () => {
    net.state.muni = "throw";
    const s = await make().snapshot(T);
    expect(s.stale.muni).toBe(true);
    expect(logs.join("\n")).toMatch(/muni/);
    for (const line of logs) expect(line).not.toContain(TOKEN);
  });

  it("flags BART stale when its refresh fails", async () => {
    const p = make();
    await p.snapshot(T);
    net.state.bart = "429";
    expect((await p.snapshot(T + 25)).stale.bart).toBe(true);
  });

  it("remembers fetch times across a restart", async () => {
    await make().snapshot(T);
    const s = await make().snapshot(T + 30);
    expect(net.count511()).toBe(2);
    expect(s.vehicles.some((v) => v.agency === "muni")).toBe(true);
    expect(s.stale.muni).toBe(false);
  });

  it("lets two visitors share one fetch", async () => {
    const p = make();
    await Promise.all([p.snapshot(T), p.snapshot(T)]);
    expect(net.count511()).toBe(2);
  });

  it("stays at or under 55 requests to 511 over an hour of steady visits", async () => {
    const p = make();
    for (let now = T; now < T + 3600; now += 5) await p.snapshot(now);
    expect(net.count511()).toBeLessThanOrEqual(55);
  }, 60_000);

  it("drops stops that have passed since the trip updates were fetched", async () => {
    const p = make();
    await p.snapshot(T);
    const later = await p.snapshot(T + 200);
    for (const t of later.trips) for (const st of t.stops) expect(st.depart).toBeGreaterThanOrEqual(T + 200);
  });

  describe("when a feed answers but its data is no good", () => {
    const answer = (match: string, body: Uint8Array) => {
      const fetch = net.fetch;
      net.fetch = async (url) => (url.includes(match) ? new Response(body.slice()) : fetch(url));
    };
    const EMPTY = encodeFeed(T, {});
    const ids = (x: { vehicles: { id: string }[] }, agency: string) => x.vehicles.map((v) => v.id).filter((id) => id.startsWith(agency)).sort();

    it("calls data behind by the feed's own time, not by when it was fetched", async () => {
      // Every fetch works, but the recorded feeds never change.
      const p = make();
      for (let now = T; now <= T + 280; now += 10) await p.snapshot(now);
      expect((await p.snapshot(T + 280)).stale).toEqual({ muni: false, bart: false });
      for (let now = T + 290; now <= T + 420; now += 10) await p.snapshot(now);
      const s = await p.snapshot(T + 420);
      expect(T + 420 - s.fetchedAt.muniPositions!).toBeLessThan(180);
      expect(s.stale).toEqual({ muni: true, bart: true });
      expect((await p.sfVehicles(T + 420)).stale).toEqual({ muni: true, bart: true });
    });

    it("calls Muni behind on Market Street when only its predictions are old", async () => {
      const now = T + 700;
      answer("vehiclepositions", encodeFeed(now, { vehicles: [
        { vehicleId: "1", trip: { tripId: "1", routeId: "N" }, lat: 37.7842, lon: -122.4078, timestamp: now },
      ] }));
      const p = make();
      expect((await p.snapshot(now)).stale.muni).toBe(true);
      // All SF marks its times as estimates instead.
      expect((await p.sfVehicles(now)).stale?.muni).toBe(false);
    });

    it("keeps the last good Muni data when an answer is empty", async () => {
      const p = make();
      const good = await p.snapshot(T);
      const city = await p.sfVehicles(T);
      answer("agency=SF", EMPTY);
      const s = await p.snapshot(T + 240);
      expect(s.stale.muni).toBe(true);
      expect(ids(s, "muni")).toEqual(ids(good, "muni"));
      expect(s.trips.some((t) => t.agency === "muni")).toBe(true);
      const after = await p.sfVehicles(T + 240);
      expect(after.stale?.muni).toBe(true);
      expect(ids(after, "muni")).toEqual(ids(city, "muni"));
    });

    it("keeps the last BART trains when an answer is empty while they are still running", async () => {
      const p = make();
      await p.snapshot(T);
      answer("bart.gov", EMPTY);
      const s = await p.snapshot(T + 30);
      expect(s.stale.bart).toBe(true);
      expect(s.trips.some((t) => t.agency === "bart")).toBe(true);
    });

    describe("an empty BART feed with no trains left to come", () => {
      // 15 December 2026 is a Tuesday.
      const at = (time: string, day = 15) => Date.parse(`2026-12-${day}T${time}-08:00`) / 1000;
      const lastTrain = (now: number) => encodeFeed(now, { tripUpdates: [{ trip: { tripId: "1" }, stops: [{ stopId: "EMBR", arrival: now + 60, departure: now + 80 }] }] });
      it.each([
        ["Tuesday", "12:00:00", 15, true], ["Tuesday", "23:50:00", 15, true], ["Tuesday", "07:30:00", 15, true], ["Tuesday", "02:30:00", 15, false],
        ["Saturday", "06:30:00", 19, false], ["Saturday", "07:30:00", 19, true], ["Sunday", "07:30:00", 20, false], ["Sunday", "09:30:00", 20, true],
      ])("on a %s at %s", async (_, time, day, fault) => {
        const now = at(time, day);
        answer("bart.gov", lastTrain(now));
        const p = make();
        await p.snapshot(now);
        answer("bart.gov", encodeFeed(now + 100, {}));
        expect((await p.snapshot(now + 100)).stale.bart).toBe(fault);
        store = memoryStore(); // a first start
        expect((await make().snapshot(now + 100)).stale.bart).toBe(fault);
      });

      it("doesn't call a feed that stands still overnight behind", async () => {
        const now = at("02:30:00");
        answer("bart.gov", encodeFeed(now - 3600, {}));
        expect((await make().snapshot(now)).stale.bart).toBe(false);
      });

      it("calls one that has stood still since before the morning service behind", async () => {
        const now = at("07:30:00");
        answer("bart.gov", lastTrain(now - 9000));
        expect((await make().snapshot(now)).stale.bart).toBe(true);
      });
    });

    it("goes by the newest vehicle when the feed puts a new time on old positions", async () => {
      const now = T + 700;
      answer("vehiclepositions", encodeFeed(now, { vehicles: [
        { vehicleId: "1", trip: { tripId: "1", routeId: "N" }, lat: 37.7842, lon: -122.4078, timestamp: T },
      ] }));
      expect((await make().sfVehicles(now)).stale?.muni).toBe(true);
    });

    it("doesn't call good data behind while a slow refresh is under way", async () => {
      const p = make();
      await p.sfVehicles(T);
      const resume = Promise.withResolvers<void>();
      const fetch = net.fetch;
      net.fetch = async (url) => (await resume.promise, fetch(url));
      expect((await p.sfVehicles(T + 200)).stale).toEqual({ muni: false, bart: false });
      // Its own age still counts.
      expect((await p.sfVehicles(T + 400)).stale).toEqual({ muni: true, bart: true });
      resume.resolve();
    });

    it("reads a row stored before Muni's feed time was kept", async () => {
      await make().snapshot(T);
      const old = store.peek()!;
      old.muniTime = null;
      await store.save(old);
      expect((await make().sfVehicles(T + 10)).stale).toEqual({ muni: false, bart: false });
    });
  });

  it("saves state the store can round-trip as JSON", async () => {
    await make().snapshot(T);
    const saved = store.peek() as PollerState;
    expect(JSON.parse(JSON.stringify(saved))).toEqual(saved);
  });
});

describe("handleApi", () => {
  const snapshot = async () => ({}) as Snapshot;
  it("serves the static corridor data", async () => {
    const res = await handleApi(new Request("http://x/api/static"), { sfVehicles, snapshot, health, staticJson: '{"places":[]}' });
    expect(res!.status).toBe(200);
    expect(res!.headers.get("content-type")).toMatch(/application\/json/);
    expect(await res!.json()).toEqual({ places: [] });
  });
  it("leaves anything else to static assets", async () => {
    expect(await handleApi(new Request("http://x/index.html"), { sfVehicles, snapshot, health, staticJson: "{}" })).toBeNull();
  });
});
