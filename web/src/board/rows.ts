// What Metro Board says: its rows, the line under its title and the forecast. Only lines and where they go, never a
// saved commute's name or ends.
import type { Arrival, CommuteNow, Leg } from "@tms/shared/city-planner";
import { type CityContext, forecastAt, neighborhoodOf } from "@tms/shared/city-weather";
import { type Allowance, type Row, type Status, large, spoken, tone } from "../home/times";
import { shortSign } from "../ui/departures";
import { clockTime } from "../ui/format";

/** A screen reads every 90 seconds at most, so what it has can be that much older than on the map. It stands through three missed reads. */
export const ALLOW: Allowance = { silence: 290, age: 150 };

const first = (r: Row) => r.times[0]?.at ?? Infinity;
/** The soonest lines. Those without a time come last, and the order stays when nothing has one. */
export const soonest = (rows: readonly Row[], most: number): Row[] => [...rows].sort((a, b) => (first(a) === first(b) ? 0 : first(a) - first(b))).slice(0, most);

/** The rows as they were, with dashes for times: nothing that was predicted still is. */
export const paused = (rows: readonly Row[]): Row[] => rows.map((r) => ({ ...r, times: [] }));

/** The rides of a commute as rows, each with the line's next one after it. */
export function commuteRows(now: CommuteNow, at: number): Row[] {
  if (now.state !== "trip") return [];
  const arrival = (ride: Leg, { vehicleId, startAt, destination, predicted }: Pick<Leg, "vehicleId" | "startAt" | "destination" | "predicted">, scheduled = false): Arrival[] =>
    // Without a vehicle in sight, the wait is a guess.
    startAt === undefined || startAt < at || !(vehicleId || scheduled) ? [] : [{
      id: vehicleId, line: ride.line, mode: ride.mode, destination, direction: 0, at: startAt, minutes: Math.floor((startAt - at) / 60),
      predicted: !!predicted && !scheduled, ...(scheduled && { scheduled: true as const }),
    }];
  return now.trip.legs.filter((l) => l.kind === "ride").map((ride, i) => ({
    key: `${i}:${ride.line}`, line: ride.line, mode: ride.mode, sign: shortSign(ride.destination).replaceAll("`", "'"), direction: 0,
    times: [...arrival(ride, ride, ride.scheduled), ...(ride.later ?? []).filter((l) => l.line === ride.line).flatMap((l) => arrival(ride, l))].slice(0, 2),
  }));
}

/** One time on the board. The line under the title says that BART's are estimates, so only others are marked. */
export function shown(a: Arrival | undefined): { text: string; clock: boolean } {
  if (!a) return { text: "—", clock: false };
  const { number, clock } = large(a);
  return { text: a.mode === "bart" ? number.replace("~", "") : number, clock };
}
export const said = (row: Row) => row.times.length ? row.times.slice(0, 2).map(spoken).join(", then ") : "no time";

export const ago = (seconds: number) => seconds < 60 ? `${Math.floor(seconds)}s ago` : `${Math.floor(seconds / 60)} min ago`;
/** The same for something that may be days ago. */
export const longAgo = (seconds: number) => {
  const hours = Math.floor(seconds / 3600), days = Math.floor(hours / 24);
  return days ? `${days} ${days === 1 ? "day" : "days"} ago` : hours ? `${hours} ${hours === 1 ? "hour" : "hours"} ago` : ago(seconds);
};
/** `offline`: no answer that still stands. `last` is when the server last gave one. */
export function statusLine(status: Status, rows: readonly Row[], offline: boolean, last?: number): string {
  if (offline) return `Offline${last ? ` · Last update ${clockTime(last)}` : ""} · Times paused`;
  const times = rows.flatMap((r) => r.times.slice(0, 2)), parts: string[] = [];
  if (status.is === "old") parts.push("Live times unavailable", ...(status.last ? [`Last update ${clockTime(status.last)}`] : []));
  else if (status.is === "quiet") parts.push("No live predictions");
  else parts.push(`Updated ${ago(status.age)}`, "Minutes");
  if (times.some((a) => a.mode === "bart" && tone(a) === "estimated")) parts.push("BART estimated");
  if (times.some((a) => a.scheduled)) parts.push("Clock times scheduled");
  return parts.join(" · ");
}

/** "Downtown · 58°F forecast", or null where there is none to stand by. */
export function forecastLine(context: CityContext | undefined, at: { lat: number; lon: number }, now: number): string | null {
  const place = context && neighborhoodOf(context, at.lat, at.lon);
  const degrees = place && forecastAt(place, now, now)?.temperature;
  return place && typeof degrees === "number" ? `${place.name} · ${Math.round(degrees)}°F forecast` : null;
}

const hour = new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: "America/Los_Angeles" });
/** From 10 PM to 6 AM in San Francisco. */
export function isNight(now: number): boolean {
  const h = Number(hour.format(new Date(now * 1000))) % 24;
  return h >= 22 || h < 6;
}
