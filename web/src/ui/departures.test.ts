import { describe, expect, it } from "vitest";
import type { Snapshot, StaticData, TripPrediction } from "@tms/shared";
import builtStatic from "../../../shared/data/static.json";
import { project, unproject } from "@tms/shared";
import lidar from "../../public/lidar/manifest.json";
import { manifest } from "../test/fixtures";
import { departureDirections, departureLabel, departures, inboundAngle, placeInView, placesOnArt } from "./departures";

const real = builtStatic as unknown as StaticData;
const place = (id: string) => real.places.find((p) => p.id === id)!;
const NOW = 10_000;

function trip(t: Partial<Omit<TripPrediction, "stops">> & { tripId: string; stops: [string, string, number][] }): TripPrediction {
  return {
    agency: "muni",
    line: "N",
    headsign: "",
    direction: "inbound",
    vehicleId: null,
    vehicleOnTrip: false,
    ...t,
    stops: t.stops.map(([stopId, placeId, at]) => ({ stopId, placeId, arrive: at - 20, depart: at })),
  };
}
const snap = (trips: TripPrediction[]): Snapshot => ({
  generatedAt: NOW,
  vehicles: [],
  trips,
  stale: { muni: false, bart: false },
  fetchedAt: { muniPositions: null, muniTrips: null, bart: null },
});

