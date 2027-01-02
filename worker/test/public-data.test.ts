import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import type { StaticData } from "../../shared/src/contract";
import { decodeFeed } from "../../shared/src/gtfsrt";
import type { TripIndex } from "../../shared/src/lines";
import { type EncAlert, encodeFeed, type EncTripUpdate } from "../../shared/src/testing/rt-encode";
import { initialState, memoryStore, Poller } from "../src/poller";
import { type ApiDeps, handleApi } from "../src/router";
import { inForce, muniChanges, noticesOf } from "../src/service-facts";
import { dailyLine, scheduleDays } from "../src/upkeep";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const staticData = read<StaticData>("../../shared/data/static.json");
const index = read<TripIndex>("../../shared/data/trip-index.json");
const VP = fixture("muni_vp.pb"), TU = fixture("muni_tu.pb");
const T = decodeFeed(VP).timestamp + 5;
const BART = new Uint8Array([...fixture("bart_tu.pb"), ...encodeFeed(T - 5, {})]);
const CHANGES: EncTripUpdate[] = [
  { trip: { tripId: "c1", routeId: "N", directionId: 1, startDate: "20261212", startTime: "08:15:00", relationship: 3 }, stops: [] },
  { trip: { tripId: "s1", routeId: "J", directionId: 0, startDate: "20261212" }, vehicleId: "2001", stops: [{ stopId: "16994", relationship: 1, sequence: 4 }, { stopId: "16995", arrival: T + 300 }] },
];
const join = (...feeds: Uint8Array[]) => new Uint8Array(feeds.flatMap((f) => [...f]));

let muniAlerts: EncAlert[], bartAlerts: EncAlert[], changes: EncTripUpdate[], alertsMade: number;
let down: Set<string>;
let calls: string[];
let store: ReturnType<typeof memoryStore>;
const make = () => new Poller({
  token: "tok", staticData, index, store, log: () => {},
  fetch: async (url) => {
    const kind = new URL(url).hostname === "api.bart.gov" ? (url.includes("alerts") ? "bartAlerts" : "bart") : new URL(url).pathname.split("/").pop()!;
    calls.push(kind);
    if (down.has(kind)) return new Response("no", { status: 503 });
    const regional = url.includes("agency=RG");
    return new Response((kind === "bart" ? BART : kind === "bartAlerts" ? encodeFeed(T, { alerts: bartAlerts })
      : kind === "servicealerts" ? encodeFeed(alertsMade, { alerts: muniAlerts }) : kind === "tripupdates" ? join(TU, encodeFeed(T - 5, { tripUpdates: changes }))
      : regional ? encodeFeed(T, { vehicles: [{ vehicleId: "CT:101", trip: { routeId: "CT:Local Weekday", tripId: "CT:101" }, lat: 37.77639, lon: -122.394992, timestamp: T - 5, bearing: 10 },
        { vehicleId: "GG:101", bearing: 117, lat: 37.785626, lon: -122.42121, timestamp: T - 3, trip: { routeId: "GG:101", tripId: "GG:1" } }] }) : VP).slice());
  },
});

beforeEach(() => {
  muniAlerts = [{ id: "a", header: { en: "N Judah detour" }, effect: 4, informed: [{ agencyId: "SF", routeId: "N" }] }];
  bartAlerts = [{ id: "b", header: { en: "Elevator out at Powell" }, effect: 11 }];
  changes = CHANGES;
  alertsMade = T - 60;
  down = new Set();
  calls = [];
  store = memoryStore();
});

/** Every number that could be a moment still to come, and every field that holds one in the full data. */
function leaks(value: unknown, path = ""): string[] {
  if (typeof value === "number") return value > T && value < T + 86_400 * 30 ? [path] : [];
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, v]) => [
    ...(["due", "stops", "later", "next", "upcoming", "timetable", "trips", "arrive", "depart"].includes(key) ? [`${path}.${key}`] : []), ...leaks(v, `${path}.${key}`)]);
}

