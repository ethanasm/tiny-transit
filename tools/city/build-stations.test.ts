import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { cityStations, stations } from "./build-stations";

const read = (path: string) => readFileSync(new URL("../../" + path, import.meta.url), "utf8");

it("keeps the All SF stations in step with their coordinates", () => {
  expect(read("shared/data/city-stations.json") === cityStations(), "Run npm run build:stations").toBe(true);
});

it("covers every underground station, each beside its platforms on All SF", () => {
  const { stops } = JSON.parse(read("web/public/sf/rail.json")) as { stops: { name: string; x: number; y: number }[] };
  const city: { placeIds: string[]; outline: [number, number][] }[] = JSON.parse(read("shared/data/city-stations.json"));
  const names: Record<string, string> = {
    embarcadero: "Embarcadero", montgomery: "Montgomery", powell: "Powell", "union-square": "Union Square/Market",
    "civic-center": "Civic Center", "van-ness": "Van Ness", church: "Church", castro: "Castro",
    "16th-st-mission": "16th Street / Mission", "24th-st-mission": "24th Street / Mission", "glen-park": "Glen Park",
    "balboa-park": "Balboa Park", "forest-hill": "Forest Hill", "west-portal": "West Portal",
    "yerba-buena": "Yerba Buena/Moscone", chinatown: "Chinatown – Rose Pak",
  };
  expect(city.flatMap((s) => s.placeIds).sort()).toEqual(Object.keys(names).sort());
  for (const { placeIds, outline } of city) {
    for (const id of placeIds) {
      const platforms = stops.filter((s) => s.name === names[id]);
      expect(platforms, names[id]).not.toHaveLength(0);
      const away = Math.min(...platforms.flatMap((p) => outline.map(([x, y]) => Math.hypot(p.x - x, p.y - y))));
      expect(away, names[id]).toBeLessThan(9); // about 100 m, the reach of a platform's middle to its ends
    }
  }
});

it("names each exit once per station and says where unmapped ones come from", () => {
  for (const { placeIds, exits } of stations()) {
    const refs = exits.flatMap((e) => e.ref ?? []);
    expect(new Set(refs).size, placeIds[0]).toBe(refs.length);
    for (const e of exits) if (!("node" in e)) expect(e, placeIds[0]).toHaveProperty("source");
  }
});

it("finds a side and a zoom for every reference, clear of the station's other signs", () => {
  const city: { placeIds: string[]; exits: { x: number; y: number; ref?: string; side?: number; refFrom?: number }[] }[] =
    JSON.parse(read("shared/data/city-stations.json"));
  for (const { placeIds, exits } of city) {
    for (const e of exits.filter((e) => e.ref)) {
      expect(e.refFrom, `${placeIds[0]} ${e.ref}`).toBeLessThanOrEqual(64); // the closest zoom
      const from = e.x * e.refFrom! + (e.side === 1 ? -10.5 : -29.5);
      for (const o of exits) {
        const apart = Math.abs(o.y - e.y) * e.refFrom! >= 21;
        const x = o.x * e.refFrom!;
        expect(o === e || apart || x + 10.5 <= from + 1e-6 || x - 10.5 >= from + 40 - 1e-6, `${placeIds[0]} ${e.ref} on ${o.ref}`).toBe(true);
      }
    }
  }
});

it("draws each hall as a simple ring that holds its exits and landings", () => {
  type P = [number, number];
  const turn = (a: P, b: P, c: P) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  const cross = (a: P, b: P, c: P, d: P) => turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0;
  for (const { placeIds, outline, exits } of stations()) {
    const ring = outline as P[];
    const edges = ring.map((p, i): [P, P] => [p, ring[(i + 1) % ring.length]!]);
    edges.forEach(([a, b], i) => {
      for (const [c, d] of edges.slice(i + 1)) expect(cross(a, b, c, d), `${placeIds[0]} at ${a}`).toBe(false);
    });
    const inside = ([y, x]: P) => edges.filter(([[ay, ax], [by, bx]]) => (ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax).length % 2 === 1;
    for (const e of exits) {
      expect(inside([e.lat, e.lon]), `${placeIds[0]} ${e.ref ?? ""}`).toBe(true);
      if (e.landing) expect(inside(e.landing as P), `${placeIds[0]} ${e.ref ?? ""} landing`).toBe(true);
    }
  }
});
