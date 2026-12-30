import { describe, expect, it } from "vitest";
import { board, locate, nextStops, ride, routeKey, search, trips, type Place, type Vehicle, working } from "./city-planner";
import { fresh, runs } from "./city-lines";
import { rail } from "../data/city-network.json";

const now = 1000;
const here = locate(37.7675, -122.431)!;
const church = search("Church")[0]!;
const ferry = search("Ferry Building")[0]!;
const inbound = { id: "in", line: "M", x: 686.67, y: 599.71, angle: 58, time: now };
// Far enough from Church for the walk there and the way down to its platform.
const far = { ...inbound, x: 665.21, y: 609.74 };
const outbound = { id: "out", line: "K", x: 835, y: 511, angle: 235, time: now };

describe("All SF search", () => {
  it("clips GPS fixes to land inside San Francisco", () => {
    expect(here.name).toBe("My location");
    expect(here.x).toBeCloseTo(766.13, 1);
    for (const [lat, lon] of [[37.804, -122.271], [37.706, -122.42], [37.8, -122.363], [37.78, -122.52]] as const)
      expect(locate(lat, lon)).toBeNull();
  });
  it("looks up stations, intersections, landmarks and address ranges locally", () => {
    expect(search("Church Station")[0]).toEqual(church);
    expect(search("14th & Sanchez")[0]?.name).toBe("14th St & Sanchez St");
    expect(search("151 Third Street, San Francisco, CA")[0]?.name).toBe("SFMOMA");
    expect(search("333 Post St")[0]?.name).toBe("Union Square");
    expect(search("1600 Market Street")[0]?.name).toBe("1600 Market St");
    expect(search("1600 Market St," + " ".repeat(50000) + "SF")[0]?.name).toBe("1600 Market St");
    expect(search("Church    and    Market")[0]?.name).toContain("Market");
    expect(search("Golden Gate Bridge")).toHaveLength(1);
    expect(search("Oakland")).toEqual([]);
  });
  it("finds a station by its official name, its sign and the agency's name", () => {
    for (const [query, name] of [
      ["Powell Street Station", "Powell"], ["Montgomery St", "Montgomery"], ["Castro Street Station", "Castro"],
      ["Church Street Station", "Church"], ["Civic Center/UN Plaza", "Civic Center"], ["S.F. Zoo", "SF Zoo"],
      ["Powell BART", "Powell"], ["Glen Park BART", "Glen Park"], ["22nd Street Caltrain", "22nd Street"], ["SF Caltrain", "4th & King"],
      ["4th and King", "4th & King"], ["16th & Mission", "16th Street / Mission"], ["Market & Powell", "Powell St & Market St"],
      ["Moscone Center", "Yerba Buena/Moscone"], ["City College", "Ocean Ave/CCSF Pedestrian Bridge"],
    ] as const) expect(search(query)[0]?.name, query).toBe(name);
    expect(search("16th & Mission").map(p => p.name)).toContain("16th St & Mission St");
    expect(search("Powell BART", ["bart"])).toEqual([]);
  });
  it("finds an address as copied from another map, with its ZIP and country", () => {
    for (const end of ["", ", San Francisco, CA", ", San Francisco, CA 94105", ", San Francisco, CA 94105-1234, USA", ", SF, California 94105, United States"])
      expect(search("415 Mission St" + end)[0]?.name, end).toBe("415 Mission St");
  });
  it("finds the building of an address with a unit number", () => {
    for (const unit of [" #600", "#600", ", #4-B", " Apt 4", ", Apt. 4", " Apartment 12", " Unit B", " Suite 300", ", Ste #300", " Floor 5", " Fl 5",
      ", 5th Floor", " Rm 12", ", Floor 5, Suite 500", " Apt",
      ",Apt 4", ",Suite 300", " Apt4", " Ste300", ", Suite 300,", " Apt 4,", " (Apt 4)", " Fifth Floor", " Apt. #4."]) {
      for (const end of ["", ", San Francisco, CA 94105, USA"]) expect(search("415 Mission St" + unit + end).map(p => p.name), unit + end).toEqual(["415 Mission St"]);
    }
    expect(search("415 Mission St, San Francisco, CA 94105 Apt 4")[0]?.name).toBe("415 Mission St");
    expect(search("151 Third Street #2")[0]?.name).toBe("SFMOMA");
    expect(search("415 Mission St #600, Oakland")).toEqual([]);
    // Not a unit but the start of a street.
    expect(search("600 Fl")[0]?.name).toContain("Fl");
    for (const state of ["FL", "FL 33101", "FL 33101-1234"]) expect(search("415 Mission St, " + state)).toEqual([]);
    for (const [part, end] of [[" #1", " x"], [" apt 1", ""], [".,", "x"], [" (", "x"]] as const) expect(search("1 Market" + part.repeat(20000) + end)).toEqual([]);
  });
  it("keeps other cities out", () => {
    expect(search("151 Third Street, Oakland")).toEqual([]);
  });
});

