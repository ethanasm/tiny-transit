import { describe, expect, it } from "vitest";
import type { Snapshot, StaticData } from "@tms/shared";
import builtStatic from "../../../shared/data/static.json";
import { manifest } from "../test/fixtures";
import * as planner from "@tms/shared/city-planner";
import {
  type Endpoint, MAX_RECENTS, type KeyValue, corridorTwin, endpointBadges, inCity, isStation, loadRecents, onCorridor, placeBadges, placeList, rideMinutes,
  saveRecents, searchFromMarket, searchPlaces, toCity,
} from "./places";

const real = builtStatic as unknown as StaticData;
const place = (id: string) => real.places.find((p) => p.id === id)!;

describe("placeList", () => {
  const l = placeList(real, manifest);
  it("lists Market's stations in order from the Embarcadero, street stops between them", () => {
    const stations = l.market.filter((x) => x.place.station).map((x) => x.place.id);
    expect(stations).toEqual(["embarcadero", "montgomery", "powell", "civic-center", "van-ness", "church", "castro"]);
    const ids = l.market.map((x) => x.place.id);
    expect(ids.indexOf("market-3rd")).toBeGreaterThan(ids.indexOf("montgomery"));
    expect(ids.indexOf("market-3rd")).toBeLessThan(ids.indexOf("powell"));
  });
  it("puts stations off Market in their own group", () => {
    expect(l.off.map((x) => x.place.id).sort()).toEqual([
      "16th-st-mission",
      "2nd-king",
      "4th-brannan",
      "4th-king",
      "church-16th",
      "duboce-church",
      "duboce-park",
      "embarcadero-brannan",
      "embarcadero-folsom",
      "union-square",
      "yerba-buena",
    ]);
  });
  it("lists a cross street's stations off Market nearest Market first", () => {
    // 4th St's three meet Market at 4th within a metre of each other, so they are one cross street,
    // with Union Square a block the other way; The Embarcadero's two meet it at its foot.
    const ids = l.off.map((x) => x.place.id);
    const at = (id: string) => ids.indexOf(id);
    expect(at("yerba-buena")).toBeLessThan(at("4th-brannan"));
    expect(at("4th-brannan")).toBeLessThan(at("4th-king"));
    expect(at("embarcadero-folsom")).toBeLessThan(at("embarcadero-brannan"));
  });
  it("opens with Embarcadero, then the F's waterfront stops walking away from it, then Market", () => {
    // The F's route starts at Broadway, ahead of Embarcadero. Its three waterfront stops are along
    // the route, but the list under "Along Market Street" still opens with Market's first station.
    expect(l.market.slice(0, 5).map((x) => x.place.id)).toEqual(["embarcadero", "ferry-building", "embarcadero-washington", "embarcadero-broadway", "market-1st"]);
  });
});

describe("placeBadges", () => {
  it("keeps one BART fallback when line metadata is incomplete", () => {
    expect(placeBadges(place("powell"), real.lines.filter((l) => l.agency !== "bart" || l.line === "Yellow"))
      .map((b) => b.text).slice(0, 3)).toEqual(["Y", "BART", "J"]);
  });
  it("shows each BART line once, Metro lines in order, the F, and buses", () => {
    expect(placeBadges(place("powell"), real.lines).map((b) => b.text)).toEqual(["Y", "B", "R", "G", "J", "K", "L", "M", "N", "F", "Bus"]);
  });
  it("tells Church (K L M) from Church & 16th (J)", () => {
    expect(placeBadges(place("castro"), real.lines).map((b) => b.text)).toEqual(["K", "L", "M", "F"]);
    expect(placeBadges(place("church-16th"), real.lines).map((b) => b.text)).toEqual(["J", "Bus"]);
  });
  it("leaves out shuttle and owl buses standing in for rail", () => {
    expect(placeBadges(place("market-gough"), real.lines).map((b) => b.text)).toEqual(["F"]);
  });
  it("shows Caltrain on 4th & King in picker rows unless Caltrain is hidden", () => {
    const fourth = { ...inCity({ name: "4th & King", detail: "Muni · Caltrain", x: 1057, y: 487 }), corridor: place("4th-king") };
    expect(endpointBadges(fourth, real.lines).map((b) => b.text)).toEqual(["N", "T", "Caltrain"]);
    expect(endpointBadges(onCorridor(place("4th-king")), real.lines).map((b) => b.text)).toEqual(["N", "T", "Caltrain"]);
    expect(endpointBadges(fourth, real.lines, new Set(["caltrain"])).map((b) => b.text)).toEqual(["N", "T"]);
    expect(endpointBadges({ ...onCorridor(place("powell")), detail: "Muni · Caltrain" }, real.lines).map((b) => b.text).slice(-2)).toEqual(["Caltrain", "Bus"]);
  });
});