describe("departures", () => {
  const trips = [
    trip({ tripId: "n1", headsign: "Caltrain/Ballpark", vehicleId: "muni:1", vehicleOnTrip: true, stops: [["muni:15417", "powell", NOW + 130], ["x", "montgomery", NOW + 250], ["y", "embarcadero", NOW + 400]] }),
    trip({ tripId: "n2", headsign: "Caltrain/Ballpark", stops: [["muni:15417", "powell", NOW + 700], ["y", "embarcadero", NOW + 1000]] }),
    trip({ tripId: "n3", headsign: "Caltrain/Ballpark", stops: [["muni:15417", "powell", NOW + 1300], ["y", "embarcadero", NOW + 1600]] }),
    trip({ tripId: "n4", headsign: "Caltrain/Ballpark", stops: [["muni:15417", "powell", NOW + 1900], ["y", "embarcadero", NOW + 2200]] }),
    trip({ tripId: "k1", line: "K", headsign: "Balboa Park Station", direction: "outbound", vehicleId: "muni:2", vehicleOnTrip: true, stops: [["muni:16995", "powell", NOW + 10], ["z", "castro", NOW + 600]] }),
    trip({ tripId: "bart1", agency: "bart", line: "Yellow", headsign: "San Francisco International Airport", direction: "outbound", vehicleId: "bart:9", vehicleOnTrip: true, stops: [["bart:POWL", "powell", NOW + 300], ["b", "civic-center", NOW + 400]] }),
    // Already gone, too far off, and one that ends here: none of them leave Powell.
    trip({ tripId: "past", stops: [["muni:15417", "powell", NOW - 30], ["y", "embarcadero", NOW + 200]] }),
    trip({ tripId: "later", stops: [["muni:15417", "powell", NOW + 4000]] }),
    trip({ tripId: "ends", line: "F", headsign: "Powell", direction: "outbound", stops: [["muni:15688", "powell", NOW + 60]] }),
  ];
  const rows = departures(snap(trips), real, "powell", NOW);

  it("interleaves directions by exact departure time and omits arrivals and out-of-window trips", () => {
    expect(rows.map((r) => r.line)).toEqual(["K", "N", "Yellow"]);
    expect(rows[0]).toMatchObject({ first: "now", title: "Balboa Park", sub: "Ingleside · Metro platform" });
  });

  it("keeps different boarding stops, signs and directions separate, preserving feed order for ties", () => {
    const bus = (tripId: string, id: string, when: number, direction: TripPrediction["direction"] = "inbound", headsign = "Ferry Plaza") =>
      trip({ tripId, line: "9", direction, headsign, stops: [[id, "embarcadero", NOW + when]] });
    const board = departures(snap([
      bus("late", "muni:15658", 1230),
      bus("main", "muni:15682", 110),
      bus("early", "muni:15658", 110),
      bus("reverse", "muni:15658", 115, "outbound"),
      bus("short", "muni:15658", 104, "inbound", "Transit Center"),
    ]), real, "embarcadero", NOW);
    expect(board.map((r) => r.times.map((t) => t.tripId))).toEqual([["short"], ["early", "late"], ["main"], ["reverse"]]);
    expect(board[1]).toMatchObject({
      key: "muni:9:Ferry Plaza:inbound:muni:15658", badge: "9", title: "Ferry Plaza", sub: "San Bruno · Market & Beale",
    });
    expect(board[2]!.sub).toBe("San Bruno · Market & Main");
    expect(departureLabel(board[1]!, NOW)).toBe("Muni 9, Ferry Plaza, San Bruno · Market & Beale: in 1 minute, scheduled, then 20 minutes.");
  });

  it("lists both Montgomery boarding points for one westbound 5, once per stop", () => {
    const trip5 = trip({ tripId: "12105339", line: "5", headsign: "Ocean Beach", direction: "outbound", stops: [
      ["muni:15689", "montgomery", NOW + 120], ["muni:15684", "montgomery", NOW + 218],
      ["muni:15684", "montgomery", NOW + 226], ["p", "powell", NOW + 320],
    ] });
    const rows = departures(snap([trip5]), real, "montgomery", NOW);
    expect(rows.map((r) => [r.sub, r.times.map((t) => t.at)])).toEqual([
      ["Fulton · Market & Sansome", [NOW + 120]],
      ["Fulton · Market & Montgomery", [NOW + 218]],
    ]);
    const terminal = { ...trip5, headsign: "Montgomery", stops: trip5.stops.slice(0, 2) };
    expect(departures(snap([terminal]), real, "montgomery", NOW)).toEqual([]);
  });

  it("uses a route name when the sign is missing and retains the boarding point", () => {
    const n = trip({ tripId: "n", headsign: "  ", stops: [["muni:15417", "powell", NOW + 60]] });
    const [row] = departures(snap([n]), real, "powell", NOW);
    expect(row).toMatchObject({ title: "Judah", sub: "Metro platform" });
    expect(departureLabel(row!, NOW)).toBe("Muni N, Judah, Metro platform: in 1 minute, scheduled.");
    const unknown = trip({ tripId: "m", line: "999", stops: [["unknown", "powell", NOW + 60]] });
    const [fallback] = departures(snap([unknown]), real, "powell", NOW);
    expect(departureLabel(fallback!, NOW)).toBe("Muni 999, Powell: in 1 minute, scheduled.");
  });

  it("tidies sign spacing and removes only a whole leading badge from the route name", () => {
    const n = trip({ tripId: "a", line: "NBUS", headsign: "  Caltrain   Station ", stops: [["muni:15658", "embarcadero", NOW + 60]] });
    expect(departures(snap([n]), real, "embarcadero", NOW)[0]).toMatchObject({
      badge: "NBUS", title: "Caltrain", sub: "Judah Bus · Market & Beale",
    });
    const street = trip({ tripId: "b", line: "1", headsign: "California", stops: [["muni:15658", "embarcadero", NOW + 60]] });
    const data = { ...real, lines: real.lines.map((l) => l.line === "1" ? { ...l, name: "1X California Express" } : l) };
    expect(departures(snap([street]), data, "embarcadero", NOW)[0]!.sub).toBe("1X California Express · Market & Beale");
  });

  it("does not list the N signed Caltrain/Ballpark at 4th & King, where it ends", () => {
    const n = trip({ tripId: "n", headsign: "Caltrain/Ballpark", stops: [["s", "4th-king", NOW + 30]] });
    const t = trip({ tripId: "t", line: "T", headsign: "Chinatown", stops: [["s0", "4th-king", NOW + 90], ["s1", "4th-brannan", NOW + 200]] });
    const board = departures(snap([n, t]), real, "4th-king", NOW);
    expect(board.map((r) => [r.line, r.title])).toEqual([["T", "Chinatown"]]);
  });

  describe("a run past the place on its sign", () => {
    const lines = (placeId: string, runs: TripPrediction[]) => departures(snap(runs), real, placeId, NOW).map((r) => r.line);

    it("is not listed: a late K signed for Embarcadero that runs on to the platform at Folsom", () => {
      const k = (from: string) => {
        const calls = ["montgomery", "embarcadero", "embarcadero-folsom"];
        return trip({ tripId: "k", line: "K", headsign: "Embarcadero Station", stops: calls.slice(calls.indexOf(from)).map((id, n): [string, string, number] => [`s${n}`, id, NOW + 60 + n * 120]) });
      };
      expect(lines("montgomery", [k("montgomery")])).toEqual(["K"]);
      expect(lines("embarcadero", [k("montgomery")])).toEqual([]);
      expect(lines("embarcadero-folsom", [k("montgomery")])).toEqual([]);
      // Once it has left Embarcadero the station is gone from its stops, and it is still not listed.
      expect(lines("embarcadero-folsom", [k("embarcadero-folsom")])).toEqual([]);
    });

    it("reads the sign by whole words: the J signed Church + Duboce leaves Church for Duboce & Church", () => {
      const j = trip({ tripId: "j", line: "J", headsign: "Church + Duboce", stops: [["s0", "church", NOW + 60], ["s1", "duboce-church", NOW + 180]] });
      expect(lines("church", [j])).toEqual(["J"]);
      expect(lines("duboce-church", [j])).toEqual([]);
    });

    it("still leaves the station when it is signed for the stop past it", () => {
      const n = trip({ tripId: "n", headsign: "Embarcadero & Folsom", stops: [["s0", "embarcadero", NOW + 60], ["s1", "embarcadero-folsom", NOW + 180]] });
      expect(lines("embarcadero", [n])).toEqual(["N"]);
      expect(lines("embarcadero-folsom", [n])).toEqual([]);
    });

    it("is listed all the way to the place on its sign: an F signed Castro + Market that ends at 17th & Noe", () => {
      // The F's last stop, 17th St & Noe St, is in Castro. When it was in no place these runs
      // never reached the place on their sign and were dropped from Church on.
      const calls = ["church", "market-sanchez", "market-noe", "castro"];
      const f = trip({ tripId: "f", line: "F", headsign: "Castro + Market", direction: "outbound", stops: calls.map((id, n): [string, string, number] => [`s${n}`, id, NOW + 60 + n * 120]) });
      for (const id of ["church", "market-sanchez", "market-noe"]) expect(lines(id, [f]), id).toEqual(["F"]);
      expect(lines("castro", [f])).toEqual([]);
    });

    it("is not listed where it ends when its sign is one word of the place's name", () => {
      const n = trip({ tripId: "n", headsign: "Folsom", stops: [["s0", "embarcadero", NOW + 60], ["s1", "embarcadero-folsom", NOW + 180]] });
      expect(lines("embarcadero", [n])).toEqual(["N"]);
      expect(lines("embarcadero-folsom", [n])).toEqual([]);
      // The same sign on a run that goes on is a departure.
      const on = trip({ tripId: "n2", headsign: "Folsom", stops: [["s1", "embarcadero-folsom", NOW + 180], ["s2", "embarcadero-brannan", NOW + 300]] });
      expect(lines("embarcadero-folsom", [on])).toEqual(["N"]);
    });

    it("is listed when big stations are still ahead, whatever the sign says", () => {
      const f = trip({ tripId: "f", line: "F", headsign: "Van Ness", direction: "outbound", stops: [["s0", "van-ness", NOW + 60], ["s1", "castro", NOW + 400]] });
      expect(lines("van-ness", [f])).toEqual(["F"]);
    });
  });

  it("keeps the next three times and links to the first live run", () => {
    expect(rows[1]).toMatchObject({
      title: "Caltrain/Ballpark", sub: "Judah · Metro platform", first: "2 min", next: "then 11, 21",
      tone: "live", vehicleId: "muni:1",
    });
    expect(rows[1]!.times).toHaveLength(3);
  });

  it("names BART by where it goes, with estimated times", () => {
    expect(rows[2]).toMatchObject({
      badge: "Y", title: "SFO Airport", sub: "Yellow Line · BART platform",
      first: "~5 min", next: "estimated", tone: "estimated", live: false,
    });
  });

  it("marks a row with no vehicle on its runs as scheduled, with nothing to show", () => {
    const [r] = departures(snap([trips[1]!]), real, "powell", NOW);
    expect(r).toMatchObject({ tone: "scheduled", next: "scheduled", vehicleId: null });
  });

  it("is empty for a place nothing leaves, or one it does not know", () => {
    expect(departures(snap(trips), real, "castro", NOW + 5000)).toEqual([]);
    expect(departures(snap(trips), real, "nowhere", NOW)).toEqual([]);
  });

  it("reads each row as one sentence", () => {
    expect(departureLabel(rows[0]!, NOW)).toBe("Muni K, Balboa Park, Ingleside · Metro platform: leaving now, live.");
    expect(departureLabel(rows[1]!, NOW)).toBe("Muni N, Caltrain/Ballpark, Judah · Metro platform: in 2 minutes, live, then 11, 21 minutes.");
    expect(departureLabel(rows[2]!, NOW)).toBe("SFO Airport, Yellow Line · BART platform: in 5 minutes, estimated.");
  });
});

