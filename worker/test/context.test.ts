import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { forecastAt, neighborhoodOf } from "../../shared/src/city-weather";
import { CityWeather, forecastOf, NEIGHBORHOODS, span, type WeatherState } from "../src/context";
import { handleApi } from "../src/router";

/** The Sunset's square on January 1, 2027, made at 20:25:47 UTC. */
const GRID = readFileSync(new URL("./fixtures/weather-grid.json", import.meta.url), "utf8");
const T = Date.parse("2027-01-01T22:05:00Z") / 1000, HOUR = 3600;
const N = NEIGHBORHOODS.length;
const SUNSET = NEIGHBORHOODS.find((n) => n.id === "sunset")!;
const edit = (change: (grid: { geometry: unknown; properties: Record<string, never> & { updateTime: string } }) => void) => {
  const grid = JSON.parse(GRID);
  change(grid);
  return JSON.stringify(grid);
};
/** The same forecast for any square. */
const gridFor = (url: string, more: (p: Record<string, unknown>) => void = () => {}) => {
  const { lat, lon } = NEIGHBORHOODS.find((n) => url.endsWith(`/${n.cell}`))!;
  return edit((g) => {
    g.geometry = { type: "Polygon", coordinates: [[[lon - 0.01, lat - 0.01], [lon + 0.01, lat - 0.01], [lon + 0.01, lat + 0.01], [lon - 0.01, lat + 0.01], [lon - 0.01, lat - 0.01]]] };
    more(g.properties);
  });
};

describe("reading a forecast", () => {
  it("gives each hour in our units", () => {
    const { issued, hours } = forecastOf(GRID, SUNSET, T);
    expect(issued).toBe(Date.parse("2027-01-01T20:25:47Z") / 1000);
    // 12.2 °C, 12.964 km/h and 16,093 m, in the third hour of a span.
    expect(hours[0]).toEqual({ from: T - 300, to: T - 300 + HOUR, temperature: 54, wind: 8, windFrom: 350, sky: 73, humidity: 76, visibility: 10, fog: false });
    expect(hours[3]).toMatchObject({ temperature: 53, windFrom: 330 });
    expect(hours).toHaveLength(36);
    // Past the end of a layer it says nothing.
    expect(hours[20]!.visibility).toBeNull();
  });
  it("reads lengths of time", () => {
    const from = Date.parse("2027-01-01T14:00:00Z") / 1000;
    expect(span("2027-01-01T14:00:00+00:00/P1DT6H")).toEqual({ from, to: from + 30 * HOUR });
    expect(span("2027-01-01T14:00:00+00:00/P2D")).toEqual({ from, to: from + 48 * HOUR });
    for (const bad of ["2027-01-01T14:00:00+00:00", "2027-01-01T14:00:00+00:00/P", "soon/PT1H", "undefined"]) expect(span(bad), bad).toBeNull();
  });
  it("finds fog, and tells none from not said", () => {
    const fog = (weather: unknown) => forecastOf(edit((g) => Object.assign(g.properties, { weather })), SUNSET, T).hours[0]!.fog;
    const values = (...value: unknown[]) => ({ values: [{ validTime: "2027-01-01T14:00:00+00:00/P1D", value }] });
    expect(fog(values({ weather: "rain" }, { coverage: "patchy", weather: "fog" }))).toBe(true);
    expect(fog(values({ weather: "freezing_fog" }))).toBe(true);
    expect(fog(values({ weather: null }))).toBe(false);
    expect(fog(undefined)).toBeNull();
  });
  it("gives nothing for a unit it doesn't know or a number that can't be", () => {
    const first = (layer: string, change: object) => forecastOf(edit((g) => Object.assign(g.properties[layer]!, change)), SUNSET, T).hours[0]!;
    const all = (value: unknown) => ({ values: [{ validTime: "2027-01-01T14:00:00+00:00/P1D", value }] });
    expect(first("windSpeed", { uom: "wmoUnit:m_s-1" }).wind).toBeNull();
    expect(first("skyCover", all(140)).sky).toBeNull();
    expect(first("relativeHumidity", all(null)).humidity).toBeNull();
    expect(first("temperature", { uom: "wmoUnit:degF", ...all(61.4) }).temperature).toBe(61);
    for (const bad of [{ uom: "wmoUnit:K" }, all(90), all(null), { values: [] }]) expect(() => first("temperature", bad)).toThrow("no temperature");
  });
  it("refuses one for somewhere else, from the future, too old or not a forecast at all", () => {
    const made = (time: string) => edit((g) => (g.properties.updateTime = time));
    expect(() => forecastOf(GRID, NEIGHBORHOODS[0], T)).toThrow("square moved");
    expect(() => forecastOf(edit((g) => (g.geometry = null)), SUNSET, T)).toThrow("square moved");
    expect(() => forecastOf(made("2027-01-01T22:06:01Z"), SUNSET, T)).toThrow("from the future");
    expect(() => forecastOf(made("2026-12-31T22:05:00Z"), SUNSET, T)).toThrow("too old");
    expect(() => forecastOf(made("lately"), SUNSET, T)).toThrow("no issue time");
    for (const bad of ["<html>", "null", "{}", '{"status":500}']) expect(() => forecastOf(bad, SUNSET, T)).toThrow();
  });
});

