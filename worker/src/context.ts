// The weather by neighborhood, from the National Weather Service's forecast grid. It is asked only while
// someone uses it, every 15 minutes at most, and everyone shares the answer. It is kept in a row of its own,
// so it can't make the poller's state too big to save.
import type { CityContext, NeighborhoodWeather, WeatherHour } from "../../shared/src/city-weather";

const GRID = "https://api.weather.gov/gridpoints/MTR";
/** They ask every app to name itself. This has no contact details, though Cloudflare adds the site's domain to every request a Worker makes. */
const USER_AGENT = "transit-map/1.0";

/**
 * One for each square of the forecast that we use, since two in one square would always show the same.
 * The squares are from api.weather.gov/points, and each answer is checked for still covering its neighborhood.
 */
export const NEIGHBORHOODS = [
  { id: "downtown", name: "Downtown", lat: 37.7914, lon: -122.3996, cell: "86,106" },
  { id: "marina", name: "Marina", lat: 37.8021, lon: -122.4369, cell: "84,106" },
  { id: "presidio", name: "Presidio", lat: 37.799, lon: -122.466, cell: "83,107" },
  { id: "richmond", name: "Richmond", lat: 37.779, lon: -122.493, cell: "82,106" },
  { id: "mission", name: "Mission", lat: 37.7599, lon: -122.4185, cell: "85,105" },
  { id: "castro", name: "Castro", lat: 37.762, lon: -122.435, cell: "84,105" },
  { id: "inner-sunset", name: "Inner Sunset", lat: 37.7637, lon: -122.466, cell: "83,105" },
  { id: "sunset", name: "Sunset", lat: 37.7553, lon: -122.497, cell: "82,105" },
  { id: "west-portal", name: "West Portal", lat: 37.7405, lon: -122.466, cell: "83,104" },
  { id: "lake-merced", name: "Lake Merced", lat: 37.718, lon: -122.479, cell: "82,103" },
  { id: "excelsior", name: "Excelsior", lat: 37.724, lon: -122.429, cell: "84,103" },
  { id: "bayview", name: "Bayview", lat: 37.73, lon: -122.393, cell: "85,103" },
] as const;

const HOUR = 3600;
const EVERY = 900;
/** Seconds that a forecast stands after we last checked it, and after it was made. They make a new one several times a day. */
const LASTS = 3 * HOUR;
const ISSUE_LASTS = 24 * HOUR;
/** Seconds that their clock may be ahead of ours. */
const AHEAD = 60;
/** Hours kept, so that one that stays the same all day doesn't run out, and hours sent. */
const KEPT = 36;
const SENT = 6;
/** Few enough to leave room for the transit feeds: a Durable Object opens six connections at most. */
const AT_ONCE = 2;
const TIMEOUT_MS = 10_000;
const MOST_BYTES = 1_000_000;
/** The longest that we stay away when they ask us to. */
const LONGEST_PAUSE = 24 * HOUR;
/** How long a rider waits when a neighborhood has no forecast to show. */
const WAIT_MS = 2_000;
/** Tries in a row that failed, after about 15 minutes of them, at which the source counts as failing. */
const FAILING = 5;
const IDLE_AFTER = 1800;

interface Held {
  issued: number;
  checked: number;
  /** Their Last-Modified, to be told when nothing has changed. */
  modified: string | null;
  hours: WeatherHour[];
}
/** By neighborhood and square (`keyOf`), so that a square given to another neighborhood starts afresh. */
export interface WeatherState {
  held: Record<string, Held>;
  /** When to ask for each square again, and how many tries have failed since a good one. */
  due: Record<string, number>;
  fails: Record<string, number>;
  /** Squares that have moved, and that somebody has been told about. */
  moved: Record<string, true>;
  /** Until when they told us to stay away. */
  paused: number;
  tried: number | null;
}
export interface WeatherStore {
  load(): WeatherState | null;
  save(state: WeatherState): void;
}
export interface WeatherHealth {
  /** failing: at least one neighborhood has had no good answer for about 15 minutes, or has no forecast while we are told to stay away. */
  status: "ok" | "failing" | "idle";
  lastGood: number | null;
  /** How many neighborhoods have a forecast to show, of `of`. */
  known: number;
  of: number;
}

