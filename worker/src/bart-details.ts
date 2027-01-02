// What BART only says through its older API, which needs a key: how many cars a train has, how late it is,
// which departures are cancelled and which elevators are out. Kept in memory alone: it is asked for again
// within a minute, and BART sets no hourly limit.
import type { RtFeed } from "../../shared/src/gtfsrt";
import type { TripIndex } from "../../shared/src/lines";

const API = "https://api.bart.gov/api";
const SOURCES = {
  // Departures only match a live feed from within a minute of them, and BART's list is already up to half a minute
  // old when it comes. So a rider waits for a new one sooner than the held one is too old to show.
  bartDepartures: { url: `${API}/etd.aspx?cmd=etd&orig=ALL`, every: 30, lasts: 90, waitAfter: 30 },
  bartElevators: { url: `${API}/bsa.aspx?cmd=elev`, every: 60, lasts: 300, waitAfter: 300 },
} as const;
type Source = keyof typeof SOURCES;
const TIMEOUT_MS = 10_000;
/** Seconds that BART's clock may be ahead of ours. An answer from further ahead says nothing about how old it is. */
const AHEAD = 60;
/** How long a rider waits when there is no recent answer. */
const WAIT_MS = 2_000;
const MOST_BYTES = 1_000_000;
/** Seconds between a departure here and in the live trip updates that can still be the same train. These are in whole minutes. */
const APART = 90;
/** Only the short diesel trains beyond Pittsburg/Bay Point have fewer, and they never reach San Francisco. */
const FEWEST_CARS = 3;
const MOST_CARS = 10;

export interface Departure {
  /** BART's codes, such as EMBR. */
  station: string;
  destination: string;
  /** The destination's name in BART's words. */
  sign: string;
  /** As the map names it, such as Yellow. */
  line: string;
  /** 0 to the East Bay, 1 from it, as in rail.json. Null when BART doesn't say. */
  direction: 0 | 1 | null;
  platform: string;
  /** Unix seconds, to the minute. */
  time: number;
  cars: number | null;
  /** Seconds late, or null when BART doesn't say. */
  delay: number | null;
  cancelled: boolean;
}

/** For everyone: a safety notice is never behind the pass. */
export interface Elevators {
  time: number | null;
  /** False when BART couldn't be read or the answer is old. That doesn't mean they all work. */
  known: boolean;
  /** In BART's words, which also say so when none is out. */
  text: string;
  /** Stations the text names, by BART's code. */
  stations: string[];
}

export interface BartTrains {
  generatedAt: number;
  time: number | null;
  /** False when BART couldn't be read, the answer is old, or there is no live feed from about the same time to match it with. */
  known: boolean;
  /** By the live feed's trip id. A train that can't be told from another is left out. */
  trains: Record<string, { cars?: number; delay?: number }>;
  cancelled: CancelledTrain[];
  /** The platform at each station in the city, by the live feed's trip id. It comes with the trip itself, so it needs no match. */
  platforms: Record<string, Record<string, string>>;
}
export type CancelledTrain = Omit<Departure, "cars" | "delay" | "cancelled">;
/** For everyone, as a notice. With `known` false, others may be cancelled too. */
export interface CancelledTrains { time: number | null; known: boolean; cancelled: CancelledTrain[] }

type Json = Record<string, unknown>;
const list = (value: unknown): Json[] => (Array.isArray(value) ? value : value ? [value] : []).filter((v) => typeof v === "object");
const text = (value: unknown): string => (typeof value === "string" ? value : typeof value === "object" && value ? text((value as Json)["#cdata-section"]) : "");

/** BART's clock on the answer, such as "12/31/2026" and "10:30:03 PM PST". Some answers say "22:30:01 PM PST". */
export function madeAt(date: string, time: string): number | null {
  const d = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(date), t = /^(\d\d?):(\d\d):(\d\d) ([AP])M P([SD])T$/.exec(time);
  if (!d || !t) return null;
  const [year, month, day] = [Number(d[3]), Number(d[1]) - 1, Number(d[2])];
  // Date.UTC would take December 32 for January 1.
  const real = new Date(Date.UTC(year, month, day));
  if (real.getUTCMonth() !== month || real.getUTCDate() !== day || Number(t[1]) > 23 || Number(t[2]) > 59 || Number(t[3]) > 59) return null;
  const hour = Number(t[1]), h = hour > 12 ? hour : (hour % 12) + (t[4] === "P" ? 12 : 0);
  return Date.UTC(year, month, day, h + (t[5] === "D" ? 7 : 8), Number(t[2]), Number(t[3])) / 1000;
}

