import { readFileSync } from "node:fs";
import { project, type MapManifest, type StaticData } from "@tms/shared";
import { expect, it } from "vitest";
import stations from "../../../shared/data/market-stations.json";
import { hasConcourse, stationGeometry } from "./market-stations";
import type { Pt } from "./view";

const manifest: MapManifest = JSON.parse(readFileSync(new URL("../../public/lidar/manifest.json", import.meta.url), "utf8"));
const data: StaticData = JSON.parse(readFileSync(new URL("../../../shared/data/static.json", import.meta.url), "utf8"));

function inside(p: Pt, ring: Pt[]) {
  let result = false;
  let prev = ring[ring.length - 1]!;
  for (const q of ring) {
    if ((q.y > p.y) !== (prev.y > p.y) && p.x < q.x + (prev.x - q.x) * (p.y - q.y) / (prev.y - q.y)) result = !result;
    prev = q;
  }
  return result;
}

it("draws seven concourses serving eight stations and preserves other platforms", () => {
  const all = stationGeometry(manifest, data.places);
  expect(all.flatMap((s) => s.placeIds)).toEqual(["embarcadero", "montgomery", "powell", "union-square", "civic-center", "van-ness", "church", "castro"]);
  expect(hasConcourse("chinatown")).toBe(false);
  expect(stationGeometry(manifest, [])).toEqual([]);
  for (const { outline, exits } of all) {
    expect(exits.length).toBeGreaterThan(1);
    for (const exit of exits) {
      expect(inside(exit.at, outline)).toBe(true);
      if (exit.landing) expect(inside(exit.landing, outline)).toBe(true);
    }
  }
});

it("draws Powell and Union Square once with a continuous passage under Stockton", () => {
  const pair = data.places.filter((p) => p.id === "powell" || p.id === "union-square");
  expect(pair).toHaveLength(2);
  const halls = stationGeometry(manifest, pair);
  expect(halls).toHaveLength(1);
  const { outline, exits } = halls[0]!;
  for (const place of pair) {
    expect(hasConcourse(place.id)).toBe(true);
    expect(stationGeometry(manifest, [place])).toEqual(halls);
    expect(inside(project(manifest, place), outline)).toBe(true);
  }
  // From the Ellis Street corridor past O'Farrell to the Geary Street entrance.
  for (const [lat, lon] of [[37.78595, -122.40628], [37.78618, -122.40631], [37.78654, -122.40639], [37.78760, -122.40660]] as const) {
    expect(inside(project(manifest, { lat, lon }), outline)).toBe(true);
  }
  expect(exits.filter((e) => e.ref === "A3")).toHaveLength(1);
});

it("has unique public exits, with the correct sides and a distinct elevator at Embarcadero", () => {
  const all = stationGeometry(manifest, data.places);
  const ids = stations.flatMap((station) => station.exits.map((exit) => "node" in exit ? exit.node : exit.id));
  expect(ids).toHaveLength(42);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids).not.toContain(5015600019); // tagged access=no
  const { exits } = all[0]!;
  expect(exits.filter((e) => e.lift)).toHaveLength(1);
  for (const n of [1, 2, 3]) {
    const a = exits.find((e) => e.ref === "A" + n)!;
    const b = exits.find((e) => e.ref === "B" + n)!;
    expect(a.at.x).toBeGreaterThan(b.at.x);
  }
});

it("connects the northeast Van Ness stair to the concourse on the lower right of the map", () => {
  const [hall] = stationGeometry(manifest, data.places.filter((p) => p.id === "van-ness"));
  const stairs = hall!.exits.filter((e) => !e.lift);
  expect(stairs).toHaveLength(4);
  const stair = stairs.find(({ at }) => Math.hypot(at.x - 10407, at.y - 10529) < 1);
  expect(stair).toBeDefined();
  expect(inside({ x: 10370, y: 10529 }, hall!.outline)).toBe(true);
});

it("anchors Powell A1 at street level and shows the Church street elevator", () => {
  const powell = stations.find((s) => s.placeIds.includes("powell"))!;
  const a1 = powell.exits.filter((e) => "ref" in e && e.ref === "A1");
  expect(a1).toEqual([{
    node: 5318199030, lat: 37.7845687, lon: -122.4077703, ref: "A1", landing: [37.784332, -122.4079678],
  }]);
  const church = stations.find((s) => s.placeIds.includes("church"))!;
  const lifts = church.exits.filter((e) => "lift" in e && e.lift);
  expect(lifts).toHaveLength(1);
  expect(lifts[0]).toMatchObject({ id: "church-market-lift", approximate: true, lat: 37.76741, lon: -122.4294 });
});
