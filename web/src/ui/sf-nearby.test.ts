import type { Arrival, NearbyStop } from "@tms/shared/city-planner";
import { describe, expect, it } from "vitest";
import { nearbyRow, steady } from "./sf-nearby";

const stop: NearbyStop = { name: "Church", x: 0, y: 0, walk: 5, lines: [] };
const arrival = (minutes: number, more: Partial<Arrival> = {}): Arrival => ({
  id: String(minutes), line: "M", mode: "metro", destination: "Embarcadero Station", minutes, direction: 0, at: minutes * 60, predicted: true, ...more,
});
const source = {
  service: () => undefined,
  mode: (m: string) => ({ metro: "Muni Metro", bart: "BART", train: "Caltrain" })[m]!,
  badge: (a: Arrival) => ({ text: a.line, bg: "#000", fg: "#fff" }),
};
const row = (leave: number, times: Arrival[]) => nearbyRow(stop, { leave, times }, source);

describe("a departure nearby", () => {
  it("leads with when to set off, then says when the next ones come", () => {
    expect(row(5, [arrival(11), arrival(21)])).toMatchObject({
      title: "Embarcadero", first: "5 min", next: "arrives in 11, 21 min", live: true, tone: "live",
      label: "Muni M, Embarcadero, Muni Metro: leave in 5 minutes, arrives in 11, 21 minutes.",
    });
    expect(row(0, [arrival(6)]).first).toBe("Now");
  });

  it("marks an estimate, and one after a live time", () => {
    expect(row(2, [arrival(8, { mode: "bart", line: "Yellow" })])).toMatchObject({
      first: "~2 min", next: "arrives in 8 min, estimated", live: false, tone: "estimated",
      label: "Yellow Line, Embarcadero, BART: leave in about 2 minutes, arrives in about 8 minutes.",
    });
    expect(row(2, [arrival(8), arrival(19, { predicted: false })]).next).toBe("arrives in 8, ~19 min");
  });

  it("says when they come, not when to set off, for a place that the rider only looks at", () => {
    const seen = (times: Arrival[]) => nearbyRow(stop, { leave: 0, times }, source, true);
    expect(seen([arrival(6), arrival(19)])).toMatchObject({
      first: "6 min", next: "then 19 min", label: "Muni M, Embarcadero, Muni Metro: arrives in 6, 19 minutes.",
    });
    expect(seen([arrival(0)])).toMatchObject({ first: "Now", next: "" });
    expect(seen([arrival(8, { mode: "bart", line: "Yellow" })]).first).toBe("~8 min");
    expect(seen([arrival(20, { mode: "train", line: "Caltrain", predicted: false, scheduled: true })]).next).toMatch(/^leaves at/);
  });

  it("gives the clock time of a Caltrain that has yet to leave", () => {
    const r = row(12, [arrival(20, { mode: "train", line: "Caltrain", predicted: false, scheduled: true })]);
    expect(r).toMatchObject({ first: "12 min", tone: "scheduled" });
    expect(r.next).toMatch(/^leaves at \d+:\d\d, scheduled$/);
  });

  it("keeps the new home's rows in one order, whichever comes first", () => {
    const line = (line: string, direction: number, destination: string, minutes: number) => ({ leave: 0, times: [arrival(minutes, { line, direction, destination })] });
    const a = [line("22", 0, "Bay Street", 9), line("7", 1, "Ocean Beach", 3), line("7", 0, "Transit Center", 12), line("22", 1, "UCSF Mission Bay", 1)];
    const names = (l: typeof a) => steady(l).map(x => `${x.times[0]!.line} ${x.times[0]!.destination}`);
    expect(names(a)).toEqual(["7 Transit Center", "7 Ocean Beach", "22 Bay Street", "22 UCSF Mission Bay"]);
    expect(names([...a].reverse())).toEqual(names(a));
  });
});