describe("All SF arrivals", () => {
  it("has a direction pair for every Muni and BART station", () => {
    for (const s of rail.stops.filter(s => s.lines.some(l => l !== "Caltrain"))) {
      const directions = board(s, [], now).directions;
      expect(directions, s.name).toHaveLength(2);
      expect(Math.abs(directions[0]!.angle - directions[1]!.angle)).toBeCloseTo(180);
    }
  });
  it("drops past, stale, unrelated and short-turn vehicles before filtering by direction", () => {
    const fleet: Vehicle[] = [inbound, outbound,
      { ...inbound, id: "old", time: now - 180 },
      { ...inbound, id: "short", destination: "Castro Station" },
      { ...outbound, id: "gone", angle: 55 },
      { ...outbound, id: "bus", line: "22" },
      { ...inbound, id: "late", x: 779.67, y: 552.75, time: now - 90 }];
    const result = board(church, fleet, now);
    expect(result.arrivals.map(a => [a.id, a.direction]).sort()).toEqual([["in", 0], ["out", 1]]);
    expect(board(search("Balboa Park")[0]!, [{ ...inbound, angle: 238 }], now).arrivals[0]?.id).toBe("in");
  });
  it("honors a Metro terminus when a reported bearing points the wrong way", () => {
    const south = { ...inbound, x: 414.91, y: 828.66, angle: 25.73, destination: "Balboa Park via S.F. State" };
    expect(board(church, [south], now).arrivals).toEqual([]);
    expect(board(search("Balboa Park")[0]!, [south], now).arrivals[0]?.direction).toBe(1);
    const east = { ...inbound, destination: "Embarcadero Station", angle: 238 };
    expect(board(church, [east], now).arrivals[0]?.direction).toBe(0);
    const n = { ...inbound, line: "N", destination: "Caltrain/Ballpark", x: 690.91, y: 532.65, angle: 270 };
    expect(board(search("Van Ness")[0]!, [n], now).arrivals[0]?.direction).toBe(0);
  });
  it("matches both BART directions at 16th Street", () => {
    const result = board(search("16th Street / Mission")[0]!, [
      { id: "north", line: "Yellow", x: 867, y: 668, angle: 354, time: now },
      { id: "south", line: "Blue", x: 903, y: 462, angle: 233, time: now },
    ], now);
    expect(result.arrivals.map(a => result.directions[a.direction]?.name).sort()).toEqual(["Daly City", "East Bay"]);
  });
});