it("has a square of its own for every neighborhood", () => {
  expect(new Set(NEIGHBORHOODS.map((n) => n.cell)).size).toBe(NEIGHBORHOODS.length);
});

describe("asking the Weather Service", () => {
  let asked: { url: string; headers: Record<string, string> }[], logs: Record<string, unknown>[], saved: string | null, answer: (url: string) => Response | Promise<Response>;
  const good = (url: string) => new Response(gridFor(url), { headers: { "last-modified": "Fri, 01 Jan 2027 20:25:47 GMT" } });
  const make = () => new CityWeather({
    log: (l) => void logs.push(JSON.parse(l)),
    store: { load: () => (saved ? (JSON.parse(saved) as WeatherState) : null), save: (s) => void (saved = JSON.stringify(s)) },
    fetch: async (url, init) => { asked.push({ url, headers: init.headers as Record<string, string> }); return answer(url); },
  });
  const settle = () => new Promise((done) => setTimeout(done, 5));
  const at = (w: CityWeather, now: number) => w.context(now).then((c) => c.neighborhoods);
  const known = async (w: CityWeather, now: number) => (await at(w, now)).filter((n) => n.hours.length).length;
  beforeEach(() => { asked = []; logs = []; saved = null; answer = good; });

  it("asks once per square every 15 minutes, for everyone", async () => {
    const w = make();
    const [a] = await Promise.all([at(w, T), at(w, T), at(w, T + 5)]);
    expect(asked).toHaveLength(N);
    expect(new Set(asked.map((r) => r.url)).size).toBe(N);
    expect(a!.every((n) => n.hours.length === 6 && n.hours[0]!.temperature === 54 && n.checked === T && n.expires === T + 3 * HOUR)).toBe(true);
    await at(w, T + 899);
    expect(asked).toHaveLength(N);
    await at(w, T + 900);
    await settle();
    expect(asked).toHaveLength(2 * N);
    expect(logs).toEqual([]);
  });
  it("puts no contact details in its headers", async () => {
    await at(make(), T);
    expect(asked[0]!.headers).toEqual({ accept: "application/geo+json", "user-agent": "transit-map/1.0" });
  });
  it("asks for no more than two at once", async () => {
    let open = 0, most = 0;
    answer = async (url) => { most = Math.max(most, ++open); await settle(); open--; return good(url); };
    await at(make(), T);
    expect(most).toBe(2);
  });
  it("keeps a forecast that hasn't changed, and moves on through its hours", async () => {
    const w = make();
    await at(w, T);
    answer = () => new Response(null, { status: 304 });
    await at(w, T + 2 * HOUR);
    await settle();
    expect(asked[N]!.headers["if-modified-since"]).toBe("Fri, 01 Jan 2027 20:25:47 GMT");
    const [n] = await at(w, T + 2 * HOUR + 1);
    expect(n).toMatchObject({ checked: T + 2 * HOUR, expires: T + 5 * HOUR });
    expect(n!.hours[0]!.from).toBe(T - 300 + 2 * HOUR);
  });
  it("doesn't let an unchanged forecast outlast a day", async () => {
    const w = make();
    await at(w, T);
    answer = (url) => (asked.at(-1)!.headers["if-modified-since"] ? new Response(null, { status: 304 }) : good(url));
    for (let h = 1; h <= 23; h++) { await at(w, T + h * HOUR); await settle(); }
    const day = Date.parse("2027-01-02T20:25:47Z") / 1000;
    expect(await known(w, day - 1)).toBe(N);
    expect((await at(w, day - 1))[0]!.expires).toBe(day);
    expect(await known(w, day)).toBe(0);
  });
  it("shows the last forecast through an outage until it expires, and says so in the health check", async () => {
    const w = make();
    await at(w, T);
    expect(w.health(T)).toEqual({ status: "ok", lastGood: T, known: N, of: N });
    answer = () => new Response("no", { status: 500 });
    for (let t = T + 900; t < T + 3 * HOUR; t += 300) { expect(await known(w, t)).toBe(N); await settle(); }
    expect(w.health(T + 3 * HOUR - 300)).toEqual({ status: "failing", lastGood: T, known: N, of: N });
    const [gone] = await at(w, T + 3 * HOUR);
    expect(gone).toMatchObject({ hours: [], checked: T });
    await settle();
    answer = good;
    await at(w, T + 3 * HOUR + 900);
    await settle();
    expect(w.health(T + 3 * HOUR + 900)).toMatchObject({ status: "ok", known: N });
    expect(w.health(T + 5 * HOUR)).toMatchObject({ status: "idle" });
  });
  it("tries again after 1, 2, 4, 8 and then 15 minutes, with one line in the log each time", async () => {
    const w = make();
    answer = (url) => (url.endsWith(SUNSET.cell) ? new Response("no", { status: 500 }) : good(url));
    const tries: number[] = [];
    for (let m = 0; m < 46; m++) {
      const before = asked.length;
      await at(w, T + m * 60);
      if (asked.slice(before).some((r) => r.url.endsWith(SUNSET.cell))) tries.push(m);
    }
    expect(tries).toEqual([0, 1, 3, 7, 15, 30, 45]);
    expect(logs).toHaveLength(7);
    expect(logs[0]).toEqual({ event: "feed_error", feed: "weather", failed: 1, of: N, error: "status 500" });
    expect(await known(w, T + 45 * 60)).toBe(N - 1);
  });
  it("leaves every square alone when told to slow down, and one that is always busy doesn't starve the rest", async () => {
    let w = make();
    answer = () => new Response("slow down", { status: 429, headers: { "retry-after": "300" } });
    await at(w, T);
    expect(asked.length).toBeLessThanOrEqual(2);
    const before = asked.length;
    answer = good;
    // A restart doesn't forget it.
    w = make();
    await at(w, T + 299);
    expect(asked).toHaveLength(before);
    await at(w, T + 300);
    expect(await known(w, T + 301)).toBe(N);

    saved = null;
    w = make();
    answer = (url) => (url.endsWith(NEIGHBORHOODS[0].cell) ? new Response("no", { status: 503 }) : good(url));
    for (let m = 0; m < 10; m++) await at(w, T + m * 60);
    expect(await known(w, T + 600)).toBe(N - 1);
  });
  it("asks for a person once when a square has moved", async () => {
    const w = make();
    answer = () => new Response(GRID);
    for (let m = 0; m < 5; m++) await at(w, T + m * 60);
    expect(logs[0]).toMatchObject({ error: "square moved", failed: N - 1, alert: "action" });
    expect(logs.filter((l) => l.alert)).toHaveLength(1);
  });
  it("still asks for a person when something else went wrong first, and again if it moves again", async () => {
    const w = make();
    const alerts = () => logs.filter((l) => l.alert).length;
    answer = () => new Response("no", { status: 500 });
    await at(w, T);
    answer = () => new Response(GRID);
    for (let m = 1; m < 60; m++) await at(w, T + m * 60);
    expect(alerts()).toBe(1);
    answer = good;
    await at(w, T + 2 * HOUR);
    answer = () => new Response(GRID);
    await at(w, T + 3 * HOUR);
    await settle();
    expect(alerts()).toBe(2);
  });
  it("forgets a square that is no longer used", async () => {
    await at(make(), T);
    const state = JSON.parse(saved!) as WeatherState;
    const old = Object.values(state.held)[0]!;
    saved = JSON.stringify({ ...state, held: { ...state.held, "sunset:1,1": { ...old, checked: T + 60 } }, fails: { ...state.fails, "sunset:1,1": 9 } });
    expect(make().health(T + 60)).toEqual({ status: "ok", lastGood: T, known: N, of: N });
  });
  it("stays away for as long as it is told to, in seconds or until a time", async () => {
    for (const header of ["3600", new Date((T + HOUR) * 1000).toUTCString()]) {
      const w = make();
      asked = [];
      answer = () => new Response("slow down", { status: 503, headers: { "retry-after": header } });
      await at(w, T);
      const before = asked.length;
      await at(w, T + HOUR - 1);
      expect(asked, header).toHaveLength(before);
      await at(w, T + HOUR);
      expect(asked.length, header).toBeGreaterThan(before);
      saved = null;
    }
  });
  it("goes by the longer of two pauses, and doesn't pass one off as nobody asking", async () => {
    const w = make();
    answer = () => new Response("no", asked.length === 1 ? { status: 429, headers: { "retry-after": "3600" } } : { status: 503 });
    await at(w, T);
    expect(asked).toHaveLength(2);
    await at(w, T + HOUR - 1);
    expect(asked).toHaveLength(2);
    expect(w.health(T + HOUR - 1)).toMatchObject({ status: "failing", known: 0 });
  });
  it("reads a stored state from before a part of it was added", async () => {
    await at(make(), T);
    const { moved: _, ...before } = JSON.parse(saved!) as WeatherState;
    saved = JSON.stringify(before);
    expect(make().health(T)).toMatchObject({ status: "ok", known: N });
  });
  it("doesn't ask again after a restart, or fail when nothing can be stored", async () => {
    await at(make(), T);
    expect(saved!.length).toBeLessThan(100_000);
    expect(await known(make(), T + 60)).toBe(N);
    expect(asked).toHaveLength(N);
    const broken = new CityWeather({ log: (l) => void logs.push(JSON.parse(l)), fetch: async (url) => good(url), store: { load: () => { throw new Error("x"); }, save: () => { throw new Error("x"); } } });
    expect(await known(broken, T)).toBe(N);
    expect(logs.map((l) => l.event)).toEqual(["weather_load_failed", "weather_save_failed"]);
  });
  it("doesn't hold a rider up for long, or at all when there is something to show", async () => {
    const w = make();
    let go!: () => void;
    const gate = new Promise<void>((done) => (go = done));
    answer = async (url) => { await gate; return good(url); };
    const from = Date.now();
    expect(await known(w, T)).toBe(0);
    expect(Date.now() - from).toBeLessThan(3_000);
    go();
    await settle();
    answer = () => new Promise(() => {});
    const again = Date.now();
    expect(await known(w, T + 900)).toBe(N);
    expect(Date.now() - again).toBeLessThan(500);
  });
  it("answers at /api/city-context, and with a 503 when it can't", async () => {
    const w = make(), lines: string[] = [];
    const get = (cityContext: () => Promise<never>) => handleApi(new Request("https://x/api/city-context"), { cityContext, staticJson: "{}", log: (l: string) => void lines.push(l) } as never);
    const res = await get((() => w.context(T)) as never);
    expect(res!.headers.get("cache-control")).toBe("no-store");
    expect(await res!.json()).toMatchObject({ generatedAt: T, source: "National Weather Service" });
    expect((await get(async () => { throw new Error("no"); }))!.status).toBe(503);
    expect(JSON.parse(lines[0]!)).toMatchObject({ route: "/api/city-context", status: 200 });
  });

  it("has a neighborhood for every bus route in the city", async () => {
    const context = await make().context(T);
    const { routes } = JSON.parse(readFileSync(new URL("../../web/public/sf/bus.json", import.meta.url), "utf8")) as { routes: { line: string; paths: [number, number][][] }[] };
    const without = new Set<string>();
    let places = 0;
    for (const { line, paths } of routes) for (const [x, y] of paths.flat()) {
      // The map's own scale (project() in city-places.ts), leaving out the relief, which moves the highest hills by 500 m and the rest by less.
      const lat = 37.84 - (y * 0.141) / 1080, lon = (x * 0.186) / 1500 - 122.526;
      // The city's southern edge, the Golden Gate Bridge and the Bay Bridge.
      if (lat < 37.7085 || lat > 37.809 || lon > -122.385 && lat > 37.785) continue;
      places++;
      if (!neighborhoodOf(context, lat, lon)) without.add(`${line} ${lat.toFixed(3)},${lon.toFixed(3)}`);
    }
    expect(places).toBeGreaterThan(10_000);
    expect([...without]).toEqual([]);
  });
  it("finds a place's forecast at the time someone gets there, until it expires", async () => {
    const context = await make().context(T);
    const sunset = neighborhoodOf(context, 37.7606, -122.5067)!;
    expect(sunset.id).toBe("sunset");
    expect(neighborhoodOf(context, 37.7847, -122.4073)!.id).toBe("downtown");
    expect(neighborhoodOf(context, 37.6164, -122.3911)).toBeNull();
    expect(forecastAt(sunset, T + 3 * HOUR, T)!.temperature).toBe(53);
    expect(forecastAt(sunset, T + 9 * HOUR, T)).toBeNull();
    expect(forecastAt(sunset, T + 3 * HOUR, T + 3 * HOUR)).toBeNull();
  });
});
