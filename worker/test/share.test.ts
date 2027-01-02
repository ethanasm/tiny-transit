import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StaticData } from "../../shared/src/contract";
import { decodeFeed } from "../../shared/src/gtfsrt";
import type { TripIndex } from "../../shared/src/lines";
import { encodeFeed, type EncTripUpdate } from "../../shared/src/testing/rt-encode";
import { AccountStore } from "../src/accounts/store";
import { makePass } from "../src/billing/pass";
import { callsInHour } from "../src/budget";
import { MuniSchedule } from "../src/muni-schedule";
import { memoryStore, Poller } from "../src/poller";
import { headway, progress, type Ride } from "../src/ride";
import { serve, type ServeEnv } from "../src/serve";
import { clearRides, handleShare, LINK_SECONDS, MOST, MOST_EACH } from "../src/share";
import { appStore } from "./apple-signing";
import { testD1 } from "./d1";
import { noTrips } from "./no-trips";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const staticData = read<StaticData>("../../shared/data/static.json");
const index = read<TripIndex>("../../shared/data/trip-index.json");
const BART = fixture("bart_tu.pb");
const T = decodeFeed(fixture("muni_vp.pb")).timestamp + 5;
const ORIGIN = "https://tiny-transit.example";
const SECRET = "s".repeat(32);
/** With a colon, which no hash has, so that looking for it in them finds nothing by chance. */
const SUBJECT = "google:1";

/** One N on its way in, and one 14. Their stops as Muni numbers them. */
const N = { vehicle: "muni:2004", line: "N", direction: 1, stop: "Powell" };
const BUS = { vehicle: "muni:7201", line: "14", direction: 0, stop: "Mission St & 1st St" };
type Stop = EncTripUpdate["stops"][number];
const [CHURCH, VAN_NESS, CIVIC, POWELL, MONTGOMERY] = ["16998", "16996", "16997", "16995", "16994"] as const;
const CALLS: [string, number][] = [[CHURCH, 120], [VAN_NESS, 240], [CIVIC, 360], [POWELL, 480], [MONTGOMERY, 600]];
const stopsAt = (calls: [string, number][], from = T): Stop[] => calls.map(([stopId, s]) => ({ stopId, arrival: from + s }));

let now: number, trip: string, stops: Stop[], extra: EncTripUpdate[], down: boolean | string, calls511: number, lines: string[], bart: Uint8Array;
let env: ServeEnv;
let d1: ReturnType<typeof testD1>;
let poller: Poller;
let state: ReturnType<typeof memoryStore>;
let token: string, userId: string;
/** What the N says of itself: the stop, its number on the trip, and 1 if it has stopped there or 2 if it is on its way. */
let report: { stopId: string; sequence: number; status: number } | null, unnamed: boolean;
let appleRoot: string | undefined;
let asked: (string | undefined)[][];
/** Runs while the agencies are being asked. */
let meanwhile: () => Promise<unknown>;

beforeEach(async () => {
  now = T;
  trip = "n1";
  stops = stopsAt(CALLS);
  extra = [];
  down = false;
  calls511 = 0;
  lines = [];
  asked = [];
  bart = BART;
  meanwhile = async () => {};
  d1 = testD1();
  env = { BILLING_MODE: "test", TEST_PEOPLE: "*", RIDE_LINKS: "on", ACCOUNTS: d1.db, ACCOUNTS_SECRET: SECRET, ASSETS: { fetch: async () => new Response("page") } };
  state = memoryStore();
  report = null;
  unnamed = false;
  const schedule = new MuniSchedule({ version: "", days: [], sets: [], lines: {} });
  schedule.stopsOf = (_line, id, stopId, at) => (id === "n1" && CALLS[at! - 1]?.[0] === stopId ? CALLS.map(([stop]) => stop) : null);
  poller = new Poller({
    token: "tok", staticData, index, schedule, store: state, log: (line) => lines.push(line),
    fetch: async (url) => {
      const { hostname, pathname, searchParams } = new URL(url);
      if (hostname === "api.511.org") calls511++;
      if (down === true || (down && pathname.toLowerCase().endsWith(down))) return new Response("no", { status: 503 });
      if (hostname === "api.bart.gov") return new Response(new Uint8Array([...bart, ...encodeFeed(now, {})]));
      if (searchParams.get("agency") === "RG") return new Response(encodeFeed(now, {}).slice());
      return new Response((pathname.endsWith("tripupdates")
        ? encodeFeed(now, { tripUpdates: [...(stops.length ? [{ trip: { tripId: "n1", routeId: "N", directionId: 1 }, vehicleId: "2004", stops }] : []),
          { trip: { tripId: "b1", routeId: "14", directionId: 0 }, vehicleId: "7201", stops: stopsAt([["15579", 60], ["15528", 180], ["15529", 300]]) }, ...extra] })
        : encodeFeed(now, { vehicles: [
          { vehicleId: "2004", ...(!unnamed && { trip: { tripId: trip, routeId: "N", directionId: 1 } }), lat: 37.7692, lon: -122.4293, timestamp: now - 10, bearing: 45, ...report },
          { vehicleId: "7201", trip: { tripId: "b1", routeId: "14", directionId: 0 }, lat: 37.7925, lon: -122.3945, timestamp: now - 10, bearing: 225 },
        ] })).slice());
    },
  });
  appleRoot = undefined;
  ({ token, id: userId } = await person(SUBJECT));
});

