// Golden outputs of the TypeScript logic, for the iOS app's Swift ports to match.
// `npm run golden` writes them to shared/fixtures/golden/; golden.test.ts fails when they are stale.
// The manifests below are fixed here on purpose, so redrawing the map art does not change them.
import { readFileSync } from "node:fs";
import type { LatLon, MapManifest, Snapshot, StaticData } from "../../shared/src/contract";
import { metresBetween, project, unproject } from "../../shared/src/project";
import { UnknownPlaceError, nearestPlace, tripOptions } from "../../shared/src/trips";
import { vehicleInfo } from "../../shared/src/vehicle-info";
import { freshness } from "../../web/src/vehicles/freshness";
import { placeVehicle } from "../../web/src/vehicles/place";
import { motionGolden } from "./motion-golden";
import { OneLine } from "./rows";
import { tripCards } from "./trip-cards";
import { uiGolden } from "./ui-golden";

const root = new URL("../../", import.meta.url);
export const GOLDEN_DIR = new URL("shared/fixtures/golden/", root);

const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, root), "utf8")) as T;

export interface Fixture {
  name: "recorded" | "sample";
  staticData: StaticData;
  snapshot: Snapshot;
}

/** The two fixture pairs, named as the golden files refer to them. */
export function fixtures(): Fixture[] {
  return [
    { name: "recorded", staticData: read("shared/data/static.json"), snapshot: read("shared/fixtures/snapshot.recorded.json") },
    { name: "sample", staticData: read("shared/fixtures/static.sample.json"), snapshot: read("shared/fixtures/snapshot.sample.json") },
  ];
}

/** The placeholder map's manifest as it was when the golden files were first written. */
const PLACEHOLDER: MapManifest = {
  width: 1536,
  height: 2176,
  tileSize: 512,
  levels: [
    { scale: 1, cols: 3, rows: 5, path: "lidar/z0/{col}_{row}.jpg" },
    { scale: 0.5, cols: 2, rows: 3, path: "lidar/z1/{col}_{row}.jpg" },
  ],
  origin: { lat: 37.7849, lon: -122.4075 },
  georef: [-5.162, 5.162, 768, 3.65, 3.65, 1060],
  pxPerMetre: 7.3,
};

/**
 * A made-up manifest covering the whole recorded corridor at about 1 px per metre, in the same
 * camera as the placeholder (Market running up the screen), so every recorded vehicle can be placed.
 */
function corridorManifest(s: StaticData): MapManifest {
  const k = 1 / Math.SQRT2;
  const base: MapManifest = { ...PLACEHOLDER, origin: { lat: 37.778, lon: -122.415 }, georef: [-k, k, 0, k * 0.707, k * 0.707, 0], pxPerMetre: 1 };
  const b = s.bounds;
  const corners = [
    { lat: b.south, lon: b.west },
    { lat: b.south, lon: b.east },
    { lat: b.north, lon: b.west },
    { lat: b.north, lon: b.east },
  ].map((p) => project(base, p));
  const x0 = Math.min(...corners.map((c) => c.x));
  const y0 = Math.min(...corners.map((c) => c.y));
  const x1 = Math.max(...corners.map((c) => c.x));
  const y1 = Math.max(...corners.map((c) => c.y));
  const g = base.georef;
  return {
    ...base,
    width: Math.ceil(x1 - x0) + 100,
    height: Math.ceil(y1 - y0) + 100,
    levels: [{ scale: 1, cols: 1, rows: 1, path: "lidar/z0/{col}_{row}.jpg" }],
    georef: [g[0], g[1], Math.round(50 - x0), g[3], g[4], Math.round(50 - y0)],
  };
}

function manifests(recorded: StaticData): Record<string, MapManifest> {
  return { placeholder: PLACEHOLDER, corridor: corridorManifest(recorded) };
}

function grid(b: StaticData["bounds"], n: number): LatLon[] {
  const out: LatLon[] = [];
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= n; j++) out.push({ lat: b.south + ((b.north - b.south) * i) / n, lon: b.west + ((b.east - b.west) * j) / n });
  }
  return out;
}

function projection(fx: Fixture[], ms: Record<string, MapManifest>) {
  const recorded = fx[0]!.staticData;
  const points: LatLon[] = [
    ...recorded.places.map((p) => ({ lat: p.lat, lon: p.lon })),
    ...recorded.places.flatMap((p) => p.stops.filter((_, i) => i % 3 === 0).map((s) => ({ lat: s.lat, lon: s.lon }))),
    ...grid(recorded.bounds, 4),
  ];
  const project_ = Object.entries(ms).flatMap(([manifest, m]) =>
    points.map((p) => {
      const px = project(m, p);
      return { manifest, lat: p.lat, lon: p.lon, x: px.x, y: px.y };
    }),
  );
  const unproject_ = Object.entries(ms).flatMap(([manifest, m]) => {
    const out = [];
    for (let i = 0; i <= 6; i++) {
      for (let j = 0; j <= 6; j++) {
        const x = (m.width * i) / 6;
        const y = (m.height * j) / 6;
        const ll = unproject(m, { x, y });
        out.push({ manifest, x, y, lat: ll.lat, lon: ll.lon });
      }
    }
    return out;
  });
  const places = recorded.places.filter((p) => p.station);
  const metres = places.flatMap((a, i) =>
    places.slice(i + 1).map((b) => ({ a: { lat: a.lat, lon: a.lon }, b: { lat: b.lat, lon: b.lon }, metres: metresBetween(a, b) })),
  );
  return { manifests: ms, project: project_, unproject: unproject_, metres };
}

