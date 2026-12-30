// Port of tripOptions and nearestPlace from shared/src/trips.ts.
import Foundation

struct UnknownPlaceError: Error, Equatable {
  var placeId: String
}

private let maxOptions = 10

/// Every trip that stops in the origin place, boarding at or after `now`, and later in the
/// destination place, soonest arrival first, at most 10.
func tripOptions(snapshot: Snapshot, staticData: StaticData, origin: String, dest: String, now: Double) throws(UnknownPlaceError) -> [TripOption] {
  for id in [origin, dest] where !staticData.places.contains(where: { $0.id == id }) {
    throw UnknownPlaceError(placeId: id)
  }
  if origin == dest { return [] }

  // Like a JS Map built from entries, a later duplicate key wins.
  let stopNames = Dictionary(staticData.places.flatMap { p in p.stops.map { ($0.id, $0.name) } }, uniquingKeysWith: { _, b in b })
  let vehicles = Dictionary(snapshot.vehicles.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
  var options: [TripOption] = []
  for t in snapshot.trips {
    guard let bi = t.stops.firstIndex(where: { $0.placeId == origin && $0.depart >= now }) else { continue }
    let board = t.stops[bi]
    guard let alight = t.stops[(bi + 1)...].first(where: { $0.placeId == dest }) else { continue }
    let onTrip = t.vehicleId != nil && t.vehicleOnTrip
    let vehicle = t.vehicleId.flatMap { vehicles[$0] }
    let label: String
    if let vehicle {
      label = vehicle.label
    } else if t.agency == .muni, let id = t.vehicleId, !id.isEmpty {
      label = id.hasPrefix("muni:") ? String(id.dropFirst(5)) : id
    } else {
      label = ""
    }
    options.append(
      TripOption(
        tripId: t.tripId, agency: t.agency, line: t.line, headsign: t.headsign, vehicleId: t.vehicleId,
        vehicleLabel: label, boardStopId: board.stopId, boardStopName: stopNames[board.stopId] ?? "",
        boardAt: board.depart, alightStopId: alight.stopId, arriveAt: alight.arrive,
        status: !onTrip ? .assigned : t.agency == .bart ? .estimated : .live))
  }
  // A stable sort, as Array.prototype.sort is: ties keep feed order.
  let sorted = options.enumerated().sorted { a, b in
    if a.element.arriveAt != b.element.arriveAt { return a.element.arriveAt < b.element.arriveAt }
    if a.element.boardAt != b.element.boardAt { return a.element.boardAt < b.element.boardAt }
    return a.offset < b.offset
  }
  return sorted.prefix(maxOptions).map(\.element)
}

/// The place with a stop nearest to p, or nil when none is within maxMetres.
func nearestPlace(_ staticData: StaticData, _ p: some Located, maxMetres: Double) -> Place? {
  var best: Place?
  var bestD = Double.infinity
  for place in staticData.places {
    let d = place.stops.reduce(metresBetween(p, place)) { min($0, metresBetween(p, $1)) }
    if d < bestD {
      best = place
      bestD = d
    }
  }
  return bestD <= maxMetres ? best : nil
}
