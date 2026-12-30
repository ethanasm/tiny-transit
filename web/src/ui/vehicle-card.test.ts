import { describe, expect, it } from "vitest";
import type { LineInfo, TripOption, VehicleInfo } from "@tms/shared";
import { type CardInput, ageText, backTo, cardModel, clockTime } from "./vehicle-card";

const NOW = 1_797_128_400; // 2026-12-12 ~ 10:20 in San Francisco
const f: LineInfo = { agency: "muni", line: "F", name: "F Market & Wharves", mode: "streetcar", color: "#b49a36", textColor: "#000000", cars: 1 };
const yellow: LineInfo = { agency: "bart", line: "Yellow", name: "Yellow Line", mode: "bart", color: "#ffd200", textColor: "#000000", cars: 5 };

const info = (o: Partial<VehicleInfo> = {}): VehicleInfo => ({
  vehicleId: "muni:1061",
  agency: "muni",
  line: "F",
  headsign: "Fisherman's Wharf",
  direction: "inbound",
  label: "1061",
  cars: 1,
  source: "gps",
  fixTime: NOW - 14,
  tripId: "t1",
  nextStops: [
    { placeId: "market-4th", placeName: "Market & 4th", stopId: "muni:a", at: NOW + 30 },
    { placeId: "montgomery", placeName: "Montgomery", stopId: "muni:b", at: NOW + 300 },
  ],
  moreStops: 0,
  lastOnMap: "Embarcadero",
  ...o,
});

const input = (o: Partial<CardInput> = {}): CardInput => ({
  info: info(),
  line: f,
  fresh: "live",
  reporting: true,
  where: "On the street, between Powell and Montgomery",
  now: NOW,
  options: [],
  rideable: (p) => p !== "market-4th",
  following: true,
  ...o,
});

describe("cardModel", () => {
  it("doesn't call the first stop on the map the next one while the vehicle is still outside", () => {
    expect(cardModel(input()).stopsTitle).toBeUndefined();
    expect(cardModel(input({ beyond: true })).stopsTitle).toBe("Stops on the map");
  });

  it("keeps the way back when the vehicle drops out of the feed", () => {
    const back = backTo("muni:1", input().info.vehicleId, "streetcar", { ahead: [], behind: [] });
    expect(back).toEqual({ id: "muni:1", text: "Back to the streetcar you opened", where: "" });
    const gone = cardModel(input({ reporting: false, along: { stops: [], ordered: false, onMap: true, ahead: [], behind: [], back } }));
    expect(gone.status).toBe("gone");
    expect(gone.line?.back).toEqual(back);
  });

  it("names the line, destination, direction and car number", () => {
    const m = cardModel(input());
    expect(m.title).toBe("F Market & Wharves");
    expect(m.subtitle).toBe("To Fisherman's Wharf · inbound · streetcar 1061");
    expect(m.badge).toBe("F");
    expect(m.color).toBe("#b49a36");
  });

  it("says a live vehicle's fix age", () => {
    const m = cardModel(input());
    expect(m.status).toBe("live");
    expect(m.statusText).toBe("Live · position 15 s ago");
    expect(m.statusNote).toBe("");
  });

  it("lists stops with minutes and clock time, rideable where a trip can be planned", () => {
    const m = cardModel(input());
    expect(m.stops.map((s) => [s.name, s.minutes, s.rideable])).toEqual([
      ["Market & 4th", "now", false],
      ["Montgomery", "5 min", true],
    ]);
    expect(m.stops[1]!.clock).toMatch(/^\d{1,2}:\d{2}$/);
    expect(m.footer).toBe("Leaves the map after Embarcadero");
  });

  it("explains an estimated BART train and counts its cars", () => {
    const m = cardModel(
      input({
        info: info({ vehicleId: "bart:1968323", agency: "bart", line: "Yellow", headsign: "Antioch", label: "", cars: 5, source: "estimated", fixTime: NOW - 20 }),
        line: yellow,
        fresh: "estimated",
      }),
    );
    expect(m.title).toBe("Yellow Line");
    expect(m.badge).toBe("Y");
    expect(m.subtitle).toBe("To Antioch · inbound · 5 cars");
    expect(m.statusText).toBe("Estimated · updated 20 s ago");
    expect(m.statusNote).toMatch(/dashed outline marks an estimated position/);
    expect(m.stops.every((s) => s.clock.startsWith("~"))).toBe(true);
  });

  it("warns that a faded vehicle may have moved on", () => {
    const m = cardModel(input({ fresh: "faded", info: info({ fixTime: NOW - 250 }) }));
    expect(m.statusText).toBe("Last seen 4 min ago");
    expect(m.statusNote).toBe("It may have moved on since.");
  });

  it("keeps the card when the vehicle drops out of the feed, says so and stops following", () => {
    const m = cardModel(input({ reporting: false }));
    expect(m.status).toBe("gone");
    expect(m.statusText).toBe("No longer reporting");
    expect(m.stops).toEqual([]);
    expect(m.following).toBe(false);
    expect(m.where).toBe("");
  });

  it("says why there is no stop list", () => {
    expect(cardModel(input({ info: info({ tripId: null, nextStops: [], lastOnMap: null }) })).noStops).toBe("No stop predictions for this one right now.");
    expect(cardModel(input({ info: info({ nextStops: [] }) })).noStops).toMatch(/on its way out/);
  });

  it("counts stops past the list", () => {
    expect(cardModel(input({ info: info({ moreStops: 3 }) })).footer).toBe("3 more stops on the map, to Embarcadero");
  });

  it("shows your ride when the vehicle is one of your options, never an assigned one", () => {
    const option: TripOption = {
      tripId: "t1", agency: "muni", line: "F", headsign: "Fisherman's Wharf", vehicleId: "muni:1061", vehicleLabel: "1061",
      boardStopId: "muni:a", boardStopName: "Market & 4th", boardAt: NOW + 150, alightStopId: "muni:b", arriveAt: NOW + 600, status: "live",
    };
    const m = cardModel(input({ options: [option] }));
    expect(m.yours?.tripId).toBe("t1");
    expect(m.yours?.text).toMatch(/^Board at Market & 4th in 2 min, arrive \d{1,2}:\d{2}$/);
    expect(cardModel(input({ options: [{ ...option, status: "assigned" }] })).yours).toBeNull();
  });
});

describe("ageText and clockTime", () => {
  it("rounds seconds to 5 under a minute, then whole minutes", () => {
    expect(ageText(0)).toBe("5 s ago");
    expect(ageText(14)).toBe("15 s ago");
    expect(ageText(59)).toBe("55 s ago");
    expect(ageText(61)).toBe("1 min ago");
    expect(ageText(-5)).toBe("5 s ago");
  });

  it("gives San Francisco clock time without AM or PM", () => {
    expect(clockTime(Date.UTC(2026, 11, 12, 17, 41) / 1000)).toBe("9:41");
  });
});