function root(body: string): { json: Json; time: number } {
  const json = (JSON.parse(body) as { root?: Json }).root;
  const time = json && madeAt(text(json.date), text(json.time));
  if (!json || time == null) throw new Error("unexpected answer");
  return { json, time };
}

const lineOf = (color: string) => color.slice(0, 1) + color.slice(1).toLowerCase();

/** What to say of those that won't run. */
export const cancelledOf = (items: readonly Departure[]): CancelledTrain[] =>
  items.filter((d) => d.cancelled).map(({ station, destination, sign, line, direction, platform, time }) => ({ station, destination, sign, line, direction, platform, time }));

/** The stations that the map has. */
const CITY = new Set(["BALB", "GLEN", "24TH", "16TH", "CIVC", "POWL", "MONT", "EMBR"]);
export function platformsOf(feed: RtFeed, index: TripIndex): BartTrains["platforms"] {
  const out: BartTrains["platforms"] = {};
  for (const { tripUpdate } of feed.entities) {
    if (!tripUpdate?.trip.tripId || tripUpdate.trip.scheduleRelationship === 3) continue;
    for (const { stopId, scheduleRelationship } of tripUpdate.stopTimeUpdates) {
      const station = index.bart.platforms[stopId], platform = /-(\d)$/.exec(stopId)?.[1];
      if (station && platform && CITY.has(station) && scheduleRelationship !== 1) (out[tripUpdate.trip.tripId] ??= {})[station] = platform;
    }
  }
  return out;
}

export function departuresOf(body: string): { time: number; items: Departure[] } {
  const { json, time } = root(body);
  if (!("station" in json)) throw new Error("no stations");
  const items = list(json.station).flatMap((s) => list(s.etd).flatMap((e) => list(e.estimate).flatMap((t): Departure[] => {
    const minutes = t.minutes === "Leaving" ? 0 : /^\d+$/.test(text(t.minutes)) ? Number(t.minutes) : null;
    if (minutes === null) return [];
    const cars = Number(t.length);
    return [{
      station: text(s.abbr), destination: text(e.abbreviation), sign: text(e.destination), line: lineOf(text(t.color)),
      direction: t.direction === "North" ? 0 : t.direction === "South" ? 1 : null, platform: text(t.platform), time: time + minutes * 60,
      cars: Number.isInteger(cars) && cars >= FEWEST_CARS && cars <= MOST_CARS ? cars : null,
      delay: /^\d+$/.test(text(t.delay)) ? Number(t.delay) : null, cancelled: t.cancelflag === "1",
    }];
  })));
  return { time, items };
}

export function elevatorsOf(body: string, stations: ReadonlySet<string>): { time: number; text: string; stations: string[] } {
  const { json, time } = root(body);
  if (!("bsa" in json)) throw new Error("no notices");
  const said = list(json.bsa).map((b) => text(b.description)).filter(Boolean).join("\n").slice(0, 4_000);
  // Said or not, "none out" has to be BART's word, never our guess.
  if (!said) throw new Error("no text");
  return { time, text: said, stations: [...new Set(said.match(/\b[A-Z0-9]{4}(?=:)/g) ?? [])].filter((s) => stations.has(s)) };
}

/** Evening trains to the airport go on to Millbrae, and the two sources name different ends for them. */
const end = (station: string) => (station === "SFIA" ? "MLBR" : station);

/**
 * Which live trip each departure is. The departures have no trip id, so one counts only when a single trip
 * leaves that platform around then for that destination, and it is the only departure for that trip there.
 * Where a train goes is only known for trips in the schedule. Any other needs two stations at least. And if a
 * train's stations disagree about its destination or its length, one of them is another train, so it gets nothing.
 */
