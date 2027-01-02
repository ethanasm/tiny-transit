// The map's data for a display that is signed in itself, in the same states as a paired one (data/board.ts).
import type { CityContext } from "@tms/shared/city-weather";
import { ClosedError, liveFetch } from "../data/access";
import { type BoardState, MISSES, OFFLINE, WEATHER } from "../data/board";
import { clock } from "../data/clock";

/** Seconds between reads: 640 in eight hours. */
export const EVERY = 45;

export interface Own { retry(): void; stop(): void }

export function watchOwn<City extends { vehicles: unknown[] }>(onState: (state: BoardState<City>) => void, wantsWeather: () => boolean): Own {
  let timer: ReturnType<typeof setTimeout> | undefined, aging: ReturnType<typeof setTimeout> | undefined;
  let asking = false, stopped = false;
  let weather: CityContext | undefined, weatherAt = -Infinity, readAt = -Infinity;
  let live: Extract<BoardState<City>, { is: "live" }> | undefined;
  const get = async (url: string) => {
    const res = await liveFetch(url, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res;
  };
  const show = (state: BoardState<City>) => { if (!stopped) onState(state); };
  const age = () => {
    clearTimeout(aging);
    if (!live || live.stale) return;
    const left = MISSES * EVERY * 1000 + 20_000 - (Date.now() - readAt);
    if (left > 0) aging = setTimeout(age, left);
    else show(live = { ...live, stale: true });
  };

  async function forecast() {
    if (!wantsWeather() || Date.now() - weatherAt < WEATHER * 1000) return;
    weatherAt = Date.now();
    weather = await (await get("/api/city-context")).json() as CityContext;
    if (live) show(live = { ...live, weather });
  }
  async function read() {
    clearTimeout(timer);
    if (asking || stopped || document.hidden) return;
    asking = true;
    let wait = EVERY;
    try {
      const res = await get("/api/sf-vehicles?buses=1"), sent = Date.parse(res.headers.get("date") ?? "");
      const city = await res.json() as City;
      if (!Array.isArray(city.vehicles)) throw new Error("no vehicles");
      if (sent) clock.sync(sent / 1000);
      readAt = Date.now();
      show(live = { is: "live", city, stale: false, ...(weather && { weather }) });
      age();
      // The departures don't wait for it.
      forecast().catch(() => { weatherAt = -Infinity; });
    } catch (error) {
      if (error instanceof ClosedError) {
        stop();
        return onState({ is: "ended" });
      }
      wait = OFFLINE;
      if (!live) show({ is: "unreachable" });
    } finally {
      asking = false;
    }
    if (!stopped && !document.hidden) timer = setTimeout(read, wait * 1000);
  }
  const seen = () => {
    if (document.hidden) return clearTimeout(timer);
    age();
    void read();
  };
  const now = () => void read();
  function stop() {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(aging);
    document.removeEventListener("visibilitychange", seen);
    removeEventListener("online", now);
  }
  document.addEventListener("visibilitychange", seen);
  addEventListener("online", now);
  void read();
  return { retry: now, stop };
}
