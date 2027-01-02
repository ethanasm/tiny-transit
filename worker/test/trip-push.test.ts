import { generateKeyPairSync, verify } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Leg, Vehicle } from "../../shared/src/city-planner";
import { sha256 } from "../src/accounts/crypto";
import { AccountStore } from "../src/accounts/store";
import { makePass } from "../src/billing/pass";
import { serve, type ServeEnv } from "../src/serve";
import { type Card, cardOf, worthTelling } from "../src/trip-card";
import { MOST, MOST_EACH, MOST_PUSHES, readTrip, TICK, type TrackedTrip, TRIP_SECONDS, TripPushes, type TripStore } from "../src/trip-push";
import { testD1 } from "./d1";

const T = 1_800_000_000;
const ORIGIN = "https://tiny-transit.example";
const SECRET = "s".repeat(32);
const KEY = "k".repeat(43);
const TOKEN = "ab".repeat(40);
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const P8 = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const white = { r: 1, g: 1, b: 1 };

const walk = (over: Partial<Leg>): Leg => ({ kind: "walk", from: "", to: "", path: [], minutes: 4, metres: 300, line: "", mode: "", destination: "", stops: 0, wait: 0, vehicleId: "", ...over });
const RIDE = walk({
  kind: "ride", from: "Church", to: "Powell", line: "M", mode: "metro", destination: "Embarcadero", stops: 3, minutes: 6, vehicleId: "muni:1", platform: 1, predicted: true,
  startAt: T + 600, endAt: T + 960, calls: [{ name: "Van Ness", at: T + 720 }, { name: "Civic Center", at: T + 840 }, { name: "Powell", at: T + 960 }],
});
const LEGS = [walk({ from: "12 Secret Street", to: "Church", path: [{ x: 123, y: 456 }], startAt: T + 300, endAt: T + 540 }), RIDE, walk({ from: "Powell", to: "My doctor", minutes: 2, metres: 161, startAt: T + 960, endAt: T + 1080 })];
const body = (over: object = {}) => ({ token: TOKEN, skew: 7, legs: LEGS, step: 0, aboard: false, badges: { M: { text: "M", background: { r: 0, g: 0.4, b: 0.2 }, foreground: white } }, ...over });

let now: number, env: ServeEnv, d1: ReturnType<typeof testD1>, lines: string[], rows: Map<string, string>, auth: ReturnType<TripStore["auth"]>;
let store: TripStore, pushes: TripPushes, vehicles: Vehicle[], stale: { muni: boolean; bart: boolean };
let sent: { url: string; headers: Record<string, string>; body: { aps: Record<string, unknown> & { "content-state": { boardAt: number; arriveAt: number; city: { now: Record<string, unknown>; next?: Record<string, unknown>; turn: number } } } } }[];
let answer: (url: string) => Response | Promise<Response>, asked: boolean[];

/** The M on its way in, `late` seconds behind the trip's own times. */
const train = (late = 0, over: Partial<Vehicle> = {}): Vehicle => ({
  id: "muni:1", line: "M", x: 560, y: 760, angle: 0, time: now, direction: 1, destination: "Embarcadero",
  stops: Object.fromEntries([["Church", 600], ["Van Ness", 720], ["Civic Center", 840], ["Powell", 960]].map(([name, at]) => [name, T + (at as number) + late])), ...over,
});

beforeEach(() => {
  now = T;
  lines = [];
  sent = [];
  asked = [];
  rows = new Map();
  auth = null;
  stale = { muni: false, bart: false };
  vehicles = [train()];
  answer = () => new Response(null, { status: 200 });
  d1 = testD1();
  env = { BILLING_MODE: "test", TEST_PEOPLE: "*", TRIP_UPDATES: "on", APPLE_TEAM_ID: "TEAM", APNS_KEY_ID: "KEYID", APNS_PRIVATE_KEY: P8, ACCOUNTS: d1.db, ACCOUNTS_SECRET: SECRET, ASSETS: { fetch: async () => new Response("page") } };
  store = {
    all: () => [...rows.values()].map((r) => JSON.parse(r)), get: (k) => JSON.parse(rows.get(k) ?? "null"),
    put: (t) => void rows.set(t.key, JSON.stringify(t)), remove: (k) => void rows.delete(k), auth: () => auth, saveAuth: (a) => void (auth = a),
  };
  pushes = make();
  vi.spyOn(Date, "now").mockImplementation(() => now * 1000);
  return () => vi.restoreAllMocks();
});
const make = () => new TripPushes(env, {
  store, log: (l) => lines.push(l),
  trains: async (_now, caltrain) => (asked.push(caltrain), { vehicles, stale }),
  fetch: async (url, init) => {
    sent.push({ url, headers: init!.headers as Record<string, string>, body: JSON.parse(init!.body as string) });
    return answer(url);
  },
});

