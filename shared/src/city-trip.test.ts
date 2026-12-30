import { describe, expect, it } from "vitest";
import { follow, locate, search, trips, type Trip, type Vehicle } from "./city-planner";

const now = 1000;
const here = locate(37.7675, -122.431)!;
const ferry = search("Ferry Building")[0]!;
const train = (id: string, x: number, y: number, time = now): Vehicle => ({ id, line: "M", x, y, angle: 58, time });
const first = train("first", 665.21, 609.74), second = train("second", 589.38, 650.29);
const plan = () => trips(here, ferry, [first, second], now).find(t => t.legs[1]?.vehicleId === "first")!;
const ride = (trip: Trip) => trip.legs[1]!;

describe("where a trip's train is", () => {
  const at = (x: number, y: number, more: Partial<Vehicle> = {}) =>
    ride(follow(plan(), 0, false, [{ ...first, x, y, ...more }, second], now)).train!;

  it("names the stops it is between, and how many are left to the rider's", () => {
    const { train } = ride(plan());
    expect(train).toMatchObject({ where: "Between Forest Hill and Castro", away: 2, time: now });
    // Its line, from where it is to where the rider boards.
    const from = train!.path[0]!, to = train!.path.at(-1)!, church = search("Church")[0]!;
    expect(Math.hypot(from.x - first.x, from.y - first.y)).toBeLessThan(3);
    expect(Math.hypot(to.x - church.x, to.y - church.y)).toBeLessThan(8);
    expect(at(770, 558)).toMatchObject({ where: "Between Castro and Church", away: 1 });
  });

  it("names the stop it is at", () => {
    const castro = search("Castro")[0]!, church = search("Church")[0]!;
    expect(at(castro.x, castro.y)).toMatchObject({ where: "At Castro", away: 1 });
    expect(at(church.x, church.y)).toMatchObject({ where: "At Church", away: 0 });
  });

  it("says when it has yet to begin its trip, or comes from off the map", () => {
    const stops = { "West Portal": now + 600, "Forest Hill": now + 720, Castro: now + 900, Church: now + 960, Embarcadero: now + 1500 };
    const waiting = at(0, 0, { direction: 1, destination: "Embarcadero", stops });
    expect(waiting).toMatchObject({ where: "Hasn’t started this trip yet", waiting: true });
    expect(waiting.away).toBeUndefined();
    const portal = search("West Portal")[0]!;
    expect(Math.hypot(waiting.path[0]!.x - portal.x, waiting.path[0]!.y - portal.y)).toBeLessThan(8);
    const yellow: Vehicle = { id: "yellow", line: "Yellow", x: 0, y: 0, angle: 0, time: now, direction: 1, destination: "Millbrae",
      stops: { Montgomery: now + 600, "16th Street / Mission": now + 960 } };
    const [bart] = trips(search("Montgomery")[0]!, search("16th Street / Mission")[0]!, [yellow], now).filter(t => t.legs[0]!.vehicleId === "yellow");
    expect(bart!.legs[0]!.train).toMatchObject({ where: "Not on the map yet", waiting: true });
  });

  it("places one that is still finishing the trip before", () => {
    const [powell, castro] = [search("Powell")[0]!, search("Castro")[0]!];
    const k: Vehicle = { id: "k", line: "K", x: 903, y: 462, angle: 57, time: now, direction: 1, destination: "Embarcadero",
      stops: { Montgomery: now + 60, Embarcadero: now + 180 },
      next: { line: "K", direction: 0, destination: "Balboa Park", stops: { Embarcadero: now + 400, Powell: now + 560, Castro: now + 1000 } } };
    const trip = trips(powell, castro, [k], now).find(t => t.legs.some(l => l.vehicleId === "k"))!;
    const { train } = trip.legs.find(l => l.vehicleId === "k")!;
    expect(train).toMatchObject({ waiting: true, finishing: true });
    expect(train!.where).toMatch(/^(At|Between) /);
    // Its line still starts where the rider's trip does.
    expect(train!.path.length).toBeGreaterThan(1);
  });

  it("goes with the train of a later ride, and stays with one that drops out of the reports", () => {
    const trip = plan();
    expect(ride(trip).later![0]!.train!.path.length).toBeGreaterThan(ride(trip).train!.path.length);
    const without = follow(trip, 0, false, [second], now + 30);
    expect(ride(without).train).toEqual(ride(trip).train);
  });

  it("goes on past where the rider got on", () => {
    const train = ride(follow(plan(), 1, true, [{ ...first, x: 840, y: 510 }], now + 60)).train!;
    expect(train.where).toMatch(/Van Ness|Civic Center/);
    expect(train).toMatchObject({ path: [] });
    expect(train.away).toBeUndefined();
  });
});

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

  it("doesn't count a stop as passed while the train was last seen short of it", () => {
    const stops = { "Van Ness": now + 60, "Civic Center": now + 140, Powell: now + 220, Montgomery: now + 300, Embarcadero: now + 390 };
    const m = (time: number, previous?: Vehicle["previous"]): Vehicle => ({ ...first, direction: 1, destination: "Embarcadero", time, stops, previous });
    const start = follow(plan(), 1, true, [m(now)], now);
    const left = (trip: Trip, t: number) => ride(trip).calls!.filter(c => Math.max(c.at, c.by ?? 0) > t).map(c => c.name);
    const all = left(start, now);
    expect(all.slice(-5)).toEqual(Object.keys(stops));
    // Two minutes on it stands where it was. Its times stay the agency's.
    const stood = follow(start, 1, true, [m(now + 145, { x: first.x, y: first.y, time: now })], now + 150);
    expect(left(stood, now + 150)).toEqual(all);
    expect(ride(stood).calls!.at(-1)).toMatchObject({ name: "Embarcadero", at: now + 390 });
    // Without another report, the stops go by the clock again.
    expect(left(stood, now + 1500)).toEqual([]);
    // One that has gone on is not held back.
    const moved = follow(start, 1, true, [{ ...m(now + 145), x: 920, y: 449 }], now + 150);
    expect(left(moved, now + 150).length).toBeLessThan(all.length);
    expect(left(moved, now + 150)).toContain("Embarcadero");
  });

  it("says when a train standing short of the stop can be there, until it moves on", () => {
    const stops = { Church: now + 30, "Van Ness": now + 120, Embarcadero: now + 390 };
    const m = (time: number, x = first.x, y = first.y, previous?: Vehicle["previous"]): Vehicle =>
      ({ ...first, x, y, direction: 1, destination: "Embarcadero", time, stops, previous });
    let trip = follow(plan(), 1, false, [m(now)], now);
    for (let t = now + 60; t <= now + 240; t += 60) {
      trip = follow(trip, 1, false, [m(t, first.x, first.y, { x: first.x, y: first.y, time: t - 60 })], t);
      expect(ride(trip).boardBy).toBeGreaterThan(t + 20);
    }
    expect(ride(follow(trip, 1, false, [m(now + 300, 805, 535)], now + 300)).boardBy).toBeUndefined();
  });

  it("doesn't hold back the last stop but one for a train making good time", () => {
    // Seen at Civic Center, with every time up by the next look. Usual speed gets it to Montgomery in 5 min.
    const calls = (trip: Trip) => Object.fromEntries(ride(trip).calls!.map(c => [c.name, Math.max(c.at, c.by ?? 0)]));
    const stops = { Powell: now + 1, Montgomery: now + 2, Embarcadero: now + 3 };
    const seen = calls(follow(plan(), 1, true, [{ ...first, x: 901, y: 463, direction: 1, destination: "Embarcadero", time: now, stops }], now));
    expect(seen.Montgomery! - now).toBeGreaterThan(60);
    expect(seen.Montgomery! - now).toBeLessThan(180);
    expect(seen.Powell).toBeLessThanOrEqual(seen.Montgomery!);
    expect(seen.Embarcadero).toBeGreaterThan(seen.Montgomery!);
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

  it("only offers a connection that the rider's late train can still meet", () => {
    const m: Vehicle = { ...first, direction: 1, destination: "Embarcadero", time: now, stops: { "Van Ness": now + 1, "Civic Center": now + 2, Powell: now + 3 } };
    const emb = search("Embarcadero")[0]!;
    const bart = (id: string, at: number): Vehicle => ({ id, line: "Yellow", destination: "Millbrae / SFO", x: emb.x, y: emb.y, angle: 235, time: now, direction: 1,
      stops: { Embarcadero: now + at - 120, Powell: now + at, "16th Street / Mission": now + at + 240 } });
    const to = { ...ride(plan()), to: "Powell", calls: Object.entries(m.stops!).map(([name, at]) => ({ name, at })) };
    const on = { ...to, line: "Yellow", mode: "bart" as const, from: "Powell", to: "16th Street / Mission", vehicleId: "", calls: undefined, startAt: undefined, endAt: undefined };
    const trip = follow({ ...plan(), legs: [to, on] }, 0, true, [m, bart("soon", 150), bart("later", 900)], now);
    expect(trip.legs[0]!.calls!.at(-1)!.by).toBeGreaterThan(now + 60);
    expect(trip.legs[1]!.vehicleId).toBe("later");
  });
});