/** Someone signed in, who has access unless told otherwise. */
async function person(subject: string, pays = true) {
  const store = new AccountStore(d1.db);
  const { userId: id } = await store.signIn({ provider: "google", subject, email: `${subject}@example.com`, trustedEmail: null, appleToken: null }, null, T);
  if (pays) d1.sqlite.prepare("UPDATE users SET free = 1 WHERE id = ?").run(id);
  return { id, token: await store.startSession(id, T) };
}

const send = (method: string, init: { headers?: Record<string, string>; body?: unknown } = {}) => {
  const request = new Request(`${ORIGIN}/api/ride`, { method, headers: init.headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  const ride = async (vehicle: string, on?: string) => {
    asked.push([vehicle, on]);
    await meanwhile();
    return poller.ride(now, vehicle, on);
  };
  const log = (line: string) => lines.push(line);
  // Only a test has an App Store of its own.
  if (appleRoot) return handleShare(request, env, { ride }, { log, appleRoot }).then((r) => r!);
  return serve(request, env, {
    ...noTrips,
    ride,
    sfVehicles: (buses) => poller.sfVehicles(now, buses), snapshot: () => poller.snapshot(now), health: () => poller.health(now),
  }, log, () => {});
};
// What the routes take for the time.
beforeEach(() => void vi.spyOn(Date, "now").mockImplementation(() => now * 1000));
afterEach(() => vi.restoreAllMocks());

const create = (body: unknown = N, by = token) => send("POST", { headers: { authorization: `Bearer ${by}` }, body });
const made = async (body: unknown = N) => {
  const res = await create(body);
  expect(res.status).toBe(201);
  return await res.json() as { link: string; key: string; expiresAt: number };
};
const watch = (link: string) => send("GET", { headers: { "ride-token": link } });
const seen = async (link: string) => {
  const res = await watch(link);
  expect(res.status).toBe(200);
  return await res.json() as { state: string; vehicle: Record<string, unknown> | null; stale: boolean } & Record<string, unknown>;
};
/** Runs something just before the links are counted. */
const beforeCount = (first: () => void) => {
  const db = d1.db;
  env.ACCOUNTS = { batch: (s) => db.batch(s), prepare: (sql) => {
    if (sql.startsWith("SELECT COUNT(*) AS 'all'")) first();
    return db.prepare(sql);
  } };
};
const rows = () => (d1.sqlite.prepare("SELECT COUNT(*) AS n FROM ride_links").get() as { n: number }).n;

describe("switched off", () => {
  it("answers as it did before there were links, without the table", async () => {
    d1.sqlite.exec("DROP TABLE ride_links");
    for (const value of [undefined, "off", "ON"]) {
      env.RIDE_LINKS = value;
      expect((await create()).status).toBe(405);
      expect((await watch("a".repeat(22))).status).toBe(404);
      expect((await send("DELETE", { headers: { "ride-key": "a".repeat(22) } })).status).toBe(405);
      lines = [];
      await clearRides(env, { log: (l) => lines.push(l) });
      expect(lines).toEqual([]);
    }
    expect(asked).toEqual([]);
    // The rest of the app.
    for (const path of ["/api/health", "/api/sf-vehicles"]) {
      const res = await serve(new Request(ORIGIN + path, { headers: { authorization: `Bearer ${(await makePass(SECRET, T + 86_400, T)).pass}` } }), env, { ...noTrips, ride: () => Promise.reject(new Error()), sfVehicles: (b) => poller.sfVehicles(now, b), snapshot: () => poller.snapshot(now), health: () => poller.health(now) }, () => {}, () => {});
      expect(res.status, path).toBe(200);
    }
  });

  it("has no page until it is switched on", async () => {
    const page = async (path: string) => {
      const files: string[] = [];
      env.ASSETS = { fetch: async (r) => (files.push(new URL(r.url).pathname), new Response("")) };
      await serve(new Request(ORIGIN + path), env, { ...noTrips, ride: () => Promise.reject(new Error()), sfVehicles: (b) => poller.sfVehicles(now, b), snapshot: () => poller.snapshot(now), health: () => poller.health(now) }, () => {}, () => {});
      return files;
    };
    expect(await page("/r")).toEqual(["/r"]);
    env.RIDE_LINKS = undefined;
    for (const path of ["/r", "/r.html"]) expect(await page(path)).toEqual(["/404-ride"]);
    expect(await page("/routes")).toEqual(["/routes"]);
  });

  it("is off as the Worker ships", () => {
    expect(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8")).not.toMatch(/^\s*"RIDE_LINKS"/m);
  });

  it("fails alone when it is switched on without its table", async () => {
    d1.sqlite.exec("DROP TABLE ride_links");
    expect((await create()).status).toBe(503);
    expect((await watch("a".repeat(22))).status).toBe(503);
    await clearRides(env, { log: (l) => lines.push(l) });
    expect(lines.join()).toContain("ride_links_clear_failed");
  });
});

describe("making a link", () => {
  it("needs a subscriber's session, and from a browser the site's own page", async () => {
    expect((await send("POST", { body: N })).status).toBe(403);
    expect((await send("POST", { body: N, headers: { origin: ORIGIN } })).status).toBe(401);
    expect((await create(N, "nope")).status).toBe(401);
    expect((await create(N, (await person("g2", false)).token)).status).toBe(402);
    // It opens the live data, but doesn't say whose it is.
    const { pass } = await makePass(SECRET, T + 86_400, T);
    expect((await create(N, pass)).status).toBe(401);
    const cookie = `__Host-tt-session=${token}`;
    expect((await send("POST", { body: N, headers: { cookie } })).status).toBe(403);
    expect((await send("POST", { body: N, headers: { cookie, origin: "https://evil.example" } })).status).toBe(403);
    expect(rows()).toBe(0);
    expect(asked).toEqual([]);
    expect((await send("POST", { body: N, headers: { cookie, origin: ORIGIN } })).status).toBe(201);
    d1.sqlite.exec("UPDATE users SET free = 0");
    expect((await create()).status).toBe(402);
  });

  it("takes the App Store's record from an iPhone that never signed in", async () => {
    const apple = appStore();
    appleRoot = apple.root;
    const record = (over: object = {}) => apple.sign({ bundleId: "me.ethanasm.tinytransit", productId: "tinytransit_yearly", originalTransactionId: "2000001", environment: "Sandbox", signedDate: T * 1000, expiresDate: (T + 86_400) * 1000, ...over });
    const by = (transaction: string) => send("POST", { body: { ...N, transaction } });
    expect((await by("abc")).status).toBe(400);
    expect((await by(appStore().sign({}))).status).toBe(400);
    expect((await by(record({ expiresDate: T * 1000 }))).status).toBe(402);
    // Each renewal has a new record of the same subscription.
    for (let i = 0; i < MOST_EACH; i++) expect((await by(record({ expiresDate: (T + 86_400 + i) * 1000 }))).status).toBe(201);
    expect((await by(record())).status).toBe(429);
    expect((await by(record({ originalTransactionId: "2000002" }))).status).toBe(201);
    expect(JSON.stringify(d1.sqlite.prepare("SELECT * FROM ride_links").all())).not.toContain("2000001");
  });

  it("gives a link that can't be guessed and keeps only hashes of it", async () => {
    const a = await made(), b = await made();
    expect(a.link).toMatch(/^[\w-]{22}$/);
    expect(new Set([a.link, a.key, b.link, b.key]).size).toBe(4);
    expect(a.expiresAt).toBe(T + LINK_SECONDS);
    const stored = JSON.stringify(d1.sqlite.prepare("SELECT * FROM ride_links").all());
    for (const secret of [a.link, a.key, token, userId, SUBJECT]) expect(stored).not.toContain(secret);
  });

  it("refuses a ride that the vehicle isn't making", async () => {
    for (const wrong of [{ line: "J" }, { direction: 0 }, { stop: "Forest Hill" }, { vehicle: "muni:9" }, { vehicle: "muni:constructor" }, { vehicle: "bart:9", direction: undefined }]) {
      expect((await create({ ...N, ...wrong })).status, JSON.stringify(wrong)).toBe(409);
    }
    // Already past it.
    stops = stopsAt(CALLS.slice(4));
    now += 500;
    expect((await create()).status).toBe(409);
  });

  it("refuses what it can't read, and agencies that don't say which trip a vehicle is on", async () => {
    for (const bad of [null, 1, {}, { ...N, direction: undefined }, { ...N, direction: 2 }, { ...N, vehicle: "ggt:101" }, { ...N, vehicle: "caltrain:101" }, { ...N, stop: 4 }, { ...BUS, stopIndex: "3" }]) {
      expect((await create(bad)).status, JSON.stringify(bad)?.slice(0, 80)).toBe(400);
    }
    expect((await create({ ...N, stop: "x".repeat(70_000) })).status).toBe(413);
    expect(asked).toEqual([]);
  });

  it("limits how many are open at a time, and warns before they run out", async () => {
    for (let i = 0; i < MOST_EACH; i++) await made();
    expect((await create()).status).toBe(429);
    // A new sign-in is still the same person.
    expect((await create(N, (await person(SUBJECT)).token)).status).toBe(429);
    const other = (await person("g2")).token;
    const fill = (to: number) => d1.sqlite.prepare(`WITH RECURSIVE n(i) AS (SELECT ? UNION ALL SELECT i + 1 FROM n WHERE i < ?) INSERT INTO ride_links SELECT 'f' || i, 'k' || i, 'p', 'muni:1', 't', 'N', 'Powell', NULL, ?, ? FROM n`).run(rows() + 1, to, T + 900, T + 900);
    fill(MOST * 0.8 - 1);
    lines = [];
    expect((await create(N, other)).status).toBe(201);
    expect(JSON.parse(lines.find((l) => l.includes("limit.warning"))!)).toMatchObject({ limit: "ride_links", used: 800, cap: 1000, pct: 80, threshold: 80 });
    await clearRides(env, { now: () => now, log: (l) => lines.push(l) });
    expect(lines.filter((l) => l.includes("limit.warning"))).toHaveLength(2);
    fill(MOST);
    expect((await create(N, other)).status).toBe(503);
    expect(lines.join()).toContain("ride_links_full");
    expect(rows()).toBe(MOST);
    // Those have ended by then, and make room.
    now += 901;
    stops = stopsAt(CALLS, now);
    expect((await create(N, other)).status).toBe(201);
  });

  it("holds the limit when many are asked for at once, and gives back what has ended", async () => {
    const all = await Promise.all(Array.from({ length: 30 }, () => create()));
    expect(all.filter((r) => r.status === 201)).toHaveLength(MOST_EACH);
    expect(all.filter((r) => r.status === 429)).toHaveLength(30 - MOST_EACH);
    expect(rows()).toBe(MOST_EACH);
    const { key } = await all.find((r) => r.status === 201)!.json() as { key: string };
    await send("DELETE", { headers: { "ride-key": key } });
    await made();
    expect((await create()).status).toBe(429);
  });

  it("gives the link that it made, though the count after it fails", async () => {
    beforeCount(() => { throw new Error("D1 is down"); });
    const { link } = await made();
    expect((await watch(link)).status).toBe(200);
    expect(lines.join()).toContain("ride_links_count_failed");
  });

  it("raises no alarm when one of their ten ends just as they are refused", async () => {
    for (let i = 0; i < MOST_EACH; i++) await made();
    beforeCount(() => void d1.sqlite.exec("DELETE FROM ride_links WHERE rowid = (SELECT MIN(rowid) FROM ride_links)"));
    expect((await create()).status).toBe(429);
    expect(lines.join()).not.toContain("ride_links_full");
  });
});

describe("deleting the account", () => {
  const forget = () => serve(new Request(`${ORIGIN}/api/account`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } }), env, {} as never, (l) => lines.push(l), () => {});

  it("ends its links and nobody else's", async () => {
    const { link } = await made();
    const other = await (await create(N, (await person("g2")).token)).json() as { link: string };
    expect((await forget()).status).toBe(200);
    expect((await watch(link)).status).toBe(410);
    expect((await watch(other.link)).status).toBe(200);
  });

  it("ends them, and those whose time is up, also once sharing is switched off", async () => {
    await made();
    const other = (await person("g2")).token;
    expect((await create(N, other)).status).toBe(201);
    env.RIDE_LINKS = undefined;
    lines = [];
    expect((await forget()).status).toBe(200);
    expect(rows()).toBe(1);
    await clearRides(env, { now: () => now + LINK_SECONDS, log: (l) => lines.push(l) });
    expect(rows()).toBe(0);
    expect(lines.join()).not.toContain("ride_links");
  });

  it("works without the table, switched on or off", async () => {
    d1.sqlite.exec("DROP TABLE ride_links");
    expect((await forget()).status).toBe(200);
    expect(lines.join()).toContain("ride_links_forget_failed");
    lines = [];
    ({ token } = await person(SUBJECT));
    env.RIDE_LINKS = undefined;
    expect((await forget()).status).toBe(200);
    expect(lines.join()).not.toContain("ride_links");
  });
});

describe("watching", () => {
  it("shows the vehicle to anyone with the link, and no time still to come but the link's own end", async () => {
    const { link, expiresAt } = await made();
    const res = await watch(link);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const ride = await res.json() as Record<string, any>;
    expect(ride).toMatchObject({ generatedAt: T, expiresAt, state: "live", line: "N", stop: "Powell", stale: false, vehicle: { id: "muni:2004", line: "N", time: T - 10 } });
    expect(Object.keys(ride).sort()).toEqual(["expiresAt", "generatedAt", "line", "stale", "state", "stop", "vehicle", "way"]);
    const times = JSON.stringify({ ...ride, expiresAt: 0 }).match(/(?<![\d.])\d{10}(?!\d)/g)!.map(Number);
    expect(Math.max(...times)).toBeLessThanOrEqual(T);
    for (const field of ["stops", "due", "next", "later", "timetable"]) expect(ride.vehicle).not.toHaveProperty(field);
  });

  it("asks the agencies nothing for a link that isn't one", async () => {
    expect((await watch("a".repeat(22))).status).toBe(410);
    for (const bad of ["", "a", `${"a".repeat(21)}'`]) expect((await watch(bad)).status).toBe(400);
    expect((await send("PUT")).status).toBe(405);
    expect(asked).toEqual([]);
    expect(calls511).toBe(0);
  });

  it("never follows the vehicle onto another trip, and has it back if it was a slip", async () => {
    const { link } = await made();
    trip = "n2";
    extra = [{ trip: { tripId: "n2", routeId: "N", directionId: 1 }, vehicleId: "2004", stops: stopsAt([[POWELL, 1_500]]) }];
    now += 241;
    expect(await seen(link)).toMatchObject({ state: "unavailable", vehicle: null, line: "N", stop: "Powell" });
    trip = "n1";
    now += 151;
    expect(await seen(link)).toMatchObject({ state: "live" });
    // For good, it ends at about the time it was due there.
    trip = "n2";
    stops = [];
    now = T + 480 + 301;
    expect((await watch(link)).status).toBe(410);
  });

  it("doesn't pass over to another vehicle that takes the trip", async () => {
    const { link } = await made();
    stops = [];
    trip = "n2";
    extra = [{ trip: { tripId: "n1", routeId: "N", directionId: 1 }, vehicleId: "2050", stops: stopsAt(CALLS) }];
    now += 241;
    expect(await seen(link)).toMatchObject({ state: "unavailable", vehicle: null });
  });

  it("goes on while the agencies are down, and says that it has no news", async () => {
    const { link } = await made();
    down = true;
    now += 400;
    expect(await seen(link)).toMatchObject({ state: "live", stale: true, vehicle: { time: T - 10 } });
    // Nobody can say where it is by then, so it is shown no longer, but the link isn't lost.
    now = T + 480 + 301;
    expect(await seen(link)).toMatchObject({ state: "unavailable", vehicle: null, stale: true });
    down = false;
    stops = stopsAt(CALLS, T + 600);
    now += 241;
    expect(await seen(link)).toMatchObject({ state: "live", stale: false });
  });

  it("stays within 511's limit, however often it is asked", async () => {
    let most = 0;
    const { link } = await made();
    for (let i = 0; i < 240; i++) {
      now = T + i * 30;
      stops = stopsAt([[POWELL, 3_000]], now);
      expect((await watch(link)).status).toBe(200);
      most = Math.max(most, callsInHour(state.peek()!.positionBudget, now));
    }
    expect(calls511).toBeGreaterThan(60);
    expect(most).toBeLessThanOrEqual(60);
  }, 20_000);
});

describe("the end of a link", () => {
  it("comes when the vehicle has been at the stop, and stays", async () => {
    const { link } = await made();
    stops = stopsAt(CALLS.slice(3));
    now = T + 470;
    expect((await seen(link)).state).toBe("live");
    stops = stopsAt(CALLS.slice(4));
    // The first to look in a while gets the new predictions, not the old ones.
    now = T + 720;
    expect((await watch(link)).status).toBe(410);
    expect(rows()).toBe(0);
    // Even if Muni takes it back.
    stops = stopsAt(CALLS, now);
    now += 241;
    expect((await watch(link)).status).toBe(410);
  });

  it("waits for a late one", async () => {
    const { link } = await made();
    now = T + 400;
    stops = stopsAt(CALLS, T + 900);
    expect((await seen(link)).state).toBe("live");
    // Without a word since, it still goes by what was last said: 900 later than at first.
    stops = [];
    now = T + 480 + 890;
    expect((await seen(link)).state).toBe("live");
    now = T + 480 + 900 + 301;
    expect((await watch(link)).status).toBe(410);
  });

  it("waits while the vehicle says that it hasn't come there, whatever becomes of the predictions", async () => {
    const { link } = await made();
    // Held at the end of the line: Muni stops predicting the trip until it leaves.
    report = { stopId: CHURCH, sequence: 1, status: 1 };
    stops = [];
    now = T + 480 + 900;
    expect(await seen(link)).toMatchObject({ state: "live", vehicle: { id: N.vehicle } });
    // Muni leaves out the stop, while the vehicle is still on its way there.
    report = { stopId: POWELL, sequence: 4, status: 2 };
    stops = stopsAt(CALLS.slice(4), now);
    now += 241;
    expect((await seen(link)).state).toBe("live");
  });

  it("comes as soon as the vehicle says that it is there, though Muni still lists the stop", async () => {
    const { link } = await made();
    report = { stopId: POWELL, sequence: 4, status: 1 };
    now = T + 91;
    const res = await watch(link);
    expect([res.status, await res.json()]).toEqual([410, { error: "arrived" }]);
    // Nothing is left of it to tell the next one.
    expect(await (await watch(link)).json()).toEqual({ error: "ended" });
    report = { stopId: MONTGOMERY, sequence: 5, status: 2 };
    now += 91;
    expect((await create()).status).toBe(409);
  });

  it("waits for a vehicle that drops its trip, and shows it only on that trip", async () => {
    const { link } = await made();
    report = { stopId: VAN_NESS, sequence: 2, status: 2 };
    now = T + 241;
    stops = [];
    expect((await seen(link)).state).toBe("live");
    unnamed = true;
    now += 91;
    expect(await seen(link)).toMatchObject({ state: "unavailable", vehicle: null });
    now = T + 480 + 3600;
    expect((await seen(link)).state).toBe("unavailable");
    // It takes the trip up again, late.
    unnamed = false;
    now += 91;
    expect((await seen(link)).state).toBe("live");
    unnamed = true;
    now += 91;
    expect((await seen(link)).state).toBe("unavailable");
    unnamed = false;
    report = { stopId: POWELL, sequence: 4, status: 1 };
    now += 91;
    expect((await watch(link)).status).toBe(410);
  });

  it("comes when a vehicle that had dropped its trip is on another, and otherwise when the time is up", async () => {
    const { link } = await made(), { link: other } = await made();
    stops = [];
    unnamed = true;
    now = T + 480 + 901;
    expect((await seen(link)).state).toBe("unavailable");
    [unnamed, trip] = [false, "n2"];
    now += 91;
    expect((await watch(link)).status).toBe(410);
    unnamed = true;
    now = T + 7199;
    expect((await seen(other)).state).toBe("unavailable");
    now = T + 7200;
    expect((await watch(other)).status).toBe(410);
  });

  it("doesn't come from the positions failing while a vehicle has dropped its trip", async () => {
    const { link } = await made();
    stops = [];
    unnamed = true;
    now = T + 241;
    expect((await seen(link)).state).toBe("unavailable");
    down = "vehiclepositions";
    for (now of [T + 600, T + 1_000, T + 1_900]) expect(await seen(link)).toMatchObject({ state: "unavailable", vehicle: null });
  });

  it("goes by the predictions when the vehicle says what the schedule doesn't have", async () => {
    const { link } = await made();
    report = { stopId: CIVIC, sequence: 9, status: 2 };
    stops = stopsAt(CALLS.slice(4));
    now = T + 241;
    expect((await watch(link)).status).toBe(410);
  });

  it("comes after two hours at the latest", async () => {
    const { link, key } = await made();
    stops = stopsAt([[POWELL, LINK_SECONDS + 600]]);
    now = T + 7_199;
    expect((await seen(link)).state).toBe("live");
    now = T + 7_200;
    expect((await watch(link)).status).toBe(410);
    expect((await send("DELETE", { headers: { "ride-key": key } })).status).toBe(410);
    await clearRides(env, { now: () => now, log: (l) => lines.push(l) });
    expect(rows()).toBe(0);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ event: "limit.usage", limit: "ride_links", used: 0, cap: MOST });
  });

  it("comes at once from whoever has the key, signed out too, and from nobody else", async () => {
    const { link, key } = await made(), other = await made();
    expect((await send("DELETE", { headers: { "ride-key": link } })).status).toBe(410);
    expect((await send("DELETE", { headers: { "ride-token": link } })).status).toBe(400);
    expect((await seen(link)).state).toBe("live");
    const res = await send("DELETE", { headers: { "ride-key": key } });
    expect([res.status, await res.json()]).toEqual([200, { ended: true }]);
    expect((await watch(link)).status).toBe(410);
    expect((await send("DELETE", { headers: { "ride-key": key } })).status).toBe(410);
    expect((await seen(other.link)).state).toBe("live");
  });

  it("holds for someone whose answer is under way", async () => {
    const { link, key } = await made();
    meanwhile = async () => {
      meanwhile = async () => {};
      expect((await send("DELETE", { headers: { "ride-key": key } })).status).toBe(200);
    };
    expect((await watch(link)).status).toBe(410);
  });
});

