import { describe, expect, it } from "vitest";
import { tripOptions, type Snapshot } from "@tms/shared";
import type { LineInfo, StaticData, TripOption, TripPrediction, Vehicle } from "@tms/shared";
import builtStatic from "../../../shared/data/static.json";
import { clockTime } from "./format";
import { type Followed, followModel, refreshFollowed, routeFor, updateRoute } from "./following";

const real = builtStatic as unknown as StaticData;
const NOW = 1_800_000_000;
const M: LineInfo = real.lines.find((l) => l.agency === "muni" && l.line === "M")!;

const trip = (stops: [string, string, number][], over: Partial<TripPrediction> = {}): TripPrediction => ({
  tripId: "m1",
  agency: "muni",
  line: "M",
  headsign: "Balboa Park Station",
  direction: "outbound",
  vehicleId: "muni:1",
  vehicleOnTrip: true,
  stops: stops.map(([stopId, placeId, at]) => ({ stopId, placeId, arrive: at - 20, depart: at })),
  ...over,
});
const full = trip([
  ["muni:a", "montgomery", NOW + 60],
  ["muni:16995", "powell", NOW + 180],
  ["muni:c", "civic-center", NOW + 300],
  ["muni:d", "van-ness", NOW + 400],
  ["muni:e", "castro", NOW + 700],
]);
const option: TripOption = {
  tripId: "m1",
  agency: "muni",
  line: "M",
  headsign: "Balboa Park Station",
  vehicleId: "muni:1",
  vehicleLabel: "2001",
  boardStopId: "muni:16995",
  boardStopName: "Metro Powell Station/Outbound",
  boardAt: NOW + 180,
  alightStopId: "muni:e",
  arriveAt: NOW + 680,
  status: "live",
};
const vehicle = { id: "muni:1", cars: 2, fixTime: NOW - 12, direction: "outbound" } as Vehicle;
const followed: Followed = { option, route: routeFor(option, full, real) };
const ctx = (t: TripPrediction | null, now = NOW, over = {}) => ({ staticData: real, line: M, trip: t, vehicle, fresh: "live" as const, now, ...over });

it("refreshes an assigned ride after restoring services pushes it past eight options", () => {
  const ride: Followed = { ...followed, option: { ...option, status: "assigned", vehicleId: null } };
  const snapshot: Snapshot = {
    generatedAt: NOW, stale: { muni: false, bart: false },
    fetchedAt: { muniPositions: NOW, muniTrips: NOW, bart: NOW },
    vehicles: [vehicle],
    trips: [...Array.from({ length: 8 }, (_, n) => ({ ...full, tripId: "other" + n })), full],
  };
  expect(tripOptions(snapshot, real, "powell", "castro", NOW).some(o => o.tripId === full.tripId)).toBe(false);
  expect(refreshFollowed(ride, snapshot, real, NOW)).toBe(full);
  expect(ride.option).toMatchObject({ status: "live", vehicleId: "muni:1" });
});

describe("routeFor", () => {
  it("takes the trip's stops from where you board to where you get off", () => {
    expect(followed.route.map((r) => r.placeId)).toEqual(["powell", "civic-center", "van-ness", "castro"]);
    expect(followed.route[0]!.at).toBe(NOW + 180);
    expect(followed.route[3]!.at).toBe(NOW + 680); // arrival at the last one
  });
  it("falls back to the two ends without a trip", () => {
    const r = routeFor({ ...option, boardStopId: "bart:POWL", alightStopId: "bart:EMBR" }, null, real);
    expect(r.map((x) => x.placeId)).toEqual(["powell", "embarcadero"]);
  });
  it("takes newer times from the trip where it still lists the stop", () => {
    const later = trip([["muni:e", "castro", NOW + 760]]);
    expect(updateRoute(followed.route, later).map((r) => r.at)).toEqual([NOW + 180, NOW + 300, NOW + 400, NOW + 740]);
  });
});

