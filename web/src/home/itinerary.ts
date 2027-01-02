// A trip in words: a choice in a list, its legs, and the change between two vehicles. Markup and numbers only, with no
// state of its own, so that a trip that has begun can show the same.
import type { Leg, Trip } from "@tms/shared/city-planner";
import { shortSign } from "../ui/departures";
import { badgeShape, isLive } from "../ui/format";
import { esc, icon } from "./html";
import { badgeOf } from "./map";
import { clockAndHalf, clockTime, half } from "./times";

/** Less than this to spare at a change is tight, in seconds. */
const TIGHT = 120;
/** Seconds that the planner keeps free at a change between trains, whose rides don't say what is left. */
const RAIL_CHANGE = 120;
/** The planner's pace, in metres a minute. */
const PACE = 78;

export const ridesOf = (trip: Pick<Trip, "legs">) => trip.legs.filter((l) => l.kind === "ride");
export const signOf = (leg: Pick<Leg, "destination">) => shortSign(leg.destination).replaceAll("`", "'");

/** What a ride's times are. A "guess" has no vehicle in sight, and its wait is the line's usual one. */
export type Kind = "live" | "estimated" | "scheduled" | "guess";
export const kindOf = (leg: Leg): Kind => leg.scheduled ? "scheduled" : !leg.vehicleId ? "guess" : isLive(leg) ? "live" : "estimated";
const about = (leg: Leg) => kindOf(leg) === "estimated" || kindOf(leg) === "guess" ? "~" : "";

/** "the 22", "the N", "the Yellow Line", "Caltrain". */
export const lineName = ({ line, mode }: Pick<Leg, "line" | "mode">) => mode === "train" ? line : `the ${line}${mode === "bart" ? " Line" : ""}`;
const start = (words: string) => words[0]!.toUpperCase() + words.slice(1);
const agency = ({ mode }: Leg) => mode === "bart" ? "BART" : mode === "train" ? "Caltrain" : "Muni";
const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
/** "9:45 – 10:17 AM", with both halves only where they differ. */
export const span = (a: number, b: number) => `${half(a) === half(b) ? clockTime(a) : clockAndHalf(a)} – ${clockAndHalf(b)}`;

/** Where the rider changes, and whether there is time. Times are in Unix seconds, and lengths in seconds. */
export interface Transfer {
  from: Leg;
  to: Leg;
  arrive: number;
  leave: number;
  /** On foot between the two. */
  walk: number;
  /** For the walk, the way to the platform, and times that are a little off. */
  allow: number;
  /** What is left after that. */
  spare: number;
  /** Nobody can confirm a change when either time is only the timetable's, or worked out. */
  is: "safe" | "tight" | "unconfirmed";
}

/** The trip's one change, or none. */
export function transferOf(trip: Pick<Trip, "legs">): Transfer | undefined {
  const [from, to] = ridesOf(trip);
  if (!from || !to) return;
  const arrive = from.endAt!, leave = to.startAt!, gap = Math.max(0, leave - arrive);
  const between = trip.legs.slice(trip.legs.indexOf(from) + 1, trip.legs.indexOf(to));
  const walk = between.reduce((sum, l) => sum + l.metres / PACE * 60, 0);
  const spare = Math.min(gap, to.margin ?? gap - walk - RAIL_CHANGE);
  const known = [from, to].every((l) => l.vehicleId && l.predicted);
  return { from, to, arrive, leave, walk, allow: gap - spare, spare, is: !known ? "unconfirmed" : spare < TIGHT ? "tight" : "safe" };
}
/** Rounded down, so that nobody is told of time that they don't have. */
export const spareText = (seconds: number) => seconds < 0 ? "No time to spare" : seconds < 60 ? "Under 1 min to spare" : `${Math.floor(seconds / 60)} min to spare`;
export function transferTitle({ is, spare }: Transfer): string {
  if (is === "unconfirmed") return "Connection unconfirmed";
  const text = spareText(spare);
  return is === "tight" ? `Tight · ${text[0]!.toLowerCase()}${text.slice(1)}` : text;
}
function transferReason({ is, from, to, allow, spare }: Transfer): string {
  if (is !== "unconfirmed") return `Allow ${Math.max(1, Math.ceil(allow / 60))} min to walk and ${to.mode === "bus" ? "find the stop" : "reach the platform"}.`;
  const kinds = [from, to].map(kindOf), guess = kinds.indexOf("guess");
  if (guess >= 0) return `No live time for ${lineName([from, to][guess]!)} yet.`;
  const left = spare < 60 ? "under 1" : Math.floor(spare / 60);
  return `About ${left} min to spare, ${kinds.includes("scheduled") ? "by the timetable" : "by estimated times"}.`;
}

