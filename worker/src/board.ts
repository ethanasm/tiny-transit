// Metro Board: a TV, tablet or computer that shows the live map on someone's subscription without being
// signed in. The screen shows a six-digit code, a subscriber types it in where they are signed in and
// confirms the screen, and the screen trades its own key for a session. That session opens the map's
// data and nothing else: no account, no payment, no place. Keys and codes travel in headers and bodies,
// never in an address, and are never logged. The headers have "token" and "key" in their names, which
// makes Cloudflare leave them out of its live log as well.
import { accountsConfig, type AccountsConfig } from "./accounts/config";
import { mac, randomToken, sha256 } from "./accounts/crypto";
import type { Database } from "./accounts/d1";
import { bearer, cookie, json, readText, reason, SESSION } from "./accounts/http";
import { AccountStore } from "./accounts/store";
import type { Log } from "./axiom";
import { Billing } from "./billing/access";
import { type BillingEnv, billingConfig } from "./billing/config";
import { type BillingDeps, defaults } from "./billing/routes";
import type { CityFeed } from "./poller";
import type { CityContext } from "../../shared/src/city-weather";
import { isMissing } from "./share";
import { isDailyRun } from "./upkeep";

export interface BoardData {
  sfVehicles: (buses: boolean, patient?: boolean) => Promise<CityFeed>;
  cityContext?: () => Promise<CityContext>;
}

const PATH = "/api/board";
/** How long a code can be typed in. */
export const CODE_SECONDS = 600;
/** What is left of them, at the least, once the code is confirmed, so that the screen hears of it. */
const CONFIRMED_SECONDS = 60;
/** Seconds between a screen's questions whether its code was confirmed: fewer questions once the first minutes are over. */
const askAfter = (age: number) => (age < 120 ? 5 : 15);
/**
 * Codes one address can have open at a time, and everyone together. Anyone can ask for one, and each request reads
 * every open code: 50 rows, or 150 to 200 when it takes one over, which ends once nobody has two more than another. With 50, the Free plan's 100,000 requests a day end before its 5 million rows read or 100,000 written.
 */
export const MOST_CODES_PER_SOURCE = 5;
export const MOST_CODES = 50;
/** Codes an account can look up in TRY_SECONDS. With every code in use, one look-up in 20,000 finds one. */
export const MOST_TRIES = 10;
export const TRY_SECONDS = 900;
/** Screens an account can have, and everyone together. One that is always on takes 960 of the Free plan's 100,000 requests a day, so 20 take 19% of them. */
export const MOST_PER_PERSON = 5;
export const MOST_DISPLAYS = 20;
const WARN_AT = 0.8;
/** A screen that hasn't been on for this long has to be paired again. */
export const DISPLAY_SECONDS = 30 * 86_400;
/** How long a screen goes on before the subscription is looked up again. The same as a pass. */
export const CHECK_SECONDS = 3_600;
/**
 * Seconds between a screen's reads. It is told, so that this can change without a new version. Muni's positions are
 * fetched every 150 s and its predictions every 240 s (budget.ts), and the read waits for both. So for a screen that is
 * alone, asking twice as often shows nothing newer of Muni's, and only BART's are older for it: 45 s on average, not 22.
 * While others use the map, whose visits fetch the data as soon as it is due, Muni's are about 30 s older as well.
 */
const REFRESH_SECONDS = 90;
const MAX_BODY = 1_024;

/** What a screen can say it is. Nothing else it says is shown to the person who confirms it. */
const KINDS = new Set(["tv", "tablet", "computer", "phone"]);
const KEY = /^[\w-]{43}$/;
const ID = /^[0-9a-f-]{36}$/;
const ROUTES = new Set(["GET /api/board", "DELETE /api/board", "POST /api/board/pair", "POST /api/board/session", "POST /api/board/find", "POST /api/board/confirm", "GET /api/board/displays", "POST /api/board/remove"]);