describe("the free map's data", () => {
  it("has the vehicles and none of the times", async () => {
    const p = make();
    const full = await p.sfVehicles(T, true), market = await p.snapshot(T);
    // The check finds them where they are.
    expect(leaks(full).length).toBeGreaterThan(100);
    expect(leaks(market).length).toBeGreaterThan(100);
    for (const view of ["rail", "buses", "regional", "snapshot"] as const) {
      const got = JSON.parse(await p.publicJson(T, view));
      expect(got.vehicles.length, view).toBeGreaterThan(0);
      expect(leaks(got), view).toEqual([]);
    }
    const free = JSON.parse(await p.publicJson(T, "buses"));
    expect(free.vehicles.map((v: { id: string }) => v.id)).toEqual(full.vehicles.map((v) => v.id));
    expect(free.generatedAt).toBe(T);
    expect(free.stale).toEqual({ muni: false, bart: false });
    for (const v of free.vehicles) expect(v.estimated === true).toBe(v.id.startsWith("bart:"));
  });

  it("leaves out a field nobody has named", async () => {
    const p = make();
    const full = await p.sfVehicles(T);
    p.sfVehicles = async () => ({ ...full, soon: T + 60, vehicles: full.vehicles.map((v) => ({ ...v, arrivesAt: T + 60, previous: { x: 1, y: 1, angle: 1, time: 1, eta: T + 60 } })) });
    expect(leaks(JSON.parse(await p.publicJson(T, "rail")))).toEqual([]);
  });

  it("says what is cancelled and skipped, and what the agencies have announced", async () => {
    const s = JSON.parse(await make().publicJson(T, "service"));
    expect(s.trips).toMatchObject({ known: true, time: expect.any(Number) });
    expect(s.trips.cancelled).toContainEqual({ tripId: "c1", line: "N", direction: 1, serviceDay: "20261212" });
    expect(s.trips.skipping).toContainEqual({ tripId: "s1", line: "J", direction: 0, serviceDay: "20261212", vehicle: "muni:2001", stops: [expect.objectContaining({ stopId: "16994", sequence: 4 })] });
    expect(s.trips.cancelled.some((c: { tripId: string }) => c.tripId === "s1")).toBe(false);
    expect(s.notices.muni).toMatchObject({ known: true, time: T - 60, items: [{ header: "N Judah detour", effect: "DETOUR", about: [{ line: "N" }] }] });
    expect(s.notices.bart.items).toMatchObject([{ header: "Elevator out at Powell", effect: "ACCESSIBILITY_ISSUE", about: [] }]);
    expect(leaks([s.notices, s.trips.cancelled])).toEqual([]);
  });

  it("fetches notices only once someone asks for them, and not again until they are due", async () => {
    const p = make();
    await p.sfVehicles(T, true);
    expect(calls).not.toContain("servicealerts");
    expect(calls).not.toContain("bartAlerts");
    await p.service(T);
    await p.service(T + 60);
    await p.sfVehicles(T + 119);
    expect(calls.filter((c) => c === "servicealerts")).toHaveLength(1);
    expect(calls.filter((c) => c === "bartAlerts")).toHaveLength(1);
    await p.service(T + 1200);
    expect(calls.filter((c) => c === "servicealerts")).toHaveLength(2);
  });

  it("doesn't pass off a list it couldn't get as no notices, and keeps the last one", async () => {
    down.add("servicealerts");
    const p = make();
    expect((await p.service(T)).notices.muni).toEqual({ time: null, known: false, items: [] });
    down.clear();
    await p.service(T + 1200);
    await new Promise((done) => setTimeout(done, 0));
    down.add("servicealerts");
    const later = await p.service(T + 1200 + 2401);
    expect(later.notices.muni).toMatchObject({ known: false, items: [{ header: "N Judah detour" }] });
  });

  it("stops saying what is cancelled once Muni's trip updates are old", async () => {
    const p = make();
    await p.service(T);
    down.add("tripupdates");
    expect((await p.service(T + 601)).trips).toMatchObject({ known: false, cancelled: [], skipping: [] });
  });

  it("says an old list isn't complete, however lately it was fetched", async () => {
    const p = make();
    expect((await p.service(T)).notices.muni.known).toBe(true);
    alertsMade = T - 3 * 86_400;
    muniAlerts = [];
    expect((await make().service(T + 1)).notices.muni.known).toBe(true);
    const fresh = memoryStore();
    store = fresh;
    expect((await make().service(T)).notices.muni).toEqual({ time: alertsMade, known: false, items: [] });
  });

  it("claims nothing about cancellations from a row whose trip updates an older version read", async () => {
    await make().service(T);
    // As index.ts loads it: over the defaults.
    const { changes: _, ...row } = (await store.load())!;
    await store.save({ ...initialState(), ...row });
    expect((await make().service(T + 30)).trips).toMatchObject({ known: false, cancelled: [] });
  });

  it("keeps the whole row small enough to save when both agencies and Muni's trips are at their most", async () => {
    const text = { en: "é".repeat(1_500) };
    const most: EncAlert[] = Array.from({ length: 300 }, () => ({ header: text, description: text, informed: [{ agencyId: "SF", routeId: "N" }] }));
    muniAlerts = most;
    bartAlerts = most;
    const stops = Array.from({ length: 60 }, (_, i) => ({ stopId: "16994", relationship: 1, sequence: i }));
    changes = Array.from({ length: 500 }, (_, i) => ({ trip: { tripId: `t${i}`, routeId: "N" }, stops }));
    const p = make();
    expect(await p.service(T)).toMatchObject({ trips: { known: false }, notices: { muni: { known: false }, bart: { known: false } } });
    await p.sfVehicles(T, true);
    await new Promise((done) => setTimeout(done, 0));
    const bytes = Buffer.byteLength(JSON.stringify(await store.load()));
    expect(bytes).toBeGreaterThan(900_000);
    expect(bytes).toBeLessThan(1_600_000);
  });

  it("keeps the notices over a restart", async () => {
    await make().service(T);
    expect((await make().service(T + 30)).notices.muni.items).toHaveLength(1);
    expect(calls.filter((c) => c === "servicealerts")).toHaveLength(1);
  });
});

