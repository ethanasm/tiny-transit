// Compares the schedules and stops bundled with the app with what the agencies publish now.
//
//   npm run check:feeds                    a line per agency; exits 1 if any of them needs work
//   npm run -s check:feeds -- --json       the same, as JSON
//   npm run check:feeds -- --accept GG,SM  after refreshing the bundled data, records today's feeds as what it holds
//   npm run check:feeds -- --dir <folder>  reads <folder>/SF.zip and so on instead of downloading them
//
// Muni and Golden Gate Transit are read from 511, where the bundled data comes from. That needs API_511_TOKEN in the
// environment and spends two of the hour's 60 requests; without it those two read as failed. The other sources are
// public. tools/gtfs/feeds.json holds the fingerprints.
// How to refresh each agency's data is in art/sf/README.md and tools/gtfs/build-static.ts.
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { StaticData } from "../../shared/src/contract";
import type { TripIndex } from "../../shared/src/lines";
import { type CaltrainDepartures, departures } from "../caltrain/build-departures";
import { Gtfs } from "./build-static";

interface Box {
  west: number;
  south: number;
  east: number;
  north: number;
}
interface Source {
  name: string;
  /** The feed's address, or its operator code at 511. */
  url: string | { operator: string };
  /** Prefix of the agency's lines in bus.json. Such feeds are read for buses only. */
  prefix?: string;
  /** Stops outside this are ignored, and so are lines with none inside. The same boxes as art/sf/bus.py. */
  box?: Box;
  /** Fingerprint the trips too: by id and sign, or by train number with its times. */
  trips?: "id" | "times";
}
const CITY: Box = { west: -122.526, south: 37.699, east: -122.34, north: 37.84 };
const REGIONAL: Box = { ...CITY, south: 37.7078, north: 37.833 };
export const SOURCES: Record<string, Source> = {
  SF: { name: "Muni", url: { operator: "SF" }, box: CITY },
  BA: { name: "BART", url: "https://www.bart.gov/dev/schedules/google_transit.zip", trips: "id" },
  CT: { name: "Caltrain", url: "https://data.trilliumtransit.com/gtfs/caltrain-ca-us/caltrain-ca-us.zip", trips: "times" },
  GG: { name: "Golden Gate Transit", url: { operator: "GG" }, prefix: "GG:", box: REGIONAL },
  // samtrans.com serves an expired file. This is the Mobility Database's daily copy of 511's.
  SM: { name: "SamTrans", url: "https://files.mobilitydatabase.org/mdb-2708/latest.zip", prefix: "SM:", box: REGIONAL },
};

/** A feed as the app sees it: its last day, and a hash of each line's stops and of its trips. */
export interface Fingerprint {
  through: string;
  lines: Record<string, string>;
  trips?: string;
}
export interface Result {
  agency: string;
  status: "ok" | "new" | "ending" | "failed";
  /** Last day of the bundled schedule, for agencies whose trips are bundled. */
  bundledThrough?: string;
  publishedThrough?: string;
  why: string[];
}

/** Days before a bundled schedule ends to start warning. */
export const WARN_DAYS = 14;

const hash = (parts: Iterable<string>) => createHash("sha256").update([...parts].sort().join("\n")).digest("hex").slice(0, 12);
const day = (yyyymmdd: string) => Date.parse(yyyymmdd.replace(/(....)(..)(..)/, "$1-$2-$3")) / 86_400_000;