export const on = (env: BillingEnv) => env.METRO_BOARD === "on";
const usage = (limit: string, used: number, cap: number) => ({ limit, used, cap, pct: Math.round(used / cap * 100), window: "open now", scope: "app" });
const warnAt = (cap: number) => cap * WARN_AT;

/** Null while it is switched off, and then its addresses answer as any that doesn't exist. */
export async function handleBoard(request: Request, env: BillingEnv, data: BoardData, overrides: Partial<BillingDeps> = {}): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  const asked = `${request.method} ${pathname}`;
  if (!on(env) || !ROUTES.has(asked)) return null;
  const deps = { ...defaults, ...overrides };
  const started = Date.now();
  let response: Response;
  try {
    const accounts = accountsConfig(env);
    if (!accounts) return null;
    response = await route(asked, request, env, accounts, data, deps);
  } catch (err) {
    deps.log(JSON.stringify({ event: "board_failed", route: pathname, error: reason(err) }));
    response = json({ error: "Metro Board unavailable" }, 503);
  }
  // A screen with a code asks every few seconds, and only what comes of it is worth a line.
  if (response.status !== 202) deps.log(JSON.stringify({ event: "http.request", method: request.method, route: pathname, status: response.status, duration_ms: Date.now() - started }));
  return response;
}

async function route(asked: string, request: Request, env: BillingEnv, accounts: AccountsConfig, data: BoardData, deps: BillingDeps): Promise<Response> {
  const boards = new Boards(accounts.db), now = deps.now();
  const access = async (userId: string) => (await new Billing(accounts, billingConfig(env, accounts), deps).access(userId, now)).until;

  // The screen's own, which need no account.
  if (asked === "POST /api/board/pair") return pair(request, accounts, boards, deps.log, now);
  if (asked === "POST /api/board/session") return trade(request, boards, now);
  if (asked === "GET /api/board") return read(request, boards, access, data, now);
  if (asked === "DELETE /api/board") {
    const token = request.headers.get("board-token") ?? "";
    if (!KEY.test(token)) return json({ error: "bad request" }, 400);
    await boards.forget(await sha256(token));
    return json({ paired: false });
  }

  // The subscriber's, with the session of the website's cookie or the app's header.
  const app = bearer(request);
  // Other sites could make a browser send the cookie.
  if (!app && request.method !== "GET" && request.headers.get("origin") !== new URL(request.url).origin) return json({ error: "wrong origin" }, 403);
  const token = app ?? cookie(request, SESSION);
  // Not `session`, which extends it: the app's other requests do that.
  const userId = token ? (await new AccountStore(accounts.db).sessionRow(await sha256(token), now))?.user_id : undefined;
  if (!userId) return json({ error: "signed out" }, 401);

  // These two work without a subscription, so that a screen can be removed after it has ended.
  if (asked === "GET /api/board/displays") return json({ displays: await boards.list(userId, now), most: MOST_PER_PERSON });
  const body = await readBody(request);
  if (asked === "POST /api/board/remove") {
    if (!isId(body.id)) return json({ error: "bad request" }, 400);
    await boards.remove(userId, body.id);
    return json({ removed: true });
  }
  if (asked === "POST /api/board/find") {
    const { code } = body;
    if (typeof code !== "string" || !/^\d{6}$/.test(code)) return json({ error: "bad request" }, 400);
    if ((await access(userId)) === null) return noPass();
    // Counted before the code is looked up, so that many at once don't get more.
    if ((await boards.countTry(userId, now)) > MOST_TRIES) return json({ error: "too many tries" }, 429);
    const found = await boards.find(await codeHash(accounts, code), now);
    return found ? json(found) : json({ error: "no such code" }, 404);
  }
  return confirm(body.id, userId, access, boards, deps.log, now);
}

const noPass = () => json({ error: "subscription needed" }, 402);
const isId = (id: unknown): id is string => typeof id === "string" && ID.test(id);
const codeHash = (accounts: AccountsConfig, code: string) => mac(accounts.secret, "board code", code);