describe("notices", () => {
  const of = (...alerts: EncAlert[]) => noticesOf(decodeFeed(encodeFeed(T, { alerts })), "muni", T).items;

  it("takes the English text, or the one without a language", () => {
    expect(of({ header: { es: "Desvío", en: "Detour" } })[0]!.header).toBe("Detour");
    expect(of({ header: { es: "Desvío", "": "Detour" } })[0]!.header).toBe("Detour");
    expect(of({ header: { es: "Desvío" } })[0]!.header).toBe("Desvío");
    expect(of({ description: { en: "Only this" } })[0]).toMatchObject({ header: "Only this" });
    expect(of({ effect: 1 })).toEqual([]);
  });

  it("keeps to Muni, with or without 511's operator code", () => {
    expect(of({ header: { en: "x" }, informed: [{ routeId: "SF:N" }, { routeId: "AC:51A" }] })[0]!.about).toEqual([{ line: "N" }]);
    expect(of({ header: { en: "x" }, informed: [{ routeId: "AC:51A" }] })).toEqual([]);
  });

  it("keeps a stop, a direction and a trip apart from the whole line", () => {
    expect(of({ header: { en: "x" }, informed: [{ routeId: "J", stopId: "16994", directionId: 0 }, { trip: { tripId: "t", routeId: "N" } }] })[0]!.about)
      .toEqual([{ line: "J", direction: 0, stopId: "16994", stop: expect.any(String) }, { line: "N", tripId: "t" }]);
  });

  it("only links to web pages", () => {
    expect(of({ header: { en: "x" }, url: "javascript:alert(1)" })[0]!.url).toBeUndefined();
    expect(of({ header: { en: "x" }, url: "https://www.sfmta.com/a" })[0]!.url).toBe("https://www.sfmta.com/a");
  });

  it("holds only in its periods", () => {
    const [n] = of({ header: { en: "x" }, periods: [{ start: T, end: T + 60 }, { start: T + 600 }] });
    expect([T - 1, T, T + 59, T + 60, T + 600, T + 9e5].map((t) => inForce([n!], t).length)).toEqual([0, 1, 1, 0, 1, 1]);
    expect(inForce(of({ header: { en: "x" } }), T)).toHaveLength(1);
  });

  it("names bus stops as well as train stops", () => {
    const codes = JSON.parse(readFileSync(new URL("../src/sf-bus-stops.json", import.meta.url), "utf8")) as Record<string, (string | null)[]>;
    const bus = JSON.parse(readFileSync(new URL("../../web/public/sf/bus.json", import.meta.url), "utf8")) as { routes: { line: string; stops: { name: string; direction: number }[] }[] };
    const { stops } = bus.routes.find((r) => r.line === "7")!;
    const about = (i: number) => of({ header: { en: "Closed" }, informed: [{ routeId: "7", stopId: codes["7"]![i]! }] })[0]!.about;
    for (const direction of [0, 1]) {
      const i = stops.findIndex((s) => s.name === "Haight St & Pierce St" && s.direction === direction);
      expect(about(i)).toEqual([{ line: "7", direction, stopId: codes["7"]![i], stop: "Haight St & Pierce St" }]);
    }
    // At the end of the line it calls both ways.
    expect(about(0)[0]).not.toHaveProperty("direction");
  });
  it("keeps the dates to come of a notice with many, and says what it shortened", () => {
    const nights = Array.from({ length: 60 }, (_, i) => ({ start: T - 100 + (i - 59) * 86_400, end: T + 100 + (i - 59) * 86_400 }));
    const got = of({ header: { en: "x" }, periods: nights });
    expect(got[0]!.periods).toEqual([[T - 100, T + 100]]);
    expect(inForce(got, T)).toHaveLength(1);
    expect(got[0]).not.toHaveProperty("shortened");
    expect(of({ header: { en: "x" }, periods: nights.slice(0, 59) })).toEqual([]);
    const places = Array.from({ length: 101 }, () => ({ stopId: "16994" }));
    const long = noticesOf(decodeFeed(encodeFeed(T, { alerts: [{ header: { en: "x" }, informed: places }] })), "muni", T);
    expect(long.items[0]).toMatchObject({ shortened: true });
    expect(long).not.toHaveProperty("cut");
  });

  it("keeps the stored row small however much an agency sends", () => {
    const long = { en: "é".repeat(5_000) };
    const alerts: EncAlert[] = Array.from({ length: 400 }, (_, i) => ({ id: `${i}`, header: long, description: long, url: `https://x.y/${"a".repeat(2_000)}`, effect: 2,
      periods: Array.from({ length: 80 }, () => ({ start: T - 9, end: T + 9 })), informed: Array.from({ length: 150 }, () => ({ agencyId: "SF", routeId: "N", stopId: "16994", directionId: 1 })) }));
    const feed = decodeFeed(encodeFeed(T, { alerts }));
    for (const agency of ["muni", "bart"] as const) {
      const got = noticesOf(feed, agency, T);
      expect(got.cut).toBe(true);
      expect(Buffer.byteLength(JSON.stringify(got.items))).toBeLessThanOrEqual(250_010);
      expect(got.items.length).toBeGreaterThan(5);
      expect(got.items[0]!.description).toHaveLength(1500);
      expect(got.items[0]).not.toHaveProperty("url");
      expect(got.items[0]!.about).toHaveLength(100);
    }
    const stops = Array.from({ length: 60 }, (_, i) => ({ stopId: "16994", relationship: 1, sequence: i }));
    const trips = Array.from({ length: 5_000 }, (_, i) => ({ trip: { tripId: `t${i}`, routeId: "N", relationship: i % 2 ? 3 : 0 }, stops: i % 2 ? [] : stops }));
    const changes = muniChanges(decodeFeed(encodeFeed(T, { tripUpdates: trips })));
    expect(changes.cut).toBe(true);
    expect(changes.cancelled.length).toBeGreaterThan(10);
    expect(Buffer.byteLength(JSON.stringify(changes))).toBeLessThan(250_100);
  });

  it("doesn't take a stop without data, or a trip without a vehicle, for a change", () => {
    const feed = encodeFeed(T, { tripUpdates: [{ trip: { tripId: "a", routeId: "N" }, stops: [{ stopId: "16994", relationship: 2 }, { stopId: "16995" }] }] });
    expect(muniChanges(decodeFeed(feed))).toEqual({ cancelled: [], skipping: [] });
  });

  it("drops another operator named on its own, and keeps one kind of vehicle apart from all of Muni", () => {
    expect(of({ header: { en: "x" }, informed: [{ agencyId: "AC" }] })).toEqual([]);
    expect(of({ header: { en: "x" }, informed: [{ agencyId: "SF" }, { agencyId: "AC" }] })[0]!.about).toEqual([]);
    expect(of({ header: { en: "x" }, informed: [{ agencyId: "SF", routeType: 0 }] })[0]!.about).toEqual([{ routeType: 0 }]);
  });
});