describe("All SF Caltrain", () => {
  // 4th & King before the 4:20 PM on 2026-12-29, and the same train at the next report.
  const parked: Vehicle = { id: "caltrain:518", line: "Caltrain", x: 1051.39, y: 491.25, angle: 232.08, time: now, destination: "San Jose Diridon" };
  const left: Vehicle = { ...parked, x: 1026.18, y: 537.46, angle: 126.41 };
  const at22nd = rail.stops.find(s => s.name === "22nd Street")!;
  const minutes = (v: Vehicle) => board(at22nd, [v], now).arrivals.map(a => a.minutes);

  it("gives no time for a train still at the platform where it starts", () => {
    expect(minutes(parked)).toEqual([]);
    expect(nextStops({ line: "Caltrain" }, parked, now)).toEqual([]);
    expect(minutes(left)).toEqual([2]);
    // Its heading can be turned round while it stands. Its trip's direction can't.
    const turned: Vehicle = { ...parked, angle: 52, direction: 1 };
    expect(nextStops({ line: "Caltrain" }, turned, now)).toEqual([]);
    expect(board(rail.stops.find(s => s.name === "4th & King")!, [turned], now).arrivals).toEqual([]);
    const to = { ...at22nd, detail: "" };
    expect(ride(parked, to, now)).toEqual({ trip: null, next: null, direction: 1 });
    const fourth = rail.stops.find(s => s.name === "4th & King")!;
    for (const t of trips({ ...fourth, detail: "" }, to, [parked], now)) expect(t.live).toBe(false);
  });

  it("gives a waiting train its timetable's times, up to and past its minute", () => {
    const fourth = rail.stops.find(s => s.name === "4th & King" && s.lines.includes("Caltrain"))!;
    const due = (wait: number): Vehicle => ({ ...parked, timetable: { "4th & King": now + wait, "22nd Street": now + wait + 240 } });
    expect(board(fourth, [due(1000)], now).arrivals).toMatchObject([{ minutes: 16, at: now + 1000, predicted: false, scheduled: true, direction: 1 }]);
    expect(board(at22nd, [due(1000)], now).arrivals).toMatchObject([{ minutes: 20, at: now + 1240, scheduled: true }]);
    // Five minutes or less is when a Muni train may already have left.
    expect(board(fourth, [due(60)], now).arrivals).toMatchObject([{ minutes: 1, scheduled: true }]);
    // Gone by the timetable, before a new report says so.
    expect(board(fourth, [due(-40)], now).arrivals).toEqual([]);
    expect(board(at22nd, [due(-40)], now).arrivals).toMatchObject([{ minutes: 3, scheduled: true }]);
    expect(nextStops({ line: "Caltrain" }, due(600), now).map(s => [s.name, s.minutes, s.scheduled])).toEqual([["4th & King", 10, true], ["22nd Street", 14, true]]);
    expect(board(at22nd, [{ ...left, timetable: due(600).timetable }], now).arrivals).toMatchObject([{ minutes: 2 }]);
    expect(board(at22nd, [left], now).arrivals[0]).not.toHaveProperty("scheduled");
    // A trip follows its train, so it doesn't count on one that may leave late.
    for (const t of trips({ ...fourth, detail: "" }, { ...at22nd, detail: "" }, [due(300)], now)) expect(t.live).toBe(false);
    expect(ride(due(300), at22nd, now)).toEqual({ trip: null, next: null, direction: 1 });
  });

  it("still times a northbound train coming in to 4th & King", () => {
    const north: Vehicle = { ...left, angle: 306.41, destination: "San Francisco" };
    expect(board(rail.stops.find(s => s.name === "4th & King")!, [north], now).arrivals).toMatchObject([{ id: "caltrain:518", minutes: 1 }]);
  });

  it("keeps a train on the board until its next report, which comes every three minutes", () => {
    const south: Vehicle = { ...left, x: 1001.8, y: 1030, angle: 0, destination: "San Francisco" };
    const listed = (age: number) => minutes({ ...south, time: now - age }).length;
    expect([0, 179, 200, 299, 300].map(listed)).toEqual([1, 1, 1, 1, 0]);
    expect(fresh({ line: "SM:292", time: now - 200 }, now)).toBe(true);
    expect(fresh({ line: "N", time: now - 180 }, now)).toBe(false);
  });
});