async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    return Object(JSON.parse((await readText(request, MAX_BODY)) ?? "")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** Every one of the million is as likely. */
function newCode(): string {
  for (;;) {
    const n = crypto.getRandomValues(new Uint32Array(1))[0]!;
    if (n < 4_294_000_000) return String(n % 1_000_000).padStart(6, "0");
  }
}

/** An IPv6 customer can have up to 2^80 addresses, so only the first 48 bits count, which they share. */
export function sourceOf(address: string): string {
  if (!address.includes(":") || address.includes(".")) return address;
  const [head = "", tail] = address.toLowerCase().split("::");
  const start = head ? head.split(":") : [], end = tail ? tail.split(":") : [];
  const groups = tail === undefined ? start : [...start, ...Array<string>(Math.max(0, 8 - start.length - end.length)).fill("0"), ...end];
  return groups.slice(0, 3).map((g) => g.replace(/^0+(?=.)/, "")).join(":");
}

async function pair(request: Request, accounts: AccountsConfig, boards: Boards, log: Log, now: number): Promise<Response> {
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== new URL(request.url).origin) return json({ error: "wrong origin" }, 403);
  const { kind } = await readBody(request);
  if (typeof kind !== "string" || !KINDS.has(kind)) return json({ error: "bad request" }, 400);
  const source = await mac(accounts.secret, "board source", sourceOf(request.headers.get("cf-connecting-ip") ?? ""));
  const key = randomToken(), keyHash = await sha256(key), expiresAt = now + CODE_SECONDS;
  // Another screen may have the same code, at worst one time in 20,000, or others took the last places meanwhile.
  for (let tries = 0; tries < 5; tries++) {
    const { all, own, over, spare } = await boards.countCodes(source, now);
    if (own >= MOST_CODES_PER_SOURCE) return json({ error: "too many codes" }, 429);
    // With none left, a place that has several gives one up to a place that has fewer. So it takes 50 places to keep others out.
    const full = all >= MOST_CODES;
    if (full && !spare) {
      log(JSON.stringify({ event: "board_codes_full", ...usage("board_codes", all, MOST_CODES), alert: "action" }));
      return json({ error: "Metro Board unavailable" }, 503);
    }
    if (over) await boards.clearCodes(now);
    const code = newCode();
    if (!(await boards.addCode(await codeHash(accounts, code), keyHash, kind, source, now, expiresAt, full ? spare : null))) continue;
    const open = Math.min(all + 1, MOST_CODES);
    if (open >= warnAt(MOST_CODES)) log(JSON.stringify({ event: "limit.warning", ...usage("board_codes", open, MOST_CODES), threshold: WARN_AT * 100 }));
    return json({ code, key, expiresAt, lasts: CODE_SECONDS, ask: askAfter(0) }, 201);
  }
  throw new Error("no free code");
}

/** One answer for a code that ran out, one whose key was used, and one that never was. */
async function trade(request: Request, boards: Boards, now: number): Promise<Response> {
  const key = request.headers.get("board-key") ?? "";
  if (!KEY.test(key)) return json({ error: "bad request" }, 400);
  const keyHash = await sha256(key);
  const found = await boards.waiting(keyHash, now);
  if (!found) return json({ error: "ended" }, 410);
  if (!found.confirmed) return json({ state: "waiting", expiresAt: found.expiresAt, lasts: found.expiresAt - now, ask: askAfter(now - found.startedAt) }, 202);
  const token = randomToken();
  return (await boards.trade(keyHash, await sha256(token), now)) ? json({ token }, 201) : json({ error: "ended" }, 410);
}