export function badge({ line, mode }: Pick<Leg, "line" | "mode">): string {
  const { text, bg, fg } = badgeOf(line, mode);
  return `<span class="h-badge" data-shape="${badgeShape(text)}" style="background:${esc(bg)};color:${esc(fg)}">${esc(text)}</span>`;
}

/** Minutes on foot, all told. */
export const walking = (trip: Trip) => trip.legs.filter((l) => l.kind === "walk").reduce((sum, l) => sum + l.minutes, 0);
export const sets = (trip: Trip) => trip.legs[0]!.startAt!;
export const ends = (trip: Trip) => trip.legs.at(-1)!.endAt!;

/** One way to go, among others: the inside of a button. */
export function choice(trip: Trip): string {
  const rides = ridesOf(trip), change = transferOf(trip), on = walking(trip);
  const marks = rides.length ? rides.map(badge).join(icon("east", 17)) : `<span class="h-badge h-on-foot">${icon("walk", 22)}</span>`;
  const what = change ? `1 transfer · ${change.from.to}` : rides[0] ? `${rides[0].mode === "bart" ? `${rides[0].line} Line` : rides[0].line} · No transfers` : "On foot all the way";
  const kinds = rides.map(kindOf), walk = on ? `Includes ${on === 11 || on === 18 || String(on).startsWith("8") ? "an" : "a"} ${on} min walk` : "No walking";
  const last = change ? transferTitle(change) : !rides.length ? count(on, "minute") : kinds[0] === "scheduled" ? `Scheduled · ${walk[0]!.toLowerCase()}${walk.slice(1)}` : walk;
  const tone = change ? change.is : kinds[0] === "live" || kinds[0] === "estimated" ? "safe" : "unconfirmed";
  return `<span class="h-marked">${marks}</span><b>${rides.some(about) ? "~" : ""}${span(sets(trip), ends(trip))}</b><small>${esc(what)}</small><strong data-is="${tone}">${esc(last)}</strong>${icon("chevron", 17)}`;
}

const legId = (i: number) => `h-p-leg-${i}`;
export const TRANSFER_ID = "h-p-change";

/**
 * The legs of a trip, one under the other. Its rides are buttons with the ids `h-p-leg-0` and `h-p-leg-1`, and its
 * change is one with `TRANSFER_ID`: `legDetails` and `transferDetails` have what they open.
 */