describe("placesOnArt", () => {
  const at = (id: string, x: number, y: number) => ({ ...place("powell"), id, ...unproject(manifest, { x, y }) });
  const { width: w, height: h } = manifest;
  const places = [at("inside", w / 2, h / 2), at("at-the-edge", w / 2, h - 1), at("past-the-bottom", w / 2, h + 100), at("past-the-left", -50, h / 2)];
  it("keeps the places on the image and drops the ones past its edge", () => {
    expect(placesOnArt(places, manifest, null).map((p) => p.id)).toEqual(["inside", "at-the-edge"]);
  });
  it("goes by the art's extent when it has one: a place on the image but outside the drawn part is dropped", () => {
    const top = [{ x0: 0, y0: 0, x1: w, y1: h / 4 }];
    expect(placesOnArt(places, manifest, top).map((p) => p.id)).toEqual([]);
    const all = [{ x0: 0, y0: 0, x1: w, y1: h * 0.75 }, { x0: 0, y0: h * 0.75, x1: w, y1: h }];
    expect(placesOnArt(places, manifest, all).map((p) => p.id)).toEqual(["inside", "at-the-edge"]);
  });
  it("leaves the sheet on the station when the nearer stop is off the art", () => {
    // The bay end today: the map's middle is nearer the stop past the edge than the station on it.
    const station = at("station", w / 2, h - 300);
    const stop = at("stop", w / 2, h + 100);
    const middle = unproject(manifest, { x: w / 2, y: h - 60 });
    expect(placeInView([station, stop], middle, null)?.id).toBe("stop");
    expect(placeInView(placesOnArt([station, stop], manifest, null), middle, null)?.id).toBe("station");
  });
});