describe("All SF predictions", () => {
  const at = (minutes: number) => now + 60 * minutes;
  const arrival = (fleet: Vehicle[], name = "Church") => board(search(name)[0]!, fleet, now).arrivals;
  const m = { ...inbound, destination: "Embarcadero Station", direction: 1 };

  it("uses the agency's time instead of the distance left, rounded down", () => {
    const [guess] = arrival([m]);
    expect(guess!.predicted).toBe(false);
    expect(arrival([{ ...m, stops: { Church: at(9.9) } }])).toMatchObject([{ minutes: 9, at: at(9.9), predicted: true }]);
    expect(nextStops({ line: "M" }, { ...m, stops: { Church: at(9.9) } }, now).find(s => s.name === "Church")).toMatchObject({ minutes: 9, predicted: true });
    const trip = trips(here, ferry, [{ ...m, stops: { Church: at(8) } }], now).find(t => t.live)!;
    expect(trip.legs[0]!.minutes + trip.legs[1]!.wait).toBe(8);
  });

  it("places a stop the agency skips between its neighbours, and one past the last by distance", () => {
    const fleet = [{ ...m, stops: { Church: at(4), Powell: at(10) } }];
    const [van, civic] = ["Van Ness", "Civic Center"].map(name => arrival(fleet, name)[0]!);
    expect(van!.at).toBeGreaterThan(at(4));
    expect(civic!.at).toBeGreaterThan(van!.at);
    expect(civic!.at).toBeLessThan(at(10));
    expect([van!.predicted, civic!.predicted]).toEqual([true, true]);
    const montgomery = arrival(fleet, "Montgomery")[0]!;
    expect(montgomery.at).toBeGreaterThan(at(10));
    expect(montgomery.predicted).toBe(false);
  });

  it("goes back to distance when the train was seen short of a stop after its predicted time", () => {
    expect(arrival([{ ...m, stops: { Church: at(-2) } }])).toMatchObject([{ predicted: false }]);
    // Seen before that time, it has gone.
    expect(arrival([{ ...m, time: now - 170, stops: { Church: at(-2) } }])).toEqual([]);
  });

  it("lists a train's next trip, but not past the hour", () => {
    const next = { line: "M", direction: 0, destination: "Balboa Park", stops: { Embarcadero: at(20), Powell: at(24), Church: at(33) } };
    const rows = arrival([{ ...m, stops: { Church: at(3) }, next }]);
    expect(rows.map(a => [a.id, a.destination, a.direction, a.minutes])).toEqual([["in", "Embarcadero Station", 0, 3], ["in", "Balboa Park", 1, 33]]);
    const late = { ...next, stops: { Embarcadero: at(50), Church: at(61) } };
    expect(arrival([{ ...m, stops: { Church: at(3) }, next: late }])).toHaveLength(1);
    // A place its next trip calls at before its first known stop says nothing.
    expect(arrival([{ ...m, next: { ...next, stops: { Powell: at(24) } } }], "Montgomery").every(a => a.direction === 0)).toBe(true);
  });

  it("waits for a train that reports its next trip while still turning round", () => {
    const l = { id: "l", line: "L", x: 541.26, y: 685.71, angle: 53, time: now, destination: "S.F. Zoo", direction: 0 };
    const stops = { Embarcadero: at(5), Montgomery: at(7), Powell: at(8.5), "Forest Hill": at(19) };
    expect(arrival([{ ...l, stops }], "Powell")).toMatchObject([{ minutes: 8, predicted: true, destination: "S.F. Zoo" }]);
    // Off the drawn track at the turnback, its trip is still known.
    expect(arrival([{ ...l, x: 1086.8, y: 362.1, stops }], "Powell")).toMatchObject([{ minutes: 8, predicted: true }]);
    expect(arrival([{ ...l, x: 1086.8, y: 362.1 }], "Powell")).toEqual([]);
  });

  it("ends a short trip whose sign names no stop at its last prediction", () => {
    const run = runs.find(r => r.line === "T" && r.direction === 1)!;
    const from = run.calls[2]!, [last, beyond] = run.calls.slice(8, 10) as [typeof from, typeof from];
    const stops = Object.fromEntries(run.calls.slice(3, 9).map((c, i) => [c.name, at(4 + 2 * i)]));
    const short = { id: "t", line: "T", x: from.x, y: from.y, angle: from.angle, time: now, destination: "Marin", direction: 1, stops };
    const listed = (fleet: Vehicle[], c: typeof from) => board(c, fleet, now).arrivals.map(a => a.id);
    expect(listed([short], last)).toEqual(["t"]);
    expect(listed([short], beyond)).toEqual([]);
    expect(nextStops({ line: "T" }, short, now).at(-1)!.name).toBe(last.name);
    const next = { line: "T", direction: 1, destination: short.destination, stops };
    expect(listed([{ ...m, next }], last)).toEqual(["in"]);
    expect(listed([{ ...m, next }], beyond)).toEqual([]);
    const live = (to: typeof from) => trips(run.calls[4]!, to, [short], now).some(t => t.live);
    expect(live(last)).toBe(true);
    expect(live(beyond)).toBe(false);
    // Its last prediction is overdue and it hasn't been seen to finish.
    expect(listed([{ ...short, x: last.x, y: last.y, stops: { [last.name]: now - 90 } }], beyond)).toEqual([]);
  });

  it("follows a train that left its first stop a little early, but not one coming in", () => {
    const run = runs.find(r => r.line === "M" && r.direction === 0)!;
    const powell = run.calls.find(c => c.name === "Powell")!;
    const stops = { Embarcadero: now + 20, Montgomery: at(2), Powell: at(4), Church: at(11) };
    const out = { id: "m", line: "M", x: powell.x, y: powell.y, angle: powell.angle, time: now, destination: "Balboa Park", direction: 0, stops };
    expect(arrival([out], "Embarcadero")).toEqual([]);
    expect(arrival([out], "Church")).toHaveLength(1);
    expect(arrival([{ ...out, angle: (powell.angle + 180) % 360 }], "Embarcadero")).toHaveLength(1);
    // Without a heading of its own, it may still be coming in.
    expect(arrival([{ ...out, idle: true }], "Embarcadero")).toHaveLength(1);
    // A stopped train can report a reversed bearing. Its trip can't have begun this early.
    expect(arrival([{ ...out, stops: { Embarcadero: at(10), Powell: at(14) } }], "Embarcadero")).toHaveLength(1);
  });
});

