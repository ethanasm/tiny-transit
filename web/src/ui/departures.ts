// Live departures from one place, grouped by direction: what the sheet shows before you have a
// trip. Pure, no DOM; sheet.ts draws it.
import type { Direction, LatLon, LineInfo, Place, Snapshot, StaticData, TripOption } from "@tms/shared";
import { metresBetween } from "@tms/shared";
import { badgeLabel } from "./format";

/** At most this many times per line and destination. */
const TIMES = 3;
/** Departures further off than this are left out. */
const HORIZON_SECONDS = 60 * 60;

export interface DepartureTime {
  tripId: string;
  vehicleId: string | null;
  at: number;
  /** Same meaning as a trip option's status. */
  status: TripOption["status"];
}

export interface DepartureRow {
  /** Stable across refreshes: agency, line and headsign. */
  key: string;
  agency: string;
  line: string;
  headsign: string;
  badge: string;
  color: string;
  textColor: string;
  /** "M Ocean View", or the headsign for BART. */
  title: string;
  /** "To Balboa Park · outbound platform", "Lower level, BART platform", "To Castro · Market & 5th". */
  sub: string;
  /** "3 min", "now", "~4 min". */
  first: string;
  /** "then 11, 19", "estimated", "scheduled", or "". */
  next: string;
  /** The first departure's vehicle is live on this run. */
  live: boolean;
  tone: "live" | "estimated" | "scheduled";
  times: DepartureTime[];
  /** The soonest of its runs with a vehicle on it, to show on the map; null when none has one. */
  vehicleId: string | null;
}

export interface DepartureGroup {
  direction: Direction | "other";
  /** "Toward Castro", "Toward Embarcadero". */
  title: string;
  rows: DepartureRow[];
}

/** Headsigns too long for a row. */
const SHORT_HEADSIGN: Record<string, string> = { "San Francisco International Airport": "SFO Airport" };
const tidy = (s: string) => s.replace(/\s+/g, " ").trim();

const minutes = (at: number, now: number) => Math.max(0, Math.floor((at - now) / 60));
const fold = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * What leaves `placeId` in the next hour, grouped by direction (inbound toward Embarcadero first
 * when it has anything, then outbound), each line and destination one row with its next three
 * times. A run that finishes here is not a departure.
 */
