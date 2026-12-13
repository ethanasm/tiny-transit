// Port of shared/src/vehicle-info.ts: what the vehicle card says about one vehicle.
import Foundation

struct NextStop: Codable, Sendable, Hashable {
  var placeId: String
  var placeName: String
  var stopId: String
  /// When it is predicted to reach the stop; its departure if the arrival is already past.
  var at: Double
}

struct VehicleInfo: Codable, Sendable, Hashable {
  var vehicleId: String
  var agency: Agency
  var line: String
  /// The vehicle's headsign, else its run's, else "".
  var headsign: String
  var direction: Direction?
  var label: String
  var cars: Int
  var source: VehicleSource
  var fixTime: Double
  /// The run it is on now, or nil when the snapshot has none for it.
  var tripId: String?
  /// Its upcoming corridor stops, soonest first, one per place, at most `max`.
  var nextStops: [NextStop]
  /// How many more corridor stops it has after `nextStops`.
  var moreStops: Int
  /// The last corridor place on its run: predictions stop there. Nil with no run.
  var lastOnMap: String?
}

let maxNextStops = 5

/// The run a vehicle is on now. A run counts only when the feed says the vehicle is reporting itself
/// on it (vehicleOnTrip): a run that only names the vehicle is its next one.
func tripForVehicle(_ v: Vehicle, snapshot: Snapshot) -> TripPrediction? {
  let on = snapshot.trips.filter { $0.vehicleOnTrip && $0.vehicleId == v.id }
  return on.first { $0.tripId == v.tripId } ?? on.first
}

func vehicleInfo(_ v: Vehicle, snapshot: Snapshot, staticData: StaticData, now: Double, max: Int = maxNextStops) -> VehicleInfo {
  let trip = tripForVehicle(v, snapshot: snapshot)
  let names = Dictionary(staticData.places.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
  var upcoming: [NextStop] = []
  var seen = Set<String>()
  for s in trip?.stops ?? [] {
    if s.depart < now || seen.contains(s.placeId) { continue }
    seen.insert(s.placeId)
    upcoming.append(NextStop(placeId: s.placeId, placeName: names[s.placeId] ?? s.placeId, stopId: s.stopId, at: s.arrive >= now ? s.arrive : s.depart))
  }
  let last = trip?.stops.last
  return VehicleInfo(
    vehicleId: v.id, agency: v.agency, line: v.line,
    headsign: !v.headsign.isEmpty ? v.headsign : (trip?.headsign ?? ""),
    direction: v.direction ?? trip?.direction, label: v.label, cars: v.cars, source: v.source, fixTime: v.fixTime,
    tripId: trip?.tripId, nextStops: Array(upcoming.prefix(max)), moreStops: Swift.max(0, upcoming.count - max),
    lastOnMap: last.map { names[$0.placeId] ?? $0.placeId })
}