export function joinTrains(feed: RtFeed, departures: Departure[], index: TripIndex): BartTrains["trains"] {
  const { platforms, routes, trips } = index.bart;
  const leaving = new Map<string, { tripId: string; time: number; ends: string | null }[]>();
  for (const { tripUpdate } of feed.entities) {
    if (!tripUpdate?.trip.tripId || tripUpdate.trip.scheduleRelationship === 3) continue;
    const { tripId } = tripUpdate.trip, known = trips[tripId];
    const ends = (known && routes[known[0]]?.stations.at(-1)) ?? null;
    for (const u of tripUpdate.stopTimeUpdates) {
      const time = u.departure ?? u.arrival, station = platforms[u.stopId], platform = /-(\d)$/.exec(u.stopId)?.[1];
      if (time === null || !station || !platform || u.scheduleRelationship === 1) continue;
      const key = `${station}-${platform}`;
      leaving.set(key, [...(leaving.get(key) ?? []), { tripId, time, ends }]);
    }
  }
  const at = Map.groupBy(departures, (d) => `${d.station}-${d.platform}`);
  const found = new Map<string, Departure[]>();
  for (const d of departures) {
    if (d.cancelled) continue;
    const key = `${d.station}-${d.platform}`;
    const fits = (at: { time: number; ends: string | null }, to: Departure) => Math.abs(at.time - to.time) < APART && (!at.ends || end(at.ends) === end(to.destination));
    const near = (leaving.get(key) ?? []).filter((at) => fits(at, d));
    const [only] = near;
    if (!only || near.length > 1) continue;
    if (at.get(key)!.some((o) => o !== d && fits(only, o))) continue;
    found.set(only.tripId, [...(found.get(only.tripId) ?? []), d]);
  }
  return Object.fromEntries([...found].flatMap(([tripId, seen]) => {
    if (new Set(seen.map((d) => d.station)).size < (trips[tripId] ? 1 : 2) || new Set(seen.map((d) => `${end(d.destination)} ${d.cars}`)).size > 1) return [];
    const { cars, delay } = seen.reduce((a, b) => (b.time < a.time ? b : a));
    return cars === null && delay === null ? [] : [[tripId, { ...(cars !== null && { cars }), ...(delay !== null && { delay }) }]];
  }));
}

export interface BartDetailsDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  key: string;
  log: (event: Record<string, unknown>) => void;
  stations: ReadonlySet<string>;
}

export class BartDetails {
  private readonly tried: Partial<Record<Source, number>> = {};
  /** When the answers we hold were asked for. */
  private readonly got: Partial<Record<Source, number>> = {};
  private readonly inflight = new Map<Source, Promise<void>>();
  private departures: ReturnType<typeof departuresOf> | null = null;
  private lifts: ReturnType<typeof elevatorsOf> | null = null;

  constructor(private readonly deps: BartDetailsDeps) {}

  async trains(now: number): Promise<{ time: number | null; known: boolean; items: Departure[] }> {
    await this.refresh("bartDepartures", now, this.departures);
    const known = this.recent("bartDepartures", this.departures, now);
    return { time: this.departures?.time ?? null, known, items: known ? this.departures!.items : [] };
  }

  /** The last list goes on being shown when it is old, marked as not known: an elevator that was out may still be. */
  async elevators(now: number): Promise<Elevators> {
    await this.refresh("bartElevators", now, this.lifts);
    const { time = null, text = "", stations = [] } = this.lifts ?? {};
    return { time, known: this.recent("bartElevators", this.lifts, now), text, stations };
  }

  /** By BART's clock and by ours, whichever says it is older. */
  private recent = (source: Source, held: { time: number } | null, now: number) => held !== null && now - Math.min(held.time, this.got[source] ?? -Infinity) < SOURCES[source].lasts;

  private async refresh(source: Source, now: number, held: { time: number } | null): Promise<void> {
    let running = this.inflight.get(source);
    if (!running && this.deps.key && now - (this.tried[source] ?? -Infinity) >= SOURCES[source].every) {
      this.tried[source] = now;
      running = this.get(source, now).finally(() => this.inflight.delete(source));
      this.inflight.set(source, running);
    }
    // Nobody is held up for a newer answer while the one we have will do.
    if (!running || (this.recent(source, held, now) && now - (this.got[source] ?? 0) <= SOURCES[source].waitAfter)) return;
    let timer!: ReturnType<typeof setTimeout>;
    await Promise.race([running, new Promise<void>((done) => (timer = setTimeout(done, WAIT_MS)))]);
    clearTimeout(timer);
  }

  private async get(source: Source, now: number): Promise<void> {
    try {
      const res = await this.deps.fetch(`${SOURCES[source].url}&json=y&key=${encodeURIComponent(this.deps.key)}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) {
        await res.body?.cancel();
        // A refused key answers 400, and needs a person. A 403 comes and goes, as on BART's other feeds.
        this.deps.log(res.status === 400 || res.status === 401 ? { event: "bart_key_failed", status: res.status } : { event: "feed_error", feed: source, status: res.status });
        return;
      }
      const body = await res.text();
      if (body.length > MOST_BYTES) throw new Error("too large");
      const departures = source === "bartDepartures" ? departuresOf(body) : null;
      const lifts = departures ? null : elevatorsOf(body, this.deps.stations);
      if ((departures ?? lifts)!.time > now + AHEAD) throw new RangeError("from the future");
      if (departures) this.departures = departures;
      else this.lifts = lifts;
      this.got[source] = now;
    } catch (err) {
      // Never the message: a network error's can hold the address, and the key is in it.
      this.deps.log({ event: "feed_error", feed: source, error: err instanceof Error ? err.name : "unknown" });
    }
  }
}
