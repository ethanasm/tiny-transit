import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Board, BOARD_KEY, type BoardState, type BoardStore, CODES, startBoard } from "./board";
import { ServerClock } from "./clock";

const TOKEN = "t".repeat(43);
const HOUR = 3_600_000;
type City = { vehicles: unknown[] };

/** The server as worker/src/board.ts answers: a code for ten minutes, and a session once it is confirmed. */
class Server {
  asked: string[] = [];
  codeUntil = 0;
  confirmed = false;
  paired = false;
  subscribed = true;
  down: "network" | "silent" | 503 | 429 | null = null;
  /** Milliseconds an answer takes. */
  slow = 0;
  headers: Record<string, string> = {};
  init: RequestInit = {};
  readonly fetch = (async (url: string, init: RequestInit) => {
    const route = `${init.method} ${url}`;
    this.asked.push(route);
    this.headers = init.headers as Record<string, string>;
    this.init = init;
    if (this.down === "network") throw new TypeError("Failed to fetch");
    if (this.down === "silent") await new Promise((_, no) => init.signal!.addEventListener("abort", () => no(new Error("aborted"))));
    if (this.slow) await new Promise((yes) => setTimeout(yes, this.slow));
    if (typeof this.down === "number") return Response.json({}, { status: this.down });
    switch (route) {
      case "POST /api/board/pair":
        this.codeUntil = Date.now() + 600_000;
        return Response.json({ code: String(this.count("/pair")).padStart(6, "0"), key: "k".repeat(43), lasts: 600, ask: 5 }, { status: 201 });
      case "POST /api/board/session":
        if (Date.now() >= this.codeUntil) return Response.json({}, { status: 410 });
        if (!this.confirmed) return Response.json({ state: "waiting", lasts: (this.codeUntil - Date.now()) / 1000, ask: 15 }, { status: 202 });
        [this.paired, this.confirmed, this.codeUntil] = [true, false, 0];
        return Response.json({ token: TOKEN }, { status: 201 });
      case "GET /api/board?weather=1":
      case "GET /api/board":
        if (!this.paired || this.headers["board-token"] !== TOKEN) return Response.json({}, { status: 401 });
        if (!this.subscribed) return Response.json({}, { status: 402 });
        return Response.json({ generatedAt: Math.floor(Date.now() / 1000), refresh: 90, city: { vehicles: [this.count("GET")] }, ...(url.includes("weather") && { weather: { neighborhoods: [] } }) });
      default:
        this.paired = false;
        return Response.json({ paired: false });
    }
  }) as unknown as typeof fetch;
  count(part: string): number {
    return this.asked.filter((a) => a.includes(part)).length;
  }
}

function memory(start: Record<string, string> = {}): BoardStore & { data: Map<string, string> } {
  const data = new Map(Object.entries(start));
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
}