const send = (method: string, headers: Record<string, string>, content?: unknown) => {
  const never = () => Promise.reject(new Error("not asked for"));
  return serve(new Request(`${ORIGIN}/api/trip-updates`, { method, headers, body: content === undefined ? undefined : JSON.stringify(content) }), env, {
    sfVehicles: never, snapshot: never, health: never, ride: never,
    trackTrip: async (t) => pushes.track(t), dropTrip: async (k) => pushes.drop(k), dropTripsOf: async (m) => pushes.dropOf(m),
  }, (l) => lines.push(l), () => {});
};
async function person(subject = "google:1", pays = true) {
  const accounts = new AccountStore(d1.db);
  const { userId: id } = await accounts.signIn({ provider: "google", subject, email: `${subject}@example.com`, trustedEmail: null, appleToken: null }, null, now);
  if (pays) d1.sqlite.prepare("UPDATE users SET free = 1 WHERE id = ?").run(id);
  return { id, token: await accounts.startSession(id, now) };
}
const put = (token: string, content: unknown = body(), key = KEY) => send("PUT", { authorization: `Bearer ${token}`, "trip-key": key }, content);
/** A trip as the address would hand it over. */
const tracked = (over: Partial<TrackedTrip> = {}, content: object = {}): TrackedTrip => ({ ...readTrip(body(content))!, key: "hash", maker: "me", at: now, revision: crypto.randomUUID(), expiresAt: now + TRIP_SECONDS, sent: 0, ...over });
const tick = (at: number) => pushes.tick((now = at));
const last = () => sent.at(-1)!;
const SWIFT = 978_307_200;

