import { describe, expect, it } from "vitest";
import type { Snapshot, StaticData, TripPrediction } from "@tms/shared";
import builtStatic from "../../../shared/data/static.json";
import { unproject } from "@tms/shared";
import { manifest } from "../test/fixtures";
import { departureLabel, departures, placeInView, placesOnArt } from "./departures";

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
  const groups = departures(snap(trips), real, "powell", NOW);

  it("groups by direction, inbound first, titled by where the runs go", () => {
    expect(groups.map((g) => g.title)).toEqual(["Toward Embarcadero", "Toward Castro"]);
    expect(groups.map((g) => g.direction)).toEqual(["inbound", "outbound"]);
  });

  describe("headings past the big stations", () => {
    const title = (placeId: string, runs: TripPrediction[], direction = "inbound") =>
      departures(snap(runs), real, placeId, NOW).find((g) => g.direction === direction)?.title;
    // The N inbound from Duboce Park through the subway, on along The Embarcadero and King St to
    // its terminus at 4th & King.
    const nIn = (tripId: string, from: string, at: number, headsign = "Caltrain/Ballpark") => {
      const calls = ["duboce-park", "van-ness", "powell", "embarcadero", "embarcadero-folsom", "embarcadero-brannan", "2nd-king", "4th-king"];
      return trip({ tripId, headsign, stops: calls.slice(calls.indexOf(from)).map((id, k): [string, string, number] => [`s${k}`, id, at + k * 120]) });
    };

    it("names the last big station the runs reach, not a small stop past it", () => {
      expect(title("duboce-park", [nIn("a", "duboce-park", NOW + 60), nIn("b", "duboce-park", NOW + 600)])).toBe("Toward Embarcadero");
      expect(title("powell", [nIn("a", "powell", NOW + 60)])).toBe("Toward Embarcadero");
    });

    it("says Inbound at Embarcadero, where only the N goes on to Brannan", () => {
      const runs = [
        nIn("n", "embarcadero", NOW + 60),
        trip({ tripId: "b1", agency: "bart", line: "Blue", headsign: "Pleasanton", stops: [["bart:EMBR", "embarcadero", NOW + 100]] }),
        trip({ tripId: "b2", agency: "bart", line: "Yellow", headsign: "Antioch", stops: [["bart:EMBR", "embarcadero", NOW + 200]] }),
        trip({ tripId: "7", line: "7", headsign: "Transit Center", stops: [["s", "embarcadero", NOW + 300]] }),
      ];
      expect(title("embarcadero", runs)).toBe("Inbound");
    });

    it("names 4th & King past Embarcadero, where the N's Caltrain/Ballpark sign says its runs end", () => {
      expect(title("embarcadero-folsom", [nIn("a", "embarcadero-folsom", NOW + 60), nIn("b", "embarcadero-folsom", NOW + 600)])).toBe("Toward 4th & King");
      expect(title("2nd-king", [nIn("a", "2nd-king", NOW + 60)])).toBe("Toward 4th & King");
    });

    it("does not list the N signed Caltrain/Ballpark at 4th & King, where it ends", () => {
      const t = trip({ tripId: "t", line: "T", headsign: "Chinatown", stops: [["s0", "4th-king", NOW + 90], ["s1", "4th-brannan", NOW + 200], ["s2", "yerba-buena", NOW + 300], ["s3", "union-square", NOW + 400]] });
      const board = departures(snap([nIn("a", "2nd-king", NOW - 60), t]), real, "4th-king", NOW);
      expect(board.flatMap((g) => g.rows.map((r) => `${r.line} ${r.headsign}`))).toEqual(["T Chinatown"]);
      expect(board[0]!.title).toBe("Toward Union Square");
    });

    it("names a small station for an inbound group only when its runs are signed for it", () => {
      // The late J turns back at Duboce & Church and says so; the N only leaves the corridor past Brannan.
      const j = (id: string, headsign: string) => trip({ tripId: id, line: "J", headsign, stops: [["s0", "church", NOW + 60], ["s1", "duboce-church", NOW + 180]] });
      expect(title("church", [j("a", "Church + Duboce"), j("b", "Church + Duboce")])).toBe("Toward Duboce & Church");
      expect(title("church", [j("a", "Downtown"), j("b", "Downtown")])).toBe("Inbound");
      expect(title("church", [j("a", "Church + Duboce"), j("b", "Downtown"), j("c", "Downtown")])).toBe("Inbound");
    });

    it("names a small station for an outbound group when most of it goes there and no big station lies ahead", () => {
      // Outbound from Duboce & Church the N's next place is Duboce Park, as before.
      const out = trip({ tripId: "o", direction: "outbound", headsign: "Ocean Beach", stops: [["s0", "duboce-church", NOW + 60], ["s1", "duboce-park", NOW + 180]] });
      expect(title("duboce-church", [out], "outbound")).toBe("Toward Duboce Park");
    });

    it("does not let one run to a big station name the group", () => {
      // Six N runs to Duboce Park and one J that turns down Church to the station.
      const n = (k: number) => trip({ tripId: `n${k}`, direction: "outbound", headsign: "Ocean Beach", stops: [["s0", "duboce-church", NOW + 60 + k * 300], ["s1", "duboce-park", NOW + 180 + k * 300]] });
      const j = trip({ tripId: "j", line: "J", direction: "outbound", headsign: "Balboa Park", stops: [["s0", "duboce-church", NOW + 90], ["s1", "church", NOW + 200]] });
      expect(title("duboce-church", [n(0), n(1), n(2), n(3), n(4), n(5), j], "outbound")).toBe("Toward Duboce Park");
    });

    describe("a run past the place on its sign", () => {
      const lines = (placeId: string, runs: TripPrediction[]) => departures(snap(runs), real, placeId, NOW).flatMap((g) => g.rows.map((r) => r.line));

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

    it("keeps Inbound and Outbound for runs with nowhere named ahead", () => {
      // The N pulling in to the yard down 3rd St: its sign names no place on the map.
      expect(title("embarcadero-brannan", [nIn("a", "embarcadero-brannan", NOW + 60, "23rd St & Third")])).toBe("Inbound");
      // The F up the waterfront: street stops ahead, none of them a name for a heading.
      const f = trip({ tripId: "f", line: "F", headsign: "Fisherman's Wharf", stops: [["s0", "ferry-building", NOW + 60], ["s1", "embarcadero-washington", NOW + 180], ["s2", "embarcadero-broadway", NOW + 300]] });
      expect(title("ferry-building", [f])).toBe("Inbound");
    });
  });

  it("makes one row per line and destination with its next three times", () => {
    const n = groups[0]!.rows;
    expect(n).toHaveLength(1);
    expect(n[0]!.title).toBe("N Judah");
    expect(n[0]!.sub).toBe("To Caltrain/Ballpark · Metro platform");
    expect(n[0]!.first).toBe("2 min");
    expect(n[0]!.next).toBe("then 11, 21");
    expect(n[0]!.times).toHaveLength(3);
    expect(n[0]!.tone).toBe("live");
    expect(n[0]!.vehicleId).toBe("muni:1");
  });

  it("sorts rows by the soonest time and says now when it is leaving", () => {
    const out = groups[1]!.rows;
    expect(out.map((r) => r.line)).toEqual(["K", "Yellow"]);
    expect(out[0]!.first).toBe("now");
    expect(out[0]!.sub).toBe("To Balboa Park · Metro platform");
  });

  it("names BART by where it goes, with estimated times", () => {
    const b = groups[1]!.rows[1]!;
    expect(b.title).toBe("SFO Airport");
    expect(b.sub).toMatch(/· BART platform$/);
    expect(b.first).toBe("~5 min");
    expect(b.next).toBe("estimated");
    expect(b.tone).toBe("estimated");
    expect(b.live).toBe(false);
  });

  it("marks a row with no vehicle on its runs as scheduled, with nothing to show", () => {
    const g = departures(snap([trips[1]!]), real, "powell", NOW);
    const r = g[0]!.rows[0]!;
    expect(r.tone).toBe("scheduled");
    expect(r.next).toBe("scheduled");
    expect(r.vehicleId).toBeNull();
  });

  it("is empty for a place nothing leaves, or one it does not know", () => {
    expect(departures(snap(trips), real, "castro", NOW + 5000)).toEqual([]);
    expect(departures(snap(trips), real, "nowhere", NOW)).toEqual([]);
  });

  it("reads each row as one sentence", () => {
    expect(departureLabel(groups[0]!.rows[0]!, NOW)).toBe("N Judah, To Caltrain/Ballpark · Metro platform: in 2 minutes, live, then 11, 21 minutes.");
    expect(departureLabel(groups[1]!.rows[0]!, NOW)).toMatch(/^K Ingleside.*: leaving now, live\.$/);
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