describe("Metro Board on the screen", () => {
  let server: Server, board: Board, states: BoardState<City>[], page: EventTarget & { hidden: boolean }, connection: EventTarget, clock: ServerClock;
  const open = (store: BoardStore | null = memory({ [BOARD_KEY]: TOKEN })) => {
    board = startBoard<City>({ kind: "tv", store, fetch: server.fetch, onState: (s) => states.push(s), visibility: page, connection, clock });
  };
  const now = () => states.at(-1)!;
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const hide = (hidden: boolean) => {
    page.hidden = hidden;
    page.dispatchEvent(new Event("visibilitychange"));
  };
  /** A screen that was paired before. */
  const live = async () => {
    server.paired = true;
    open();
    await pass(0);
    expect(now()).toMatchObject({ is: "live", stale: false });
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2027-01-04T08:00:00-08:00") });
    server = new Server();
    states = [];
    page = Object.assign(new EventTarget(), { hidden: false });
    connection = new EventTarget();
    clock = new ServerClock();
  });
  afterEach(() => {
    board.stop();
    vi.useRealTimers();
  });

  it("shows a code, then the map once it is confirmed, and remembers it", async () => {
    const store = memory();
    open(store);
    await pass(0);
    expect(now()).toMatchObject({ is: "code", code: "000001" });
    await pass(20_000);
    expect(now().is).toBe("code");
    server.confirmed = true;
    await pass(15_000);
    expect(now()).toEqual({ is: "live", city: { vehicles: [1] }, stale: false });
    expect(store.data.get(BOARD_KEY)).toBe(TOKEN);
    expect(server.init.credentials).toBe("omit");
    expect(server.asked.join()).not.toContain(TOKEN);

    board.stop();
    open(store);
    await pass(0);
    expect(server.count("/pair")).toBe(1);
    expect(now().is).toBe("live");
  });

  it("shows a new code when one runs out, and rests after a few until someone touches it", async () => {
    open(null);
    await pass(600_000 + 15_000);
    expect(now()).toMatchObject({ is: "code", code: "000002" });
    await pass(12 * HOUR);
    expect(server.count("/pair")).toBe(CODES);
    expect(now()).toEqual({ is: "resting" });
    expect(server.asked.length).toBeLessThan(200);
    board.touch();
    await pass(0);
    expect(now()).toMatchObject({ is: "code", code: "000004" });
    // A touch at any other time changes nothing.
    board.touch();
    await pass(0);
    expect(server.count("/pair")).toBe(4);
  });

  it("still works where nothing can be stored, and ignores what isn't a session", async () => {
    const no = () => {
      throw new Error("SecurityError");
    };
    open({ getItem: no, setItem: no, removeItem: no });
    await pass(0);
    server.confirmed = true;
    await pass(5_000);
    expect(now().is).toBe("live");
    board.stop();
    open(memory({ [BOARD_KEY]: "undefined" }));
    await pass(0);
    expect(now().is).toBe("code");
  });

  it("reads at the server's pace: under 1,000 times a day, and under 330 in eight hours", async () => {
    await live();
    await pass(8 * HOUR);
    expect(server.asked.length).toBeGreaterThan(300);
    expect(server.asked.length).toBeLessThan(330);
    await pass(16 * HOUR);
    expect(server.asked.length).toBeLessThan(1_000);
    expect(now()).toMatchObject({ is: "live", stale: false });
  });

  it("keeps the map through an outage, says when it is too old, and is back within a minute", async () => {
    await live();
    server.down = "network";
    await pass(4 * 60_000);
    expect(now()).toMatchObject({ is: "live", stale: false });
    await pass(60_000);
    expect(now()).toMatchObject({ is: "live", stale: true });
    await pass(HOUR);
    server.down = null;
    await pass(30_000);
    expect(now()).toMatchObject({ is: "live", stale: false });
    // At once when the browser says that the connection is back.
    server.down = "network";
    await pass(100_000);
    server.down = null;
    const before = server.asked.length;
    connection.dispatchEvent(new Event("online"));
    await pass(0);
    expect(server.asked).toHaveLength(before + 1);
  });

  it("gives up on an answer that never comes", async () => {
    await live();
    server.down = "silent";
    await pass(90_000 + 20_000);
    server.down = null;
    await pass(30_000);
    expect(server.count("GET")).toBe(3);
    expect(now()).toMatchObject({ is: "live", stale: false });
  });

  it("asks a server in trouble less and less often", async () => {
    server.down = 503;
    open(null);
    await pass(0);
    expect(now()).toEqual({ is: "unreachable" });
    await pass(HOUR);
    expect(server.asked.length).toBeLessThan(18);
    server.down = null;
    await pass(300_000);
    expect(now().is).toBe("code");
  });

  it("stops without a subscription, and carries on by itself once there is one again", async () => {
    await live();
    server.subscribed = false;
    await pass(90_000);
    expect(now()).toEqual({ is: "ended" });
    const before = server.asked.length;
    await pass(HOUR);
    expect(server.asked.length - before).toBe(6);
    expect(now()).toEqual({ is: "ended" });
    server.subscribed = true;
    await pass(600_000);
    expect(now().is).toBe("live");
  });

  it("says so when it was removed in the account, and waits for a touch", async () => {
    const store = memory({ [BOARD_KEY]: TOKEN });
    server.paired = true;
    open(store);
    await pass(0);
    server.paired = false;
    await pass(90_000);
    expect(now()).toEqual({ is: "disconnected" });
    expect(store.data.size).toBe(0);
    await pass(HOUR);
    expect(server.count("/pair")).toBe(0);
    board.touch();
    await pass(0);
    expect(now().is).toBe("code");
  });

  it("counts a code down, and swaps it for another when asked", async () => {
    open(null);
    await pass(60_000);
    const first = now();
    expect(first.is === "code" && Math.round(first.left())).toBe(540);
    board.renew();
    // The first works until there is another.
    expect(now()).toMatchObject({ is: "code", code: "000001" });
    await pass(0);
    const second = now();
    expect(second).toMatchObject({ is: "code", code: "000002" });
    expect(second.is === "code" && Math.round(second.left())).toBe(600);
    server.confirmed = true;
    await pass(5_000);
    expect(now().is).toBe("live");
    // A screen that is paired has no code to swap.
    board.renew();
    expect(now().is).toBe("live");
  });

  it("keeps the code it has when it can't get another", async () => {
    open(null);
    await pass(0);
    for (const down of [429, 503, "network"] as const) {
      server.down = down;
      board.renew();
      await pass(0);
      expect(now()).toMatchObject({ is: "code", code: "000001" });
      expect(now()).toMatchObject({ not: down === 429 ? "most" : "failed" });
      server.down = null;
      // Said for a while, and then the code stands alone again.
      await pass(50_000);
      expect("not" in now()).toBe(false);
    }
    expect(server.count("/pair")).toBe(4);
    server.confirmed = true;
    await pass(15_000);
    expect(now().is).toBe("live");
  });

  it("says so when its address has too many codes, and a press tries again at once", async () => {
    server.down = 429;
    open(null);
    await pass(HOUR);
    expect(now()).toEqual({ is: "unreachable", most: true });
    server.down = null;
    board.renew();
    await pass(0);
    expect(now().is).toBe("code");
  });

  it("asks for the forecast every 15 minutes, only while it shows", async () => {
    let shown = false;
    server.paired = true;
    board = startBoard<City>({ kind: "tv", store: memory({ [BOARD_KEY]: TOKEN }), fetch: server.fetch, onState: (s) => states.push(s), visibility: page, connection, clock, weather: () => shown });
    await pass(HOUR);
    expect(server.count("weather")).toBe(0);
    expect(now()).not.toHaveProperty("weather");
    shown = true;
    await pass(HOUR);
    expect(server.count("weather")).toBe(4);
    expect(now()).toMatchObject({ weather: { neighborhoods: [] } });
  });

  it("asks nothing while hidden, and reads at once when it is back after a while", async () => {
    await live();
    hide(true);
    await pass(HOUR);
    expect(server.asked).toHaveLength(1);
    expect(now()).toMatchObject({ stale: true });
    hide(false);
    await pass(0);
    expect(server.asked).toHaveLength(2);
    expect(now()).toMatchObject({ stale: false });
    // A short look away costs nothing.
    hide(true);
    await pass(5_000);
    hide(false);
    await pass(84_000);
    expect(server.asked).toHaveLength(2);
    await pass(1_000);
    expect(server.asked).toHaveLength(3);
  });

  it("carries on when the device's clock is changed", async () => {
    await live();
    vi.setSystemTime(Date.now() - 24 * HOUR);
    await pass(90_000);
    expect(server.asked).toHaveLength(2);
  });

  it("takes down a code that ran out, also when it can't get another", async () => {
    for (const down of ["network", 503] as const) {
      server.down = null;
      open(null);
      await pass(595_000);
      expect(now().is).toBe("code");
      server.down = down;
      await pass(10_000);
      expect(now().is).not.toBe("code");
      await pass(HOUR);
      expect(now()).toEqual({ is: "unreachable" });
      board.stop();
    }
  });

  it("calls an old map old as soon as the device wakes, and reads again without being told that it slept", async () => {
    await live();
    await pass(10_000);
    server.down = "network";
    // The steady clock stands still meanwhile, and so do the timers.
    vi.setSystemTime(Date.now() + 8 * HOUR);
    await pass(5_000);
    expect(now()).toMatchObject({ is: "live", stale: true });
    expect(server.asked).toHaveLength(2);
    server.down = null;
    await pass(30_000);
    expect(now()).toMatchObject({ is: "live", stale: false });
  });

  it("reads once when a page is back after the device slept, and not again a moment later", async () => {
    await live();
    hide(true);
    vi.setSystemTime(Date.now() + 8 * HOUR);
    hide(false);
    await pass(10_000);
    expect(server.asked).toHaveLength(2);
  });

  it("doesn't take an answer from before it slept for a new one", async () => {
    await live();
    server.slow = 4_000;
    await pass(91_000);
    vi.setSystemTime(Date.now() + 8 * HOUR);
    await pass(3_000);
    expect(now()).toMatchObject({ is: "live", stale: true });
    await pass(4_000);
    expect(now()).toMatchObject({ is: "live", stale: false });
    expect(server.asked).toHaveLength(3);
  });

  it("shows a code again that still works, when the clock was set forward", async () => {
    open(null);
    await pass(10_000);
    const ahead = HOUR;
    vi.setSystemTime(Date.now() + ahead);
    server.codeUntil += ahead;
    await pass(20_000);
    expect(now()).toMatchObject({ is: "code", code: "000001" });
    await pass(60_000);
    expect(server.count("/pair")).toBe(1);
  });

  it("doesn't ask without end where a session can't be removed", async () => {
    open({ ...memory({ [BOARD_KEY]: TOKEN }), removeItem: () => { throw new Error("SecurityError"); } });
    await pass(1_000);
    expect(now().is).toBe("disconnected");
    expect(server.asked).toHaveLength(1);
  });

  it("hears a touch in the moment it starts to rest", async () => {
    board = startBoard<City>({ kind: "tv", store: null, fetch: server.fetch, visibility: page, connection, clock, onState: (s) => {
      states.push(s);
      if (s.is === "resting") board.touch();
    } });
    await pass(CODES * 615_000);
    expect(server.count("/pair")).toBe(CODES + 1);
    expect(now().is).toBe("code");
  });

  it("can be unpaired on the screen, also in the middle of a read", async () => {
    const store = memory({ [BOARD_KEY]: TOKEN });
    server.paired = true;
    open(store);
    await pass(0);
    server.down = "silent";
    await pass(90_000);
    server.down = null;
    board.unpair();
    await pass(HOUR);
    expect(now()).toEqual({ is: "disconnected" });
    expect(server.paired).toBe(false);
    expect(server.asked).toHaveLength(3);
    expect(store.data.size).toBe(0);
    board.touch();
    await pass(0);
    expect(now().is).toBe("code");
  });

  it("does nothing more once stopped", async () => {
    await live();
    board.stop();
    const before = states.length;
    connection.dispatchEvent(new Event("online"));
    await pass(HOUR);
    expect(server.asked).toHaveLength(1);
    expect(states).toHaveLength(before);
  });
});