export function fingerprint(feed: Gtfs, source: Source): Fingerprint {
  // BART never updates feed_info.txt, so the days come from the calendars.
  const days: string[] = [];
  if (feed.has("calendar")) feed.each("calendar", (r) => days.push(r.end_date!));
  if (feed.has("calendar_dates")) feed.each("calendar_dates", (r) => r.exception_type === "1" && days.push(r.date!));
  if (!days.length) throw new Error("the feed has no calendar");

  const lineOf = new Map<string, string>();
  feed.each("routes", (r) => {
    // SamTrans puts a schedule number after route_id.
    const line = source.prefix ? source.prefix + r.route_short_name!.trim() : r.route_id!;
    if (source.prefix && r.route_type !== "3") return;
    lineOf.set(r.route_id!, line);
  });
  const trips = new Map<string, { line: string; direction: string; label: string; calls: [order: number, stop: string, time: string][] }>();
  feed.each("trips", (r) => {
    const line = lineOf.get(r.route_id!);
    if (line) trips.set(r.trip_id!, { line, direction: r.direction_id!, label: `${r.trip_short_name}>${r.trip_headsign}`, calls: [] });
  });
  const stops = new Map<string, string>();
  feed.each("stops", (r) => {
    if (source.box && !inside(source.box, Number(r.stop_lat), Number(r.stop_lon))) return;
    stops.set(r.stop_id!, `${r.stop_name!.trim()}@${Number(r.stop_lat).toFixed(5)},${Number(r.stop_lon).toFixed(5)}`);
  });
  feed.each("stop_times", (r) => {
    if (stops.has(r.stop_id!)) trips.get(r.trip_id!)?.calls.push([Number(r.stop_sequence), r.stop_id!, r.departure_time!]);
  });
  const patterns = new Map<string, Map<string, number>>(); // "line direction" to its stop sequences and their trips
  const labels: string[] = [];
  for (const [id, t] of trips) {
    if (!t.calls.length) continue;
    t.calls.sort((a, b) => a[0] - b[0]);
    const key = `${t.line}\t${t.direction}`;
    if (!patterns.has(key)) patterns.set(key, new Map());
    const counts = patterns.get(key)!;
    const pattern = t.calls.map(([, stop]) => stops.get(stop)).join("|");
    counts.set(pattern, (counts.get(pattern) ?? 0) + 1);
    labels.push(source.trips === "times" ? `${t.label} ${t.calls.map((c) => `${c[1]} ${c[2]}`).join()}` : `${id} ${t.label}`);
  }
  if (!patterns.size) throw new Error("the feed has no trips on the map");

  // As bus.json keeps them: the usual stops of each direction in order, then any others.
  const lines: Record<string, string[]> = {};
  for (const [key, counts] of patterns) {
    const [line, direction] = key.split("\t") as [string, string];
    const [usual] = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]!;
    const all = new Set([...counts.keys()].flatMap((p) => p.split("|")));
    (lines[line] ??= []).push(`${direction} usual ${usual}`, ...[...all].map((stop) => `${direction} ${stop}`));
  }
  return {
    through: days.sort().at(-1)!,
    lines: Object.fromEntries(Object.keys(lines).sort().map((line) => [line, hash(lines[line]!)])),
    ...(source.trips && { trips: hash(labels) }),
  };
}

const inside = (b: Box, lat: number, lon: number) => lat >= b.south && lat <= b.north && lon >= b.west && lon <= b.east;

/** The share of Muni's trips through Market Street that trip-index.json lacks or signs differently. */
export function missingShare(feed: Gtfs, places: StaticData["places"], index: TripIndex): number {
  // Some trip ids end in a suffix such as _M31 that varies by calendar.
  const stops = new Set(places.flatMap((p) => p.stops).filter((s) => s.agency === "muni").map((s) => s.id.replace(/^muni:/, "")));
  const known = new Map(Object.entries(index.muni.trips).map(([id, sign]) => [baseTrip(id), index.headsigns[sign]]));
  const signs = new Map<string, string>();
  feed.each("trips", (r) => signs.set(r.trip_id!, r.trip_headsign!.replaceAll("`", "'").trim()));
  const calling = new Set<string>();
  feed.each("stop_times", (r) => stops.has(r.stop_id!) && calling.add(r.trip_id!));
  if (!calling.size) throw new Error("no trip stops on Market Street; have the stop ids changed?");
  return [...calling].filter((id) => known.get(baseTrip(id)) !== signs.get(id)).length / calling.size;
}
const baseTrip = (id: string) => id.replace(/_M\d+$/, "");
/** A few trips can be republished without the schedule being a new one. */
const MISSING_ALLOWED = 0.01;

/**
 * `bundledThrough` is given for agencies whose trips are bundled, and `missing` is Muni's `missingShare`.
 * `today` is YYYYMMDD.
 */
export function compare(agency: string, was: Fingerprint, now: Fingerprint, today: string, bundledThrough?: string, missing?: number): Result {
  const why: string[] = [];
  const lines = [...new Set([...Object.keys(was.lines), ...Object.keys(now.lines)])].filter((l) => was.lines[l] !== now.lines[l]);
  if (lines.length) why.push(`stops changed on ${lines.join(", ")}`);
  if (was.trips !== now.trips) why.push("trips changed");
  if (missing !== undefined && missing > MISSING_ALLOWED) why.push(`${Math.round(missing * 100)}% of trips are missing or signed differently`);
  if (bundledThrough && now.through > bundledThrough) why.push(`a schedule through ${now.through} is out`);
  let status: Result["status"] = why.length ? "new" : "ok";
  const left = bundledThrough === undefined ? undefined : day(bundledThrough) - day(today);
  if (left !== undefined && left <= WARN_DAYS) {
    why.push(left < 0 ? `the bundled schedule ended ${bundledThrough}` : `the bundled schedule ends in ${left} days`);
    if (status === "ok") status = "ending";
  }
  // A source that stops being updated looks unchanged forever, as samtrans.com's did.
  if (day(today) - day(now.through) > WARN_DAYS) {
    why.push(`the published feed itself ended ${now.through}; look for another source`);
    if (status === "ok") status = "ending";
  }
  return { agency, status, bundledThrough, publishedThrough: now.through, why };
}

