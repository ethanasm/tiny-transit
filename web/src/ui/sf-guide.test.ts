import type { Leg, Trip } from "@tms/shared/city-planner";
import { describe, expect, it } from "vitest";
import { ahead, boarded, slipped } from "@tms/shared/city-progress";
import { guide, nextRide, onNext, type Progress, trainNow } from "./sf-guide";

const now = 1_800_000_000;
const leg = (over: Partial<Leg>): Leg => ({ kind: "walk", from: "Home", to: "Church", path: [], minutes: 4, metres: 300, line: "", mode: "",
  destination: "", stops: 0, wait: 0, vehicleId: "", ...over });
const calls = [{ name: "Van Ness", at: now + 720 }, { name: "Civic Center", at: now + 840 }, { name: "Powell", at: now + 960 }];
const later = { vehicleId: "k", line: "K", destination: "Embarcadero", path: [], stops: 3, minutes: 6, metres: 2000, predicted: true,
  startAt: now + 1200, endAt: now + 1560, calls: calls.map(c => ({ ...c, at: c.at + 600 })) };
const trip: Trip = { minutes: 20, walking: 6, live: true, legs: [
  leg({ startAt: now + 300, endAt: now + 540 }),
  leg({ kind: "ride", from: "Church", to: "Powell", line: "M", mode: "metro", destination: "Embarcadero", stops: 3, minutes: 6, vehicleId: "m",
    platform: 1, startAt: now + 600, endAt: now + 960, predicted: true, calls, later: [later] }),
  leg({ from: "Powell", to: "Work", minutes: 2, startAt: now + 960, endAt: now + 1080 }),
] };
const at = (progress: Partial<Progress>, t: number, of = trip, fresh = true) => guide(of, { step: 0, aboard: false, ...progress }, now + t, fresh)!;

describe("where the rider's train is", () => {
  const seen = (train: Partial<NonNullable<Leg["train"]>>, aboard = false, line = {}) =>
    trainNow({ ...trip.legs[1]!, ...line, train: { where: "At Castro", time: now - 130, path: [], ...train } }, aboard, now);
  it("says how far it is and how old the report", () => {
    expect(seen({ away: 1 })).toEqual({ where: "At Castro", detail: "M is 1 stop away · seen 2 min ago" });
    expect(seen({ away: 3, time: now - 20 })!.detail).toBe("M is 3 stops away · seen just now");
    expect(seen({ away: 0 })!.detail).toBe("M is at your stop · seen 2 min ago");
    expect(seen({}, true)!.detail).toBe("You’re on the M · seen 2 min ago");
  });
  it("calls BART's places estimates, and a train that has yet to set off no place at all", () => {
    expect(seen({ away: 2, time: now, estimated: true }, false, { line: "Yellow", mode: "bart" })!.detail).toBe("Yellow Line is 2 stops away · estimated just now");
    expect(seen({ where: "Hasn’t started this trip yet", waiting: true })!.detail).toBe("Where the M is");
    expect(seen({ waiting: true, finishing: true })!.detail).toBe("M is on another trip first · seen 2 min ago");
  });
  it("says nothing without a train", () => {
    expect(trainNow({ ...trip.legs[1]!, vehicleId: "" }, false, now)).toBeUndefined();
    expect(trainNow(undefined, false, now)).toBeUndefined();
  });
});