async function confirm(id: unknown, userId: string, access: (userId: string) => Promise<number | null>, boards: Boards, log: Log, now: number): Promise<Response> {
  if (!isId(id)) return json({ error: "bad request" }, 400);
  if ((await access(userId)) === null) return noPass();
  const { all, own } = await boards.count(userId, now);
  if (own >= MOST_PER_PERSON) return json({ error: "too many screens", most: MOST_PER_PERSON }, 409);
  if (all >= MOST_DISPLAYS) {
    log(JSON.stringify({ event: "board_displays_full", ...usage("board_displays", all, MOST_DISPLAYS), alert: "action" }));
    return json({ error: "Metro Board unavailable" }, 503);
  }
  // It counts again, as two can be confirmed at once.
  return (await boards.confirm(id, userId, now)) ? json({ confirmed: true }) : json({ error: "ended" }, 410);
}

async function read(request: Request, boards: Boards, access: (userId: string) => Promise<number | null>, data: BoardData, now: number): Promise<Response> {
  const token = request.headers.get("board-token") ?? "";
  if (!KEY.test(token)) return json({ error: "bad request" }, 400);
  const hash = await sha256(token);
  // Looked up every time, so a screen that was removed gets nothing more.
  const display = await boards.display(hash, now);
  if (!display) return json({ error: "not paired" }, 401);
  if (display.checkedUntil <= now) {
    const until = await access(display.userId);
    // It stays paired, and carries on if they subscribe again within the 30 days.
    if (until === null) {
      // Its first read, which shows that it got its token.
      if (display.checkedUntil === 0) await boards.seen(hash, now, now);
      return noPass();
    }
    await boards.seen(hash, now, Math.min(until, now + CHECK_SECONDS));
  }
  // Every neighborhood's, so that the screen doesn't say where it is. It asks every 15 minutes, while it shows the forecast.
  const wanted = new URL(request.url).searchParams.has("weather");
  const [city, weather] = await Promise.all([data.sfVehicles(true, true), wanted ? data.cityContext?.().catch(() => undefined) : undefined]);
  // It may have been removed while the agencies were asked.
  if (!(await boards.display(hash, now))) return json({ error: "not paired" }, 401);
  return json({ generatedAt: now, refresh: REFRESH_SECONDS, city, ...(weather && { weather }) });
}

/** Once an hour: deletes what has run out, also once it is switched off, and logs how many screens there are, but for the run that writes the day's line: one run can't log both (billing/jobs.ts). */
export async function clearBoards(env: BillingEnv, overrides: Partial<Pick<BillingDeps, "now" | "log">> = {}): Promise<void> {
  const { now, log } = { ...defaults, ...overrides };
  try {
    const accounts = accountsConfig(env);
    if (!accounts) return;
    const boards = new Boards(accounts.db), at = now();
    await boards.clear(at);
    if (!on(env) || isDailyRun(at)) return;
    const { all, active } = await boards.count("", at);
    const line = { ...usage("board_displays", all, MOST_DISPLAYS), active };
    log(JSON.stringify(all >= warnAt(MOST_DISPLAYS) ? { event: "limit.warning", ...line, threshold: WARN_AT * 100 } : { event: "limit.usage", ...line }));
  } catch (err) {
    if (on(env) || !isMissing(err)) log(JSON.stringify({ event: "boards_clear_failed", error: reason(err) }));
  }
}

/** Everyone's screens and a person's, with those confirmed but not yet started. */
const ALL = `(SELECT COUNT(*) FROM board_displays WHERE expires_at > ?2) + (SELECT COUNT(*) FROM board_pairings WHERE user_id IS NOT NULL AND expires_at > ?2)`;
const OWN = `(SELECT COUNT(*) FROM board_displays WHERE user_id = ?1 AND expires_at > ?2) + (SELECT COUNT(*) FROM board_pairings WHERE user_id = ?1 AND expires_at > ?2)`;

/** A code that can be given to someone else. */
interface Spare {
  id: string;
  source: string;
}

class Boards {
  constructor(private readonly db: Database) {}

  async clearCodes(now: number): Promise<void> {
    await this.db.prepare("DELETE FROM board_pairings WHERE expires_at <= ?").bind(now).run();
  }