describe("buses and BART", () => {
  it("follows a bus to its stop, by its place in the line's list", async () => {
    const { link } = await made(BUS);
    expect(await seen(link)).toMatchObject({ line: "14", stop: BUS.stop, vehicle: { id: BUS.vehicle, mode: "bus" } });
    expect((await create({ ...BUS, stopIndex: 3 })).status).toBe(201);
    expect((await create({ ...BUS, stopIndex: 4 })).status).toBe(409);
  });

  it("follows a BART train until it is gone from the stop", async () => {
    const { vehicles } = await poller.sfVehicles(now);
    // One with a stop after it, and soon enough that the recording isn't old by then.
    const later = (v: { stops?: Record<string, number> }) => Object.entries(v.stops ?? {}).sort((a, b) => a[1] - b[1]).slice(0, -1).find(([, at]) => at > now + 60 && at < now + 400);
    const train = vehicles.find((v) => v.id.startsWith("bart:") && later(v))!;
    const [stop, at] = later(train)!;
    const { link } = await made({ vehicle: train.id, line: train.line, stop });
    expect(await seen(link)).toMatchObject({ state: "live", line: train.line, stop, vehicle: { id: train.id, estimated: true } });
    now = at + 90;
    expect((await watch(link)).status).toBe(410);
  });
});