describe("All SF journeys", () => {
  it("uses a reachable train and accounts for access, wait, ride and egress", () => {
    const trip = trips(here, ferry, [far], now).find(t => t.live)!;
    expect(trip.legs.map(l => l.kind)).toEqual(["walk", "ride", "walk"]);
    expect(trip.legs[1]).toMatchObject({ from: "Church", to: "Embarcadero", vehicleId: "in" });
    expect(trip.minutes).toBe(trip.legs.reduce((n, l) => n + l.minutes + l.wait, 0));
    expect(trip.legs[2]!.path.at(-1)).toMatchObject(ferry);
    // Four minutes' walk and a minute down to the platform before it boards.
    const [walk, ride] = trip.legs;
    expect(walk!.startAt).toBe(ride!.startAt! - (walk!.minutes + 1) * 60);
    expect(ride!.calls!.map(c => c.name)).toEqual(["Van Ness", "Civic Center", "Powell", "Montgomery", "Embarcadero"]);
    expect(ride!.calls!.at(-1)!.at).toBe(ride!.endAt);
    // One that would leave as the rider reaches the street above it is not offered.
    expect(trips(here, ferry, [inbound], now).some(t => t.live)).toBe(false);
    expect(trips(here, ferry, [{ ...inbound, x: 779.67, y: 552.75 }], now).some(t => t.live)).toBe(false);
    expect(trips(here, church, [], now)[0]?.legs.map(l => l.kind)).toEqual(["walk"]);
    expect(trips(here, here, [], now)).toEqual([]);
  });
  it("reaches Oracle Park via the connected street network", () => {
    const trip = trips(church, search("Oracle Park")[0]!, [], now)[0]!;
    expect(trip.legs.at(-1)).toMatchObject({ kind: "walk", from: "King St & 2nd St", to: "Oracle Park" });
    expect(trip.legs.at(-1)!.minutes).toBeLessThan(10);
  });
  it("allows a useful transfer without recommending redundant legs", () => {
    const route = (a: string, b: string) => trips(search(a)[0]!, search(b)[0]!, [], now);
    const transfer = route("16th Street / Mission", "Ocean Beach")[0]!;
    expect(transfer.live).toBe(false);
    expect(transfer.legs.map(l => l.mode)).toEqual(["bart", "metro"]);
    expect(transfer.legs[0]!.to).toBe(transfer.legs[1]!.from);
    for (const trip of [...route("Powell", "Embarcadero"), ...route("Chinatown", "Sunnydale")]) {
      expect(trip.legs.filter(l => l.kind === "ride")).toHaveLength(1);
    }
  });
});