describe("the address", () => {
  it("keeps the way up to the street on a walk, and refuses one that isn't a number", () => {
    const way = (platform: unknown) => readTrip(body({ legs: [RIDE, { ...walk({}), platform }] }));
    expect(way(1)?.trip.legs.at(-1)).toMatchObject({ kind: "walk", platform: 1 });
    expect(way("1")).toBeNull();
  });
  it("doesn't exist until it is switched on with a key", async () => {
    const { token } = await person();
    for (const off of [{ TRIP_UPDATES: undefined }, { APNS_PRIVATE_KEY: undefined }, { APNS_KEY_ID: undefined }]) {
      const was = env;
      env = { ...env, ...off };
      // As any address that doesn't exist.
      expect((await put(token)).status).toBe(405);
      expect((await send("GET", {})).status).toBe(404);
      env = was;
    }
    expect(rows.size).toBe(0);
  });

  it("keeps a subscriber's trip until it is over, and no more of it than it needs", async () => {
    const { token, id } = await person();
    const res = await put(token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ expiresAt: T + TRIP_SECONDS });
    const kept = [...rows.values()].join();
    for (const secret of ["Secret", "doctor", '"x"', KEY, id, "example.com"]) expect(kept).not.toContain(secret);
    expect(lines.join()).not.toMatch(/abab|Church|muni:1|kkkk/);
    expect((await send("DELETE", { "trip-key": KEY })).status).toBe(200);
    expect(rows.size).toBe(0);
  });

  it("is for subscribers only, and a pass isn't enough", async () => {
    const { token } = await person("google:2", false);
    expect((await put(token)).status).toBe(402);
    expect((await put("nobody")).status).toBe(401);
    expect((await put((await makePass(SECRET, T + 86_400, T)).pass)).status).toBe(401);
    expect(rows.size).toBe(0);
  });

  it("refuses what isn't a trip", async () => {
    const { token } = await person();
    const ride = (over: object) => ({ legs: [{ ...RIDE, ...over }] });
    for (const bad of [{ token: "zz" }, { token: undefined }, { token: TOKEN.toUpperCase() }, { skew: 1e9 }, { skew: "1" }, { step: 3 }, { step: 0.5 }, { legs: [] }, { legs: [LEGS[0]] }, { legs: Array(10).fill(RIDE) },
      ride({ mode: "bus" }), ride({ to: "x".repeat(81) }), ride({ calls: [{ name: "a", at: "b" }] }), ride({ startAt: -1 }), ride({ minutes: null }), { badges: null }, { badges: { M: { text: "M" } } }]) {
      expect((await put(token, body(bad))).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await put(token, body(), "short")).status).toBe(400);
    expect((await send("DELETE", {})).status).toBe(400);
    expect((await put(token, body({ more: "x".repeat(70_000) }))).status).toBe(413);
    expect((await send("GET", { "trip-key": KEY })).status).toBe(405);
  });

  it("stops at a few trips each, and at a number for everyone", async () => {
    const { token } = await person();
    for (let i = 0; i < MOST_EACH; i++) expect((await put(token, body(), `${i}`.repeat(43))).status).toBe(200);
    expect((await put(token, body(), "9".repeat(43))).status).toBe(429);
    // The same trip again isn't one more.
    expect((await put(token, body({ step: 1 }), "0".repeat(43))).status).toBe(200);
    expect(rows.size).toBe(MOST_EACH);
    rows.clear();
    for (let i = 0; i < MOST; i++) expect(pushes.track(tracked({ key: `${i}`, maker: `${i}` }))).toBe(now + TRIP_SECONDS);
    expect((await put(token)).status).toBe(503);
    expect(lines.filter((l) => l.includes("limit.warning"))).toHaveLength(1);
    expect(lines.join()).toContain('"alert":"action"');
  });

  it("forgets an account's trips when the account is deleted", async () => {
    const mine = await person(), other = await person("google:2");
    await put(mine.token);
    await put(other.token, body(), "o".repeat(43));
    const never = () => Promise.reject(new Error());
    const res = await serve(new Request(`${ORIGIN}/api/account`, { method: "DELETE", headers: { authorization: `Bearer ${mine.token}` } }), env, {
      sfVehicles: never, snapshot: never, health: never, ride: never, trackTrip: never, dropTrip: never, dropTripsOf: async (m) => pushes.dropOf(m),
    }, () => {}, () => {});
    expect(res.status).toBe(200);
    expect(rows.size).toBe(1);
  });
});

