// Metro Board on the screen itself: gets a code, waits until a subscriber confirms it, then reads the map's
// data at the pace the server sets, for as long as it is left on. It draws nothing: a page shows the state
// it is given and passes on a touch (web/src/board/). The server's side is worker/src/board.ts.
import { type ServerClock, clock as defaultClock } from "./clock";
import type { Visibility } from "./client";
import type { CityContext } from "../../../shared/src/city-weather";

export type BoardState<City> =
  | { is: "starting" }
  /** To be typed in by the subscriber. A new one follows when it runs out. */
  | { is: "code"; code: string;
    /** Seconds that it can still be typed in. */
    left: () => number;
    /** A new one was asked for and didn't come: this address has as many as it can have for now, or something else. */
    not?: "most" | "failed" }
  /** Nobody used the codes. `touch` asks for a new one. */
  | { is: "resting" }
  /** It was unpaired here, or removed in the account. `touch` asks for a code. */
  | { is: "disconnected" }
  /** `stale`: too long since the last good read for its times to be counted down. */
  | { is: "live"; city: City; stale: boolean; weather?: CityContext }
  /** The subscription has ended. It carries on by itself once there is one again. */
  | { is: "ended" }
  /** Nothing to show, and it keeps trying. */
  | { is: "unreachable"; most?: true };

/** Where the session is kept: localStorage, or null where the browser has none. */
export interface BoardStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface BoardOptions<City> {
  kind: "tv" | "tablet" | "computer" | "phone";
  onState: (state: BoardState<City>) => void;
  store: BoardStore | null;
  fetch?: typeof fetch;
  clock?: ServerClock;
  visibility?: Visibility;
  /** The window, which says when the connection is back. */
  connection?: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  /** Whether the screen shows the forecast, which comes with a read now and then. */
  weather?: () => boolean;
}

export interface Board {
  /** Someone touched the screen or pressed a key. */
  touch(): void;
  /** Another code in place of the one on the screen, which works until then. */
  renew(): void;
  /** Asks again at once. */
  retry(): void;
  /** Whether it has a session, also one that can't be used right now. */
  paired(): boolean;
  unpair(): void;
  stop(): void;
}

export const BOARD_KEY = "tiny-transit:board";
const PATH = "/api/board";
/** Codes shown one after another before it rests, so that a screen nobody is at doesn't ask all day. */
export const CODES = 3;
/** Reads that may fail in a row before what is shown counts as stale. */
export const MISSES = 3;
/** Seconds until it tries again: without a connection, after an error (twice as long each time, up to the most) and without a subscription. */
export const OFFLINE = 30;
const ERROR = 30;
const MOST_WAIT = 300;
const ENDED = 600;
/** Seconds that it says that no new code came. */
const TOLD = 30;
const TIMEOUT = 20;
/** Seconds between two asks for the forecast, which the server itself looks up every 15 minutes. */
export const WEATHER = 900;

/** A screen that was off or behind another window for this long reads again at once. */
const AWAY = 30;
/** Seconds between looks at whether the code or the map on the screen is too old, or the device slept. */
const LOOK = 5;

/** The server's own wait, kept within reason in case it is missing or wrong. */
const within = (seconds: unknown, least: number, usual: number) => (typeof seconds === "number" && seconds > 0 ? Math.min(MOST_WAIT, Math.max(least, seconds)) : usual);

