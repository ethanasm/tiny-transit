import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Agency, Snapshot, StaticData, TripPrediction, Vehicle } from "./contract";
import { nearestPlace, tripOptions, UnknownPlaceError } from "./trips";

const staticData: StaticData = JSON.parse(readFileSync(new URL("../data/static.json", import.meta.url), "utf8"));
const NOW = 1_797_128_400;
const place = (id: string) => staticData.places.find((p) => p.id === id)!;
/** A stop of a place served by a line (or at a level). */
const stopOf = (placeId: string, pick: (s: StaticData["places"][number]["stops"][number]) => boolean) => {
  const s = place(placeId).stops.find(pick);
  if (!s) throw new Error(`no matching stop in ${placeId}`);
  return s.id;
};

function trip(
  tripId: string,
  agency: Agency,
  line: string,
  calls: [placeId: string, stopId: string, at: number][],
  vehicle: { id: string | null; onTrip: boolean } = { id: `${agency}:v-${tripId}`, onTrip: true },
): TripPrediction {
  return {
    tripId,
    agency,
    line,
    headsign: `${line} headsign`,
    direction: "inbound",
    vehicleId: vehicle.id,
    vehicleOnTrip: vehicle.onTrip,
    stops: calls.map(([placeId, stopId, at]) => ({ placeId, stopId, arrive: at, depart: at + 20 })),
  };
}

function vehicleFor(t: TripPrediction): Vehicle {
  return {
    id: t.vehicleId!,
    agency: t.agency,
    line: t.line,
    headsign: t.headsign,
    label: t.agency === "muni" ? "2042" : "",
    direction: "inbound",
    bearing: null,
    cars: 1,
    source: t.agency === "muni" ? "gps" : "estimated",
    fixTime: NOW - 10,
    tripId: t.tripId,
    lat: 37.78,
    lon: -122.41,
  };
}

function snapshot(trips: TripPrediction[]): Snapshot {
  return {
    generatedAt: NOW,
    vehicles: trips.filter((t) => t.vehicleId && t.vehicleOnTrip).map(vehicleFor),
    trips,
    stale: { muni: false, bart: false },
    fetchedAt: { muniPositions: NOW, muniTrips: NOW, bart: NOW },
  };
}

const powellBart = stopOf("powell", (s) => s.agency === "bart");
const embBart = stopOf("embarcadero", (s) => s.agency === "bart");
const powellMetro = stopOf("powell", (s) => s.level === "metro");
const embMetro = stopOf("embarcadero", (s) => s.level === "metro");
const powellF = stopOf("powell", (s) => s.lines.includes("F"));
const embF = stopOf("embarcadero", (s) => s.lines.includes("F"));
const powell9 = stopOf("powell", (s) => s.lines.includes("9"));
const emb9 = stopOf("embarcadero", (s) => s.lines.includes("9"));

const corridorTrips = [
  trip("bus", "muni", "9", [["powell", powell9, NOW + 60], ["embarcadero", emb9, NOW + 900]]),
  trip("bart", "bart", "Yellow", [["powell", powellBart, NOW + 120], ["embarcadero", embBart, NOW + 360]]),
  trip("metro", "muni", "N", [["powell", powellMetro, NOW + 30], ["embarcadero", embMetro, NOW + 400]]),
  trip("f", "muni", "F", [["powell", powellF, NOW + 200], ["embarcadero", embF, NOW + 1100]]),
  trip("backwards", "muni", "N", [["embarcadero", embMetro, NOW + 30], ["powell", powellMetro, NOW + 300]]),
  trip("gone", "muni", "N", [["powell", powellMetro, NOW - 60], ["embarcadero", embMetro, NOW + 200]]),
  trip("unassigned", "muni", "J", [["powell", powellMetro, NOW + 600], ["embarcadero", embMetro, NOW + 950]], { id: null, onTrip: false }),
  trip("previous-run", "muni", "K", [["powell", powellMetro, NOW + 700], ["embarcadero", embMetro, NOW + 1000]], {
    id: "muni:1400",
    onTrip: false,
  }),
];

describe("tripOptions", () => {
  const options = tripOptions(snapshot(corridorTrips), staticData, "powell", "embarcadero", NOW);

  it("lists BART, Metro, F and bus trips together, by arrival", () => {
    expect(options.map((o) => o.tripId)).toEqual(["bart", "metro", "bus", "unassigned", "previous-run", "f"]);
    const arrivals = options.map((o) => o.arriveAt);
    expect(arrivals).toEqual([...arrivals].sort((a, b) => a - b));
  });

  it("fills in where to board and get off", () => {
    const bart = options.find((o) => o.tripId === "bart")!;
    expect(bart).toMatchObject({
      agency: "bart",
      line: "Yellow",
      boardStopId: powellBart,
      boardAt: NOW + 140,
      alightStopId: embBart,
      arriveAt: NOW + 360,
      status: "estimated",
    });
    expect(bart.boardStopName).toBe(place("powell").stops.find((s) => s.id === powellBart)!.name);
    expect(options.find((o) => o.tripId === "metro")).toMatchObject({ status: "live", vehicleLabel: "2042" });
  });

  it("leaves out trips that reach the destination first, or have already left", () => {
    expect(options.some((o) => o.tripId === "backwards" || o.tripId === "gone")).toBe(false);
  });

  it("marks trips without a vehicle on them as assigned", () => {
    expect(options.find((o) => o.tripId === "unassigned")).toMatchObject({ status: "assigned", vehicleId: null, vehicleLabel: "" });
    expect(options.find((o) => o.tripId === "previous-run")).toMatchObject({ status: "assigned", vehicleId: "muni:1400", vehicleLabel: "1400" });
  });

  it("returns at most 10 options", () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      trip(`t${i}`, "muni", "N", [["powell", powellMetro, NOW + 60 * i], ["embarcadero", embMetro, NOW + 60 * i + 300]]),
    );
    const out = tripOptions(snapshot(many), staticData, "powell", "embarcadero", NOW);
    expect(out).toHaveLength(10);
    expect(out[0]!.tripId).toBe("t0");
  });

  it("returns nothing when origin and destination are the same", () => {
    expect(tripOptions(snapshot(corridorTrips), staticData, "powell", "powell", NOW)).toEqual([]);
  });

  it("throws UnknownPlaceError for a place that does not exist", () => {
    expect(() => tripOptions(snapshot(corridorTrips), staticData, "powell", "atlantis", NOW)).toThrow(UnknownPlaceError);
    expect(() => tripOptions(snapshot(corridorTrips), staticData, "atlantis", "powell", NOW)).toThrow(UnknownPlaceError);
  });
});

describe("nearestPlace", () => {
  it("finds the place nearest a point", () => {
    const p = place("powell");
    expect(nearestPlace(staticData, { lat: p.lat + 0.0003, lon: p.lon }, 400)?.id).toBe("powell");
  });

  it("returns null when every place is farther than the limit", () => {
    expect(nearestPlace(staticData, { lat: 37.8, lon: -122.47 }, 400)).toBeNull();
  });
});
