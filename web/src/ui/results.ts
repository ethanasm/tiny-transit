// The trip rows as plain strings: arrive time, ride length, minutes to board and a status in
// words. Pure, no DOM, so it is tested on its own; sheet.ts draws it.
import type { LineInfo, Mode, TripOption, TripPrediction } from "@tms/shared";
import type { Freshness } from "../vehicles/freshness";
import { ageText, badgeLabel, clockTime } from "./format";

export type Tone = "live" | "estimated" | "faded" | "scheduled";

export interface ResultRow {
  tripId: string;
  badge: string;
  color: string;
  textColor: string;
  mode: Mode | "other";
  /** "Arrive 9:52", "Arrive ~9:52" for an estimated train. */
  arrive: string;
  /** "9 min ride". */
  ride: string;
  /** Big number on the right: "3", or "now". */
  board: string;
  /** Under it: "min to board", or "boarding". */
  boardUnit: string;
  tone: Tone;
  /** "Live · between Montgomery and Powell", "Scheduled · not on its way yet". */
  status: string;
  /** The whole row as one sentence, for screen readers. */
  label: string;
}

export interface RowInput {
  line: LineInfo | undefined;
  /** How its vehicle is drawn, or null when it has none on the map or in the feed. */
  fresh: Freshness | null;
  /** describeVehicle's words for where its vehicle is, or "" with no position. */
  where: string;
  /** Seconds since its vehicle's position was true. */
  fixAge: number;
  /** Corridor stops its vehicle makes before yours, when known. */
  stopsAway: number | null;
  now: number;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/**
 * describeVehicle's sentence cut down to fit after "Live · ": "at Powell", "between Montgomery and
 * Powell", else how many stops away it is, else the distance.
 */
export function shortWhere(where: string, stopsAway: number | null): string {
  if (!where) return stopsAway ? `${plural(stopsAway, "stop")} away` : "not reporting a position";
  const at = /^At the (?:platform|stop) at (.+)$/.exec(where);
  if (at) return `at ${at[1]}`;
  const between = /^(?:In the tunnel|On the street), (between .+)$/.exec(where);
  if (between) return between[1]!;
  if (stopsAway) return `${plural(stopsAway, "stop")} away`;
  const from = /^(?:In the tunnel|On the street|Off [^,]+), (.+) from .+$/.exec(where);
  if (from) return `${from[1]} away`;
  return lower(where);
}

/** Distinct corridor places a run calls at, from now, before the stop you board at. Null if it doesn't call there. */
export function stopsBefore(trip: TripPrediction, boardStopId: string, now: number): number | null {
  const ahead = trip.stops.filter((s) => s.depart >= now);
  const i = ahead.findIndex((s) => s.stopId === boardStopId);
  if (i < 0) return null;
  return new Set(ahead.slice(0, i).map((s) => s.placeId)).size;
}

export function rowModel(o: TripOption, r: RowInput): ResultRow {
  const bart = o.agency === "bart";
  const min = Math.max(0, Math.floor((o.boardAt - r.now) / 60));
  const ride = Math.max(1, Math.round((o.arriveAt - o.boardAt) / 60));
  const arrive = `${bart ? "~" : ""}${clockTime(o.arriveAt)}`;

  let tone: Tone;
  let status: string;
  if (o.status === "assigned") {
    // BART predicts trains before they reach the corridor; they just aren't drawn yet.
    tone = "scheduled";
    status = bart ? "Estimated · not on the map yet" : "Scheduled · not on its way yet";
  } else if (r.fresh === null) {
    tone = "faded";
    status = "Not reporting a position";
  } else if (r.fresh === "estimated") {
    tone = "estimated";
    status = `Estimated · ${shortWhere(r.where, r.stopsAway)}`;
  } else if (r.fresh === "faded") {
    tone = "faded";
    status = `Last seen ${ageText(r.fixAge)}`;
  } else {
    tone = "live";
    status = `Live · ${shortWhere(r.where, r.stopsAway)}`;
  }

  const name = r.line?.name ?? (bart ? `${o.line} Line` : o.line);
  const boardWhen = min === 0 ? "board now" : `board in ${plural(min, "minute")}`;
  return {
    tripId: o.tripId,
    badge: badgeLabel(o),
    color: r.line?.color ?? "#5b6272",
    textColor: r.line?.textColor ?? "#ffffff",
    mode: r.line?.mode ?? (bart ? "bart" : "other"),
    arrive: `Arrive ${arrive}`,
    ride: `${ride} min ride`,
    board: min === 0 ? "now" : String(min),
    boardUnit: min === 0 ? "boarding" : "min to board",
    tone,
    status,
    label: `${name}${o.headsign ? ` to ${o.headsign}` : ""}: ${boardWhen}, arrive ${arrive}, ${ride} minute ride. ${status.replace(" · ", ", ")}.`,
  };
}

export interface ModeChip {
  mode: Mode | "all";
  label: string;
  count: number;
}

const MODE_ORDER: Mode[] = ["metro", "bart", "streetcar", "bus", "cablecar"];
const MODE_LABEL: Record<Mode, string> = { metro: "Metro", bart: "BART", streetcar: "Streetcar", bus: "Bus", cablecar: "Cable car" };

/** "All" then one chip per mode present, or none when every row is the same mode. */
export function modeChips(rows: Pick<ResultRow, "mode">[]): ModeChip[] {
  const counts = new Map<Mode, number>();
  for (const r of rows) if (r.mode !== "other") counts.set(r.mode, (counts.get(r.mode) ?? 0) + 1);
  if (counts.size < 2) return [];
  return [
    { mode: "all", label: "All", count: rows.length },
    ...MODE_ORDER.filter((m) => counts.has(m)).map((m) => ({ mode: m, label: MODE_LABEL[m], count: counts.get(m)! })),
  ];
}

/** The heading: "8 ways to Castro". */
export function resultsTitle(count: number, dest: string): string {
  return `${count === 1 ? "1 way" : `${count} ways`} to ${dest}`;
}

/** Beside the heading: "fastest arrives 9:52", plus the walk to the origin when known. */
export function resultsNote(options: TripOption[], walkMin: number | null, origin: string): string {
  const parts: string[] = [];
  const first = options[0];
  if (first) parts.push(`fastest arrives ${first.agency === "bart" ? "~" : ""}${clockTime(first.arriveAt)}`);
  if (walkMin !== null) parts.push(`${walkMin} min walk to ${origin}`);
  return parts.join(" · ");
}