export function startBoard<City extends { vehicles: unknown[] }>(opts: BoardOptions<City>): Board {
  const { store, onState } = opts;
  const ask = opts.fetch ?? ((url, init) => fetch(url, init));
  const clock = opts.clock ?? defaultClock;
  const vis = opts.visibility ?? document;
  const connection = opts.connection ?? window;

  let token = load();
  /** The screen's half of the pairing. It opens the session once the code is confirmed, and is only kept here. */
  let key: string | null = null;
  let code = "";
  /** Asked for another code while this one still works. */
  let renewing = false;
  let codes = 0;
  let errors = 0;
  let state: BoardState<City> = { is: "starting" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** When the next request is due. Null while none is. */
  let due: number | null = performance.now();
  /** By both clocks: one can stand still while the device sleeps, and the other can be changed. */
  const mark = () => ({ steady: performance.now(), wall: Date.now() });
  const since = (then: { steady: number; wall: number }) => Math.max(performance.now() - then.steady, Date.now() - then.wall) / 1000;
  /** When the last request ended, when it last looked, and until when the code or the map on the screen is good. */
  let last = mark();
  let asked = mark();
  let looked = mark();
  let good = { from: mark(), seconds: 0 };
  /** When it last said that no new code came. */
  let told = mark();
  let weather: { context: CityContext; asked: ReturnType<typeof mark> } | undefined;
  let request: AbortController | null = null;
  let stopped = false;

  function load(): string | null {
    try {
      const value = store?.getItem(BOARD_KEY) ?? "";
      return /^[\w-]{43}$/.test(value) ? value : null;
    } catch {
      return null;
    }
  }
  /** A browser that can't keep it shows the map until the page is closed, and then has to be paired again. */
  function keep(value: string): void {
    token = value;
    try {
      store?.setItem(BOARD_KEY, value);
    } catch {}
  }
  function forget(): void {
    const old = token;
    token = key = null;
    try {
      // Another tab may have been paired again meanwhile.
      if (store?.getItem(BOARD_KEY) === old) store?.removeItem(BOARD_KEY);
    } catch {}
  }

  function show(next: BoardState<City>): void {
    state = next;
    onState(next);
  }
  function showCode(not?: "most" | "failed"): void {
    told = mark();
    show({ is: "code", code, left: () => Math.max(0, good.seconds - since(good.from)), ...(not && { not }) });
  }
  async function call(method: string, path: string, signal: AbortSignal | null, headers: Record<string, string>, body?: string): Promise<Response> {
    const r = await ask(PATH + path, { method, headers, signal, cache: "no-store", credentials: "omit", ...(body === undefined ? {} : { body }) });
    signal?.throwIfAborted();
    return r;
  }

  /** Does the one thing there is to do now. Returns the seconds until the next, or null to wait for a touch. */
  async function step(signal: AbortSignal): Promise<number | null> {
    if (token) return read(token, signal);
    if (key && !renewing) return trade(key, signal);
    if (codes >= CODES && !key) {
      due = null;
      show({ is: "resting" });
      return null;
    }
    const r = await call("POST", "/pair", signal, { "content-type": "application/json" }, JSON.stringify({ kind: opts.kind }));
    if (r.status !== 201 && key) {
      renewing = false;
      // The one on the screen goes on.
      if (state.is === "code") showCode(r.status === 429 ? "most" : "failed");
      return 5;
    }
    if (r.status !== 201) return failed(r.status === 429);
    const made = (await r.json()) as { code: string; key: string; lasts?: number; ask?: number };
    signal.throwIfAborted();
    if (typeof made.code !== "string" || typeof made.key !== "string") return failed();
    codes++;
    errors = 0;
    renewing = false;
    key = made.key;
    code = made.code;
    good = { from: asked, seconds: made.lasts ?? 600 };
    showCode();
    return within(made.ask, 5, 5);
  }

  async function trade(own: string, signal: AbortSignal): Promise<number | null> {
    const r = await call("POST", "/session", signal, { "board-key": own });
    if (r.status === 410) {
      key = null;
      show({ is: "starting" });
      return 0;
    }
    if (r.status !== 201 && r.status !== 202) return failed();
    const answer = (await r.json()) as { token?: string; lasts?: number; ask?: number };
    signal.throwIfAborted();
    errors = 0;
    if (r.status === 202) {
      if (answer.lasts !== undefined) good = { from: asked, seconds: answer.lasts };
      // It was taken down too early, as when the device's clock was set forward.
      if (state.is !== "code" || (state.not && since(told) >= TOLD)) showCode();
      return within(answer.ask, 5, 15);
    }
    if (typeof answer.token !== "string") return failed();
    keep(answer.token);
    key = null;
    codes = 0;
    return 0;
  }

  async function read(own: string, signal: AbortSignal): Promise<number | null> {
    const forecast = !!opts.weather?.() && (!weather || since(weather.asked) >= WEATHER);
    const r = await call("GET", forecast ? "?weather=1" : "", signal, { "board-token": own });
    // Removed in the account, or not on for 30 days.
    if (r.status === 401) {
      forget();
      // Not the same one again, where the browser wouldn't remove it.
      const other = load();
      if (other !== own && other) {
        token = other;
        return 0;
      }
      due = null;
      show({ is: "disconnected" });
      return null;
    }
    if (r.status === 402) {
      errors = 0;
      show({ is: "ended" });
      return ENDED;
    }
    if (!r.ok) return failed();
    const answer = (await r.json()) as { generatedAt: number; refresh?: number; city?: City; weather?: CityContext };
    signal.throwIfAborted();
    if (typeof answer.generatedAt !== "number" || !Array.isArray(answer.city?.vehicles)) return failed();
    errors = 0;
    clock.sync(answer.generatedAt);
    const wait = within(answer.refresh, 30, 90);
    good = { from: asked, seconds: MISSES * wait + TIMEOUT };
    if (Array.isArray(answer.weather?.neighborhoods)) weather = { context: answer.weather, asked };
    show({ is: "live", city: answer.city, stale: since(good.from) >= good.seconds, ...(weather && { weather: weather.context }) });
    return wait;
  }

  /** The server answered, but not with what was asked for. What is on the screen stays. */
  function failed(most = false): number {
    if (state.is === "starting") show({ is: "unreachable", ...(most && { most }) });
    return Math.min(MOST_WAIT, ERROR * 2 ** errors++);
  }

  async function run(): Promise<void> {
    clearTimeout(timer);
    if (stopped || vis.hidden || request || due === null) return;
    const left = due - performance.now();
    if (left > 0) return void (timer = setTimeout(run, left));
    const mine = (request = new AbortController());
    asked = mark();
    const timeout = setTimeout(() => mine.abort(), TIMEOUT * 1000);
    let wait: number | null;
    try {
      wait = await step(mine.signal);
    } catch {
      wait = OFFLINE;
      if (request === mine && state.is === "starting") show({ is: "unreachable" });
      if (request === mine && renewing && state.is === "code") showCode("failed");
      if (request === mine) renewing = false;
    }
    clearTimeout(timeout);
    // Stopped or unpaired meanwhile.
    if (request !== mine) return;
    request = null;
    last = mark();
    // It slept in the middle, and the answer is from before.
    if (wait !== null && since(asked) >= AWAY) wait = 0;
    // Nothing is due while it rests, unless it was touched meanwhile.
    if (wait !== null) due = last.steady + wait * 1000;
    void run();
  }

  const now = () => {
    if (due !== null) due = performance.now();
    void run();
  };
  /** Takes down a code that ran out, and says when the map is too old to count down from. */
  function checkAge(): void {
    if (since(good.from) < good.seconds) return;
    if (state.is === "code") show({ is: "starting" });
    if (state.is === "live" && !state.stale) show({ ...state, stale: true });
  }
  const onVisible = () => {
    if (vis.hidden) return clearTimeout(timer);
    looked = mark();
    checkAge();
    return since(last) >= AWAY ? now() : void run();
  };
  const look = setInterval(() => {
    const slept = since(looked) >= AWAY;
    looked = mark();
    checkAge();
    // A TV can sleep without saying so.
    if (slept && !vis.hidden) now();
  }, LOOK * 1000);
  /** Ends the request under way, whose answer no longer counts. */
  function drop(): void {
    const old = request;
    request = null;
    old?.abort();
  }
  function anew(): void {
    codes = errors = 0;
    due = performance.now();
    show({ is: "starting" });
    void run();
  }
  vis.addEventListener("visibilitychange", onVisible);
  connection.addEventListener("online", now);
  void run();

  return {
    touch() {
      if ((state.is === "resting" || state.is === "disconnected") && !stopped) anew();
    },
    renew() {
      if (token || stopped) return;
      if (!key || state.is !== "code") {
        key = null;
        drop();
        return anew();
      }
      drop();
      if (state.not) showCode();
      renewing = true;
      codes = 0;
      now();
    },
    retry: now,
    paired: () => token !== null,
    unpair() {
      if (stopped) return;
      drop();
      clearTimeout(timer);
      // Should this not get through, the screen stays in the account's list, where it can be removed.
      if (token) call("DELETE", "", null, { "board-token": token }).catch(() => {});
      forget();
      due = null;
      show({ is: "disconnected" });
    },
    stop() {
      stopped = true;
      drop();
      clearTimeout(timer);
      clearInterval(look);
      vis.removeEventListener("visibilitychange", onVisible);
      connection.removeEventListener("online", now);
    },
  };
}