describe("the addresses of the free map", () => {
  const kept = new Map<string, Response>();
  let views: string[], logs: Record<string, unknown>[], work: Promise<unknown>[];
  const deps = (over: Partial<ApiDeps> = {}): ApiDeps => ({
    sfVehicles: async () => { throw new Error("the full data"); }, snapshot: async () => { throw new Error("the full data"); }, health: async () => { throw new Error("no"); }, staticJson: "{}",
    publicJson: async (view) => { views.push(view); return `{"view":"${view}"}`; },
    cache: { match: async (key) => kept.get(key)?.clone(), put: async (key, r) => void kept.set(key, r) },
    waitUntil: (p) => void work.push(p), log: (l) => void logs.push(JSON.parse(l)), ...over,
  });
  const get = async (path: string, over?: Partial<ApiDeps>) => {
    const res = (await handleApi(new Request(`https://x${path}`), deps(over)))!;
    await Promise.all(work);
    return { status: res.status, cache: res.headers.get("x-cache"), control: res.headers.get("cache-control"), body: await res.json() };
  };
  beforeEach(() => { kept.clear(); views = []; logs = []; work = []; });

  it("shares one answer among everyone, and never one view for another", async () => {
    expect(await get("/api/public/sf-vehicles")).toEqual({ status: 200, cache: "MISS", control: "no-store", body: { view: "rail" } });
    expect(await get("/api/public/sf-vehicles?buses=0&who=me")).toMatchObject({ cache: "HIT", body: { view: "rail" } });
    expect(await get("/api/public/sf-vehicles?buses=1")).toMatchObject({ cache: "MISS", body: { view: "buses" } });
    expect(await get("/api/public/sf-vehicles?buses=regional")).toMatchObject({ cache: "MISS", body: { view: "regional" } });
    expect(await get("/api/public/snapshot")).toMatchObject({ body: { view: "snapshot" } });
    expect(await get("/api/public/service")).toMatchObject({ body: { view: "service" } });
    expect(views).toEqual(["rail", "buses", "regional", "snapshot", "service"]);
    for (const r of kept.values()) expect(r.headers.get("cache-control")).toBe("public, max-age=5");
    expect(logs[1]).toMatchObject({ event: "http.request", route: "/api/public/sf-vehicles", cache: "HIT" });
  });

  it("doesn't keep a failure, and answers without a cache that is broken", async () => {
    expect((await get("/api/public/snapshot", { publicJson: async () => { throw new Error("x"); } })).status).toBe(503);
    expect(kept.size).toBe(0);
    const broken = async () => { throw new Error("cache"); };
    expect(await get("/api/public/snapshot", { cache: { match: broken, put: broken } })).toMatchObject({ status: 200, cache: "MISS" });
  });
});

