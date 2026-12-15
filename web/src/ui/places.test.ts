import { describe, expect, it } from "vitest";
import type { Snapshot, StaticData } from "@tms/shared";
import builtStatic from "../../../shared/data/static.json";
import { manifest } from "../test/fixtures";
import { MAX_RECENTS, type KeyValue, loadRecents, placeBadges, placeList, rideMinutes, saveRecents, searchPlaces } from "./places";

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
  const known = new Set(real.places.map((p) => p.id));
  it("keeps the newest first, without repeats, up to a limit", () => {
    const store = memory();
    let r = saveRecents(store, [], ["castro", "powell"]);
    r = saveRecents(store, r, ["embarcadero", "powell"]);
    expect(r).toEqual(["embarcadero", "powell", "castro"]);
    expect(loadRecents(store, known)).toEqual(r);
    for (const id of ["van-ness", "church", "montgomery", "civic-center"]) r = saveRecents(store, r, [id]);
    expect(r).toHaveLength(MAX_RECENTS);
  });
  it("ignores places the map no longer has and bad stored data", () => {
    const store = memory();
    store.setItem("tiny-transit:recent-places", JSON.stringify(["castro", "atlantis", 3]));
    expect(loadRecents(store, known)).toEqual(["castro"]);
    store.setItem("tiny-transit:recent-places", "{nope");
    expect(loadRecents(store, known)).toEqual([]);
    expect(loadRecents(null, known)).toEqual([]);
  });
});