describe("City service filters", () => {
  it("keeps Van Ness available when Streetcar and Metro are switched off", () => {
    const stop = search("Van Ness")[0]!;
    const fleet = ["F", "M"].map(line => ({ ...inbound, line, id: line, x: 779, y: 552, angle: 55 }));
    expect(board(stop, fleet, now).arrivals.map(a => a.line)).toEqual(["M", "F"]);
    expect(board(stop, fleet, now, ["f"]).arrivals.map(a => a.line)).toEqual(["M"]);
    expect(board(stop, fleet, now, ["f", "metro"])).toEqual({ directions: [], arrivals: [] });
    expect(search("Van Ness", ["f", "metro"])[0]).toEqual({ ...stop, detail: "Station" });
    expect(search("Powell", ["bart"])[0]?.detail).toBe("Muni");
    expect(search("Powell")[0]?.detail).toContain("BART");
  });

  it("ranks enabled routes before the cap on results, including trips without live fixes", () => {
    const rides = (excluded: string[]) => trips(church, ferry, [], now, excluded)
      .flatMap(t => t.legs.filter(l => l.kind === "ride").map(l => l.mode));
    expect(rides([]).slice(0, 3)).toEqual(["metro", "metro", "metro"]);
    expect(rides(["metro"])).toContain("f");
    expect(rides(["metro", "f"])).toContain("bart");
    expect(rides(["metro", "f", "bart"])).toEqual([]);
  });
});