/** Why an answer can't be used. These are our own words, so they are safe to log. */
class Unusable extends Error {}

type Layer = { uom?: string; values?: { validTime: string; value: unknown }[] };
type Span = { from: number; to: number; value: unknown };

/** Such as "2027-01-01T14:00:00+00:00/P1DT6H". */
export function span(validTime: string): { from: number; to: number } | null {
  const [start = "", length = ""] = validTime.split("/");
  const from = Date.parse(start) / 1000, d = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(length);
  const seconds = d ? Number(d[1] ?? 0) * 24 * HOUR + Number(d[2] ?? 0) * HOUR + Number(d[3] ?? 0) * 60 : 0;
  return Number.isFinite(from) && seconds > 0 ? { from, to: from + seconds } : null;
}

const spans = (layer: Layer | undefined): Span[] => (Array.isArray(layer?.values) ? layer.values : []).flatMap((v) => {
  const s = span(String(v?.validTime));
  return s ? [{ ...s, value: v.value }] : [];
});

/** Reads one layer by the hour, in the unit we send. A unit we don't know gives nothing, never a wrong number. */
function numbers(layer: Layer | undefined, units: Record<string, (n: number) => number>, least: number, most: number): (at: number) => number | null {
  const convert = Object.hasOwn(units, layer?.uom ?? "") ? units[layer!.uom!]! : null, all = convert ? spans(layer) : [];
  return (at) => {
    const value = all.find((s) => s.from <= at && at < s.to)?.value;
    if (typeof value !== "number") return null;
    // Adding 0 makes -0, which a light wind could round to, a plain 0.
    const n = Math.round(convert!(value)) + 0;
    return n >= least && n <= most ? n : null;
  };
}

const same = (n: number) => n;

function fogs(layer: Layer | undefined): (at: number) => boolean | null {
  const all = spans(layer);
  return (at) => {
    const value = all.find((s) => s.from <= at && at < s.to)?.value;
    return Array.isArray(value) ? value.some((w: { weather?: unknown } | null) => /fog/.test(String(w?.weather))) : null;
  };
}

function covers(ring: unknown, lat: number, lon: number): boolean {
  if (!Array.isArray(ring)) return false;
  let hit = false, [a, b] = ring.at(-1) as [number, number];
  for (const [x, y] of ring as [number, number][]) {
    if (b > lat !== y > lat && lon < ((a - x) * (lat - y)) / (b - y) + x) hit = !hit;
    [a, b] = [x, y];
  }
  return hit;
}

/** One square's forecast, from the hour that `now` is in. */
export function forecastOf(body: string, place: { lat: number; lon: number }, now: number): { issued: number; hours: WeatherHour[] } {
  const grid = JSON.parse(body) as { geometry?: { coordinates?: unknown[] }; properties?: Record<string, Layer> & { updateTime?: unknown } } | null;
  const p = grid?.properties;
  if (!p) throw new Unusable("unexpected answer");
  // They may redraw the grid, and then this square would be somewhere else.
  if (!covers(grid.geometry?.coordinates?.[0], place.lat, place.lon)) throw new Unusable("square moved");
  const issued = Date.parse(String(p.updateTime)) / 1000;
  if (!Number.isFinite(issued)) throw new Unusable("no issue time");
  if (issued > now + AHEAD) throw new Unusable("from the future");
  if (now - issued >= ISSUE_LASTS) throw new Unusable("too old");
  const temperature = numbers(p.temperature, { "wmoUnit:degC": (c) => c * 1.8 + 32, "wmoUnit:degF": same }, 10, 120);
  const wind = numbers(p.windSpeed, { "wmoUnit:km_h-1": (k) => k / 1.609344 }, 0, 120);
  const windFrom = numbers(p.windDirection, { "wmoUnit:degree_(angle)": (d) => d % 360 }, 0, 360);
  const sky = numbers(p.skyCover, { "wmoUnit:percent": same }, 0, 100);
  const humidity = numbers(p.relativeHumidity, { "wmoUnit:percent": same }, 0, 100);
  const visibility = (() => {
    const metres = numbers(p.visibility, { "wmoUnit:m": same }, 0, 200_000);
    return (at: number) => { const m = metres(at); return m === null ? null : Math.round(m / 160.9344) / 10; };
  })();
  const fog = fogs(p.weather);
  const first = Math.floor(now / HOUR) * HOUR;
  const hours = Array.from({ length: KEPT }, (_, i): WeatherHour => {
    const from = first + i * HOUR;
    return { from, to: from + HOUR, temperature: temperature(from), wind: wind(from), windFrom: windFrom(from), sky: sky(from), humidity: humidity(from), visibility: visibility(from), fog: fog(from) };
  });
  if (hours[0]!.temperature === null) throw new Unusable("no temperature");
  return { issued, hours };
}