describe("a BART train that the map doesn't draw yet", () => {
  it("is on its way, and not lost", async () => {
    now = decodeFeed(BART).timestamp + 5;
    const { upcoming } = await poller.sfVehicles(now);
    const train = upcoming!.find((v) => v.id.startsWith("bart:") && Object.values(v.stops ?? {}).every((at) => at > now + 60))!;
    const { link } = await made({ vehicle: train.id, line: train.line, stop: Object.keys(train.stops!)[0] });
    expect(await seen(link)).toMatchObject({ state: "coming", vehicle: null, way: null });
    // Too old to say so.
    down = true;
    now += 1800;
    expect(await seen(link)).toMatchObject({ state: "unavailable" });
  });
});

describe("BART's last stop in the city", () => {
  it("ends the link, though the train is still drawn on its way out", async () => {
    // The recording's own time.
    const start = now = decodeFeed(BART).timestamp + 5;
    const { vehicles } = await poller.sfVehicles(now);
    const last = (v: { stops?: Record<string, number> }) => Object.entries(v.stops ?? {}).sort((a, b) => a[1] - b[1]).at(-1);
    let drawn = 0;
    for (const train of vehicles.filter((v) => v.id.startsWith("bart:") && last(v)?.[0] === "Embarcadero" && last(v)![1] < start + 450)) {
      now = start;
      const { link } = await made({ vehicle: train.id, line: train.line, stop: "Embarcadero" });
      now = last(train)![1] + 90;
      // Some trains reach the edge of the map sooner.
      if (!(await poller.ride(now, train.id)).vehicle) continue;
      drawn++;
      expect((await watch(link)).status).toBe(410);
    }
    expect(drawn).toBeGreaterThan(0);
  });
});