describe("Trips when little is running", () => {
  const castro = search("Castro")[0]!, embarcadero = search("Embarcadero")[0]!, westPortal = search("West Portal")[0]!;
  const mission = search("16th Street / Mission")[0]!;
  const bus: Vehicle = { id: "owl", line: "NOWL", x: 700, y: 600, angle: 0, time: now };
  const metro = { ...outbound, line: "M", x: 414.91, y: 828.66, destination: "Balboa Park" };
  const bart: Vehicle = { id: "bart", line: "Yellow", x: 867, y: 668, angle: 354, time: now };
  const lines = (from: Place, to: Place, fleet: Vehicle[], stale?: { muni: boolean; bart: boolean }, at = now) =>
    trips(from, to, fleet, at, [], working(fleet, at, stale)).flatMap(t => t.legs.map(l => l.line)).filter(Boolean);
  const fine = { muni: false, bart: false }, behind = { muni: false, bart: true };
  it("offers no train when only Muni's buses report, and every line when nothing does", () => {
    expect(lines(castro, westPortal, [bus])).toEqual([]);
    expect(lines(castro, embarcadero, [bus], fine)).toEqual([]);
    expect(lines(castro, westPortal, [])).not.toEqual([]);
    // A feed that stopped ten minutes ago says nothing about now.
    expect(lines(castro, westPortal, [bus], fine, now + 700)).not.toEqual([]);
  });
  it("keeps Muni's lines when its own feed is out, whatever else reports", () => {
    expect(lines(castro, westPortal, [bart], fine)).not.toEqual([]);
    for (const line of ["GG:101", "SM:ECR"]) expect(lines(castro, westPortal, [{ ...bus, line }], fine)).not.toEqual([]);
    expect(lines(castro, westPortal, [{ ...bus, line: "Caltrain" }], fine)).not.toEqual([]);
  });
  it("keeps Muni's lines through the start of an outage, when only its buses' reports are still recent", () => {
    const old = [{ ...bus, time: now - 590 }, { ...metro, time: now - 650 }];
    expect(lines(castro, westPortal, old, { muni: true, bart: false })).not.toEqual([]);
    expect(lines(castro, westPortal, old, fine)).toEqual([]);
  });

  it("goes by BART's own times, and leaves out a line with none that way", () => {
    const montgomery = search("Montgomery")[0]!, mission = search("16th Street / Mission")[0]!;
    // Not on the map yet, so it is placed off every track, with its times.
    const blue: Vehicle = { id: "blue", line: "Blue", x: 0, y: 0, angle: 0, time: now, direction: 1, destination: "Daly City",
      stops: { Montgomery: now + 1140, Powell: now + 1230, "Civic Center": now + 1320, "16th Street / Mission": now + 1500 } };
    // Heading north, which used to be enough to offer its line southbound.
    const red: Vehicle = { id: "red", line: "Red", x: 867, y: 668, angle: 354, time: now, direction: 0, destination: "Richmond" };
    const found = trips(montgomery, mission, [blue, red], now, [], working([blue, red], now, fine));
    const rides = found.map(t => t.legs.find(l => l.mode === "bart")).filter(l => l !== undefined);
    expect(rides.map(l => l.line)).toEqual(["Blue"]);
    expect(rides[0]).toMatchObject({ vehicleId: "blue", startAt: now + 1140, endAt: now + 1500 });
    // When nothing says that BART's feed is working, there may be a train that it hasn't told of.
    const unknown = trips(montgomery, mission, [red], now).flatMap(t => t.legs.map(l => l.line));
    expect(unknown).toContain("Red");
  });

  it("still offers BART as an estimate while its reports are old but not yet called behind", () => {
    const from = search("Montgomery")[0]!, to = search("16th Street / Mission")[0]!;
    const yellow: Vehicle = { id: "yellow", line: "Yellow", x: 0, y: 0, angle: 0, time: now, direction: 1, destination: "Millbrae",
      stops: { Montgomery: now + 600, "16th Street / Mission": now + 960 } };
    const at = (t: number, fleet: Vehicle[]) => trips(from, to, fleet, t, [], working(fleet, t, fine)).flatMap(x => x.legs).filter(l => l.mode === "bart");
    expect(at(now, [yellow])[0]).toMatchObject({ vehicleId: "yellow" });
    expect(at(now + 200, [yellow])[0]).toMatchObject({ vehicleId: "" });
    // A working feed with nothing in it has no trains.
    expect(at(now, [])).toEqual([]);
    // Too far off to board now. For a rider who gets there late in the hour, the next may not be listed yet.
    const far: Vehicle = { ...yellow, stops: { "Civic Center": now + 3700, "Balboa Park": now + 4400, Embarcadero: now + 3610, Montgomery: now + 3640, "16th Street / Mission": now + 3900 } };
    const n: Vehicle = { id: "n", line: "N", x: 0, y: 0, angle: 0, time: now, direction: 1, destination: "Caltrain/Ballpark",
      stops: { "Ocean Beach": now + 1500, "Civic Center": now + 3200 } };
    const connection = trips(search("Ocean Beach")[0]!, search("Balboa Park")[0]!, [n, far], now, [], working([n, far], now, fine));
    expect(connection.flatMap(t => t.legs).filter(l => l.mode === "bart").map(l => l.vehicleId)).toContain("");
    expect(at(now, [far])).toEqual([]);
    // Nor is one guessed at inside the hour, ahead of the train that BART does list.
    const early = { ...n, stops: { "Ocean Beach": now + 300, "Civic Center": now + 32 * 60 } };
    const listed: Vehicle = { ...yellow, stops: { Embarcadero: now + 50 * 60, "Civic Center": now + 55 * 60, "Balboa Park": now + 66 * 60 } };
    const blue: Vehicle = { ...far, id: "blue", line: "Blue", stops: { Embarcadero: now + 57 * 60, "Civic Center": now + 62 * 60, "Balboa Park": now + 73 * 60 } };
    const all = [early, listed, blue];
    const [first, ...others] = trips(search("Ocean Beach")[0]!, search("Balboa Park")[0]!, all, now, [], working(all, now, fine));
    expect(first!.legs.at(-1)).toMatchObject({ line: "Yellow", vehicleId: listed.id });
    for (const { legs } of others) {
      const i = legs.findIndex(l => l.mode === "bart" && !l.vehicleId);
      if (i >= 0) expect(legs.slice(0, i).reduce((sum, l) => sum + l.wait + l.minutes, 0) + legs[i]!.wait).toBeGreaterThanOrEqual(60);
    }
  });
  it("leaves out BART only when the server says its feed is up to date", () => {
    expect(lines(mission, embarcadero, [bus, metro], behind)).not.toEqual([]);
    expect(lines(mission, embarcadero, [bus, metro])).not.toEqual([]);
    expect(lines(mission, embarcadero, [bus], fine)).toEqual([]);
    expect(new Set(lines(mission, embarcadero, [bus, bart], fine))).toEqual(new Set(["Yellow"]));
  });
  it("offers a line that is running with no train on its way yet, and not the others", () => {
    const found = trips(castro, embarcadero, [bus, metro], now, [], working([bus, metro], now, fine));
    expect(found.map(t => t.legs[0]!.line)).toEqual(["M"]);
    expect(found[0]!.live).toBe(false);
  });
  it("still offers Caltrain between trains, but not once Muni and BART have stopped", () => {
    const king = search("4th & King")[0]!, twentySecond = search("22nd Street")[0]!;
    expect(lines(king, twentySecond, [bus, metro], fine)).toContain("Caltrain");
    expect(lines(king, twentySecond, [bus])).toContain("Caltrain");
    expect(lines(king, twentySecond, [bus], fine)).not.toContain("Caltrain");
  });
});

