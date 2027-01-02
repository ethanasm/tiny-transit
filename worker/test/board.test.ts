import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccountStore } from "../src/accounts/store";
import { CHECK_SECONDS, clearBoards, CODE_SECONDS, DISPLAY_SECONDS, MOST_CODES, MOST_CODES_PER_SOURCE, MOST_DISPLAYS, MOST_PER_PERSON, MOST_TRIES, sourceOf, TRY_SECONDS } from "../src/board";
import { makePass } from "../src/billing/pass";
import type { CityFeed } from "../src/poller";
import { serve, type ServeEnv } from "../src/serve";
import { testD1 } from "./d1";
import { noTrips } from "./no-trips";

const ORIGIN = "https://tiny-transit.example";
const SECRET = "s".repeat(32);
const T = 1_800_000_000;
const CITY: CityFeed = { vehicles: [], upcoming: [], stale: { muni: false, bart: false } };

let now: number, lines: string[], env: ServeEnv, d1: ReturnType<typeof testD1>, feeds: unknown[], down: boolean, dry: boolean;
let rider: string, riderId: string;
/** Runs while the agencies are being asked. */
let meanwhile: () => Promise<unknown>;

const signIn = async (subject: string, free = true) => {
  const store = new AccountStore(d1.db);
  const { userId } = await store.signIn({ provider: "google", subject, email: null, trustedEmail: null, appleToken: null }, null, now);
  if (free) pay(userId);
  return { userId, token: await store.startSession(userId, now) };
};
const pay = (userId: string, free = 1) => d1.sqlite.prepare("UPDATE users SET free = ? WHERE id = ?").run(free, userId);

beforeEach(async () => {
  now = T;
  lines = [];
  feeds = [];
  down = dry = false;
  meanwhile = async () => {};
  d1 = testD1();
  env = { BILLING_MODE: "test", TEST_PEOPLE: "*", METRO_BOARD: "on", ACCOUNTS: d1.db, ACCOUNTS_SECRET: SECRET, ASSETS: { fetch: async () => new Response("page") } };
  vi.spyOn(Date, "now").mockImplementation(() => now * 1000);
  ({ token: rider, userId: riderId } = await signIn("rider"));
  return () => vi.restoreAllMocks();
});