// ---------- command line ----------

const root = new URL("../../", import.meta.url);
const json = (path: string) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const BASELINE = new URL("feeds.json", import.meta.url);

/** The last day in a feed version such as "20261208 (20261205-20270129)". */
export function lastDay(version: string): string {
  const day = /-(\d{8})\)$/.exec(version)?.[1];
  if (!day) throw new Error(`no end date in "${version}"`);
  return day;
}

export async function download(source: Source["url"], wait = 5_000): Promise<Uint8Array> {
  let url = source;
  if (typeof url === "object") {
    const token = process.env.API_511_TOKEN;
    if (!token) throw new Error("set API_511_TOKEN to read it from 511");
    url = `https://api.511.org/transit/datafeeds?operator_id=${url.operator}&api_key=${encodeURIComponent(token)}`;
  }
  // Errors name the address without its query, which can hold the token.
  const shown = url.split("?")[0];
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${shown}`);
      return new Uint8Array(await res.arrayBuffer());
    } catch (e) {
      if (attempt === 2) throw e;
      await new Promise((done) => setTimeout(done, wait));
    }
  }
}

async function main(args: string[]): Promise<void> {
  // Strict, so a mistyped --accept doesn't pass for a check.
  const { values } = parseArgs({ args, options: { json: { type: "boolean" }, accept: { type: "string" }, dir: { type: "string" } } });
  const accept = values.accept?.split(",") ?? [];
  for (const id of accept) if (!SOURCES[id]) throw new Error(`no agency ${id}; use ${Object.keys(SOURCES).join(", ")}`);
  const given = values.dir;
  const dir = given ?? mkdtempSync(join(tmpdir(), "feeds-"));
  const baseline: Record<string, Fingerprint> = json("tools/gtfs/feeds.json");
  const index: TripIndex = json("shared/data/trip-index.json");
  const places: StaticData["places"] = json("shared/data/static.json").places;
  const caltrain: CaltrainDepartures = json("worker/src/caltrain-departures.json");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date()).replaceAll("-", "");
  const results: Result[] = [];
  try {
    for (const [id, source] of Object.entries(SOURCES)) {
      if (accept.length && !accept.includes(id)) continue;
      try {
        const path = join(dir, `${id}.zip`);
        if (!given) writeFileSync(path, await download(source.url));
        const feed = new Gtfs(path);
        const now = fingerprint(feed, source);
        const was = accept.includes(id) ? now : baseline[id];
        if (!was) throw new Error(`not in feeds.json; run with --accept ${id}`);
        const { muni, bart } = index.generatedFrom;
        const through = id === "SF" ? lastDay(muni) : id === "BA" ? lastDay(bart) : id === "CT" ? caltrain.until : source.trips && was.through;
        const result = compare(source.name, was, now, today, through, id === "SF" ? missingShare(feed, places, index) : undefined);
        if (accept.includes(id)) {
          if (id === "CT" && JSON.stringify(departures(feed, today)) !== JSON.stringify(caltrain)) {
            throw new Error("not recorded: caltrain-departures.json is from another feed. Run npm run build:caltrain first");
          }
          baseline[id] = now;
        }
        results.push(result);
      } catch (e) {
        results.push({ agency: source.name, status: "failed", why: [e instanceof Error ? e.message : String(e)] });
      }
    }
  } finally {
    if (!given) rmSync(dir, { recursive: true });
  }
  if (accept.length) writeFileSync(BASELINE, JSON.stringify(baseline, null, 2) + "\n");
  if (values.json) console.log(JSON.stringify(results, null, 2));
  else {
    for (const r of results) {
      const dates = r.publishedThrough ? `published through ${r.publishedThrough}${r.bundledThrough ? `, bundled through ${r.bundledThrough}` : ""}` : "";
      console.log([`${r.agency}: ${r.status}`, dates, r.why.join("; ")].filter(Boolean).join(" | "));
    }
  }
  if (results.some((r) => r.status !== "ok")) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