describe("Keeping the trip that the rider is looking at", () => {
  const embarcadero = search("Embarcadero")[0]!, powell = search("Powell")[0]!;
  const yellow: Vehicle = { id: "yellow", line: "Yellow", x: 1150, y: 309.5, angle: 247, time: now };
  const bus: Vehicle = { id: "owl", line: "NOWL", x: 700, y: 600, angle: 0, time: now };
  const onBart = () => trips(embarcadero, powell, [yellow], now).find(t => t.legs[0]!.line === "Yellow")!;
  const park = search("Dolores Park")[0]!;
  it("offers up to ten ways, each by other lines", () => {
    const found = trips(park, ferry, [], now);
    expect(found).toHaveLength(10);
    expect(new Set(found.map(t => t.legs.map(l => l.line).join())).size).toBe(10);
  });
  it("doesn't change from a line that goes all the way", () => {
    const lines = trips(church, ferry, [], now).map(t => t.legs.filter(l => l.kind === "ride").map(l => l.line).join(">"));
    expect(lines).toEqual(expect.arrayContaining(["J", "K", "L", "M", "N", "F"]));
    expect(lines.filter(l => l.includes(">"))).toEqual([]);
  });
  it("leaves out a ride past the stop and back, long after the rest", () => {
    const found = trips(search("Montgomery")[0]!, search("16th Street / Mission")[0]!, [], now);
    expect(found.length).toBeGreaterThan(3);
    expect(Math.max(...found.map(t => t.minutes))).toBeLessThan(45);
  });
  it("adds it back when ten others have become better", () => {
    const wharf = search("Fisherman’s Wharf")[0]!, portal = search("West Portal")[0]!;
    const without = trips(wharf, portal, [], now), known = new Set(without.map(routeKey));
    const shown = trips(wharf, portal, [], now, ["f"]).find(t => !known.has(routeKey(t)));
    expect(without).toHaveLength(10);
    // The train it was planned on has gone.
    const seen = { legs: shown!.legs.map(l => l.kind === "ride" ? { ...l, vehicleId: "gone" } : l) };
    const kept = trips(wharf, portal, [], now, [], undefined, seen);
    expect(kept.slice(0, 10)).toEqual(without);
    expect(kept.slice(10).map(routeKey)).toEqual([routeKey(shown!)]);
    expect(kept[10]!.legs.every(l => !l.vehicleId)).toBe(true);
  });
  it("keeps its stop when the same line is better from another one", () => {
    const best = trips(here, ferry, [inbound], now);
    const index = best.findIndex(t => t.legs.filter(l => l.kind === "ride").map(l => l.line).join() === "M");
    const ride = best[index]!.legs.find(l => l.kind === "ride")!;
    const other = { legs: [{ ...ride, from: ride.from === "Castro" ? "Church" : "Castro" }] };
    const kept = trips(here, ferry, [inbound], now, [], undefined, other);
    expect(kept.map(routeKey)).toEqual(best.map((t, i) => routeKey(i === index ? other : t)));
  });
  it("keeps both rides of a trip with a transfer", () => {
    const wharf = search("Fisherman’s Wharf")[0]!, portal = search("West Portal")[0]!;
    const best = trips(wharf, portal, [], now), known = new Set(best.map(routeKey));
    const other = trips(wharf, portal, [], now, ["f"]).find(t => t.legs.filter(l => l.kind === "ride").length === 2 && !known.has(routeKey(t)))!;
    const kept = trips(wharf, portal, [], now, [], undefined, other);
    expect(kept.map(routeKey)).toEqual([...best.map(routeKey), routeKey(other)]);
  });
  it("lets it go once its line has stopped or is hidden", () => {
    const shown = onBart(), known = working([bus], now, { muni: false, bart: false });
    expect(trips(embarcadero, powell, [bus], now, [], known, shown).map(routeKey)).not.toContain(routeKey(shown));
    expect(trips(embarcadero, powell, [yellow], now, ["bart"], undefined, shown).map(routeKey)).not.toContain(routeKey(shown));
  });
});