export function itinerary(trip: Trip, now: number): string {
  const rides = ridesOf(trip), change = transferOf(trip), [first] = trip.legs, last = trip.legs.at(-1)!;
  const ride = (leg: Leg, i: number) => {
    const kind = kindOf(leg), sub = i ? [agency(leg)] : [leg.from];
    if (kind === "scheduled") sub.push("Scheduled");
    if (kind === "guess") sub.push("No live time yet");
    return `<button type="button" id="${legId(i)}" class="h-leg">${badge(leg)}<span class="h-copy"><b>${esc(signOf(leg))}</b><small>${esc(sub.join(" · "))}</small></span><strong>${about(leg)}${clockTime(leg.startAt!)}</strong>${icon("chevron", 15)}</button>`;
  };
  const onFoot = (leg: Leg, to: string, when = "") => `<p class="h-on-foot">${icon("walk", 20)}<span>Walk${leg.platform ? " and exit ·" : ""} ${leg.minutes + (leg.platform ?? 0)} min${to && ` to ${esc(to)}`}</span>${when && `<strong>${when}</strong>`}</p>`;
  const before = first!.kind === "walk" && rides.length ? onFoot(first!, rides[0]!.from, first!.startAt! <= now + 30 ? "Leave now" : `Leave ${clockTime(first!.startAt!)}`) : "";
  const after = last.kind === "walk" ? onFoot(last, rides.length ? "" : "there") : "";
  const changing = change && `<button type="button" id="${TRANSFER_ID}" class="h-change" data-is="${change.is}"><span><b>${esc(change.from.to)}</b><strong>${about(change.from)}${clockTime(change.arrive)}</strong></span>
    <span class="h-spare">${icon(change.is === "safe" ? "change" : change.is === "tight" ? "warn" : "info", 18)}${transferTitle(change)}</span><small>${esc(transferReason(change))}</small>${icon("chevron", 15)}</button>`;
  const kinds = rides.map(kindOf), final = kinds.at(-1);
  const arrival = final === "scheduled" ? "Scheduled arrival" : "Arrive";
  return `${before}<div class="h-legs"${rides[0] ? ` style="--first:${esc(badgeOf(rides[0].line, rides[0].mode).bg)}"` : ""} data-rides="${rides.length}">${rides[0] ? ride(rides[0], 0) : ""}${changing ?? ""}${rides[1] ? ride(rides[1], 1) : ""}${after}
    <div class="h-arrive"><i></i><span>${arrival}</span><strong>${final === "estimated" || final === "guess" ? "~" : ""}${clockAndHalf(ends(trip))}</strong></div></div>`;
}

/** What a ride's button opens. */
export function legDetails(leg: Leg): { title: string; body: string } {
  const kind = kindOf(leg), time = (at: number) => `${about(leg)}${clockAndHalf(at)}`;
  const source = { live: "", estimated: "These times are estimates.", scheduled: "These times are from the timetable.", guess: "No vehicle is in sight yet, so these times are from how often it usually runs." }[kind];
  const later = (leg.later ?? []).map((l) => {
    const sure = isLive({ ...l, mode: leg.mode });
    return `${l.line === leg.line ? "" : `${l.line} `}${l.vehicleId && !sure ? "~" : ""}${clockAndHalf(l.startAt)}${l.vehicleId ? "" : " scheduled"}`;
  });
  return {
    title: `${start(lineName(leg).replace(/^the /, ""))} · ${signOf(leg)}`,
    body: `<p>Get on at ${esc(leg.from)} · ${time(leg.startAt!)}</p><p>Get off at ${esc(leg.to)} · ${time(leg.endAt!)}</p><p>${count(leg.stops, "stop")}</p>${source && `<p>${source}</p>`}${later.length ? `<p>After that: ${esc(later.join(", "))}</p>` : ""}`,
  };
}
/** What the change's button opens. */
export function transferDetails(change: Transfer): { title: string; body: string } {
  const { from, to, arrive, leave, walk, allow } = change, feet = Math.ceil(walk / 60), rest = Math.max(0, Math.ceil(allow / 60) - feet);
  const parts = [...(feet ? [`${feet} min walk`] : []), ...(rest ? [`${rest} min to ${to.mode === "bus" ? "find the stop, and in case times change" : "reach the platform, and in case times change"}`] : [])];
  return {
    title: from.to,
    body: `<p>${start(lineName(from))} gets in at ${about(from)}${clockAndHalf(arrive)}. ${start(lineName(to))} leaves ${to.from === from.to ? "" : `${esc(to.from)} `}at ${about(to)}${clockAndHalf(leave)}.</p>
      ${change.is === "unconfirmed" ? `<p>${esc(transferReason(change))} Check the sign at the stop before boarding.</p>` : `<p>${parts.join("<br>")}</p><p><b>${transferTitle(change)}</b></p>`}<p>Step-free access hasn’t been checked.</p>`,
  };
}