describe("a BART feed that stops", () => {
  it("ends no link, and shows no train that should have arrived long ago", async () => {
    const { vehicles } = await poller.sfVehicles(now);
    const next = (v: { stops?: Record<string, number> }) => Object.entries(v.stops ?? {}).find(([, at]) => at > now + 60 && at < now + 200);
    const train = vehicles.find((v) => v.id.startsWith("bart:") && next(v))!;
    const [stop, at] = next(train)!;
    const { link } = await made({ vehicle: train.id, line: train.line, stop });
    down = true;
    now = at + 60;
    expect(await seen(link)).toMatchObject({ stale: true });
    now = at + 301;
    expect(await seen(link)).toMatchObject({ state: "unavailable", vehicle: null, stale: true });
    down = false;
    now += 21;
    expect((await watch(link)).status).toBe(410);
  });
});

describe("whether it has been at the stop", () => {
  const ride: Ride = { vehicle: "muni:1", trip: "t", line: "14", stop: "B", stopIndex: 5, arrives: T + 600 };
  const over = (calls: { name: string; at: number; index?: number }[] | null, at = T, r = ride) => progress(r, { calls, known: true, along: null, unnamed: false }, at).over;
  it("doesn't take a skipped stop for one that was made", () => {
    expect(over([{ name: "A", at: T + 60, index: 4 }, { name: "C", at: T + 700, index: 6 }])).toBe(false);
    expect(over([{ name: "C", at: T + 60, index: 6 }])).toBe(true);
    const train = { ...ride, stopIndex: null };
    expect(over([{ name: "A", at: T + 60 }, { name: "C", at: T + 700 }], T, train)).toBe(false);
    expect(over([{ name: "C", at: T + 700 }], T, train)).toBe(true);
  });
  it("tells two stops of one name apart", () => {
    expect(over([{ name: "B", at: T + 900, index: 9 }])).toBe(true);
    expect(over([{ name: "B", at: T + 900, index: 9 }], T, { ...ride, stopIndex: 9 })).toBe(false);
  });
  it("waits for a stop that is still listed, and five minutes with no word of the trip", () => {
    expect(over([{ name: "B", at: T + 600, index: 5 }], T + 1_500)).toBe(false);
    expect([899, 900].map((s) => over(null, T + s))).toEqual([false, true]);
    expect(progress(ride, { calls: null, known: false, along: null, unnamed: false }, T + 900)).toMatchObject({ over: false, due: true });
  });
});

