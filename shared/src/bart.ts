// BART trip updates to estimated train positions and corridor trips.
// BART publishes no positions: a train between two corridor stations is placed along the
// track by the share of its run between them that has elapsed. A train between a corridor station
// and one outside it is placed at EDGE_RUN_MPS from the corridor station while that keeps it on the
// corridor's track: through the Transbay Tube past Embarcadero, and past 16th St at the other end.
import type { Direction, Shape, StaticData, TripPrediction, Vehicle } from "./contract";
import { cumulative, pointAlong, projectOnLine } from "./geo";
import { decodeFeed } from "./gtfsrt";
import { carsFor, type TripIndex } from "./lines";
import { corridorStops, placeIndex } from "./muni";
import { joinStretches } from "./tube";

/** A train whose next corridor stop is further off than this is predicted but not drawn. */
const MAX_LEAD_SECONDS = 20 * 60;
/**
 * Average speed, metres per second, of a train between a corridor station and the corridor's edge,
 * set from the Transbay Tube approach to Embarcadero, braking included, and used at both edges.
 * Trains coming in are placed this far per second of their remaining run short of the station;
 * trains going out, this far per second since they left it. The page runs BART on to the edge at
 * the same speed past its last stop (web/src/motion/fleet.ts).
 */
export const EDGE_RUN_MPS = 17;

type Route = TripIndex["bart"]["routes"][number];

interface Call {
  station: string;
  arrive: number;
  depart: number;
}

/** True when `seq` appears in `stations` in order (not necessarily adjacent). */
function inOrder(seq: string[], stations: string[]): boolean {
  let i = 0;
  for (const s of stations) if (s === seq[i]) i++;
  return i === seq.length;
}

function routeFor(tripId: string, calls: Call[], index: TripIndex): { route: Route; headsign: string } | null {
  const known = index.bart.trips[tripId];
  if (known) {
    const route = index.bart.routes[known[0]];
    if (route) return { route, headsign: index.headsigns[known[1]] ?? "" };
  }
  // Trips added after the static feed was published: pick a route that calls at these stations in order.
  // The feed leaves out a train's terminus, so prefer a route whose terminus comes right after the
  // last station here, then the busiest. Lines that share a terminus can't be told apart.
  const seq = calls.map((c) => c.station);
  const last = seq[seq.length - 1];
  const beforeEnd = (r: Route) => {
    const end = r.stations[r.stations.length - 1];
    return r.stations.filter((s) => s !== end).pop() === last ? 1 : 0;
  };
  const matches = index.bart.routes.filter((r) => inOrder(seq, r.stations))
    .sort((a, b) => beforeEnd(b) - beforeEnd(a) || b.trips - a.trips);
  const route = matches[0];
  return route ? { route, headsign: index.headsigns[route.headsign] ?? "" } : null;
}

function placeOnTrack(shapes: Shape[], line: string, direction: Direction, a: Call["station"], b: Call["station"], f: number, stationPos: (s: string) => { lat: number; lon: number } | undefined) {
  const pa = stationPos(a);
  const pb = stationPos(b);
  if (!pa || !pb) return null;
  const own = shapes.filter((s) => s.line === line && s.direction === direction);
  const candidates = own.length ? own : shapes;
  let best: { shape: Shape; cum: number[]; sa: number; sb: number; d: number } | null = null;
  for (const shape of candidates) {
    const cum = cumulative(shape.points);
    const ja = projectOnLine(shape.points, pa, cum);
    const jb = projectOnLine(shape.points, pb, cum);
    const d = ja.dist + jb.dist;
    if (!best || d < best.d) best = { shape, cum, sa: ja.along, sb: jb.along, d };
  }
  if (!best) return null;
  const [lat, lon] = pointAlong(best.shape.points, best.sa + f * (best.sb - best.sa), best.cum);
  return { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 };
}

/** The point `metres` along a line's track from a station (negative: before it), or null off the track's ends. */
function placeFrom(shapes: Shape[], line: string, direction: Direction, station: string, metres: number, stationPos: (s: string) => { lat: number; lon: number } | undefined) {
  const at = stationPos(station);
  if (!at) return null;
  // Its own line's shape, else any shape running the same way: one running the other way would
  // put the train on the wrong side of the station.
  const own = shapes.filter((s) => s.line === line && s.direction === direction);
  let best: { shape: Shape; cum: number[]; along: number; d: number } | null = null;
  for (const shape of own.length ? own : shapes.filter((s) => s.direction === direction)) {
    const cum = cumulative(shape.points);
    const j = projectOnLine(shape.points, at, cum);
    if (!best || j.dist < best.d) best = { shape, cum, along: j.along, d: j.dist };
  }
  if (!best) return null;
  const along = best.along + metres;
  if (along < 0 || along > best.cum[best.cum.length - 1]!) return null;
  const [lat, lon] = pointAlong(best.shape.points, along, best.cum);
  return { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 };
}

