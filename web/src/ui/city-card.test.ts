import { describe, expect, it } from "vitest";
import type { NextStop } from "@tms/shared/city-planner";
import type { Fix } from "../map/sf";
import { type CityCardInput, cityCard, stopAt, stopKey } from "./city-card";

const NOW = 1_797_128_400; // 2026-12-12 ~ 10:20 in San Francisco
const names = ["Powell", "Montgomery", "Embarcadero", "Folsom", "Brannan", "2nd & King", "4th & King"];
const next: NextStop[] = names.map((name, i) => ({ name, x: 900 + i, y: 400.5, minutes: 2 * i, at: NOW - 60 + 120 * i, predicted: false }));

const card = (fix: Partial<Fix> = {}, o: Partial<CityCardInput> = {}) => cityCard({
  fix: { id: "muni:2010", line: "N", x: 1, y: 2, angle: 0, time: NOW - 15, destination: "Caltrain/Ballpark", ...fix },
  mode: "metro", badge: { text: "N", bg: "#005b95", fg: "#fff" }, now: NOW, next,
  selection: { direction: 0, stops: next, ids: ["muni:1", "muni:2"], ahead: ["muni:3"] }, following: true, ...o,
});

describe("All SF's vehicle card", () => {
  it("words how fresh a vehicle is as Market Street does", () => {
    expect(card()).toMatchObject({ status: "live", statusText: "Live · position 15 s ago", statusNote: "" });
    expect(card({ time: NOW - 200 })).toMatchObject({ status: "faded", statusText: "Last seen 3 min ago", statusNote: "It may have moved on since." });
    expect(card({ line: "Yellow" }, { mode: "bart" })).toMatchObject({
      status: "estimated", statusText: "Estimated · updated 15 s ago", statusNote: "BART provides arrival predictions, not GPS positions.",
    });
  });

  it("names each kind of vehicle, and where it is going", () => {
    const named = (fix: Partial<Fix>, o: Partial<CityCardInput>) => {
      const { title, badgeName, icon, subtitle } = card(fix, o);
      return [title, badgeName, icon, subtitle];
    };
    expect(named({}, {})).toEqual(["Muni Metro", "N", undefined, "To Caltrain/Ballpark"]);
    expect(named({ line: "7" }, { mode: "bus", busName: "Haight-Noriega" })[0]).toBe("Haight-Noriega");
    expect(named({ line: "7" }, { mode: "bus" })[0]).toBe("Muni bus");
    expect(named({ line: "SM:292", destination: "Southbound" }, { mode: "bus" })).toEqual(["SamTrans", "292", "/sprites/sm_icon.svg", "Southbound"]);
    expect(named({ line: "Yellow", destination: undefined }, { mode: "bart" })).toEqual(["BART Yellow Line", undefined, undefined, ""]);
    expect(named({ line: "Caltrain", service: "Limited" }, { mode: "train" })[0]).toBe("Caltrain Limited");
  });

  it("drops the ~ from Muni's own predictions, but not from BART's", () => {
    const predicted = next.map(s => ({ ...s, predicted: true }));
    const at = (o: Partial<CityCardInput>) => card({}, { next: predicted, ...o }).stops[1];
    expect(at({})).toMatchObject({ minutes: "2 min", clock: expect.stringMatching(/^\d/) });
    expect(at({ mode: "bart" })).toMatchObject({ minutes: "~2 min", clock: expect.stringMatching(/^~/) });
  });

  it("gives a waiting Caltrain's timetable times plainly, and says what they are", () => {
    const scheduled = next.slice(0, 2).map(s => ({ ...s, scheduled: true as const }));
    const m = card({ line: "Caltrain" }, { mode: "train", next: scheduled });
    expect(m.statusNote).toBe("Waiting to leave. These are timetable times.");
    expect(m.stops[1]).toMatchObject({ minutes: "2 min", clock: expect.stringMatching(/^\d/), rideable: false });
  });

  it("lists five stops as estimates and counts the rest", () => {
    const m = card();
    expect(m.stops.map(s => [s.name, s.minutes])).toEqual([["Powell", "now"], ["Montgomery", "~2 min"], ["Embarcadero", "~4 min"], ["Folsom", "~6 min"], ["Brannan", "~8 min"]]);
    for (const s of m.stops) expect(s.clock).toMatch(/^~\d+:\d\d$/);
    expect(m.footer).toBe("2 more stops, to 4th & King");
    expect(card({}, { next: next.slice(0, 6) }).footer).toBe("1 more stop, to 2nd & King");
    expect(card({}, { next: next.slice(0, 5) }).footer).toBe("");
  });

  it("offers a ride to a train's later stops, and only finds a bus's", () => {
    expect(card().stops.map(s => s.rideable)).toEqual([false, true, true, true, true]);
    expect(card().findStops).toBe(false);
    const bus = card({ line: "7" }, { mode: "bus" });
    expect(bus.stops.some(s => s.rideable)).toBe(false);
    expect(bus.findStops).toBe(true);
    expect(stopAt(card().stops[1]!.placeId)).toEqual({ x: 901, y: 400.5 });
    expect(stopKey({ x: 1.25, y: -3 })).toBe("1.25,-3");
  });

  it("says when there are no times, but not before they can be worked out", () => {
    expect(card({}, { next: [] }).noStops).toBe("No stop times for this one right now.");
    expect(card({}, { next: undefined }).noStops).toBe("");
    // With no list of stops either, the card says that instead.
    expect(card({}, { next: [], selection: { direction: -1, stops: [], ids: [], ahead: [] } }).noStops).toBe("");
  });

  it("offers the way back to the vehicle opened first", () => {
    const back = (opened?: string) => card({}, { opened }).line?.back;
    expect(back("muni:3")).toEqual({ id: "muni:3", text: "Back to the train you opened", where: "1 ahead" });
    expect(back("muni:2")?.where).toBe("2 behind");
    // On another run by now: no place in the lists, but still a way back.
    expect(back("muni:9")).toMatchObject({ id: "muni:9", where: "" });
    expect(back(card().vehicleId)).toBeUndefined();
    expect(back()).toBeUndefined();
    const kind = (line: string, mode: CityCardInput["mode"]) => card({ line }, { mode, opened: "muni:3" }).line?.back?.text;
    expect(kind("F", "f")).toBe("Back to the streetcar you opened");
    expect(kind("PH", "cable")).toBe("Back to the cable car you opened");
    expect(kind("7", "bus")).toBe("Back to the bus you opened");
  });

  it("carries the whole line and what is either side on it", () => {
    expect(card().line).toEqual({
      stops: next.map(s => ({ placeId: stopKey(s), name: s.name })), ordered: true, ahead: ["muni:3"], behind: ["muni:1", "muni:2"],
    });
    expect(card({}, { selection: { direction: -1, stops: next, ids: [], ahead: [] } }).line?.ordered).toBe(false);
    expect(card({}, { selection: undefined }).line).toBeUndefined();
  });
});