it("logs no link, key, vehicle, stop or account", async () => {
  const { link, key } = await made();
  await watch(link);
  const prepare = d1.db.prepare;
  d1.db.prepare = () => { throw new Error("D1_ERROR: no"); };
  expect((await watch(link)).status).toBe(503);
  d1.db.prepare = prepare;
  await send("DELETE", { headers: { "ride-key": key } });
  await watch(link);
  const all = lines.join("\n");
  for (const secret of [link, key, token, userId, `${SUBJECT}@example.com`, "2004", "Powell", "n1"]) expect(all).not.toContain(secret);
  expect(lines.map((l) => JSON.parse(l)).filter((l) => l.event === "http.request").map((l) => [l.method, l.route, l.status]))
    .toEqual([["POST", "/api/ride", 201], ["GET", "/api/ride", 200], ["GET", "/api/ride", 503], ["DELETE", "/api/ride", 200], ["GET", "/api/ride", 410]]);
});

describe("how far it has come", () => {
  const stop = (name: string, index?: number) => ({ name, index });
  const call = (name: string) => ({ name, at: T });
  const bart = (stop: string, ...calls: string[]) => headway({ vehicle: "bart:1", stop, stopIndex: null }, { calls: calls.map(call), along: null });

  it("counts a Muni trip's stops, from its first and not from where the rider got on", async () => {
    const { link } = await made();
    expect((await seen(link)).way).toBeNull();
    report = { stopId: CIVIC, sequence: 3, status: 2 };
    now = T + 91;
    expect(await seen(link)).toMatchObject({ way: { from: "Church", done: 0.5 } });
    unnamed = true;
    now += 91;
    expect(await seen(link)).toMatchObject({ vehicle: null, way: null });
  });

  it("tells two stops of one name apart, and has none at the first stop", () => {
    const along = { made: [stop("A", 0), stop("B", 1)], left: [stop("C", 2), stop("B", 3)] };
    expect(headway({ vehicle: "muni:1", stop: "B", stopIndex: 3 }, { calls: null, along })).toEqual({ from: "A", done: 0.5 });
    expect(headway({ vehicle: "muni:1", stop: "A", stopIndex: 0 }, { calls: null, along: { made: [], left: along.made } })).toBeNull();
    expect(headway({ vehicle: "muni:1", stop: "B", stopIndex: null }, { calls: null, along: { made: [], left: along.made } })).toEqual({ from: "A", done: 0 });
  });

  it("knows BART's stations both ways", () => {
    expect(bart("Civic Center", "Montgomery", "Powell", "Civic Center", "16th Street / Mission")).toEqual({ from: "Embarcadero", done: 0.5 / 3 });
    expect(bart("Embarcadero", "Embarcadero")).toEqual({ from: "Balboa Park", done: 6.5 / 7 });
    expect(bart("Balboa Park", "Balboa Park")).toEqual({ from: "Embarcadero", done: 6.5 / 7 });
    expect(bart("Embarcadero", "Embarcadero", "Montgomery")).toBeNull();
    expect(bart("Powell", "Elsewhere", "Powell")).toBeNull();
    expect(bart("Powell")).toBeNull();
  });

  it("has every BART station in the city by the map's name", () => {
    const { stops } = read<{ stops: { name: string; bart?: string }[] }>("../../web/public/sf/rail.json");
    for (const { name, bart: id } of stops) if (id && name !== "Embarcadero") expect(name === "Balboa Park" ? bart(name, name) : bart(name, name, "Balboa Park"), name).not.toBeNull();
  });
});
