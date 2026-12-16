// Every scheduled Muni trip through the page's departures board: a run is on the board of every
// place it leaves for another place. The board reads a run's sign to tell where it ends, and a sign
// naming a place the run never reaches once hid the F from three stops; this is what finds that.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Snapshot, StaticData, TripPrediction } from "../../shared/src/contract";
import { departures } from "../../web/src/ui/departures";
import { Gtfs } from "./build-static";

const SPIKE = process.env.TMS_GTFS_DIR ?? fileURLToPath(new URL("zips", import.meta.url));
const muniZip = `${SPIKE}/muni_gtfs.zip`;
const haveZips = existsSync(muniZip);
const data = JSON.parse(readFileSync(new URL("../../shared/data/static.json", import.meta.url), "utf8")) as StaticData;

describe.skipIf(!haveZips)("the departures board over the whole Muni schedule", () => {
  it("lists every run at every place it leaves for another, but for the Metro tail to Folsom", () => {
    const muni = new Gtfs(muniZip);
    const placeOf = new Map(data.places.flatMap((p) => p.stops.map((s) => [s.id, p.id] as const)));
    const routes = new Map(muni.rows("routes").map((r) => [r.route_id!, r.route_short_name || r.route_id!]));
    const trips = new Map(muni.rows("trips").map((t) => [t.trip_id!, t]));
    const calls = new Map<string, { seq: number; stopId: string; placeId: string }[]>();
    muni.each("stop_times", (st) => {
      const placeId = placeOf.get(`muni:${st.stop_id}`);
      if (!placeId) return;
      let list = calls.get(st.trip_id!);
      if (!list) calls.set(st.trip_id!, (list = []));
      list.push({ seq: Number(st.stop_sequence), stopId: `muni:${st.stop_id}`, placeId });
    });
    // One run per line, sign and sequence of places is enough: the board reads nothing else.
    const patterns = new Map<string, { line: string; headsign: string; stops: { stopId: string; placeId: string }[] }>();
    for (const [tripId, list] of calls) {
      const t = trips.get(tripId)!;
      const line = routes.get(t.route_id!)!;
      const headsign = t.trip_headsign!.replace(/`/g, "'").trim();
      const stops = list.sort((a, b) => a.seq - b.seq);
      patterns.set(`${line}|${headsign}|${stops.map((s) => s.stopId).join(">")}`, { line, headsign, stops });
    }
    expect(calls.size).toBeGreaterThan(10_000);
    expect(patterns.size).toBeGreaterThan(50);

    const hidden = new Set<string>();
    for (const { line, headsign, stops } of patterns.values()) {
      const trip: TripPrediction = {
        tripId: "t", agency: "muni", line, headsign, direction: "outbound", vehicleId: null, vehicleOnTrip: false,
        stops: stops.map((s, k) => ({ ...s, arrive: 1000 + k * 120, depart: 1000 + k * 120 })),
      };
      const snap: Snapshot = { generatedAt: 0, stale: { muni: false, bart: false }, fetchedAt: { muniPositions: null, muniTrips: null, bart: null }, vehicles: [], trips: [trip] };
      stops.forEach((s, k) => {
        // Only where another place is still ahead, and at the first call at this place.
        if (!stops.slice(k + 1).some((x) => x.placeId !== s.placeId) || stops.findIndex((x) => x.placeId === s.placeId) !== k) return;
        const now = 1000 + k * 120 - 30;
        const future = { ...snap, trips: [{ ...trip, stops: trip.stops.slice(k) }] };
        // Check all upcoming boarding stops together, before the first one passes.
        const board = departures(future, data, s.placeId, now);
        const listed = future.trips[0]!.stops.every((stop, i, upcoming) => {
          if (stop.placeId !== s.placeId || stop.depart - now > 3600) return true;
          if (!upcoming.slice(i + 1).some((x) => x.placeId !== s.placeId)) return true;
          return board.some((r) => r.line === line && r.key.endsWith(`:${stop.stopId}`));
        });
        if (!listed) hidden.add(`${line} signed "${headsign}" at ${s.placeId}`);
      });
    }
    // Late K and M runs signed for Embarcadero run on empty to the platform at Folsom: not a departure.
    expect([...hidden].sort()).toEqual(['K signed "Embarcadero Station" at embarcadero', 'M signed "Embarcadero Station" at embarcadero']);
  });
});