  async clear(now: number): Promise<void> {
    await this.db.batch([
      this.db.prepare("DELETE FROM board_pairings WHERE expires_at <= ?").bind(now),
      this.db.prepare("DELETE FROM board_displays WHERE expires_at <= ?").bind(now),
      this.db.prepare("DELETE FROM board_tries WHERE since <= ?").bind(now - TRY_SECONDS),
    ]);
  }

  /**
   * `own` are this place's, and `over` have run out. `spare` is a code that nobody has confirmed, of a place
   * with the most of them, if it has two more than this one. Any of those, so that many who ask at once don't all go for the same. Counted here, as SQL would read every row twice to group them.
   */
  async countCodes(source: string, now: number): Promise<{ all: number; own: number; over: number; spare: Spare | null }> {
    const { results } = await this.db.prepare("SELECT id, source_hash AS source, user_id IS NULL AS free, expires_at > ? AS open FROM board_pairings")
      .bind(now).all<Spare & { free: number; open: number }>();
    const open = results.filter((r) => r.open);
    const free = new Map<string, Spare[]>();
    for (const r of open) if (r.free) free.set(r.source, [...(free.get(r.source) ?? []), r]);
    const own = open.filter((r) => r.source === source).length;
    const most = Math.max(0, ...[...free.values()].map((codes) => codes.length));
    const spares = most >= own + 2 ? [...free.values()].filter((codes) => codes.length === most).flat() : [];
    const spare = spares[Math.floor(Math.random() * spares.length)] ?? null;
    return { all: open.length, own, over: results.length - open.length, spare };
  }

  /**
   * False when another screen has the code, or when a limit is reached. It counts for itself, as many can be asked for at once.
   * `spare` is deleted first, if none are left and its place still has two more than this one.
   */
  async addCode(codeHash: string, keyHash: string, kind: string, source: string, now: number, expiresAt: number, spare: Spare | null): Promise<boolean> {
    const id = crypto.randomUUID();
    const add = this.db.prepare(
      `INSERT INTO board_pairings (id, code_hash, key_hash, kind, source_hash, created_at, expires_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 FROM (SELECT COUNT(*) AS n, COUNT(CASE WHEN source_hash = ?5 THEN 1 END) AS own FROM board_pairings WHERE expires_at > ?6)
       WHERE n < ?8 AND own < ?9 ON CONFLICT (code_hash) DO NOTHING RETURNING id`,
    ).bind(id, codeHash, keyHash, kind, source, now, expiresAt, MOST_CODES, MOST_CODES_PER_SOURCE);
    if (!spare) return (await add.first()) !== null;
    // One transaction, so nobody else gets the place that was made.
    await this.db.batch([
      this.db.prepare(
        `DELETE FROM board_pairings WHERE id = ?1 AND user_id IS NULL AND
         (SELECT COUNT(*) >= ?5 AND COUNT(CASE WHEN source_hash = ?2 AND user_id IS NULL THEN 1 END) >= 2 + COUNT(CASE WHEN source_hash = ?3 THEN 1 END) FROM board_pairings WHERE expires_at > ?4)`,
      ).bind(spare.id, spare.source, source, now, MOST_CODES),
      add,
    ]);
    return (await this.db.prepare("SELECT 1 AS yes FROM board_pairings WHERE id = ?").bind(id).first()) !== null;
  }

  async countTry(userId: string, now: number): Promise<number> {
    return (await this.db.prepare(
      `INSERT INTO board_tries (user_id, since, tries) VALUES (?1, ?2, 1) ON CONFLICT (user_id) DO UPDATE SET
       tries = CASE WHEN since <= ?3 THEN 1 ELSE tries + 1 END, since = CASE WHEN since <= ?3 THEN ?2 ELSE since END RETURNING tries`,
    ).bind(userId, now, now - TRY_SECONDS).first<number>("tries"))!;
  }

  /** A screen that nobody has confirmed. */
  find(codeHash: string, now: number): Promise<{ id: string; kind: string; startedAt: number } | null> {
    return this.db.prepare("SELECT id, kind, created_at AS startedAt FROM board_pairings WHERE code_hash = ? AND user_id IS NULL AND expires_at > ?").bind(codeHash, now).first();
  }

