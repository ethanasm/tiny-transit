// Compares the schedules and stops bundled with the app with what the agencies publish now.
//
//   npm run check:feeds                    a line per agency; exits 1 if any of them needs work
//   npm run check:feeds -- --json          the same, as JSON
//   npm run check:feeds -- --accept GG,SM  after refreshing the bundled data, records today's feeds as what it holds
//   npm run check:feeds -- --dir <folder>  reads <folder>/SF.zip and so on instead of downloading them
//
// Every source is public and needs no token. The Muni file is SFMTA's own; its trip ids are the ones 511 uses,
// but it can be weeks behind 511's. tools/gtfs/feeds.json holds the fingerprints. How to refresh each agency's
// data is in art/sf/README.md and tools/gtfs/build-static.ts.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { METRO_LINES, SURFACE_LINES } from "./corridor";
import { Gtfs } from "./build-static";

/** What the app bundles from each feed. `trips`: it looks trips up by id, so a schedule it lacks loses names. */
interface Source {
  name: string;
  url: string;
  /** Prefix of the agency's lines in bus.json. */
  prefix?: string;
  /** Fingerprint the trips too: by id, or by train number with its times. */
  trips?: "id" | "times";
}
export const SOURCES: Record<string, Source> = {
  SF: { name: "Muni", url: "https://muni-gtfs.apps.sfmta.com/data/muni_gtfs-current.zip", trips: "id" },
  BA: { name: "BART", url: "https://www.bart.gov/dev/schedules/google_transit.zip", trips: "id" },
  CT: { name: "Caltrain", url: "https://data.trilliumtransit.com/gtfs/caltrain-ca-us/caltrain-ca-us.zip", trips: "times" },
  GG: { name: "Golden Gate Transit", url: "https://realtime.goldengate.org/gtfsstatic/GTFSTransitData.zip", prefix: "GG:" },
  // samtrans.com serves an expired file, and 511's needs a token. This is the Mobility Database's daily copy of 511's.
  SM: { name: "SamTrans", url: "https://files.mobilitydatabase.org/mdb-2708/latest.zip", prefix: "SM:" },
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

/** `wanted` limits the lines read, by the names the app uses; undefined reads every line. */
export function fingerprint(feed: Gtfs, source: Source, wanted?: Set<string>): Fingerprint {
  // BART never updates feed_info.txt, so the days come from the calendars.
  const days: string[] = [];
  if (feed.has("calendar")) feed.each("calendar", (r) => days.push(r.end_date!));
  if (feed.has("calendar_dates")) feed.each("calendar_dates", (r) => r.exception_type === "1" && days.push(r.date!));
  if (!days.length) throw new Error("the feed has no calendar");

  const lineOf = new Map<string, string>();
  feed.each("routes", (r) => {
    // Golden Gate puts a schedule number after route_id, and publishes ferries.
    const line = source.prefix ? source.prefix + r.route_short_name!.trim() : r.route_id!;
    if (source.prefix && r.route_type !== "3") return;
    if (!wanted || wanted.has(line)) lineOf.set(r.route_id!, line);
  });
  const trips = new Map<string, { line: string; direction: string; label: string; times: string[] }>();
  feed.each("trips", (r) => {
    const line = lineOf.get(r.route_id!);
    if (line) trips.set(r.trip_id!, { line, direction: r.direction_id!, label: `${r.trip_short_name}>${r.trip_headsign}`, times: [] });
  });
  const stops = new Map<string, string>();
  feed.each("stops", (r) => {
    stops.set(r.stop_id!, `${r.stop_name!.trim()}@${Number(r.stop_lat).toFixed(5)},${Number(r.stop_lon).toFixed(5)}`);
  });
  const served = new Map<string, Set<string>>([...lineOf.values()].map((line) => [line, new Set()]));
  feed.each("stop_times", (r) => {
    const trip = trips.get(r.trip_id!);
    if (!trip) return;
    served.get(trip.line)!.add(`${trip.direction} ${stops.get(r.stop_id!)}`);
    if (source.trips === "times") trip.times.push(`${r.stop_id} ${r.departure_time}`);
  });
  if (!trips.size) throw new Error("the feed has no trips on the app's lines");

  return {
    through: days.sort().at(-1)!,
    lines: Object.fromEntries([...served].filter(([, s]) => s.size).sort(([a], [b]) => (a < b ? -1 : 1)).map(([line, s]) => [line, hash(s)])),
    ...(source.trips && {
      trips: hash(source.trips === "id" ? trips.keys() : [...trips.values()].map((t) => `${t.label} ${t.times.sort().join()}`)),
    }),
  };
}

/** `bundledThrough` is given for agencies whose trips are bundled. `today` is YYYYMMDD. */
export function compare(agency: string, was: Fingerprint, now: Fingerprint, today: string, bundledThrough?: string): Result {
  const why: string[] = [];
  const lines = [...new Set([...Object.keys(was.lines), ...Object.keys(now.lines)])].filter((l) => was.lines[l] !== now.lines[l]);
  if (lines.length) why.push(`stops changed on ${lines.join(", ")}`);
  if (was.trips !== now.trips) why.push("trips changed");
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

/** Lines of each agency the app draws or names. BART and Caltrain are read whole. */
export function appLines(id: string): Set<string> | undefined {
  const { prefix } = SOURCES[id]!;
  if (id !== "SF" && !prefix) return undefined;
  const bus: string[] = json("web/public/sf/bus.json").routes.map((r: { line: string }) => r.line);
  if (prefix) return new Set(bus.filter((l) => l.startsWith(prefix)));
  return new Set([...bus.filter((l) => !l.includes(":")), ...SURFACE_LINES, ...METRO_LINES]);
}

function bundledThrough(id: string, was: Fingerprint): string | undefined {
  // "20261208 (20261205-20270129)"
  const from = json("shared/data/trip-index.json").generatedFrom as { muni: string; bart: string };
  const last = (s: string) => /-(\d{8})\)$/.exec(s)?.[1];
  return id === "SF" ? last(from.muni) : id === "BA" ? last(from.bart) : SOURCES[id]!.trips && was.through;
}

async function main(args: string[]): Promise<void> {
  const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const accept = option("--accept")?.split(",") ?? [];
  for (const id of accept) if (!SOURCES[id]) throw new Error(`no agency ${id}; use ${Object.keys(SOURCES).join(", ")}`);
  const given = option("--dir");
  const dir = given ?? mkdtempSync(join(tmpdir(), "feeds-"));
  mkdirSync(dir, { recursive: true });
  const baseline: Record<string, Fingerprint> = json("tools/gtfs/feeds.json");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date()).replaceAll("-", "");
  const results: Result[] = [];
  try {
    for (const [id, source] of Object.entries(SOURCES)) {
      try {
        const path = join(dir, `${id}.zip`);
        if (!given) {
          const res = await fetch(source.url, { signal: AbortSignal.timeout(120_000) });
          if (!res.ok) throw new Error(`HTTP ${res.status} from ${source.url}`);
          writeFileSync(path, new Uint8Array(await res.arrayBuffer()));
        }
        const now = fingerprint(new Gtfs(path), source, appLines(id));
        if (accept.includes(id)) baseline[id] = now;
        const was = baseline[id];
        if (!was) throw new Error(`not in feeds.json; run with --accept ${id}`);
        results.push(compare(source.name, was, now, today, bundledThrough(id, was)));
      } catch (e) {
        results.push({ agency: source.name, status: "failed", why: [e instanceof Error ? e.message : String(e)] });
      }
    }
  } finally {
    if (!given) rmSync(dir, { recursive: true });
  }
  if (accept.length) writeFileSync(BASELINE, JSON.stringify(baseline, null, 2) + "\n");
  if (args.includes("--json")) console.log(JSON.stringify(results, null, 2));
  else {
    for (const r of results) {
      const dates = r.publishedThrough ? `published through ${r.publishedThrough}${r.bundledThrough ? `, bundled through ${r.bundledThrough}` : ""}` : "";
      console.log([`${r.agency}: ${r.status}`, dates, r.why.join("; ")].filter(Boolean).join(" | "));
    }
  }
  if (results.some((r) => r.status !== "ok")) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