describe("placeInView", () => {
  const powell = place("powell");
  const montgomery = place("montgomery");
  it("picks the nearest place", () => {
    expect(placeInView(real.places, powell, null)?.id).toBe("powell");
    expect(placeInView(real.places, montgomery, null)?.id).toBe("montgomery");
  });
  it("keeps the current place until another is clearly nearer", () => {
    const two = [powell, montgomery];
    // Just past halfway from Powell to Montgomery: Montgomery is nearer, but not by 40 m.
    const at = { lat: powell.lat + (montgomery.lat - powell.lat) * 0.52, lon: powell.lon + (montgomery.lon - powell.lon) * 0.52 };
    expect(placeInView(two, at, null)?.id).toBe("montgomery");
    expect(placeInView(two, at, powell)?.id).toBe("powell");
    expect(placeInView(two, montgomery, powell)?.id).toBe("montgomery");
  });
});

describe("directions", () => {
  const art = lidar as unknown as typeof manifest;
  const run = (line: string, direction: TripPrediction["direction"], placeId: string, agency: TripPrediction["agency"] = "muni") =>
    trip({ tripId: `${line}${direction}`, agency, line, direction, headsign: "Far away", stops: [["s", placeId, NOW + 60], ["t", "elsewhere", NOW + 600]] });
  const rows = (placeId: string, ...runs: TripPrediction[]) => departures(snap(runs), real, placeId, NOW);

  it("carries each trip's direction on its row", () => {
    expect(rows("powell", run("N", "inbound", "powell"), run("N", "outbound", "powell"), run("9", null, "powell")).map((r) => r.direction))
      .toEqual(["inbound", "outbound", null]);
  });

  it("names them as All SF does, inbound first", () => {
    const names = (id: string, ...runs: TripPrediction[]) => departureDirections(id, rows(id, ...runs)).map((d) => d.name);
    expect(departureDirections("powell", rows("powell", run("N", "outbound", "powell")))).toEqual([
      { direction: "inbound", name: "Inbound" }, { direction: "outbound", name: "Outbound" },
    ]);
    expect(names("16th-st-mission", run("Red", "inbound", "16th-st-mission", "bart"))).toEqual(["East Bay", "Daly City"]);
    expect(names("powell", run("Red", "inbound", "powell", "bart"), run("N", "inbound", "powell"))).toEqual(["Inbound", "Outbound"]);
    expect(names("church", run("M", "inbound", "church"))).toEqual(["Downtown", "Outbound"]);
    expect(names("castro", run("M", "inbound", "castro"))).toEqual(["Downtown", "West Portal"]);
    expect(names("union-square", run("T", "inbound", "union-square"))).toEqual(["Chinatown", "Sunnydale"]);
  });

  it("offers none when no row says which way it runs", () => {
    expect(departureDirections("powell", [])).toEqual([]);
    expect(departureDirections("powell", rows("powell", run("9", null, "powell")))).toEqual([]);
  });

  it("points inbound along the drawn line, toward the Embarcadero from Powell", () => {
    const powell = place("powell");
    const a = project(art, powell), b = project(art, place("embarcadero"));
    const toward = (Math.atan2(b.x - a.x, -(b.y - a.y)) * 180 / Math.PI + 360) % 360;
    // The same way whether the nearest shape is an inbound or an outbound one.
    for (const line of ["N", "F", "9"]) {
      const angle = inboundAngle(powell, rows("powell", run(line, "outbound", "powell")), real, art);
      expect(Math.cos((angle - toward) * Math.PI / 180), line).toBeGreaterThan(0.99);
    }
  });

  it("turns an outbound shape around, and points up when nothing is drawn", () => {
    const at = place("powell");
    const [n] = rows("powell", run("N", "inbound", "powell"));
    const east = { ...unproject(art, { x: project(art, at).x + 100, y: project(art, at).y }) };
    const shape = (direction: "inbound" | "outbound") => ({ ...real, shapes: [
      { ...real.shapes[0]!, agency: "muni" as const, line: "N", direction, points: [[at.lat, at.lon], [east.lat, east.lon]] as [number, number][] },
    ] });
    expect(inboundAngle(at, [n!], shape("inbound"), art)).toBeCloseTo(90);
    expect(inboundAngle(at, [n!], shape("outbound"), art)).toBeCloseTo(270);
    expect(inboundAngle(at, [n!], { ...real, shapes: [] }, art)).toBe(0);
  });
});