export function normaliseBart(
  tripUpdates: Uint8Array,
  staticData: StaticData,
  now: number,
  index: TripIndex,
): { vehicles: Vehicle[]; trips: TripPrediction[] } {
  const feed = decodeFeed(tripUpdates);
  const places = placeIndex(staticData);
  const stationOf = (stopId: string) => index.bart.platforms[stopId] ?? stopId;
  const stationStops = new Map(
    staticData.places.flatMap((p) => p.stops.filter((s) => s.agency === "bart").map((s) => [s.id.slice(5), s] as const)),
  );
  const inScope = (station: string) => stationStops.has(station);
  // Each line's track one way: the tube and the Market St subway are separate stretches in the data.
  const bartShapes = joinStretches(staticData.shapes.filter((s) => s.agency === "bart"));

  const vehicles: Vehicle[] = [];
  const trips: TripPrediction[] = [];
  for (const e of feed.entities) {
    const tu = e.tripUpdate;
    if (!tu || !tu.trip.tripId || tu.trip.scheduleRelationship === 3) continue;
    const tripId = tu.trip.tripId;
    const stops = corridorStops(tu.stopTimeUpdates, "bart:", places, now, stationOf);

    const calls: Call[] = [];
    for (const u of tu.stopTimeUpdates) {
      if (u.scheduleRelationship === 1) continue;
      const arrive = u.arrival ?? u.departure;
      const depart = u.departure ?? u.arrival;
      if (arrive === null || depart === null) continue;
      calls.push({ station: stationOf(u.stopId), arrive: Math.min(arrive, depart), depart: Math.max(arrive, depart) });
    }
    const named = routeFor(tripId, calls, index);
    const line = named?.route.line ?? "";
    if (!line) continue;
    let direction: Direction | null = named?.route.direction ?? null;
    if (!direction) {
      const order = calls.filter((c) => inScope(c.station)).map((c) => c.station);
      direction = order.indexOf("EMBR") > 0 ? "inbound" : order.length > 1 ? "outbound" : null;
    }

    // Where is the train now?
    let pos: { lat: number; lon: number } | null = null;
    const ni = calls.findIndex((c) => c.depart >= now);
    const next = calls[ni];
    if (next && direction) {
      const stationPos = (s: string) => stationStops.get(s);
      if (next.arrive <= now) {
        if (inScope(next.station)) pos = placeOnTrack(bartShapes, line, direction, next.station, next.station, 0, stationPos);
      } else {
        // The station before `next`: from the feed, or from the route when the feed has dropped it.
        let prev: string | undefined;
        let prevDepart: number | undefined;
        const before = calls[ni - 1];
        if (before) ((prev = before.station), (prevDepart = before.depart));
        else if (named) {
          const st = named.route.stations;
          const i = st.findIndex((s, k) => s === next.station && k > 0);
          if (i > 0) ((prev = st[i - 1]), (prevDepart = next.arrive - (named.route.runTimes[i - 1] ?? 120)));
        }
        const prevIn = prev !== undefined && prevDepart !== undefined && inScope(prev) && prev !== next.station;
        if (inScope(next.station) && next.arrive - now <= MAX_LEAD_SECONDS) {
          if (prevIn) {
            const run = next.arrive - prevDepart!;
            const f = run <= 0 ? 1 : Math.max(0, Math.min(1, (now - prevDepart!) / run));
            pos = placeOnTrack(bartShapes, line, direction, prev!, next.station, f, stationPos);
          } else {
            // Coming in from outside the corridor: short of the station by its remaining run.
            pos = placeFrom(bartShapes, line, direction, next.station, -(next.arrive - now) * EDGE_RUN_MPS, stationPos);
          }
        } else if (!inScope(next.station) && prevIn && prevDepart! <= now) {
          // Going out of the corridor: past its last corridor station by the time since it left.
          pos = placeFrom(bartShapes, line, direction, prev!, (now - prevDepart!) * EDGE_RUN_MPS, stationPos);
        }
      }
    }

    const id = `bart:${tripId}`;
    if (pos) {
      vehicles.push({
        id,
        agency: "bart",
        line,
        headsign: named?.headsign ?? "",
        label: "",
        direction,
        bearing: null,
        cars: carsFor("bart", line),
        source: "estimated",
        fixTime: now,
        tripId,
        ...pos,
      });
    }
    if (!stops.length) continue; // on its way out: drawn, but nothing left to board
    trips.push({
      tripId,
      agency: "bart",
      line,
      headsign: named?.headsign ?? "",
      direction,
      vehicleId: pos ? id : null,
      vehicleOnTrip: !!pos,
      stops,
    });
  }
  return { vehicles, trips };
}