describe("upkeep", () => {
  const at = (iso: string) => Date.parse(iso) / 1000;

  it("counts the days that each schedule has left, by San Francisco's date", () => {
    const { muni, ...rest } = scheduleDays(at("2027-01-08T07:59:00Z"));
    expect(scheduleDays(at("2027-01-08T08:01:00Z")).muni).toBe(muni - 1);
    expect(Object.keys(rest)).toEqual(["bart", "caltrain", "goldengate", "samtrans"]);
  });

  it("writes one line a day, marked when a schedule is running out", async () => {
    const lines: Record<string, unknown>[] = [];
    const log = (l: string) => void lines.push(JSON.parse(l));
    const through = read<{ SF: { through: string } }>("../../tools/gtfs/feeds.json").SF.through;
    const end = at(`${through.slice(0, 4)}-${through.slice(4, 6)}-${through.slice(6)}T16:17:00Z`);
    const p = make();
    for (let h = 0; h < 24; h++) await dailyLine(end - 21 * 86_400 + h * 3600, () => p.health(T), log, "abc12345");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ event: "feeds.daily", idle: true, calls511: 0, alert: "action", revision: "abc12345", schedule_days: { muni: 21 }, last_good: { bart: null } });
  });

  it("asks nobody to act on a schedule that the app only takes stops from", async () => {
    const lines: Record<string, unknown>[] = [];
    const through = read<{ GG: { through: string } }>("../../tools/gtfs/feeds.json").GG.through;
    let now = at(`${through.slice(0, 4)}-${through.slice(4, 6)}-${through.slice(6)}T16:17:00Z`);
    // Any of its days on which no other schedule is due.
    now -= [21, 7, -1].find((d) => { const s = scheduleDays(now - d * 86_400); return ![s.muni, s.bart, s.caltrain].some((left) => [21, 7, -1].includes(left)); })! * 86_400;
    await dailyLine(now, () => make().health(T), (l) => void lines.push(JSON.parse(l)));
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toHaveProperty("alert");
  });

  it("still says how long the schedules last when the feeds' state can't be read", async () => {
    const lines: Record<string, unknown>[] = [];
    await dailyLine(at("2027-01-02T16:17:00Z"), async () => { throw new TypeError("x"); }, (l) => void lines.push(JSON.parse(l)));
    expect(lines).toMatchObject([{ event: "feeds_daily_failed", error: "TypeError", schedule_days: { muni: expect.any(Number) } }]);
  });

  it("tells a feed that is quiet from one that broke before it went quiet", async () => {
    const p = make();
    await p.snapshot(T);
    expect(await p.health(T + 7200)).toMatchObject({ idle: true, calls511: 0, feeds: { bart: { status: "idle", lastTry: "ok", sourceTime: T - 5 } } });
    down.add("bart");
    await p.snapshot(T + 7200);
    expect(await p.health(T + 14_400)).toMatchObject({ idle: true, feeds: { bart: { status: "idle", lastTry: "failed" }, muniTrips: { lastTry: "ok" } } });
    expect(await p.health(T + 7201)).toMatchObject({ idle: false, calls511: 2 });
  });
});
