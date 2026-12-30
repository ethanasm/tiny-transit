import { describe, expect, it } from "vitest";
import type { LineInfo, TripOption, TripPrediction } from "@tms/shared";
import { modeChips, resultsNote, resultsTitle, rowModel, shortWhere, stopsBefore } from "./results";

const T0 = Date.UTC(2026, 11, 12, 17, 40) / 1000; // 9:40 in San Francisco
const option = (o: Partial<TripOption> = {}): TripOption => ({
  tripId: "t", agency: "muni", line: "M", headsign: "Balboa Park", vehicleId: "muni:2191", vehicleLabel: "2191",
  boardStopId: "muni:powell-metro", boardStopName: "Powell Station", boardAt: T0 + 3 * 60 + 20, alightStopId: "muni:castro",
  arriveAt: T0 + 12 * 60, status: "live", ...o,
});
const M: LineInfo = { agency: "muni", line: "M", name: "M Ocean View", mode: "metro", color: "#008547", textColor: "#ffffff", cars: 2 };
const input = (o: Partial<Parameters<typeof rowModel>[1]> = {}) => ({ line: M, fresh: "live" as const, where: "", fixAge: 12, stopsAway: null, now: T0, ...o });

describe("rowModel", () => {
  it("leads with the arrive time, ride length and whole minutes to board", () => {
    const r = rowModel(option(), input({ where: "In the tunnel, between Montgomery and Powell" }));
    expect(r.arrive).toBe("Arrive 9:52");
    expect(r.ride).toBe("9 min ride");
    expect(r.board).toBe("3");
    expect(r.boardUnit).toBe("min to board");
    expect(r.tone).toBe("live");
    expect(r.status).toBe("Live · between Montgomery and Powell");
    expect(r.label).toBe("M Ocean View to Balboa Park: board in 3 minutes, arrive 9:52, 9 minute ride. Live, between Montgomery and Powell.");
  });

  it("says boarding now under a minute", () => {
    const r = rowModel(option({ boardAt: T0 + 30 }), input({ where: "At the platform at Powell" }));
    expect(r.board).toBe("now");
    expect(r.boardUnit).toBe("boarding");
    expect(r.status).toBe("Live · at Powell");
  });

  it("calls an assigned run scheduled, in plain words", () => {
    const r = rowModel(option({ status: "assigned" }), input({ fresh: null }));
    expect(r.tone).toBe("scheduled");
    expect(r.status).toBe("Scheduled · not on its way yet");
  });

  it("says a BART train not yet in the corridor is an estimate off the map, not unscheduled", () => {
    const r = rowModel(option({ agency: "bart", line: "Yellow", vehicleId: null, status: "assigned" }), input({ fresh: null }));
    expect(r.tone).toBe("scheduled");
    expect(r.status).toBe("Estimated · not on the map yet");
  });

  it("says when a vehicle on the run has no position", () => {
    expect(rowModel(option(), input({ fresh: null })).status).toBe("Not reporting a position");
  });

  it("marks BART times as estimates", () => {
    const yellow: LineInfo = { agency: "bart", line: "Yellow", name: "Yellow Line", mode: "bart", color: "#ffff33", textColor: "#000000", cars: 5 };
    const r = rowModel(option({ agency: "bart", line: "Yellow", status: "estimated" }), input({ line: yellow, fresh: "estimated", where: "In the tunnel, between Embarcadero and Montgomery" }));
    expect(r.badge).toBe("Y");
    expect(r.arrive).toBe("Arrive ~9:52");
    expect(r.status).toBe("Estimated · between Embarcadero and Montgomery");
    expect(r.mode).toBe("bart");
  });

  it("says how old a faded position is instead of where", () => {
    const r = rowModel(option(), input({ fresh: "faded", fixAge: 245, where: "On the street, 300 m from Powell" }));
    expect(r.tone).toBe("faded");
    expect(r.status).toBe("Last seen 4 min ago");
  });
});

describe("shortWhere", () => {
  it("prefers stops away to a distance, and keeps between-stations wording", () => {
    expect(shortWhere("In the tunnel, 400 m from Powell", 2)).toBe("2 stops away");
    expect(shortWhere("In the tunnel, 400 m from Powell", null)).toBe("400 m away");
    expect(shortWhere("On the street, between Montgomery and Powell", 3)).toBe("between Montgomery and Powell");
    expect(shortWhere("Off the top of the map", 1)).toBe("1 stop away");
    expect(shortWhere("Off the top of the map", null)).toBe("off the top of the map");
    expect(shortWhere("Off the top of the map, 2.4 km from Castro", null)).toBe("2.4 km away");
    expect(shortWhere("Off the top of the map, 2.4 km from Castro", 2)).toBe("2 stops away");
    expect(shortWhere("", null)).toBe("not reporting a position");
  });
});

describe("stopsBefore", () => {
  const trip: TripPrediction = {
    tripId: "t", agency: "muni", line: "M", headsign: "", direction: "outbound", vehicleId: "muni:1", vehicleOnTrip: true,
    stops: [
      { stopId: "a", placeId: "embarcadero", arrive: T0 - 60, depart: T0 - 30 },
      { stopId: "b", placeId: "montgomery", arrive: T0 + 60, depart: T0 + 80 },
      { stopId: "b2", placeId: "montgomery", arrive: T0 + 60, depart: T0 + 80 },
      { stopId: "c", placeId: "powell", arrive: T0 + 200, depart: T0 + 220 },
    ],
  };
  it("counts distinct places still ahead before the boarding stop", () => {
    expect(stopsBefore(trip, "c", T0)).toBe(1);
    expect(stopsBefore(trip, "b", T0)).toBe(0);
    expect(stopsBefore(trip, "zzz", T0)).toBeNull();
  });
});

describe("modeChips", () => {
  it("offers All plus each mode present, in a fixed order", () => {
    expect(modeChips([{ mode: "streetcar" }, { mode: "metro" }, { mode: "metro" }, { mode: "bus" }])).toEqual([
      { mode: "all", label: "All", count: 4 },
      { mode: "metro", label: "Metro", count: 2 },
      { mode: "streetcar", label: "Streetcar", count: 1 },
      { mode: "bus", label: "Bus", count: 1 },
    ]);
  });
  it("offers nothing when every option is one mode", () => {
    expect(modeChips([{ mode: "metro" }, { mode: "metro" }])).toEqual([]);
  });
});

describe("the heading", () => {
  it("counts the ways and names the fastest arrival and the walk", () => {
    expect(resultsTitle(8, "Castro")).toBe("8 ways to Castro");
    expect(resultsTitle(1, "Castro")).toBe("1 way to Castro");
    expect(resultsNote([option()], 3, "Powell")).toBe("fastest arrives 9:52 · 3 min walk to Powell");
    expect(resultsNote([], null, "Powell")).toBe("");
  });
});