describe("what to do next on an All SF trip", () => {
  it("counts down to when to be at the station, not to the train", () => {
    expect(at({}, 0)).toMatchObject({ kicker: "Leave in 5 min", tone: "good", number: "9 min" });
    expect(at({}, 0).title).toMatch(/^Be at Church by /);
    expect(at({}, 0).detail).toMatch(/^4 min walk · M leaves at /);
    expect(at({}, 300).kicker).toBe("Leave now");
    expect(at({}, 400)).toMatchObject({ kicker: "You should be on your way", number: "2 min" });
  });

  it("goes by the walk that is left when it knows where the rider is", () => {
    const walked = (minutes: number, endAt: number) => ({ ...trip, legs: [{ ...trip.legs[0]!, minutes, endAt: now + endAt }, ...trip.legs.slice(1)] });
    expect(at({ walkFrom: 4 }, 400, walked(1, 460)).kicker).toBe("On time, 1 min to spare");
    expect(at({ walkFrom: 4 }, 500, walked(1, 560)).kicker).toBe("Hurry");
    expect(at({ walkFrom: 4 }, 500, walked(4, 740)).kicker).toBe("You’ll probably miss it");
    expect(at({ walkFrom: 4 }, 640, walked(4, 880))).toMatchObject({ kicker: "That M has left", number: "9 min", detail: "4 min walk left to Church" });
  });

  it("never calls a time live that isn't the agency's own prediction, nor any of BART's", () => {
    const with_ = (over: Partial<Leg>) => ({ ...trip, legs: trip.legs.map(l => l.kind === "ride" ? { ...l, ...over } : l) });
    for (const over of [{ mode: "bart", line: "Yellow" }, { predicted: false }]) {
      expect(at({}, 0, with_(over))).toMatchObject({ kicker: "Leave in ~5 min", tone: "", number: "~9 min" });
      expect(at({}, 0, with_(over)).detail).toMatch(/ · Estimated$/);
      expect(at({ step: 1 }, 480, with_(over))).toMatchObject({ kicker: "Estimated", tone: "", number: "~2 min" });
      expect(at({ step: 1, aboard: true }, 640, with_(over)).detail).toMatch(/ · Estimated$/);
    }
  });

  it("counts to the train at the stop, then the stops on board", () => {
    expect(at({ step: 1 }, 480)).toMatchObject({ kicker: "Live", number: "2 min", title: "M toward Embarcadero" });
    expect(at({ step: 1 }, 480, trip, false).kicker).toBe("Updating…");
    expect(boarded(trip, 1, now + 615)).toBe(false);
    expect(boarded(trip, 1, now + 621)).toBe(true);
    expect(boarded(trip, 0, now + 621)).toBe(false);
    const on = { step: 1, aboard: true };
    expect(at(on, 621)).toMatchObject({ kicker: "On the M", tone: "good", title: "Get off at Powell", detail: expect.stringContaining("3 stops") });
    expect(at(on, 850)).toMatchObject({ kicker: "Get off next", tone: "hurry", number: "1 min" });
    expect(at(on, 970)).toMatchObject({ kicker: "Get off now", number: "Now" });
    expect(at({ step: 2 }, 970)).toMatchObject({ number: "1 min", title: "Walk to Work" });
  });

  it("takes the rider off a train that turns out to be late, but not off one that is back on its next trip", () => {
    const due = (startAt: number) => ({ ...trip, legs: trip.legs.map((l, i) => i === 1 ? { ...l, startAt } : l) });
    expect(slipped(trip, due(now + 780), 1, now + 630)).toBe(true);
    expect(slipped(trip, trip, 1, now + 630)).toBe(false);
    expect(slipped(trip, due(now + 2400), 1, now + 630)).toBe(false);
  });

  it("keeps waiting for a train that was last seen short of the stop", () => {
    const held = { ...trip, legs: trip.legs.map((l, i) => i === 1 ? { ...l, boardBy: now + 800 } : l) };
    expect(boarded(held, 1, now + 700)).toBe(false);
    expect(nextRide(held, { step: 1, aboard: false }, now + 700)).toBeUndefined();
    // Before it is due, only the agency's time counts: the train may well make it.
    expect(at({ step: 1 }, 480, held)).toMatchObject({ number: "2 min", detail: expect.stringMatching(/^Leaves Church at /) });
    expect(at({ step: 1 }, 700, held)).toMatchObject({ kicker: "Live", number: "Late" });
    expect(at({}, 700, held).kicker).toBe("It’s late, so keep going");
    expect(at({ step: 1 }, 700, held).detail).toMatch(/^Was due at Church at /);
    expect(boarded(held, 1, now + 821)).toBe(true);
  });

  it("doesn't count a stop that a late train is still short of", () => {
    const late = { ...trip, legs: trip.legs.map((l, i) => i === 1 ? { ...l, calls: [calls[0]!, calls[1]!, { ...calls[2]!, by: now + 1100 }] } : l) };
    expect(ahead(late.legs[1]!, now + 1000)).toHaveLength(1);
    expect(at({ step: 1, aboard: true }, 1000, late)).toMatchObject({ kicker: "Get off next", number: "1 stop" });
    expect(at({ step: 1, aboard: true }, 1000, late).detail).toMatch(/^Was due at /);
  });

  it("offers the next train once this one has left, and goes on with it", () => {
    const waiting = { step: 1, aboard: false };
    expect(nextRide(trip, waiting, now + 590)).toBeUndefined();
    expect(nextRide(trip, { step: 0, aboard: false }, now + 610)).toBe(later);
    // Long after, too: nobody knows whether they are on it.
    expect(nextRide(trip, { step: 1, aboard: true }, now + 1100)).toBe(later);
    const caught = onNext(trip, 1, nextRide(trip, { step: 1, aboard: true }, now + 700)!);
    expect(caught.legs[1]).toMatchObject({ line: "K", vehicleId: "k", from: "Church", to: "Powell", startAt: now + 1200, later: [] });
    expect(at(waiting, 700, caught)).toMatchObject({ number: "8 min", title: "K toward Embarcadero" });
  });

  it("says when a train is a guess", () => {
    const unseen = { ...trip, legs: trip.legs.map((l, i) => i === 1 ? { ...l, vehicleId: "", wait: 6 } : l) };
    expect(at({}, 0, unseen)).toMatchObject({ kicker: "Leave now", number: "4 min", detail: "No M in sight yet, so this is a guess" });
    expect(at({ step: 1 }, 0, unseen)).toMatchObject({ kicker: "Waiting", number: "~6 min" });
    expect(nextRide(unseen, { step: 1, aboard: false }, now + 700)).toBeUndefined();
  });
});