  async count(userId: string, now: number): Promise<{ all: number; own: number; active: number }> {
    return (await this.db.prepare(`SELECT ${OWN} AS own, ${ALL} AS 'all', (SELECT COUNT(*) FROM board_displays WHERE seen_at > ?3) AS active`)
      .bind(userId, now, now - 2 * CHECK_SECONDS).first<{ all: number; own: number; active: number }>())!;
  }

  /** Only the first to confirm one gets it. */
  async confirm(id: string, userId: string, now: number): Promise<boolean> {
    return (await this.db.prepare(`UPDATE board_pairings SET user_id = ?1, expires_at = MAX(expires_at, ?5) WHERE id = ?3 AND user_id IS NULL AND expires_at > ?2 AND ${OWN} < ?4 AND ${ALL} < ?6 RETURNING id`)
      .bind(userId, now, id, MOST_PER_PERSON, now + CONFIRMED_SECONDS, MOST_DISPLAYS).first()) !== null;
  }

  async waiting(keyHash: string, now: number): Promise<{ confirmed: number; startedAt: number; expiresAt: number } | null> {
    return this.db.prepare("SELECT user_id IS NOT NULL AS confirmed, created_at AS startedAt, expires_at AS expiresAt FROM board_pairings WHERE key_hash = ? AND expires_at > ?").bind(keyHash, now).first();
  }

  /** In one transaction, so a key makes one session and a screen removed meanwhile makes none. It lasts ten minutes until its first read, in case the answer never arrives. */
  async trade(keyHash: string, tokenHash: string, now: number): Promise<boolean> {
    await this.db.batch([
      this.db.prepare(
        `INSERT INTO board_displays (id, token_hash, user_id, kind, created_at, seen_at, checked_until, expires_at)
         SELECT id, ?1, user_id, kind, ?2, ?2, 0, ?3 FROM board_pairings WHERE key_hash = ?4 AND user_id IS NOT NULL AND expires_at > ?2`,
      ).bind(tokenHash, now, now + CODE_SECONDS, keyHash),
      this.db.prepare("DELETE FROM board_pairings WHERE key_hash = ? AND user_id IS NOT NULL").bind(keyHash),
    ]);
    return (await this.display(tokenHash, now)) !== null;
  }

  display(tokenHash: string, now: number): Promise<{ userId: string; checkedUntil: number } | null> {
    return this.db.prepare("SELECT user_id AS userId, checked_until AS checkedUntil FROM board_displays WHERE token_hash = ? AND expires_at > ?").bind(tokenHash, now).first();
  }

  async seen(tokenHash: string, now: number, checkedUntil: number): Promise<void> {
    await this.db.prepare("UPDATE board_displays SET seen_at = ?, checked_until = ?, expires_at = ? WHERE token_hash = ?").bind(now, checkedUntil, now + DISPLAY_SECONDS, tokenHash).run();
  }

  async list(userId: string, now: number): Promise<{ id: string; kind: string; pairedAt: number; seenAt: number }[]> {
    return (await this.db.prepare("SELECT id, kind, created_at AS pairedAt, seen_at AS seenAt FROM board_displays WHERE user_id = ? AND expires_at > ? ORDER BY created_at, id")
      .bind(userId, now).all<{ id: string; kind: string; pairedAt: number; seenAt: number }>()).results;
  }

  /** Also one that was confirmed and hasn't started. */
  async remove(userId: string, id: string): Promise<void> {
    await this.db.batch(["board_pairings", "board_displays"].map((table) => this.db.prepare(`DELETE FROM ${table} WHERE user_id = ? AND id = ?`).bind(userId, id)));
  }

  async forget(tokenHash: string): Promise<void> {
    await this.db.prepare("DELETE FROM board_displays WHERE token_hash = ?").bind(tokenHash).run();
  }
}