describe("searchPlaces", () => {
  it("matches the start of any word, stations first", () => {
    expect(searchPlaces("16", real.places).map((p) => p.id)).toEqual(["16th-st-mission", "church-16th"]);
    expect(searchPlaces("van", real.places).map((p) => p.id)).toEqual(["van-ness"]);
    expect(searchPlaces("market 3", real.places).map((p) => p.id)).toEqual(["market-3rd"]);
    expect(searchPlaces("  ", real.places)).toEqual([]);
    expect(searchPlaces("ferry", real.places).map((p) => p.id)).toEqual(["ferry-building"]);
    expect(searchPlaces("wharf", real.places)).toEqual([]);
  });
});

describe("rideMinutes", () => {
  const snap: Snapshot = {
    generatedAt: 1000, stale: { muni: false, bart: false }, fetchedAt: { muniPositions: null, muniTrips: null, bart: null }, vehicles: [],
    trips: [
      { tripId: "a", agency: "muni", line: "M", headsign: "", direction: "outbound", vehicleId: null, vehicleOnTrip: false, stops: [
        { stopId: "1", placeId: "powell", arrive: 1100, depart: 1120 },
        { stopId: "2", placeId: "civic-center", arrive: 1240, depart: 1260 },
        { stopId: "3", placeId: "castro", arrive: 1600, depart: 1620 },
      ] },
      { tripId: "b", agency: "muni", line: "K", headsign: "", direction: "outbound", vehicleId: null, vehicleOnTrip: false, stops: [
        { stopId: "1", placeId: "powell", arrive: 1300, depart: 1300 },
        { stopId: "3", placeId: "castro", arrive: 1660, depart: 1680 },
      ] },
      { tripId: "gone", agency: "muni", line: "L", headsign: "", direction: "outbound", vehicleId: null, vehicleOnTrip: false, stops: [
        { stopId: "1", placeId: "powell", arrive: 900, depart: 950 },
        { stopId: "3", placeId: "castro", arrive: 1000, depart: 1000 },
      ] },
    ],
  };
  it("takes the quickest ride to each place from runs still to leave the origin", () => {
    const r = rideMinutes(snap, "powell", 1000);
    expect(r.get("civic-center")).toBe(2);
    expect(r.get("castro")).toBe(6);
    expect(r.has("powell")).toBe(false);
  });
});

