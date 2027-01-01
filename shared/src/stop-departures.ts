// What leaves one stop, from the text of /api/sf-vehicles, for the iPhone's widget. A widget has little memory, so
// it runs this without the trip planner (tools/city/stop-departures.mjs) and says which stop it is for to nobody.
import { board } from "./city-lines";
import type { Point, Vehicle } from "./city-planner";

/** A stop that the rider picked. `lines` and `toward` narrow it, and come from a commute. */
export type WatchedStop = Point & { name: string; lines?: readonly string[]; toward?: string };
export type StopTime = {
  /** Unix seconds. */
  at: number;
  /** Muni's own prediction. Any other is an estimate, or from the timetable, which `scheduled` says. */
  live: boolean;
  scheduled?: true };
export type StopLine = { line: string; mode: string; destination: string;
  /** The name of its way out of the stop, where the stop has two. */
  toward?: string;
  /** Local, Limited or Express, for a Caltrain. */
  service?: string;
  /** The agency's data is behind, so the times are old already. */
  behind: boolean;
  /** Soonest first. */
  times: StopTime[] };

type Report = Vehicle & { service?: string };
type Feed = { vehicles?: Report[]; upcoming?: Omit<Report, "x" | "y" | "angle">[]; stale?: { muni?: boolean; bart?: boolean } };

/** Enough of them that some are left by the time the widget next asks. */
const TIMES = 8;
const fold = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** As the app's boards shorten it. */
const short = (sign: string) => sign.replace(/\s+/g, " ").trim().replace(/ Station$/, "").replace(/^San Francisco International Airport$/, "SFO Airport");
/** The N's trains inbound are signed for what is beside 4th & King, where they end. */
const placeOn = (sign: string) => fold(sign).replace(/^caltrain ballpark$/, "4th king");

/** The lines at a stop, the one that leaves soonest first. It throws on an answer that isn't a feed. */
export function stopDepartures(text: string, stop: WatchedStop, now: number): StopLine[] {
  const feed = JSON.parse(text) as Feed;
  if (!Array.isArray(feed.vehicles)) throw new Error("not a feed");
  // As in the app, one without a place on the map goes by its times alone.
  const reports: Report[] = [...feed.vehicles, ...(feed.upcoming ?? []).map(t => ({ ...t, x: 0, y: 0, angle: 0 }))];
  const { directions, arrivals } = board(stop, reports, now);
  const services = new Map(reports.map(v => [v.id, v.service]));
  const found = new Map<string, StopLine>();
  for (const { id, line, mode, destination, direction, at, predicted, scheduled } of arrivals) {
    const toward = directions[direction]?.name, sign = short(destination);
    if (at < now || (stop.lines && !stop.lines.includes(line)) || (stop.toward && toward && toward !== stop.toward)) continue;
    // It ends here, so nobody boards it.
    if (placeOn(sign) === fold(stop.name)) continue;
    const service = mode === "train" ? services.get(id) : undefined;
    const key = [line, sign, direction, service].join("|");
    let row = found.get(key);
    if (!row) {
      const behind = mode === "bart" ? feed.stale?.bart : mode === "train" ? false : feed.stale?.muni;
      found.set(key, row = { line, mode, destination: sign, ...(toward && { toward }), ...(service && { service }), behind: behind === true, times: [] });
    }
    // BART's are marked as estimates on every screen.
    if (row.times.length < TIMES) row.times.push({ at, live: predicted && mode !== "bart", ...(scheduled && { scheduled }) });
  }
  return [...found.values()];
}