export function departures(snapshot: Snapshot, staticData: StaticData, placeId: string, now: number): DepartureGroup[] {
  const place = staticData.places.find((p) => p.id === placeId);
  if (!place) return [];
  const stopName = new Map(place.stops.map((s) => [s.id, s]));
  const placeName = new Map(staticData.places.map((p) => [p.id, p.name]));
  const lines = new Map<string, LineInfo>(staticData.lines.map((l) => [`${l.agency}:${l.line}`, l]));

  type Acc = { row: Omit<DepartureRow, "first" | "next" | "live" | "tone" | "vehicleId">; dir: Direction | "other"; ends: string[] };
  const rows = new Map<string, Acc>();
  for (const t of snapshot.trips) {
    const i = t.stops.findIndex((s) => s.placeId === placeId && s.depart >= now && s.depart - now <= HORIZON_SECONDS);
    if (i < 0) continue;
    const stop = t.stops[i]!;
    const last = t.stops[t.stops.length - 1]!;
    // Its last corridor stop is here and it says it goes here: it ends here.
    if (i === t.stops.length - 1 && fold(t.headsign).includes(fold(place.name))) continue;
    const dir: Direction | "other" = t.direction ?? "other";
    const key = `${t.agency}:${t.line}:${t.headsign}:${dir}`;
    let acc = rows.get(key);
    if (!acc) {
      const info = lines.get(`${t.agency}:${t.line}`);
      const s = stopName.get(stop.stopId);
      const bart = t.agency === "bart";
      const where =
        s?.level === "bart" ? "BART platform" : s?.level === "metro" ? "Metro platform" : s ? tidy(s.name) : "";
      // The group already says which way: "To Embarcadero", not "To Embarcadero Station".
      const headsign = SHORT_HEADSIGN[t.headsign] ?? tidy(t.headsign).replace(/ Station$/, "");
      acc = {
        dir,
        ends: [],
        row: {
          key,
          agency: t.agency,
          line: t.line,
          headsign: t.headsign,
          badge: badgeLabel(t),
          color: info?.color ?? "#5b6272",
          textColor: info?.textColor ?? "#ffffff",
          title: bart ? headsign || `${t.line} Line` : (info?.name ?? t.line),
          sub: bart ? `${info?.name ?? `${t.line} Line`} · ${where}` : [headsign ? `To ${headsign}` : "", where].filter(Boolean).join(" · "),
          times: [],
        },
      };
      rows.set(key, acc);
    }
    acc.ends.push(last.placeId);
    acc.row.times.push({
      tripId: t.tripId,
      vehicleId: t.vehicleId,
      at: stop.depart,
      status: !(t.vehicleId !== null && t.vehicleOnTrip) ? "assigned" : t.agency === "bart" ? "estimated" : "live",
    });
  }

  const groups = new Map<Direction | "other", { rows: DepartureRow[]; ends: string[] }>();
  for (const { row, dir, ends } of rows.values()) {
    row.times.sort((a, b) => a.at - b.at);
    const times = row.times.slice(0, TIMES);
    const f = times[0]!;
    const bart = row.agency === "bart";
    const m = minutes(f.at, now);
    const tone: DepartureRow["tone"] = f.status === "live" ? "live" : bart ? "estimated" : "scheduled";
    const rest = times.slice(1).map((t) => String(minutes(t.at, now)));
    const g = groups.get(dir) ?? { rows: [], ends: [] };
    g.rows.push({
      ...row,
      times,
      first: m === 0 ? "now" : `${bart ? "~" : ""}${m} min`,
      next: rest.length ? `then ${rest.join(", ")}` : bart ? "estimated" : tone === "scheduled" ? "scheduled" : "",
      live: tone === "live",
      tone,
      vehicleId: times.find((t) => t.status !== "assigned")?.vehicleId ?? null,
    });
    g.ends.push(...ends);
    groups.set(dir, g);
  }

  const order: (Direction | "other")[] = ["inbound", "outbound", "other"];
  return order
    .filter((d) => groups.has(d))
    .map((d) => {
      const g = groups.get(d)!;
      g.rows.sort((a, b) => a.times[0]!.at - b.times[0]!.at);
      return { direction: d, title: groupTitle(d, g.ends, placeId, placeName), rows: g.rows };
    });
}

/** "Toward Castro": the station most of the group's runs reach last, other than here. */
function groupTitle(d: Direction | "other", ends: string[], here: string, names: Map<string, string>): string {
  const count = new Map<string, number>();
  for (const e of ends) if (e !== here) count.set(e, (count.get(e) ?? 0) + 1);
  const top = [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  if (top) return `Toward ${names.get(top[0]) ?? top[0]}`;
  return d === "inbound" ? "Inbound" : d === "outbound" ? "Outbound" : "Other departures";
}

/** The row as one sentence, for screen readers. */
export function departureLabel(r: DepartureRow, now: number): string {
  const m = minutes(r.times[0]!.at, now);
  const when = m === 0 ? "leaving now" : `in ${m} ${m === 1 ? "minute" : "minutes"}`;
  const state = r.tone === "live" ? ", live" : r.tone === "estimated" ? ", estimated" : ", scheduled";
  const then = r.next.startsWith("then") ? `, ${r.next} minutes` : "";
  return `${r.title}, ${r.sub}: ${when}${state}${then}.`;
}

/**
 * The place nearest `at`, the middle of the open map. It stays `current` until another place is
 * `slackM` metres nearer, so the sheet does not flick between two neighbouring stops as the map drifts.
 */
export function placeInView(places: Place[], at: LatLon, current: Place | null, slackM = 40): Place | null {
  let best: Place | null = null;
  let bestD = Infinity;
  for (const p of places) {
    const d = metresBetween(at, p);
    if (d < bestD) {
      best = p;
      bestD = d;
    }
  }
  if (current && best && current.id !== best.id && metresBetween(at, current) - bestD < slackM) return current;
  return best;
}
