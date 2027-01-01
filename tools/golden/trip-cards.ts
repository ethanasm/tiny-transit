// What the Lock Screen says at each part of an All SF trip. The Worker sends it (worker/src/trip-card.ts)
// to a card that the iPhone made by itself (CityActivity.swift), so the two have to say the same.
import type { Leg } from "../../shared/src/city-planner";
import { type Badges, cardOf, type Progress } from "../../worker/src/trip-card";

const NOW = 1_800_000_000;
const walk = (over: Partial<Leg>): Leg => ({ kind: "walk", from: "", to: "", path: [], minutes: 4, metres: 300, line: "", mode: "", destination: "", stops: 0, wait: 0, vehicleId: "", ...over });
const ride = (over: Partial<Leg>): Leg => walk({ kind: "ride", line: "M", mode: "metro", destination: "Embarcadero", stops: 3, minutes: 6, vehicleId: "muni:1", predicted: true, ...over });
const FIRST = ride({
  from: "Church", to: "Powell", platform: 1, startAt: NOW + 600, endAt: NOW + 960,
  calls: [{ name: "Van Ness", at: NOW + 720 }, { name: "Civic Center", at: NOW + 840 }, { name: "Powell", at: NOW + 960 }],
  later: [{ vehicleId: "muni:2", line: "K", destination: "Embarcadero", path: [], stops: 3, minutes: 6, metres: 2000, predicted: true, startAt: NOW + 1200, endAt: NOW + 1560, calls: [] }],
});
const SECOND = ride({ from: "Powell", to: "Mission St & 24th St", line: "Yellow", mode: "bart", destination: "Millbrae", stops: 2, minutes: 5, vehicleId: "bart:1", startAt: NOW + 1260, endAt: NOW + 1560 });
const LAST = walk({ from: "", minutes: 2, metres: 161, startAt: NOW + 1560, endAt: NOW + 1680 });
const LEGS = [walk({ startAt: NOW + 300, endAt: NOW + 540 }), FIRST, SECOND, LAST];

const rgb = (r: number, g: number, b: number) => ({ r: r / 255, g: g / 255, b: b / 255 });
const BADGES: Badges = {
  M: { text: "M", background: rgb(0, 102, 51), foreground: rgb(255, 255, 255) },
  K: { text: "K", background: rgb(51, 102, 153), foreground: rgb(255, 255, 255) },
  Yellow: { text: "Y", background: rgb(255, 204, 0), foreground: rgb(0, 0, 0) },
};
const at = (i: number, over: Partial<Leg>, legs = LEGS) => legs.map((l, j) => (i === j ? { ...l, ...over } : l));

const CASES: [name: string, legs: Leg[], progress: Progress, after: number][] = [
  ["time to spare before the first walk", LEGS, { step: 0, aboard: false }, 0],
  ["time to leave", LEGS, { step: 0, aboard: false }, 250],
  ["waiting at the stop", LEGS, { step: 1, aboard: false }, 560],
  ["on the train", LEGS, { step: 1, aboard: true }, 640],
  ["one stop left", LEGS, { step: 1, aboard: true }, 850],
  ["late into its stop", at(1, { calls: [{ name: "Powell", at: NOW + 960, by: NOW + 1100 }] }), { step: 1, aboard: true }, 1000],
  ["changing trains", LEGS, { step: 2, aboard: false }, 1000],
  ["nothing in sight for the change", at(2, { vehicleId: "", startAt: undefined, endAt: undefined }), { step: 2, aboard: false }, 1000],
  ["walking to a train that isn't in sight", at(1, { vehicleId: "", startAt: undefined, endAt: undefined, later: undefined }), { step: 0, aboard: false }, 0],
  ["on the last train, without a list of stops", LEGS.slice(0, 3), { step: 2, aboard: true }, 1300],
  ["the last walk", LEGS, { step: 3, aboard: false }, 1600],
];

export const tripCards = () => ({
  badges: BADGES,
  cases: CASES.map(([name, legs, progress, after]) => ({ name, legs, progress, now: NOW + after, card: cardOf({ legs, minutes: 0, walking: 0, live: true }, progress, BADGES, NOW + after) })),
});
