// Writes worker/src/caltrain-departures.json: when each southbound Caltrain leaves 4th & King and
// 22nd Street, by train number, from Caltrain's GTFS.
//
//   npm run build:caltrain                 downloads the current feed
//   npm run build:caltrain -- <gtfs.zip>   reads a downloaded one
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { feedVersion, Gtfs } from "../gtfs/build-static";

/** Today in San Francisco, YYYYMMDD. */
export const localDay = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date()).replaceAll("-", "");

/** The feed that caltrain.com/developer-resources links to. */
const FEED = "https://data.trilliumtransit.com/gtfs/caltrain-ca-us/caltrain-ca-us.zip";
/** The southbound platforms. */
const FOURTH_KING = "70012", TWENTY_SECOND = "70022";

export interface CaltrainDepartures {
  /** The feed's version and the days it covers, which may run past `until`. */
  feed: string;
  /** The last day it covers, YYYYMMDD. Its times aren't used after that. */
  until: string;
  /** Minutes after midnight at 4th & King and 22nd Street, by train number. */
  trains: Record<string, [number, number]>;
}

/**
 * The timetable in force on `today` (YYYYMMDD). A feed can also hold the next one, whose trains have the
 * same numbers and other times. Holiday trains are listed only by date.
 */
export function departures(g: Gtfs, today: string): CaltrainDepartures {
  const calendar = g.rows("calendar");
  const current = calendar.filter((c) => c.start_date! <= today && today <= c.end_date!);
  if (!current.length) throw new Error(`no timetable covers ${today}`);
  const from = current.map((c) => c.start_date!).sort().at(-1)!, until = current.map((c) => c.end_date!).sort()[0]!;
  const services = new Set(current.map((c) => c.service_id));
  if (g.has("calendar_dates")) {
    const dated = new Set(calendar.map((c) => c.service_id));
    g.each("calendar_dates", ({ service_id, date, exception_type }) => {
      if (exception_type === "1" && !dated.has(service_id) && date! >= from && date! <= until) services.add(service_id);
    });
  }
  const times = new Map<string, Record<string, number>>();
  g.each("stop_times", ({ trip_id, stop_id, departure_time }) => {
    if (stop_id !== FOURTH_KING && stop_id !== TWENTY_SECOND) return;
    const [h, m] = departure_time!.trim().split(":").map(Number);
    times.set(trip_id!, { ...times.get(trip_id!), [stop_id]: h! * 60 + m! });
  });
  const trains: CaltrainDepartures["trains"] = {};
  for (const { trip_id, trip_short_name, service_id } of g.rows("trips")) {
    if (!services.has(service_id)) continue;
    const at = times.get(trip_id!);
    const leaves = at?.[FOURTH_KING], next = at?.[TWENTY_SECOND];
    if (leaves === undefined || next === undefined) continue;
    const train = trip_short_name || trip_id!;
    const known = trains[train];
    // The live feed gives only the number, so one number with two times can't be looked up.
    if (known && (known[0] !== leaves || known[1] !== next)) throw new Error(`train ${train} has two timetables`);
    trains[train] = [leaves, next];
  }
  if (Object.keys(trains).length < 40) throw new Error("too few southbound trains: have the platform ids changed?");
  return { feed: feedVersion(g), until, trains };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = mkdtempSync(join(tmpdir(), "caltrain-"));
  try {
    let zip = process.argv[2];
    if (!zip) {
      const res = await fetch(FEED);
      if (!res.ok) throw new Error(`Caltrain's feed answered ${res.status}`);
      zip = join(dir, "gtfs.zip");
      writeFileSync(zip, new Uint8Array(await res.arrayBuffer()));
    }
    const out = departures(new Gtfs(zip), localDay());
    const rows = Object.entries(out.trains).map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)}`);
    writeFileSync(new URL("../../worker/src/caltrain-departures.json", import.meta.url),
      `{\n  "feed": ${JSON.stringify(out.feed)},\n  "until": ${JSON.stringify(out.until)},\n  "trains": {\n${rows.join(",\n")}\n  }\n}\n`);
    console.log(`${rows.length} trains, ${out.feed}`);
  } finally {
    rmSync(dir, { recursive: true });
  }
}
