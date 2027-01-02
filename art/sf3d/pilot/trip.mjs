// One real observation per vehicle. Predict between the reported fix and
// that vehicle's own recorded stop forecasts, never past the last knot.
import { ingest, match, position } from "../transit.mjs";
export function service(scene, recording) {
  const { fleet, rejected } = ingest(scene, recording);
  const stops = new Map(scene.stops.map((s) => [s.id, s]));
  const trips = new Map(recording.trips.filter((t) => t.vehicleOnTrip).map((t) => [t.tripId, t]));
  for (const item of fleet.values()) {
    const fix = recording.vehicles.find((v) => v.id === item.id);
    const trip = trips.get(fix.tripId);
    const knots = [{ time: fix.fixTime, distance: item.distance }];
    if (
      trip?.vehicleId === item.id &&
      trip.direction === item.route.direction &&
      trip.line === item.route.line
    ) {
      for (const stop of trip.stops) {
        const point = stops.get(stop.stopId);
        if (!point) continue;
        const { error, distance } = match(item.route, ...point.at);
        const prior = knots.at(-1);
        if (
          error > 35 ||
          distance <= prior.distance ||
          stop.arrive <= prior.time ||
          (distance - prior.distance) / (stop.arrive - prior.time) > 35
        )
          continue;
        knots.push({ time: stop.arrive, distance, id: stop.stopId, gap: error });
        if (stop.depart > stop.arrive) knots.push({ time: stop.depart, distance, id: stop.stopId });
      }
    }
    Object.assign(item, { knots, headsign: fix.headsign, tripId: fix.tripId });
  }
  const items = [...fleet.values()].sort(
    (a, b) => Number(b.id === "muni:1052") - Number(a.id === "muni:1052"),
  );
  const epoch = Math.min(...items.map((i) => i.time));
  function seek(seconds) {
    const now = epoch + seconds;
    for (const v of items) {
      const k = v.knots;
      const idx = k.findIndex((p) => p.time >= now);
      const b = idx === -1 ? k.at(-1) : k[idx],
        a = idx > 0 ? k[idx - 1] : b;
      v.distance =
        a === b ? a.distance : a.distance + ((b.distance - a.distance) * (now - a.time)) / (b.time - a.time);
      v.held = now > k.at(-1).time;
      v.future = now < k[0].time;
      Object.assign(v, position(v.route, v.distance));
    }
  }
  seek(0);
  return { items, seek, epoch, rejected };
}
