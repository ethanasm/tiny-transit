import { describe, expect, it } from "vitest";
import type { Arrival } from "@tms/shared/city-planner";
import { cityRowLabel, cityRows, endsAt } from "./city-board";

const arrival = (id: string, minutes: number, a: Partial<Arrival> = {}): Arrival =>
  ({ id, line: "M", mode: "metro", destination: "Balboa Park", minutes, direction: 1, at: 60 * minutes, predicted: false, ...a });
const services: Record<string, string> = { local: "Local", express: "Express" };
const rows = (...arrivals: Arrival[]) => cityRows(arrivals, {
  directions: ["Inbound", "Outbound"],
  service: (a) => services[a.id],
  mode: (m) => ({ metro: "Muni Metro", bart: "BART", train: "Caltrain" })[m]!,
  badge: (a, service) => ({ text: service ? "CT" : a.line, bg: "#000", fg: "#fff" }),
});

describe("cityRows", () => {
  it("groups a line's arrivals for one destination, soonest first, up to three times", () => {
    const [row, ...rest] = rows(arrival("d", 21), arrival("b", 7), arrival("a", 3), arrival("c", 12, { destination: "Balboa Park Station" }));
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      title: "Balboa Park", sub: "", about: "Muni Metro · Outbound", first: "~3 min", next: "then 7, 12 min, estimated", minutes: [3, 7, 12], vehicleId: "a",
    });
  });

  it("never calls an estimate live", () => {
    const [now, later] = rows(arrival("a", 0), arrival("k", 4, { line: "K" }));
    expect(now).toMatchObject({ first: "Now", next: "estimated", live: false, tone: "estimated" });
    expect(later).toMatchObject({ first: "~4 min", next: "estimated", live: false, tone: "estimated" });
  });

  it("shows Muni's own predictions as live and BART's as estimates, as Market Street does", () => {
    const [m, y, alone] = rows(arrival("a", 3, { predicted: true }), arrival("b", 9, { predicted: true }),
      arrival("y", 5, { line: "Yellow", mode: "bart", destination: "Antioch", predicted: true }), arrival("k", 7, { line: "K", predicted: true }));
    expect(m).toMatchObject({ first: "3 min", next: "then 9 min", live: true, tone: "live" });
    expect(y).toMatchObject({ first: "~5 min", next: "estimated", live: false, tone: "estimated" });
    expect(alone).toMatchObject({ first: "7 min", next: "" });
    expect(cityRowLabel(alone!)).toBe("Muni K, Balboa Park, Muni Metro · Outbound: in 7 minutes, live.");
  });

  it("says when a waiting Caltrain leaves", () => {
    const train = { line: "Caltrain", mode: "train", destination: "San Jose Diridon", scheduled: true as const };
    const at = Date.UTC(2026, 11, 30, 0, 20) / 1000;
    const [one, two] = rows(arrival("local", 17, { ...train, at }), arrival("express", 40, { ...train, at: at + 1380 }), arrival("express", 70, { ...train, at: at + 3180 }));
    expect(one).toMatchObject({ first: "17 min", next: "leaves 4:20", live: false, tone: "scheduled" });
    expect(two).toMatchObject({ first: "40 min", next: "leaves 4:43, 5:13" });
    expect(cityRowLabel(one!)).toBe("San Jose Diridon, Caltrain Local · Outbound: in 17 minutes, scheduled, leaves 4:20.");
  });

  it("marks an estimate that follows a live time", () => {
    const [m] = rows(arrival("a", 3, { predicted: true }), arrival("b", 9), arrival("c", 14, { predicted: true }));
    expect(m).toMatchObject({ first: "3 min", next: "then ~9, 14 min", live: true });
    expect(cityRowLabel(m!)).toBe("Muni M, Balboa Park, Muni Metro · Outbound: in 3 minutes, live, then about 9, 14 minutes.");
  });

  it("keeps lines, destinations, directions and Caltrain services apart", () => {
    const train = { line: "Caltrain", mode: "train", destination: "San Jose" };
    const list = rows(
      arrival("a", 1), arrival("b", 2, { line: "K" }), arrival("c", 3, { destination: "Embarcadero" }), arrival("d", 4, { direction: 0 }),
      arrival("local", 5, train), arrival("express", 6, train),
    );
    expect(list.map((r) => r.vehicleId)).toEqual(["a", "b", "c", "d", "local", "express"]);
    expect(list.slice(4).map((r) => [r.sub, r.about])).toEqual([["Local", "Caltrain Local · Outbound"], ["Express", "Caltrain Express · Outbound"]]);
    expect(new Set(list.map((r) => r.key)).size).toBe(6);
  });

  it("reads a row as one sentence", () => {
    const [m, bart] = rows(arrival("a", 1), arrival("b", 9), arrival("y", 2, { line: "Yellow", mode: "bart", destination: "Antioch", direction: 0 }));
    expect(cityRowLabel(m!)).toBe("Muni M, Balboa Park, Muni Metro · Outbound: in 1 minute, estimated, then 9 minutes.");
    expect(cityRowLabel(bart!)).toBe("Yellow Line, Antioch, BART · Inbound: in 2 minutes, estimated.");
  });
});

it("knows a vehicle that ends at the stop from one that leaves it", () => {
  expect(endsAt("Embarcadero Station", "Embarcadero")).toBe(true);
  expect(endsAt("Caltrain/Ballpark", "4th & King")).toBe(true);
  expect(endsAt("Balboa Park Station", "Embarcadero")).toBe(false);
});