describe("followModel", () => {
  it("before boarding: where to be, by when, and how far off the train is", () => {
    const m = followModel(followed, ctx(full));
    expect(m.phase).toBe("board");
    expect(m.headline).toBe(`Be on the outbound Metro platform by ${clockTime(NOW + 180)}`);
    expect([m.count, m.unit]).toEqual(["3", "min"]);
    expect(m.kicker).toBe("M Ocean View · to Balboa Park · 2-car train");
    expect(m.status).toEqual({ text: "Live · 10 s ago", tone: "live" });
    expect(m.at).toEqual({ pos: -0.5, label: "1 stop away" });
    expect(m.stops.map((s) => [s.short, s.role, s.time !== null])).toEqual([
      ["Powell", "board", true],
      ["Civic Ctr", "mid", false],
      ["Van Ness", "mid", false],
      ["Castro", "alight", true],
    ]);
    expect(m.label).toMatch(/Be on the outbound Metro platform by .*, 3 minutes\. Live · 10 s ago\.$/);
  });

  it("says now when it is at your stop", () => {
    const m = followModel(followed, ctx(trip(full.stops.slice(1).map((s) => [s.stopId, s.placeId, s.depart])), NOW + 170));
    expect([m.count, m.unit]).toEqual(["Now", ""]);
    expect(m.at?.label).toBe("Here");
  });

  it("on board: where to get off, minutes to go, and the train between stops", () => {
    // Left Powell, Civic Center next at +300; halfway there.
    const riding = trip([["muni:c", "civic-center", NOW + 300], ["muni:d", "van-ness", NOW + 400], ["muni:e", "castro", NOW + 700]]);
    const m = followModel(followed, ctx(riding, NOW + 240));
    expect(m.phase).toBe("ride");
    expect(m.headline).toBe(`Get off at Castro at ${clockTime(NOW + 680)}`);
    expect([m.count, m.unit]).toEqual(["7", "min to go"]);
    expect(m.at!.pos).toBeCloseTo(0.5);
    expect(m.stops.map((s) => s.passed)).toEqual([true, false, false, false]);
  });

  it("at the end: you're there", () => {
    const m = followModel(followed, ctx(null, NOW + 760));
    expect(m.phase).toBe("arrived");
    expect(m.headline).toBe("You're at Castro");
    expect(m.count).toBe("");
    expect(m.at?.pos).toBe(3);
  });

  it("a street stop says where to stand, and BART names its platform", () => {
    const bus: Followed = { option: { ...option, boardStopId: "muni:15688", boardStopName: "Market St & Powell St" }, route: followed.route.map((r, i) => (i === 0 ? { ...r, stopId: "muni:15688" } : r)) };
    expect(followModel(bus, ctx(null)).headline).toMatch(/^Be at Market St & Powell St by /);
    const bart: Followed = { option: { ...option, agency: "bart", line: "Yellow", status: "estimated", boardStopId: "bart:POWL" }, route: routeFor({ ...option, boardStopId: "bart:POWL", alightStopId: "bart:EMBR" }, null, real) };
    const m = followModel(bart, ctx(null, NOW, { line: undefined, fresh: "estimated" }));
    expect(m.headline).toMatch(/^Be on the BART platform by /);
    expect(m.badge).toBe("Y");
    expect(m.status).toEqual({ text: "Estimated position", tone: "estimated" });
  });

  it("an option with nothing on its run yet is scheduled, with no vehicle to place", () => {
    const m = followModel({ ...followed, option: { ...option, status: "assigned" } }, ctx(full));
    expect(m.status).toEqual({ text: "Scheduled · not on its way yet", tone: "scheduled" });
    expect(m.at).toBeNull();
  });

  it("a vehicle that stopped reporting says when it was last seen", () => {
    const m = followModel(followed, ctx(full, NOW, { vehicle: { ...vehicle, fixTime: NOW - 190 }, fresh: "faded" }));
    expect(m.status).toEqual({ text: "Last seen 3 min ago", tone: "faded" });
  });
});

it("gives the distance of a vehicle still outside the corridor, not a count of corridor stops", () => {
  const out = { ...vehicle, agency: "muni", line: "M", source: "gps", lat: 37.7411, lon: -122.4657 } as Vehicle;
  const label = (v: Vehicle) => followModel(followed, ctx(full, NOW, { vehicle: v })).at?.label;
  expect(label(out)).toMatch(/^\d\.\d km away$/);
  expect(label({ ...out, lat: 37.7845, lon: -122.4079 })).toBe("1 stop away");
});