describe("what the phone is told", () => {
  it("is only what comes after the ride while the trip goes as the phone thinks", async () => {
    pushes.track(tracked());
    for (const t of [30, 60, 300, 620]) expect(await tick(T + t)).toBe(TICK);
    expect(sent).toEqual([]);
    expect(lines).toEqual([]);
    // It turned to the ride by itself, and is told quietly what follows that.
    for (const t of [625, 700, 950, 970, 985, 1000]) expect(await tick(T + t)).toBe(TICK);
    expect(sent).toHaveLength(1);
    expect(last().headers["apns-priority"]).toBe("5");
    expect(last().body.aps["content-state"].city).toMatchObject({ now: { title: "Get off at Powell" }, next: { kicker: "Last part", title: "" } });
    expect(asked.every((caltrain) => !caltrain)).toBe(true);
  });

  it("is a later train at once, in the phone's own time and Swift's way of writing dates", async () => {
    pushes.track(tracked());
    vehicles = [train(150)];
    await tick(T + 60);
    expect(sent).toHaveLength(1);
    const { url, headers, body: { aps } } = last();
    expect(url).toBe(`https://api.push.apple.com/3/device/${TOKEN}`);
    expect(headers).toMatchObject({ "apns-push-type": "liveactivity", "apns-topic": "me.ethanasm.tinytransit.push-type.liveactivity", "apns-priority": "10" });
    expect(aps).toMatchObject({ timestamp: T + 60, event: "update", "stale-date": T + 750 + 7 });
    const state = aps["content-state"];
    // At the station a minute before the train, which is the platform's.
    expect(state.city.now).toMatchObject({ unit: "to be there", until: T + 690 + 7 - SWIFT, badge: "", leg: 0 });
    expect(state.city.next).toMatchObject({ title: "Get off at Powell", badge: "M" });
    expect(Object.keys(state).sort()).toEqual(["arriveAt", "boardAt", "city", "status", "vehicleLabel", "whereText"]);
    expect(Object.keys(state.city).sort()).toEqual(["destination", "later", "legs", "next", "now", "turn"]);
    expect(JSON.stringify(last().body).length).toBeLessThan(4096);
    expect(JSON.parse(lines.at(-1)!)).toEqual({ event: "trip_updates.pushed", trips: 1, sent: 1, ended: 0, gone: 0, failed: 0 });
    // Told once.
    await tick(T + 90);
    expect(sent).toHaveLength(1);
  });

  it("is signed with the key, and the same signature for the better part of an hour", async () => {
    pushes.track(tracked({ sandbox: true }));
    vehicles = [train(150)];
    await tick(T + 60);
    const first = last().headers.authorization!;
    const [head, claims, signature] = first.replace("bearer ", "").split(".") as [string, string, string];
    expect(JSON.parse(Buffer.from(head, "base64url").toString())).toEqual({ alg: "ES256", kid: "KEYID" });
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({ iss: "TEAM", iat: T + 60 });
    expect(verify("sha256", Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"))).toBe(true);
    expect(last().url).toContain("api.sandbox.push.apple.com");
    // After a restart too.
    pushes = make();
    vehicles = [train(300)];
    await tick(T + 120);
    expect(sent).toHaveLength(2);
    expect(last().headers.authorization).toBe(first);
  });

  it("is that the train is late after the phone thought it had left", async () => {
    pushes.track(tracked());
    await tick(T + 590);
    vehicles = [train(240)];
    await tick(T + 650);
    expect(last().body.aps["content-state"].city.now).toMatchObject({ unit: "to be there", until: T + 780 + 7 - SWIFT });
  });

  it("is nothing when the reports are old, or a train is missing from one of them", async () => {
    pushes.track(tracked());
    vehicles = [train(300)];
    stale = { muni: true, bart: false };
    await tick(T + 60);
    stale = { muni: false, bart: true };
    vehicles = [];
    await tick(T + 90);
    expect(sent).toEqual([]);
  });

  it("is quietly that a connection can't be made any more, and not that it is missing from a report", async () => {
    const yellow = { ...RIDE, from: "Powell", to: "Glen Park", line: "Yellow", mode: "bart", destination: "Millbrae", vehicleId: "bart:1", startAt: T + 1260, endAt: T + 1740, calls: undefined };
    const bart = (): Vehicle => ({ id: "bart:1", line: "Yellow", x: 1000, y: 380, angle: 0, time: now, direction: 1, destination: "Millbrae", stops: { Powell: T + 1260, "Glen Park": T + 1740 } });
    pushes.track(tracked({}, { legs: [RIDE, yellow], step: 0, aboard: true, on: true }));
    vehicles = [train(), bart()];
    await tick(T + 630);
    vehicles = [train()];
    await tick(T + 660);
    expect(sent).toEqual([]);
    vehicles = [train(50), bart()];
    await tick(T + 690);
    expect(sent).toEqual([]);
    vehicles = [train(300), bart()];
    await tick(T + 720);
    expect(last().body.aps["content-state"].city.next).toMatchObject({ kicker: "No Yellow in sight yet", unit: "to arrive" });
  });

  it("is that it is over, once", async () => {
    pushes.track(tracked());
    let t = T + 600;
    while (await tick(t)) t += TICK;
    // Ten minutes after the last walk, as nobody knows here when it ends.
    expect(t - T).toBeGreaterThanOrEqual(1680);
    expect(t - T).toBeLessThan(1740);
    expect(sent.map((s) => s.body.aps.event)).toEqual(["update", "end"]);
    expect(last().body.aps).toMatchObject({ "dismissal-date": t + 7 });
    expect(Number(last().headers["apns-expiration"])).toBeGreaterThan(t + 600);
    expect(rows.size).toBe(0);
  });

  it("is next to nothing while no train is in sight, and then that it is over", async () => {
    vehicles = [];
    pushes.track(tracked({}, { legs: [LEGS[0], { ...RIDE, vehicleId: "", startAt: undefined, endAt: undefined, calls: undefined }, LEGS[2]] }));
    let t = T;
    while (await tick(t)) t += TICK;
    expect(t - T).toBeLessThan(2400);
    expect(sent.length).toBeLessThan(6);
    expect(sent.slice(0, -1).every((s) => s.headers["apns-priority"] === "5")).toBe(true);
    expect(last().body.aps.event).toBe("end");
  });

  it("isn't that it is over while a late train is on its way, with none in sight for the change", async () => {
    const yellow = { ...RIDE, from: "Powell", to: "Glen Park", line: "Yellow", mode: "bart", destination: "Millbrae", vehicleId: "", startAt: undefined, endAt: T + 2000, calls: undefined };
    pushes.track(tracked({}, { legs: [LEGS[0], RIDE, yellow] }));
    const LATE = 2100;
    for (let t = 30; t < 960 + LATE; t += TICK) {
      // Later and later, as a stuck train is.
      vehicles = [train(Math.min(LATE, t * 2))];
      expect(await tick(T + t)).toBe(TICK);
    }
    expect(store.get("hash")!.progress).toMatchObject({ step: 1, aboard: true });
    // Off it, the wait for the change has its own end.
    let t = 960 + LATE;
    while (await tick(T + t)) t += TICK;
    expect(t).toBeGreaterThan(960 + LATE + 600);
    expect(last().body.aps.event).toBe("end");
    expect(t).toBeLessThan(960 + LATE + 2400);
  });

  it("asks for Caltrain only for a trip with one", async () => {
    pushes.track(tracked({}, { legs: [{ ...RIDE, mode: "train", line: "Caltrain", from: "22nd Street", to: "San Francisco" }] }));
    await tick(T + 30);
    expect(asked).toEqual([true]);
  });
});

describe("when something goes wrong", () => {
  const refuse = (status: number, reason: string) => () => Response.json({ reason }, { status });
  beforeEach(() => {
    pushes.track(tracked());
    vehicles = [train(150)];
  });

  it("forgets a trip whose card is gone from the phone", async () => {
    answer = refuse(410, "ExpiredToken");
    expect(await tick(T + 60)).toBeNull();
    expect(rows.size).toBe(0);
    pushes.track(tracked());
    answer = refuse(400, "BadDeviceToken");
    expect(await tick(T + 90)).toBeNull();
  });

  it("tries again when Apple is busy, without a word of the trip in the log", async () => {
    answer = refuse(429, "TooManyRequests");
    expect(await tick(T + 60)).toBe(TICK);
    answer = () => { throw new Error(`no route to ${TOKEN}`); };
    expect(await tick(T + 90)).toBe(TICK);
    expect(lines[0]).toContain("429 TooManyRequests");
    expect(lines.join()).not.toMatch(/Church|muni:1/);
    expect(lines.join()).not.toContain(TOKEN);
    answer = () => new Response(null, { status: 200 });
    await tick(T + 120);
    expect(sent).toHaveLength(3);
    expect(JSON.parse(lines.at(-1)!).sent).toBe(1);
  });

  it("makes a new signature when Apple says the old one has run out", async () => {
    answer = refuse(403, "ExpiredProviderToken");
    await tick(T + 60);
    await tick(T + 90);
    expect(sent[1]!.headers.authorization).not.toBe(sent[0]!.headers.authorization);
  });

  it("goes by what the phone said last, even while it is being told something", async () => {
    answer = () => {
      pushes.track(tracked({ at: now + 1 }, { step: 1, token: "cd".repeat(40) }));
      return new Response(null, { status: 200 });
    };
    await tick(T + 60);
    expect(store.get("hash")).toMatchObject({ token: "cd".repeat(40), progress: { step: 1 } });
    answer = () => {
      pushes.drop("hash");
      return new Response(null, { status: 200 });
    };
    await tick(T + 90);
    expect(rows.size).toBe(0);
  });

  it("doesn't put back what the phone has moved on from", async () => {
    pushes = new TripPushes(env, {
      store, log: () => {}, fetch: async () => { throw new Error("nothing to send"); },
      // Sent again while the feeds are being asked.
      trains: async () => (pushes.track(tracked({}, { step: 1 })), { vehicles }),
    });
    await tick(T + 60);
    expect(store.get("hash")).toMatchObject({ progress: { step: 1 }, sent: 0 });
    // Sent again while the old card is on its way: the phone shows that one now, and is put right.
    pushes = make();
    answer = () => (pushes.track(tracked({}, { step: 1 })), new Response());
    pushes.track(tracked());
    await tick(T + 90);
    answer = () => new Response();
    await tick(T + 120);
    expect(sent.map((s) => s.body.aps["content-state"].city.now.leg)).toEqual([0, 1]);
  });

  it("keeps a trip for three hours from when it was first sent, however often it is sent again", async () => {
    const { token } = await person();
    await put(token);
    now += 7_200;
    expect(await (await put(token)).json()).toEqual({ expiresAt: T + TRIP_SECONDS });
    await tick(T + TRIP_SECONDS);
    expect([...rows.keys()]).not.toContain(await sha256(KEY));
  });

  it("lets go of every trip once switched off, run out or past its time", async () => {
    store.put(tracked({ key: "old", expiresAt: T + 50 }));
    await tick(T + 60);
    expect([...rows.keys()]).toEqual(["hash"]);
    env = { ...env, TRIP_UPDATES: undefined };
    pushes = make();
    expect(await tick(T + 90)).toBeNull();
    expect(rows.size).toBe(0);
  });

  it("sends no more at a time than Cloudflare lets it, and the rest soon after", async () => {
    for (let i = 0; i < MOST_PUSHES + 5; i++) store.put(tracked({ key: `${i}` }));
    expect(await tick(T + 60)).toBe(5);
    expect(sent).toHaveLength(MOST_PUSHES);
    expect(await tick(T + 65)).toBe(TICK);
    expect(sent).toHaveLength(MOST_PUSHES + 6);
  });

  it("carries on when the feeds can't be had", async () => {
    pushes = new TripPushes(env, { store, log: (l) => lines.push(l), fetch: async () => new Response(), trains: () => Promise.reject(new Error("down")) });
    expect(await tick(T + 60)).toBe(TICK);
    expect(rows.size).toBe(1);
  });
});

describe("what is worth telling", () => {
  const trip = { legs: LEGS, minutes: 0, walking: 0, live: true };
  const card = (legs = LEGS, progress = { step: 0, aboard: false }, at = T): Card => cardOf({ ...trip, legs }, progress, {}, at)!;
  const later = (s: number, over: Partial<Leg> = {}) => LEGS.map((l, i) => (i ? { ...l, startAt: l.startAt! + s, endAt: l.endAt! + s, ...(i === 1 && over) } : l));
  it("is a minute's difference, sooner when it is near", () => {
    expect(worthTelling(card(), card(later(59)), T)).toBeNull();
    expect(worthTelling(card(), card(later(60)), T)).toBe("now");
    expect(worthTelling(card(), card(later(600)), T)).toBe("soon");
    // Only the time to get off.
    expect(worthTelling(card(), card(LEGS.map((l, i) => (i ? { ...l, endAt: l.endAt! + 90 } : l))), T)).toBe("soon");
  });
  it("isn't that the phone has turned over by itself", () => {
    expect(worthTelling(card(), card(LEGS, { step: 1, aboard: false }, T + 610), T + 610)).toBeNull();
    // Before the phone does, it is.
    expect(worthTelling(card(), card(LEGS, { step: 1, aboard: true }, T + 500), T + 500)).toBe("now");
  });
});
