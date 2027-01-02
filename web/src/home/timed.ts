// A trip at a time that the rider chose, in words: among others, and step by step. Markup only, as itinerary.ts.
import type { Leg, Trip, When } from "@tms/shared/city-planner";
import { esc, icon } from "./html";
import { badge, ends, lineName, ridesOf, sets, signOf, span, spareText, transferOf, walking } from "./itinerary";
import { clockAndHalf } from "./times";
import { dayOf, shortDay } from "./when";

/** The days are said as soon as one of them isn't the chosen one. */
function times(trip: Trip, when: When): string {
  const a = sets(trip), b = ends(trip), same = dayOf(a) === dayOf(b);
  if (same && dayOf(a) === dayOf(when.at)) return span(a, b);
  return same ? `${shortDay(a)} · ${span(a, b)}` : `${shortDay(a)} · ${clockAndHalf(a)} – ${shortDay(b)} · ${clockAndHalf(b)}`;
}
/** How it keeps to the time, in whole minutes that are never more than there are. */
function keeps(trip: Trip, { mode, at }: When): string {
  const early = Math.floor((at - (mode === "leave" ? sets(trip) : ends(trip))) / 60);
  return early < 1 ? mode === "leave" ? "Leave on time" : "Arrive on time" : mode === "leave" ? `Leave ${early} min earlier` : `Arrive ${early} min early`;
}
const lasting = (trip: Trip) => `${Math.max(1, Math.round((ends(trip) - sets(trip)) / 60))} min`;

/** One way to go, among others: the inside of a button. */
export function timedChoice(trip: Trip, when: When): string {
  const rides = ridesOf(trip);
  const marks = rides.length ? rides.map(badge).join(icon("east", 17)) : `<span class="h-badge h-on-foot">${icon("walk", 22)}</span>`;
  const what = rides.length > 1 ? "1 transfer" : !rides[0] ? "On foot all the way" : rides[0].mode === "bus" ? "Direct bus" : "Direct train";
  return `<span class="h-marked">${marks}</span><b>${esc(times(trip, when))}</b><small>${what} · ${lasting(trip)}</small><strong data-is="safe">${keeps(trip, when)}</strong>${icon("chevron", 17)}`;
}

/** From door to door, with a time at each step. */
export function timedItinerary(trip: Trip, when: When, from: string, to: string): string {
  const rides = ridesOf(trip), change = transferOf(trip), [first] = trip.legs, last = trip.legs.at(-1)!, a = sets(trip), b = ends(trip);
  const days = dayOf(a) !== dayOf(b) || dayOf(a) !== dayOf(when.at), on = (at: number) => days ? `${shortDay(at)} · ` : "";
  const step = (at: number, title: string, text: string, mark = "<i></i>") => `<li><span>${mark}</span><div><b>${esc(title)}</b><small>${esc(text)}</small></div><strong>${clockAndHalf(at)}</strong></li>`;
  const board = (leg: Leg) => step(leg.startAt!, `Toward ${signOf(leg)}`, `Board ${lineName(leg)} at ${leg.from}${leg.scheduled ? "" : " · Live times"}`, badge(leg));
  const walk = first!.kind === "walk" && rides.length, access = walk ? Math.round((first!.endAt! - first!.startAt!) / 60 + (rides[0]!.platform ?? 0)) : 0;
  const steps = [
    step(a, from, on(a) + (!rides.length ? `Walk ${walking(trip)} min` : access ? `Walk${rides[0]!.platform ? " and access" : ""} · ${access} min` : "You start at the stop")),
    ...rides.flatMap((leg, i) => [
      board(leg),
      ...(i || !change ? [] : [step(change.arrive, leg.to, `${Math.ceil(change.allow / 60)} min to transfer · ${spareText(change.spare).toLowerCase()}`)]),
    ]),
    ...(rides.length ? [step(rides.at(-1)!.endAt!, rides.at(-1)!.to, `Get off${last.kind === "walk" ? ` · Walk${last.platform ? " and exit ·" : ""} ${last.minutes + (last.platform ?? 0)} min` : ""}`)] : []),
    step(b, to, `${on(b)}Arrive at your destination`),
  ];
  return `<ol class="h-steps">${steps.join("")}</ol>`;
}
