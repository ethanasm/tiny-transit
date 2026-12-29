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

  it("moves the time to leave when the train is late", () => {
    const trip = plan();
    // A minute and a half on, the train has not moved.
    const later = follow(trip, 0, false, [train("first", 665.21, 609.74, now + 90), second], now + 90);
    expect(ride(later).startAt).toBe(ride(trip).startAt! + 90);
    expect(later.legs[0]!.startAt).toBe(trip.legs[0]!.startAt! + 90);
    expect(later.legs.at(-1)!.endAt).toBe(trip.legs.at(-1)!.endAt! + 90);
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
});
