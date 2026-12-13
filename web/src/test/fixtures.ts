// Sample data lined up with the placeholder map (its manifest is frozen in shared/fixtures), typed, plus small helpers for tests.
import type { MapManifest, Snapshot, StaticData, Vehicle } from "@tms/shared";
import { unproject } from "@tms/shared";
import manifestJson from "@tms/shared/fixtures/manifest.sample.json";
import staticJson from "@tms/shared/fixtures/static.sample.json";
import snapshotJson from "@tms/shared/fixtures/snapshot.sample.json";

export const manifest = manifestJson as unknown as MapManifest;
export const staticData = staticJson as unknown as StaticData;
export const snapshot = snapshotJson as unknown as Snapshot;

/** Market St centreline on the placeholder map, in image px. */
export const CX = 506;

export function vehicleAt(x: number, y: number, o: Partial<Vehicle> = {}): Vehicle {
  return {
    id: "muni:test", agency: "muni", line: "N", headsign: "", label: "1", direction: "inbound", bearing: null, cars: 2,
    source: "gps", fixTime: 1000, tripId: null, ...unproject(manifest, { x, y }), ...o,
  };
}