export interface WeatherDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  store: WeatherStore;
  log: (line: string) => void;
}

type Place = (typeof NEIGHBORHOODS)[number];
const keyOf = (n: Place) => `${n.id}:${n.cell}`;
const KEYS = new Set(NEIGHBORHOODS.map(keyOf));
const inUse = <T>(all: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(all).filter(([key]) => KEYS.has(key)));

export class CityWeather {
  private state: WeatherState | null = null;
  private running: { places: readonly Place[]; done: Promise<void> } | null = null;

  constructor(private readonly deps: WeatherDeps) {}

  async context(now: number): Promise<CityContext> {
    const state = this.load();
    if (!this.running && now >= state.paused) {
      const due = NEIGHBORHOODS.filter((n) => now >= (state.due[keyOf(n)] ?? 0));
      if (due.length) {
        state.tried = now;
        const done = this.round(state, due, now).finally(() => (this.running = null));
        this.running = { places: due, done };
      }
    }
    // Nobody is held up for a newer forecast while the one we have will do.
    const running = this.running;
    if (running && running.places.some((n) => !this.usable(state, n, now))) {
      let timer!: ReturnType<typeof setTimeout>;
      await Promise.race([running.done, new Promise<void>((done) => (timer = setTimeout(done, WAIT_MS)))]);
      clearTimeout(timer);
    }
    const neighborhoods = NEIGHBORHOODS.map((n): NeighborhoodWeather => {
      const { id, name, lat, lon } = n, held = state.held[keyOf(n)];
      const hours = this.usable(state, n, now) ? held!.hours.filter((h) => h.to > now).slice(0, SENT) : [];
      return { id, name, lat, lon, issued: held?.issued ?? null, checked: held?.checked ?? null, expires: held ? expires(held) : null, hours };
    });
    return { generatedAt: now, source: "National Weather Service", neighborhoods };
  }

  /** It never asks the Weather Service, so an uptime check doesn't keep that going. */
  health(now: number): WeatherHealth {
    const state = this.load();
    const idle = state.tried === null || now - state.tried > IDLE_AFTER;
    const checked = Object.values(state.held).map((h) => h.checked);
    const known = NEIGHBORHOODS.filter((n) => this.usable(state, n, now)).length;
    // While we are told to stay away nothing is tried, however many people ask.
    const shutOut = now < state.paused && known < NEIGHBORHOODS.length;
    return {
      status: shutOut ? "failing" : idle ? "idle" : Object.values(state.fails).some((n) => n >= FAILING) ? "failing" : "ok",
      lastGood: checked.length ? Math.max(...checked) : null,
      known,
      of: NEIGHBORHOODS.length,
    };
  }

  private usable(state: WeatherState, n: Place, now: number): boolean {
    const held = state.held[keyOf(n)];
    return held !== undefined && now < expires(held) && held.hours.some((h) => h.to > now);
  }

