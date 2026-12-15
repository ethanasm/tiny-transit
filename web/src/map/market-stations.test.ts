import { readFileSync } from "node:fs";
import type { MapManifest, StaticData } from "@tms/shared";
import { expect, it } from "vitest";
import stations from "../../../shared/data/market-stations.json";
import { hasConcourse, stationGeometry } from "./market-stations";
import type { Pt } from "./view";

const manifest: MapManifest = JSON.parse(readFileSync(new URL("../../public/map/manifest.json", import.meta.url), "utf8"));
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

it("matches all seven Market Street stations and preserves off-Market platforms", () => {
  const all = stationGeometry(manifest, data.places);
  expect(all.map((s) => s.id)).toEqual(["embarcadero", "montgomery", "powell", "civic-center", "van-ness", "church", "castro"]);
  expect(hasConcourse("union-square")).toBe(false);
  expect(stationGeometry(manifest, [])).toEqual([]);
  for (const { outline, exits } of all) {
    expect(exits.length).toBeGreaterThan(1);
    for (const exit of exits) {
      expect(inside(exit.at, outline)).toBe(true);
      if (exit.landing) expect(inside(exit.landing, outline)).toBe(true);
    }
  }
});

it("has unique public exits, with the correct sides and a distinct elevator at Embarcadero", () => {
  const all = stationGeometry(manifest, data.places);
  const ids = stations.flatMap((station) => station.exits.map((exit) => exit.node));
  expect(ids).toHaveLength(38);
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