describe("recents", () => {
  const memory = (): KeyValue & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
  };
  const at = (id: string) => onCorridor(place(id));
  const names = (r: Endpoint[]) => r.map((e) => e.name);
  const zoo: Endpoint = inCity({ name: "San Francisco Zoo", detail: "Sloat Blvd", x: 100, y: 900 });
  it("keeps the newest first, without repeats, up to a limit", () => {
    const store = memory();
    let r = saveRecents(store, [], [at("castro"), at("powell")]);
    r = saveRecents(store, r, [at("embarcadero"), at("powell")]);
    expect(names(r)).toEqual(["Embarcadero", "Powell", "Castro"]);
    expect(loadRecents(store, real.places)).toEqual(r);
    for (const p of real.places.slice(0, 12)) r = saveRecents(store, r, [onCorridor(p)]);
    expect(r).toHaveLength(MAX_RECENTS);
  });
  it("keeps places from both maps together, and still reads the ids stored before there were others", () => {
    const store = memory();
    store.setItem("tiny-transit:recent-places", JSON.stringify(["castro", "powell"]));
    const glenPark = inCity({ name: "Glen Park", detail: "Muni · BART", x: 700, y: 850 });
    const r = saveRecents(store, loadRecents(store, real.places), [zoo, glenPark]);
    expect(names(r)).toEqual(["San Francisco Zoo", "Glen Park", "Castro", "Powell"]);
    expect(loadRecents(store, real.places)).toEqual([zoo, inCity({ ...glenPark.city!, detail: "Station" }), at("castro"), at("powell")]);
  });
  it("never keeps where the rider is", () => {
    const store = memory();
    const me: Endpoint = { ...inCity({ name: "My location", detail: "San Francisco", x: 1, y: 2 }), me: true };
    expect(names(saveRecents(store, [], [zoo, me]))).toEqual(["San Francisco Zoo"]);
    expect(store.data.get("tiny-transit:recent-places")).not.toContain("My location");
  });
  it("ignores places the map no longer has and bad stored data", () => {
    const store = memory();
    store.setItem("tiny-transit:recent-places", JSON.stringify(["castro", "atlantis", 3, null, { name: "Nowhere" }]));
    expect(loadRecents(store, real.places)).toEqual([at("castro")]);
    store.setItem("tiny-transit:recent-places", "{nope");
    expect(loadRecents(store, real.places)).toEqual([]);
    expect(loadRecents(null, real.places)).toEqual([]);
  });
});

describe("searching the corridor and the city together", () => {
  const twin = corridorTwin(real.places, planner);
  const search = (q: string) => searchFromMarket(q, real.places, planner.search(q), twin);
  it("lists the corridor's places first and a station both know once", () => {
    const found = search("powell");
    expect(found[0]).toEqual(onCorridor(place("powell")));
    expect(found.filter((e) => e.name === "Powell")).toHaveLength(1);
    expect(found.length).toBeGreaterThan(1);
    expect(found.slice(1).every((e) => !e.corridor)).toBe(true);
  });
  it("knows a corridor station by the city's longer name", () => {
    const city = planner.search("16th Street / Mission").find((c) => c.name === "16th Street / Mission")!;
    expect(twin(city)?.id).toBe("16th-st-mission");
    expect(search("16th Street / Mission").filter((e) => e.corridor?.id === "16th-st-mission")).toHaveLength(1);
  });
  it("gives every corridor station a twin, and no other station one", () => {
    const stations = real.places.filter((p) => p.station);
    for (const p of stations) {
      const twins = planner.search(p.name).filter((c) => twin(c) === p);
      expect(twins.length, p.name).toBeGreaterThan(0);
    }
    expect(twin(planner.search("Glen Park")[0]!)).toBeUndefined();
  });
  it("finds the rest of the city", () => {
    const found = search("Balboa Park");
    expect(found.some((e) => e.name === "Balboa Park" && isStation(e))).toBe(true);
  });
  it("places a corridor stop on the city's map under its own name", () => {
    const { lat, lon } = place("powell");
    expect(toCity(planner, onCorridor(place("powell")))).toEqual({ ...planner.locate(lat, lon), name: "Powell", detail: "Station" });
    const zoo = inCity({ name: "Zoo", detail: "", x: 1, y: 2 });
    expect(toCity(planner, zoo)).toBe(zoo.city);
  });
});

describe("isStation", () => {
  it("is a place with a departure board", () => {
    const named = (detail: string) => isStation(inCity({ name: "x", detail, x: 0, y: 0 }));
    expect([named("Muni"), named("Muni · BART"), named("Station"), named("1 Ferry Building"), named("Muni Pier")]).toEqual([true, true, true, false, false]);
    expect(isStation(onCorridor(place("market-3rd")))).toBe(false);
  });
});