  private load(): WeatherState {
    if (this.state) return this.state;
    let saved: WeatherState | null = null;
    try {
      saved = this.deps.store.load();
    } catch (err) {
      this.failed("weather_load_failed", err);
    }
    // Of a neighborhood whose square was changed, only the new one counts.
    const state: WeatherState = { held: {}, due: {}, fails: {}, moved: {}, paused: 0, tried: null, ...saved };
    return (this.state = { ...state, held: inUse(state.held), due: inUse(state.due), fails: inUse(state.fails), moved: inUse(state.moved) });
  }

  /** Never fails: whatever goes wrong is logged, and the last good forecasts stay until they expire. */
  private async round(state: WeatherState, due: Place[], now: number): Promise<void> {
    // Those that keep failing go last, so that one that is always busy can't keep the others waiting.
    const queue = due.toSorted((a, b) => (state.fails[keyOf(a)] ?? 0) - (state.fails[keyOf(b)] ?? 0));
    const reasons: string[] = [], moved: string[] = [];
    const work = async () => {
      for (let n = queue.shift(); n && now >= state.paused; n = queue.shift()) {
        try {
          await this.get(state, n, now);
          state.fails[keyOf(n)] = 0;
          delete state.moved[keyOf(n)];
          state.due[keyOf(n)] = now + EVERY;
        } catch (err) {
          const fails = (state.fails[keyOf(n)] = (state.fails[keyOf(n)] ?? 0) + 1);
          // After one, two, four and eight minutes, and then at the usual pace.
          state.due[keyOf(n)] = now + Math.min(EVERY, 60 * 2 ** (fails - 1));
          // Of two that come at once, the longer one counts.
          if (err instanceof Busy) state.paused = Math.max(state.paused, now + Math.min(LONGEST_PAUSE, Math.max(60, err.after)));
          const why = err instanceof Unusable ? err.message : err instanceof Error ? err.name : "unknown";
          reasons.push(why);
          if (why === "square moved" && !state.moved[keyOf(n)]) {
            state.moved[keyOf(n)] = true;
            moved.push(n.id);
          }
        }
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
    // One line, however many failed. Somebody has to look up the squares again when they moved.
    if (reasons.length) this.deps.log(JSON.stringify({ event: "feed_error", feed: "weather", failed: reasons.length, of: due.length, error: [...new Set(reasons)].join(", "), ...(moved.length > 0 && { alert: "action" }) }));
    try {
      this.deps.store.save(state);
    } catch (err) {
      this.failed("weather_save_failed", err);
    }
  }

  private async get(state: WeatherState, n: Place, now: number): Promise<void> {
    const held = state.held[keyOf(n)];
    // One that hasn't changed still has to have the hours to come, and not be too old.
    const since = held && now - held.issued < ISSUE_LASTS && held.hours.at(-1)!.to >= now + SENT * HOUR ? held.modified : null;
    const res = await this.deps.fetch(`${GRID}/${n.cell}`, {
      headers: { accept: "application/geo+json", "user-agent": USER_AGENT, ...(since && { "if-modified-since": since }) },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 304 && held && since) {
      held.checked = now;
      return;
    }
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status === 429 || res.status === 503) throw new Busy(`status ${res.status}`, retryAfter(res.headers.get("retry-after"), now));
      throw new Unusable(`status ${res.status}`);
    }
    const body = await res.text();
    if (body.length > MOST_BYTES) throw new Unusable("too large");
    state.held[keyOf(n)] = { ...forecastOf(body, n, now), checked: now, modified: res.headers.get("last-modified") };
  }

  private failed(event: string, err: unknown): void {
    this.deps.log(JSON.stringify({ event, error: err instanceof Error ? err.name : "unknown" }));
  }
}

/** Seconds, whether they say how long or until when. */
function retryAfter(header: string | null, now: number): number {
  const seconds = Number(header);
  return (Number.isFinite(seconds) ? seconds : Date.parse(header!) / 1000 - now) || 0;
}

/** They asked us to slow down, or can't keep up: then the other squares wait too. */
class Busy extends Unusable {
  constructor(message: string, readonly after: number) {
    super(message);
  }
}

const expires = (held: Held) => Math.min(held.checked + LASTS, held.issued + ISSUE_LASTS);