function tripCases(fx: Fixture[]) {
  const cases: unknown[] = [];
  const run = (f: Fixture, origin: string, dest: string, now: number) => {
    try {
      cases.push({ fixture: f.name, origin, dest, now, options: tripOptions(f.snapshot, f.staticData, origin, dest, now) });
    } catch (e) {
      if (!(e instanceof UnknownPlaceError)) throw e;
      cases.push({ fixture: f.name, origin, dest, now, error: "unknownPlace", placeId: e.placeId });
    }
  };
  for (const f of fx) {
    const t0 = f.snapshot.generatedAt;
    const stations = f.staticData.places.filter((p) => p.station).map((p) => p.id);
    const others = f.staticData.places.filter((p) => !p.station).map((p) => p.id);
    for (const a of stations) for (const b of stations) if (a !== b) run(f, a, b, t0);
    // Later in the run, when some boardings have passed.
    for (const a of stations.slice(0, 4)) for (const b of stations) if (a !== b) run(f, a, b, t0 + 600);
    // F places on Market, to and from the downtown stations.
    for (const a of others) for (const b of stations.slice(0, 4)) (run(f, a, b, t0), run(f, b, a, t0));
    run(f, stations[0]!, stations[0]!, t0);
    run(f, "nowhere", stations[0]!, t0);
    run(f, stations[0]!, "nowhere", t0);
  }
  return { cases };
}

function nearestCases(fx: Fixture[]) {
  const cases: unknown[] = [];
  for (const f of fx) {
    const pts = [...grid(f.staticData.bounds, 10), ...f.staticData.places.flatMap((p) => p.stops.map((s) => ({ lat: s.lat + 0.0003, lon: s.lon - 0.0002 })))];
    for (const p of pts) {
      for (const maxMetres of [150, 400]) {
        cases.push({ fixture: f.name, lat: p.lat, lon: p.lon, maxMetres, placeId: nearestPlace(f.staticData, p, maxMetres)?.id ?? null });
      }
    }
  }
  return { cases };
}

function freshnessCases(fx: Fixture[]) {
  return {
    cases: fx.flatMap((f) => {
      // Snapshot-wide times, then each vehicle either side of the live limit.
      const times = [0, 120, 300].map((dt) => f.snapshot.generatedAt + dt);
      return f.snapshot.vehicles.flatMap((v) =>
        [...times, v.fixTime + 179.5, v.fixTime + 180].map((serverNow) => ({ fixture: f.name, id: v.id, serverNow, freshness: freshness(v, serverNow) })),
      );
    }),
  };
}

function placementCases(fx: Fixture[], ms: Record<string, MapManifest>) {
  const pairs: [Fixture, string][] = [
    [fx[0]!, "corridor"],
    [fx[1]!, "placeholder"],
  ];
  return {
    cases: pairs.flatMap(([f, manifest]) =>
      f.snapshot.vehicles.map((v) => ({ fixture: f.name, manifest, vehicleId: v.id, placement: placeVehicle(v, f.staticData, ms[manifest]!) })),
    ),
  };
}

function vehicleInfoCases(fx: Fixture[]) {
  // Every vehicle at the snapshot time, then later in the run when some stops have passed.
  return {
    cases: fx.flatMap((f) =>
      [0, 240].flatMap((dt) =>
        f.snapshot.vehicles.map((v) => ({ fixture: f.name, vehicleId: v.id, now: f.snapshot.generatedAt + dt, info: vehicleInfo(v, f.snapshot, f.staticData, f.snapshot.generatedAt + dt) })),
      ),
    ),
  };
}

/** Every golden file, by file name. */
export function buildGolden(): Record<string, unknown> {
  const fx = fixtures();
  const ms = manifests(fx[0]!.staticData);
  return {
    "projection.json": projection(fx, ms),
    "trip-options.json": tripCases(fx),
    "nearest-place.json": nearestCases(fx),
    "freshness.json": freshnessCases(fx),
    "placement.json": placementCases(fx, ms),
    "vehicle-info.json": vehicleInfoCases(fx),
    "trip-cards.json": tripCards(),
    ...uiGolden(fx, ms),
    ...motionGolden(fx, ms),
  };
}

/** One value per line, indented by depth, except what is wrapped in OneLine (rows.ts). */
export function serialise(data: unknown): string {
  // A wrapped value goes in as a marker string and is swapped for its one-line JSON afterwards.
  const rows: string[] = [];
  const text = JSON.stringify(data, (_key, v: unknown) => (v instanceof OneLine ? `\u0001${rows.push(JSON.stringify(v.value)) - 1}` : v), 1);
  return `${text.replace(/"\\u0001(\d+)"/g, (_all, i: string) => rows[Number(i)]!)}\n`;
}
