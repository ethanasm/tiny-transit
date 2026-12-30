import { describe, expect, it } from "vitest";
import { follow, locate, search, trips, type Trip, type Vehicle } from "./city-planner";

const now = 1000;
const here = locate(37.7675, -122.431)!;
const ferry = search("Ferry Building")[0]!;
const train = (id: string, x: number, y: number, time = now): Vehicle => ({ id, line: "M", x, y, angle: 58, time });
const first = train("first", 665.21, 609.74), second = train("second", 589.38, 650.29);
const plan = () => trips(here, ferry, [first, second], now).find(t => t.legs[1]?.vehicleId === "first")!;
const ride = (trip: Trip) => trip.legs[1]!;

describe("a trip in progress", () => {
  it("offers the next train of the line for a rider who misses the first", () => {
    const trip = plan();
    expect(ride(trip).later!.map(l => l.vehicleId)).toEqual(["second"]);
    expect(ride(trip).later![0]!.startAt).toBeGreaterThan(ride(trip).startAt!);
  });

  it("offers the next train of any line that goes to the same stop", () => {
    const n = { ...train("n", 0, 0), line: "K", direction: 1, destination: "Embarcadero", angle: 0,
      stops: { Church: now + 500, "Van Ness": now + 600, "Civic Center": now + 660, Powell: now + 720, Montgomery: now + 780, Embarcadero: now + 840 } };
    const trip = plan(), missed = trips(here, ferry, [first, second, n], now).find(t => t.legs[1]?.vehicleId === "first")!;
    const board = ride(missed).startAt!;
    expect(board).toBeLessThan(now + 500);
    expect(ride(missed).later![0]).toMatchObject({ vehicleId: "n", line: "K", startAt: now + 500, endAt: now + 840, predicted: true, stops: ride(trip).stops });
    expect(ride(missed).later![0]!.calls.at(-1)).toEqual({ name: "Embarcadero", at: now + 840 });
    // A trip under way keeps looking at every line too.
    expect(ride(follow(missed, 0, false, [first, second, n], now)).later![0]!.vehicleId).toBe("n");
    // On that train, the trip goes on by its line.
    const { vehicleId, line, startAt, endAt } = ride(missed).later![0]!;
    const caught = { ...missed, legs: missed.legs.map((l, i) => i === 1 ? { ...l, vehicleId, line, startAt, endAt } : l) };
    expect(ride(follow(caught, 1, false, [first, second, n], now + 30))).toMatchObject({ vehicleId: "n", line: "K", startAt: now + 500 });
    // It has to be the same stop: the J is on the street over Church.
    const j = { ...n, id: "j", line: "J" };
    expect(ride(trips(here, ferry, [first, j], now).find(t => t.legs[1]?.vehicleId === "first")!).later).toEqual([]);
  });

  it("moves the time to leave when the train is late", () => {
    const trip = plan();
    // Half a minute on, the train has not moved.
    const later = follow(trip, 0, false, [train("first", 665.21, 609.74, now + 30), second], now + 30);
    expect(ride(later).startAt).toBe(ride(trip).startAt! + 30);
    expect(later.legs[0]!.startAt).toBe(trip.legs[0]!.startAt! + 30);
    expect(later.legs.at(-1)!.endAt).toBe(trip.legs.at(-1)!.endAt! + 30);
  });

  it("counts what is left of the walk from where the phone is", () => {
    const trip = plan();
    const [a, b] = [trip.legs[0]!.path[0]!, trip.legs[0]!.path.at(-1)!];
    const halfway = { name: "My location", detail: "", x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const later = follow(trip, 0, false, [first, second], now + 10, halfway);
    expect(later.legs[0]!.minutes).toBeLessThan(trip.legs[0]!.minutes);
    expect(ride(later).startAt).toBe(ride(trip).startAt);
  });

  it("keeps the train's times while it is missing from the reports", () => {
    const trip = plan();
    const later = follow(trip, 0, false, [second], now + 30);
    expect(ride(later)).toMatchObject({ vehicleId: "first", startAt: ride(trip).startAt, endAt: ride(trip).endAt });
  });

  it("never swaps the first train once it has gone, but leaves the next one ready", () => {
    const trip = plan();
    const at = now + 400;
    const later = follow(trip, 1, false, [train("first", 820, 520, at), train("second", 665.21, 609.74, at)], at);
    expect(ride(later).vehicleId).toBe("first");
    expect(ride(later).startAt).toBeLessThan(at);
    expect(ride(later).later![0]!.vehicleId).toBe("second");
  });

  it("counts down the stops on board", () => {
    const trip = plan();
    const at = ride(trip).startAt! + 120;
    const van = search("Civic Center")[0]!;
    const later = follow(trip, 1, true, [train("first", van.x, van.y, at)], at);
    const ahead = ride(later).calls!.filter(c => c.at >= at).map(c => c.name);
    expect(ahead.slice(-3)).toEqual(["Powell", "Montgomery", "Embarcadero"]);
    expect(ahead).not.toContain("Van Ness");
    expect(later.legs[2]!.startAt).toBe(ride(later).endAt);
  });

  it("lets a walk run down on the clock when the phone's place isn't known", () => {
    const trip = plan();
    const left = trip.legs[0]!.startAt!;
    const [half, late] = [60, 900].map(s => follow(trip, 0, false, [], left + s));
    expect(half!.legs[0]).toMatchObject({ startAt: left, endAt: left + trip.legs[0]!.minutes * 60 });
    expect(late!.legs[0]!.endAt).toBe(trip.legs[0]!.endAt);
    // The last walk begins as the ride ends.
    const off = trip.legs[2]!.startAt!;
    expect(follow(trip, 2, false, [], off + 300).legs[2]!.endAt).toBe(trip.legs[2]!.endAt);
    expect(follow(trip, 2, false, [], off + 900).legs[2]!.endAt).toBe(trip.legs[2]!.endAt);
  });

  it("sets a walk right by where the phone is, without starting it again", () => {
    const trip = plan();
    const at = trip.legs[0]!.startAt! + 60;
    const later = follow(trip, 0, false, [first, second], at, here);
    expect(later.legs[0]).toMatchObject({ startAt: trip.legs[0]!.startAt, endAt: at + trip.legs[0]!.minutes * 60 });
  });

  it("keeps the next train ready for a rider who was left behind", () => {
    const trip = plan();
    const at = ride(trip).startAt! + 200;
    const later = follow(trip, 1, true, [train("first", 820, 520, at), train("second", 665.21, 609.74, at)], at);
    expect(ride(later).vehicleId).toBe("first");
    expect(ride(later).later![0]!.vehicleId).toBe("second");
  });

  it("plans only connections that following the trip keeps", () => {
    const start = search("16th Street / Mission")[0]!, end = search("Ocean Beach")[0]!;
    const civic = search("Civic Center")[0]!, sixteenth = search("16th Street / Mission")[0]!;
    for (let gap = 0; gap <= 300; gap += 30) {
      const fleet: Vehicle[] = [
        { id: "y", line: "Yellow", destination: "Antioch", x: sixteenth.x, y: sixteenth.y, angle: 20, time: now, direction: 0,
          stops: { "16th Street / Mission": now + 95, "Civic Center": now + 275, Embarcadero: now + 580 } },
        { id: "n", line: "N", destination: "Ocean Beach", x: civic.x, y: civic.y, angle: 235, time: now, direction: 0,
          stops: { Embarcadero: now + 580 + gap, "Civic Center": now + 875 + gap, "Ocean Beach": now + 2700 + gap } },
      ];
      for (const trip of trips(start, end, fleet, now)) {
        const later = follow(trip, 0, false, fleet, now);
        expect(later.legs.map(l => l.vehicleId)).toEqual(trip.legs.map(l => l.vehicleId));
        expect(later.legs.at(-1)!.endAt).toBe(trip.legs.at(-1)!.endAt);
      }
    }
  });

  it("keeps the arrival of a trip with no train in sight", () => {
    const sixteenth = search("16th Street / Mission")[0]!, ocean = search("Ocean Beach")[0]!;
    for (const trip of [...trips(here, ferry, [], now), ...trips(sixteenth, ocean, [], now)]) {
      expect(follow(trip, 0, false, [], now).legs.at(-1)!.endAt).toBe(trip.legs.at(-1)!.endAt);
    }
  });

  it("allows for the platform under Church, but not for the J outside", () => {
    const at = (line: string) => trips(here, ferry, [], now).find(t => t.legs[1]?.line === line)?.legs[1]?.platform;
    expect(at("J")).toBe(0);
    expect(plan().legs[1]!.platform).toBe(1);
  });

  it("picks a connection that can be met, and drops one that can't", () => {
    const start = search("16th Street / Mission")[0]!, end = search("Ocean Beach")[0]!;
    const trip = trips(start, end, [], now)[0]!;
    expect(trip.legs.map(l => l.mode)).toEqual(["bart", "metro"]);
    const n = (id: string, x: number, y: number): Vehicle => ({ id, line: "N", destination: "Ocean Beach", x, y, angle: 235, time: now });
    const emb = search("Embarcadero")[0]!;
    const met = follow(trip, 0, false, [n("n", emb.x, emb.y)], now);
    // No BART train is in sight, so the N leaves long before the rider gets to it.
    expect(met.legs[1]!.vehicleId).toBe("");
    expect(met.legs[1]!.startAt).toBeGreaterThan(met.legs[0]!.endAt!);
    const soon = follow({ ...trip, legs: trip.legs.map((l, i) => i ? l : { ...l, minutes: 1, endAt: now + 30, startAt: now - 60 }) },
      0, true, [n("n", emb.x, emb.y)], now);
    expect(soon.legs[1]!.vehicleId).toBe("n");
    expect(soon.legs[1]!.startAt).toBeGreaterThanOrEqual(now + 30 + 120);
  });

  it("says that a connection has no BART train, rather than make up a wait", () => {
    const start = search("Ocean Beach")[0]!, end = search("16th Street / Mission")[0]!;
    const trip = trips(start, end, [], now).find(t => t.legs.some(l => l.mode === "bart"))!;
    const i = trip.legs.findIndex(l => l.mode === "bart"), from = trip.legs[i]!.from;
    const none = follow(trip, 0, false, [], now, null, true);
    expect(none.legs[i]).toMatchObject({ vehicleId: "", none: true });
    // Not known to work, or with reports too old to go by, there may be one.
    const yellow: Vehicle = { id: "yellow", line: trip.legs[i]!.line, x: 0, y: 0, angle: 0, time: now, direction: 1, destination: "Daly City",
      stops: { [from]: now + 3500, "16th Street / Mission": now + 3580 } };
    expect(follow(none, 0, false, [], now).legs[i]!.none).toBeUndefined();
    expect(follow(none, 0, false, [{ ...yellow, time: now - 200 }], now, null, true).legs[i]!.none).toBeUndefined();
    // Once one is listed, the ride is on it.
    const found = follow(none, 0, false, [yellow], now, null, true).legs[i]!;
    expect(found).toMatchObject({ vehicleId: "yellow", startAt: now + 3500 });
    expect(found.none).toBeUndefined();
  });
});