const send = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) =>
  serve(new Request(`${ORIGIN}/api/board${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env, {
    ...noTrips,
    sfVehicles: async (...asked) => {
      feeds.push(asked);
      await meanwhile();
      if (down) throw new Error("feeds are down");
      return CITY;
    },
    cityContext: async () => {
      if (dry) throw new Error("no forecast");
      return { generatedAt: now, source: "National Weather Service", neighborhoods: [] };
    },
    snapshot: () => Promise.reject(new Error()), health: () => Promise.reject(new Error()), ride: () => Promise.reject(new Error()),
  }, (line) => lines.push(line), () => {});
const app = (token = rider) => ({ authorization: `Bearer ${token}` });
const json = async <T>(res: Response, status: number): Promise<T> => {
  expect(res.status).toBe(status);
  return await res.json() as T;
};

interface Code { code: string; key: string; expiresAt: number; ask: number }
const start = async (from = "203.0.113.7") => json<Code>(await send("POST", "/pair", { "cf-connecting-ip": from }, { kind: "tv" }), 201);
const find = (code: string, by = rider) => send("POST", "/find", app(by), { code });
const confirm = (id: string, by = rider) => send("POST", "/confirm", app(by), { id });
const trade = (key: string) => send("POST", "/session", { "board-key": key });
const read = (token: string) => send("GET", "", { "board-token": token });
const list = async (by = rider) => (await json<{ displays: { id: string; kind: string; pairedAt: number; seenAt: number }[] }>(await send("GET", "/displays", app(by)), 200)).displays;
/** A screen of `by`'s, by every step. */
const paired = async (by = rider) => {
  const { code, key } = await start();
  const { id } = await json<{ id: string }>(await find(code, by), 200);
  await json(await confirm(id, by), 200);
  return { id, key, code, ...(await json<{ token: string }>(await trade(key), 201)) };
};
const rows = (table: string) => (d1.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const events = () => lines.map((l) => JSON.parse(l) as Record<string, unknown>);

const EVERY: [string, string][] = [["GET", ""], ["DELETE", ""], ["POST", "/pair"], ["POST", "/session"], ["POST", "/find"], ["POST", "/confirm"], ["GET", "/displays"], ["POST", "/remove"]];

describe("switched off", () => {
  it("has no addresses and needs no tables", async () => {
    for (const table of ["board_pairings", "board_displays", "board_tries"]) d1.sqlite.exec(`DROP TABLE ${table}`);
    for (const value of [undefined, "off", "ON"]) {
      env.METRO_BOARD = value;
      for (const [method, path] of EVERY) expect((await send(method, path, app())).status, method + path).toBe(method === "GET" ? 404 : 405);
      lines = [];
      await clearBoards(env, { log: (l) => lines.push(l) });
      expect(lines).toEqual([]);
    }
    // Deleting an account doesn't ask for them either.
    await new AccountStore(d1.db).remove(riderId);
    expect(rows("users")).toBe(0);
  });

  it("is off as the Worker ships", () => {
    expect(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8")).not.toMatch(/^\s*"METRO_BOARD"/m);
  });

  it("fails alone when it is switched on without its tables", async () => {
    for (const table of ["board_pairings", "board_displays", "board_tries"]) d1.sqlite.exec(`DROP TABLE ${table}`);
    expect((await send("POST", "/pair", {}, { kind: "tv" })).status).toBe(503);
    expect((await read("a".repeat(43))).status).toBe(503);
    await clearBoards(env, { log: (l) => lines.push(l) });
    expect(events().map((e) => e.event)).toContain("boards_clear_failed");
  });
});

describe("pairing", () => {
  it("goes from a code on the screen to the map", async () => {
    const { code, key, expiresAt } = await start();
    expect(code).toMatch(/^\d{6}$/);
    expect(expiresAt).toBe(T + CODE_SECONDS);
    expect(await json(await trade(key), 202)).toEqual({ state: "waiting", lasts: CODE_SECONDS, expiresAt, ask: 5 });
    now += 30;
    const found = await json<{ id: string }>(await find(code), 200);
    expect(found).toEqual({ id: expect.any(String), kind: "tv", startedAt: T });
    // Finding it isn't confirming it.
    expect((await trade(key)).status).toBe(202);
    expect(await json(await confirm(found.id), 200)).toEqual({ confirmed: true });
    const { token } = await json<{ token: string }>(await trade(key), 201);
    expect(await json(await read(token), 200)).toEqual({ generatedAt: now, refresh: 90, city: CITY });
    expect(feeds).toEqual([[true, true]]);
    expect(await list()).toEqual([{ id: found.id, kind: "tv", pairedAt: now, seenAt: now }]);
  });

  it("uses a code and a key once", async () => {
    const other = await signIn("other");
    const { code, key, id } = await paired();
    expect((await trade(key)).status).toBe(410);
    expect((await find(code)).status).toBe(404);
    expect((await confirm(id, other.token)).status).toBe(410);
    expect(rows("board_displays")).toBe(1);

    // Two people with the same code: the first has it.
    const next = await start();
    const { id: nextId } = await json<{ id: string }>(await find(next.code, other.token), 200);
    const answers = await Promise.all([confirm(nextId), confirm(nextId, other.token)]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 410]);
    expect((await find(next.code)).status).toBe(404);
    // And two trades of one key make one session.
    expect((await Promise.all([trade(next.key), trade(next.key)])).map((r) => r.status).sort()).toEqual([201, 410]);
    expect(rows("board_displays")).toBe(2);
  });

  it("ends with the code's ten minutes, confirmed or not", async () => {
    const a = await start(), b = await start();
    const { id } = await json<{ id: string }>(await find(a.code), 200);
    const { id: late } = await json<{ id: string }>(await find(b.code), 200);
    await json(await confirm(id), 200);
    now += CODE_SECONDS;
    expect((await trade(a.key)).status).toBe(410);
    expect((await trade(b.key)).status).toBe(410);
    expect((await find(b.code)).status).toBe(404);
    expect((await confirm(late)).status).toBe(410);
    await start();
    expect(rows("board_pairings")).toBe(1);
  });

  it("gives a screen time to hear that its code was confirmed at the last moment, and has it ask less by then", async () => {
    const { code, key } = await start();
    const { id } = await json<{ id: string }>(await find(code), 200);
    now += CODE_SECONDS - 1;
    expect(await json(await trade(key), 202)).toMatchObject({ ask: 15 });
    await json(await confirm(id), 200);
    now += 15;
    expect((await trade(key)).status).toBe(201);
  });

  it("keeps no place for a screen that never got its token", async () => {
    for (let i = 0; i < MOST_PER_PERSON; i++) await paired();
    now += CODE_SECONDS;
    expect(await list()).toEqual([]);
    const { token } = await paired();
    // Any first read will do, even one that finds no subscription.
    pay(riderId, 0);
    expect((await read(token)).status).toBe(402);
    now += CODE_SECONDS;
    pay(riderId);
    expect((await read(token)).status).toBe(200);
  });

  it("needs a subscriber, and from a browser the site's own page", async () => {
    const { code, key } = await start();
    const { id } = await json<{ id: string }>(await find(code), 200);
    const poor = await signIn("poor", false);
    expect((await find(code, poor.token)).status).toBe(402);
    expect((await confirm(id, poor.token)).status).toBe(402);
    const { pass } = await makePass(SECRET, T + 86_400, T);
    for (const headers of [{}, app("x".repeat(43)), app(pass), app(key)] as Record<string, string>[]) {
      for (const [method, path] of EVERY.slice(4)) expect((await send(method, path, { origin: ORIGIN, ...headers }, method === "POST" ? { code, id } : undefined)).status).toBe(401);
    }
    const session = { cookie: `__Host-tt-session=${rider}` };
    for (const origin of [{}, { origin: "https://evil.example" }] as Record<string, string>[]) {
      for (const path of ["/find", "/confirm", "/remove"]) expect((await send("POST", path, { ...session, ...origin }, { code, id })).status).toBe(403);
    }
    expect((await send("POST", "/pair", { origin: "https://evil.example" }, { kind: "tv" })).status).toBe(403);
    expect((await trade(key)).status).toBe(202);
    expect((await send("POST", "/confirm", { ...session, origin: ORIGIN }, { id })).status).toBe(200);
  });

  it("refuses what it can't read", async () => {
    for (const body of [undefined, null, [], {}, { kind: "Your bank" }, { kind: 1 }, { kind: "tv".repeat(2_000) }]) expect((await send("POST", "/pair", {}, body)).status).toBe(400);
    for (const code of [undefined, 123456, "12345", "1234567", "12345a", " 123456"]) expect((await send("POST", "/find", app(), { code })).status).toBe(400);
    for (const path of ["/confirm", "/remove"]) for (const id of [undefined, 1, "", "%"]) expect((await send("POST", path, app(), { id })).status).toBe(400);
    for (const bad of ["", "short", "a".repeat(44)]) {
      expect((await trade(bad)).status).toBe(400);
      expect((await read(bad)).status).toBe(400);
      expect((await send("DELETE", "", { "board-token": bad })).status).toBe(400);
    }
    expect(rows("board_pairings") + rows("board_tries")).toBe(0);
  });
});

describe("limits", () => {
  it("lets nobody go through the codes", async () => {
    const { code } = await start();
    const wrong = code === "000000" ? "000001" : "000000";
    const answers = await Promise.all(Array.from({ length: MOST_TRIES + 2 }, () => find(wrong)));
    expect(answers.filter((r) => r.status === 404)).toHaveLength(MOST_TRIES);
    expect(answers.filter((r) => r.status === 429)).toHaveLength(2);
    // Not even the right one now, though someone else can still use it.
    expect((await find(code)).status).toBe(429);
    expect((await find(code, (await signIn("other")).token)).status).toBe(200);
    now += TRY_SECONDS - 1;
    expect((await find(wrong)).status).toBe(429);
    now += 1;
    expect((await find(wrong)).status).toBe(404);
  });

  it("stops one address from taking all the codes, and says when they run out", async () => {
    for (let i = 0; i < MOST_CODES_PER_SOURCE; i++) await start(`2001:db8:0:${i}::1`);
    expect((await send("POST", "/pair", { "cf-connecting-ip": "2001:db8:0:7:aaaa::1" }, { kind: "tv" })).status).toBe(429);
    await start("2001:db8:1::1");
    const fill = d1.sqlite.prepare("INSERT INTO board_pairings (id, code_hash, key_hash, kind, source_hash, created_at, expires_at) VALUES (?1, ?1, ?1, 'tv', ?1, 0, ?2)");
    while (rows("board_pairings") < MOST_CODES * 0.8 - 1) fill.run(crypto.randomUUID(), T + 60);
    await start("192.0.2.1");
    expect(events()).toContainEqual(expect.objectContaining({ event: "limit.warning", limit: "board_codes", used: 40, cap: MOST_CODES }));
    while (rows("board_pairings") < MOST_CODES) fill.run(crypto.randomUUID(), T + 60);
    // The first place gives up all but one of its five. After that nobody has more than anybody else.
    for (let i = 1; i < MOST_CODES_PER_SOURCE; i++) await start(`203.0.113.${i}`);
    expect((await send("POST", "/pair", { "cf-connecting-ip": "192.0.2.2" }, { kind: "tv" })).status).toBe(503);
    expect(events()).toContainEqual(expect.objectContaining({ event: "board_codes_full", alert: "action" }));
    now += 60;
    await start("192.0.2.2");
  });

  it("holds both limits on codes when many are asked for at once", async () => {
    const ask = (from: (i: number) => string, n: number) => Promise.all(Array.from({ length: n }, (_, i) => send("POST", "/pair", { "cf-connecting-ip": from(i) }, { kind: "tv" })));
    const one = await ask(() => "192.0.2.1", 20);
    expect(one.map((r) => r.status).sort()).toEqual([...Array(MOST_CODES_PER_SOURCE).fill(201), ...Array(20 - MOST_CODES_PER_SOURCE).fill(429)]);
    const many = await ask((i) => `198.51.100.${i}`, MOST_CODES + 10);
    // All but one, which the first place keeps.
    expect(many.filter((r) => r.status === 201)).toHaveLength(MOST_CODES - 1);
    expect(many.filter((r) => r.status === 503)).toHaveLength(11);
    expect(rows("board_pairings")).toBe(MOST_CODES);
  });

  it("takes a code from whoever has the most when none are left, and never one that was confirmed", async () => {
    // Ten places with five each, as many as they can have.
    const held = [];
    for (let i = 0; i < MOST_CODES; i++) {
      held.push(await start(`198.51.100.${i % 10}`));
    }
    const safe = held[0]!;
    await json(await confirm((await json<{ id: string }>(await find(safe.code), 200)).id), 200);
    const mine = await start("192.0.2.1");
    expect(rows("board_pairings")).toBe(MOST_CODES);
    expect((await trade(mine.key)).status).toBe(202);
    // Of a place that has five still unconfirmed, so not the first one's.
    const gone = (await Promise.all(held.map(({ key }) => trade(key)))).map((r) => r.status);
    expect(gone[0]).toBe(201);
    expect(gone.filter((s) => s === 410)).toHaveLength(1);
    expect(gone.indexOf(410) % 10).not.toBe(0);
  });

  it("needs as many places as there are codes to shut everyone else out, also all at once", async () => {
    const from = (n: number, net: string) => Promise.all(Array.from({ length: n }, (_, i) => send("POST", "/pair", { "cf-connecting-ip": `${net}.${i}` }, { kind: "tv" })));
    for (let i = 0; i < MOST_CODES; i++) await start(`198.51.100.${i % 10}`);
    const many = await from(MOST_CODES, "192.0.2");
    expect(many.filter((r) => r.status === 201).length).toBeGreaterThan(30);
    expect(rows("board_pairings")).toBe(MOST_CODES);
    await from(MOST_CODES, "203.0.113");
    await from(MOST_CODES, "203.0.114");
    expect(rows("board_pairings")).toBe(MOST_CODES);
    expect((d1.sqlite.prepare("SELECT MAX(n) AS n FROM (SELECT COUNT(*) AS n FROM board_pairings GROUP BY source_hash)").get() as { n: number }).n).toBe(1);
    expect((await send("POST", "/pair", { "cf-connecting-ip": "192.0.3.1" }, { kind: "tv" })).status).toBe(503);
  });

  it("limits a person's screens, also when they are confirmed at once", async () => {
    for (let i = 0; i < MOST_PER_PERSON - 1; i++) await paired();
    const codes = [await start(), await start()];
    const ids = await Promise.all(codes.map(async ({ code }) => (await json<{ id: string }>(await find(code), 200)).id));
    expect((await Promise.all(ids.map((id) => confirm(id)))).filter((r) => r.status === 200)).toHaveLength(1);
    const { id } = await json<{ id: string }>(await find((await start()).code), 200);
    expect(await json(await confirm(id), 409)).toEqual({ error: "too many screens", most: MOST_PER_PERSON });
    await send("POST", "/remove", app(), { id: (await list())[0]!.id });
    expect((await confirm(id)).status).toBe(200);
  });

  it("limits everyone's together", async () => {
    const other = await signIn("other");
    const fill = d1.sqlite.prepare("INSERT INTO board_displays VALUES (?1, ?1, ?2, 'tv', 0, 0, 0, ?3)");
    for (let i = 0; i < MOST_DISPLAYS - 1; i++) fill.run(String(i), other.userId, T + 99);
    const [id, last] = await Promise.all([0, 1].map(async () => (await json<{ id: string }>(await find((await start()).code), 200)).id)) as [string, string];
    // The one that takes the last place hasn't started yet.
    expect((await confirm(last)).status).toBe(200);
    expect((await confirm(id)).status).toBe(503);
    expect(events()).toContainEqual(expect.objectContaining({ event: "board_displays_full", used: MOST_DISPLAYS, alert: "action" }));
  });

  it("counts an IPv6 connection as one", () => {
    expect(sourceOf("2001:0db8:0000:0007:1:2:3:4")).toBe("2001:db8:0");
    expect(sourceOf("2001:db8:0:7::1")).toBe("2001:db8:0");
    expect(sourceOf("2001:DB8::1")).toBe("2001:db8:0");
    expect(sourceOf("::1")).toBe("0:0:0");
    expect(sourceOf("203.0.113.7")).toBe("203.0.113.7");
  });
});

describe("a screen's session", () => {
  it("opens the map's data and nothing else", async () => {
    const { token } = await paired();
    const ask = (path: string, headers: Record<string, string>, method = "GET") => serve(new Request(ORIGIN + path, { method, headers }), env, { ...noTrips, sfVehicles: async () => CITY, snapshot: () => Promise.reject(new Error()), health: () => Promise.reject(new Error()), ride: () => Promise.reject(new Error()) }, () => {}, () => {});
    for (const headers of [app(token), { "board-token": token }, { cookie: `__Host-tt-session=${token}; __Host-tt-pass=${token}`, origin: ORIGIN }] as Record<string, string>[]) {
      expect((await ask("/api/sf-vehicles", headers)).status).toBe(402);
      expect(await (await ask("/api/account", headers)).json()).toMatchObject({ signedIn: false });
      expect((await ask("/api/pass", headers, "POST")).status).toBeGreaterThanOrEqual(401);
      expect((await ask("/api/board/displays", headers)).status).toBe(401);
    }
    // And the other way around.
    expect((await read(rider)).status).toBe(401);
    expect((await send("GET", "", app())).status).toBe(400);
  });

  it("gets the forecast when it asks, and the map without it when that fails", async () => {
    const { token } = await paired();
    expect(await (await read(token)).json()).not.toHaveProperty("weather");
    const ask = async () => await (await send("GET", "?weather=1", { "board-token": token })).json();
    expect(await ask()).toMatchObject({ city: CITY, weather: { source: "National Weather Service" } });
    dry = true;
    const answer = await ask();
    expect(answer).toMatchObject({ city: CITY });
    expect(answer).not.toHaveProperty("weather");
  });

  it("is offered in the account only while it is on", async () => {
    const account = async () => (await serve(new Request(`${ORIGIN}/api/account`, { headers: app() }), env, {} as Parameters<typeof serve>[2], () => {}, () => {})).json();
    expect(await account()).toMatchObject({ signedIn: true, board: true });
    env.METRO_BOARD = undefined;
    expect(await account()).not.toHaveProperty("board");
  });

  it("ends when the subscriber removes it, and only for them", async () => {
    const other = await signIn("other");
    const { id, token } = await paired(), { token: second } = await paired();
    expect(await list(other.token)).toEqual([]);
    await json(await send("POST", "/remove", app(other.token), { id }), 200);
    expect((await read(token)).status).toBe(200);
    await json(await send("POST", "/remove", app(), { id }), 200);
    expect((await read(token)).status).toBe(401);
    expect((await read(second)).status).toBe(200);
    // By the screen itself.
    await json(await send("DELETE", "", { "board-token": second }), 200);
    expect((await read(second)).status).toBe(401);
    expect(rows("board_displays")).toBe(0);
  });

  it("gives nothing when it is removed while the agencies are asked", async () => {
    const { id, token } = await paired();
    meanwhile = () => send("POST", "/remove", app(), { id });
    expect((await read(token)).status).toBe(401);
  });

  it("never starts when it was removed before it could", async () => {
    const { code, key } = await start();
    const { id } = await json<{ id: string }>(await find(code), 200);
    await confirm(id);
    await send("POST", "/remove", app(), { id });
    expect((await trade(key)).status).toBe(410);
  });

  it("looks the subscription up every hour, and stops without one until there is one again", async () => {
    const { token } = await paired();
    expect((await read(token)).status).toBe(200);
    pay(riderId, 0);
    now += CHECK_SECONDS - 1;
    expect((await read(token)).status).toBe(200);
    now += 1;
    const asked = feeds.length;
    expect((await read(token)).status).toBe(402);
    expect((await read(token)).status).toBe(402);
    expect(feeds).toHaveLength(asked);
    // Someone who stopped paying can still see and remove it.
    expect(await list()).toHaveLength(1);
    pay(riderId);
    expect((await read(token)).status).toBe(200);
    expect((await list())[0]!.seenAt).toBe(now);
  });

  it("stops at the end of a subscription that won't renew, within the hour", async () => {
    pay(riderId, 0);
    d1.sqlite.prepare("INSERT INTO subscriptions (user_id, store, sandbox, product_id, is_trial, period_started_at, expires_at, will_renew, checked_at, read_at) VALUES (?, 'stripe', 1, 'tinytransit_monthly', 0, ?, ?, 0, ?, 0)").run(riderId, T - 99, T + 600, T);
    const { token } = await paired();
    expect((await read(token)).status).toBe(200);
    now += 599;
    expect((await read(token)).status).toBe(200);
    now += 1;
    expect((await read(token)).status).toBe(402);
  });

  it("lasts while it is used, and 30 days after", async () => {
    const { token } = await paired();
    await read(token);
    for (let day = 0; day < 3; day++) {
      now += DISPLAY_SECONDS - 1;
      expect((await read(token)).status).toBe(200);
    }
    now += DISPLAY_SECONDS;
    expect((await read(token)).status).toBe(401);
    now = T + 4 * DISPLAY_SECONDS + 3_600;
    await clearBoards(env, { now: () => now, log: () => {} });
    expect(rows("board_displays")).toBe(0);
  });

  it("is deleted in time also once Metro Board is switched off", async () => {
    await paired();
    env.METRO_BOARD = undefined;
    lines = [];
    await clearBoards(env, { now: () => now + DISPLAY_SECONDS + 1, log: (l) => lines.push(l) });
    expect(rows("board_displays")).toBe(0);
    expect(lines).toEqual([]);
  });

  it("goes with the account, as does a code that it confirmed", async () => {
    const { token } = await paired();
    const { code, key } = await start();
    await confirm((await json<{ id: string }>(await find(code), 200)).id);
    await new AccountStore(d1.db).remove(riderId);
    expect((await read(token)).status).toBe(401);
    expect((await trade(key)).status).toBe(410);
    expect(rows("board_displays") + rows("board_pairings") + rows("board_tries")).toBe(0);
  });

  it("outlives an outage", async () => {
    const { token } = await paired();
    down = true;
    expect((await read(token)).status).toBe(503);
    expect(events()).toContainEqual({ event: "board_failed", route: "/api/board", error: "feeds are down" });
    down = false;
    expect((await read(token)).status).toBe(200);
  });
});

it("says once an hour how many screens there are, but not beside the day's line", async () => {
  const { token } = await paired();
  await read(token);
  await read((await paired()).token);
  lines = [];
  const clear = () => clearBoards(env, { now: () => now, log: (l) => lines.push(l) });
  await clear();
  expect(events()).toEqual([{ event: "limit.usage", limit: "board_displays", used: 2, cap: MOST_DISPLAYS, pct: 10, window: "open now", scope: "app", active: 2 }]);
  // At 16:17 UTC.
  now = Math.floor(T / 86_400) * 86_400 + 86_400 + 16 * 3_600 + 1_020;
  lines = [];
  await clear();
  expect(lines).toEqual([]);
  expect(rows("board_tries")).toBe(0);
  now += 3_600;
  await clear();
  expect(events()[0]).toMatchObject({ used: 2, active: 0 });
});

it("keeps and logs no code, key, token, address or account", async () => {
  const { code, key, token, id } = await paired();
  const waiting = await start("203.0.113.99");
  await trade(waiting.key);
  await find(waiting.code);
  await read(token);
  await send("GET", `/${token}`);
  const kept = JSON.stringify(["board_pairings", "board_displays", "board_tries"].map((t) => d1.sqlite.prepare(`SELECT * FROM ${t}`).all()));
  for (const secret of [code, key, token, waiting.code, waiting.key, "203.0.113"]) {
    expect(kept).not.toContain(secret);
    expect(lines.join("\n")).not.toContain(secret);
  }
  for (const own of [id, riderId, rider]) expect(lines.join("\n")).not.toContain(own);
  // A screen that waits asks too often to log each time.
  expect(events().filter((e) => e.status === 202)).toEqual([]);
});
