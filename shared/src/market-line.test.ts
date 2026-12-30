import { describe, expect, it } from "vitest";
import data from "../data/static.json";
import type { StaticData, Vehicle } from "./contract";
import { marketLine } from "./market-line";

const { places, shapes } = data as unknown as StaticData;
const now = 1000;

/** A vehicle part of the way along one stretch of its line. */
function on(id: string, line: string, direction: "inbound" | "outbound", part: number, seq = 0, o: Partial<Vehicle> = {}): Vehicle {
  const { points } = shapes.find(s => s.line === line && s.direction === direction && s.seq === seq)!;
  const [lat, lon] = points[Math.round(part * (points.length - 1))]!;
  return { id, agency: line === "Yellow" ? "bart" : "muni", line, headsign: "", label: "", direction, bearing: null, cars: 2,
    source: "gps", fixTime: now, tripId: null, lat, lon, ...o };
}
const line = (vehicles: Vehicle[], id: string) => marketLine(shapes, places, vehicles, id, now);

describe("a Market Street card's line", () => {
  // The N comes up from the tunnel at both ends of Market, so its track is in four stretches.
  it("orders trains across the tunnel and the street, nearest first", () => {
    const vehicles = [
      on("street", "N", "inbound", .3), on("tunnel", "N", "inbound", .4, 2), on("next", "N", "inbound", .6, 2), on("bay", "N", "inbound", .5, 3),
      on("other way", "N", "outbound", .5, 1), on("K", "K", "inbound", .5), on("old", "N", "inbound", .5, 2, { fixTime: now - 200 }),
    ];
    expect(line(vehicles, "tunnel")).toMatchObject({ direction: 1, ahead: ["next", "bay"], behind: ["street"] });
    expect(line(vehicles, "street")).toMatchObject({ ahead: ["tunnel", "next", "bay"], behind: [] });
  });

  it("lists the line's places in travel order", () => {
    const names = (direction: "inbound" | "outbound") => line([on("a", "N", direction, .5)], "a").stops.map(s => s.name);
    expect(names("inbound")).toEqual(["Duboce Park", "Duboce & Church", "Van Ness", "Civic Center", "Powell", "Montgomery", "Embarcadero",
      "Embarcadero & Folsom", "Embarcadero & Brannan", "2nd & King", "4th & King"]);
    expect(names("outbound")).toEqual(names("inbound").reverse());
  });

  it("handles BART, a vehicle that says neither its direction nor its heading, and one that has gone", () => {
    const bart = [on("a", "Yellow", "outbound", .3), on("b", "Yellow", "outbound", .6)];
    expect(line(bart, "a").ahead).toEqual(["b"]);
    const lost = line([on("a", "K", "inbound", .3, 0, { direction: null }), on("b", "K", "inbound", .6)], "a");
    expect(lost).toMatchObject({ direction: -1, ahead: [], behind: [] });
    expect(lost.stops.length).toBeGreaterThan(5);
    const heading = line([on("a", "K", "inbound", .3, 0, { direction: null, bearing: 45 }), on("b", "K", "inbound", .6)], "a");
    expect(heading).toMatchObject({ direction: 1, ahead: ["b"] });
    expect(line(bart, "gone")).toEqual({ direction: -1, stops: [], ahead: [], behind: [] });
  });
});
