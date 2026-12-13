// Ports of web/src/ui/describe.ts and the row text in web/src/ui/sheet.ts.
import Foundation

/// Whole minutes until t, rounded down, never negative.
func minutesUntil(_ t: Double, now: Double) -> Int {
  max(0, Int(((t - now) / 60).rounded(.down)))
}

func formatDistance(_ m: Double) -> String {
  m < 500 ? "\(Int((m / 10).rounded()) * 10) m" : String(format: "%.1f km", m / 1000)
}

func badgeLabel(agency: Agency, line: String) -> String {
  agency == .bart ? "BART" : line
}

private func kind(_ mode: Mode?) -> String {
  switch mode ?? .bus {
  case .metro: "train"
  case .streetcar, .cablecar: "car"
  case .bus: "bus"
  case .bart: "vehicle"
  }
}

func rowTitle(_ o: TripOption, _ line: LineInfo?) -> String {
  if o.agency == .bart { return "\(line?.line ?? o.line) to \(o.headsign)" }
  let name = line?.name ?? o.line
  return o.vehicleLabel.isEmpty ? "\(name) to \(o.headsign)" : "\(name) · \(kind(line?.mode)) \(o.vehicleLabel)"
}

func statusText(_ s: TripStatus) -> String {
  switch s {
  case .live: "live"
  case .estimated: "est."
  case .assigned: "assigned"
  }
}

/// The named stations either side of a vehicle along its line, within 150 m of the line.
private func stationsAround(_ match: ShapeMatch, geometry geo: MapGeometry) -> (behind: String?, ahead: String?) {
  var behind: (s: Double, name: String)?
  var ahead: (s: Double, name: String)?
  for place in geo.staticData.places where place.station {
    guard let on = nearestOnLine(match.line, geo.toEN(place)), on.dist <= 150 else { continue }
    if on.s <= match.on.s && (behind == nil || on.s > behind!.s) { behind = (on.s, place.name) }
    if on.s > match.on.s && (ahead == nil || on.s < ahead!.s) { ahead = (on.s, place.name) }
  }
  return (behind?.name, ahead?.name)
}

/// Metres from a vehicle to a stop, along its line when the stop sits on it, else straight.
private func distanceTo(_ vehicle: Vehicle, stopId: String?, match: ShapeMatch?, geometry geo: MapGeometry) -> Double {
  guard let stopId, let stop = geo.stop(stopId) else { return .nan }
  var dist = metresBetween(vehicle, stop)
  if let match, let on = nearestOnLine(match.line, geo.toEN(stop)), on.dist < 150 { dist = abs(on.s - match.on.s) }
  return dist
}

private func offMap(_ vehicle: Vehicle, _ m: MapManifest) -> String? {
  let p = project(m, vehicle)
  return p.y < 0 ? "Off the top of the map" : p.y > m.height ? "Off the bottom of the map" : (p.x < 0 || p.x > m.width) ? "Off the map" : nil
}

/// Where an option's vehicle is now, in a few words for the trip list. `vehicle` is the vehicle as
/// drawn, or nil when the snapshot has no position for it.
func describeWhere(_ option: TripOption, vehicle: Vehicle?, geometry geo: MapGeometry) -> String {
  if option.vehicleId == nil { return "No vehicle assigned yet" }
  if option.status == .assigned { return "Finishing another run first" }
  guard let vehicle else { return "Not reporting a position" }

  let match = geo.matchShape(vehicle)
  if vehicle.source == .estimated, let match {
    let around = stationsAround(match, geometry: geo)
    if let behind = around.behind, let ahead = around.ahead { return "Between \(behind) and \(ahead)" }
    if let ahead = around.ahead { return "On the way to \(ahead)" }
  }

  let dist = distanceTo(vehicle, stopId: option.boardStopId, match: match, geometry: geo)
  if let off = offMap(vehicle, geo.manifest) { return dist.isFinite ? "\(off), \(formatDistance(dist))" : off }

  let underground = match.map { $0.shape.level != .street } ?? false
  if dist.isFinite && dist < 30 { return underground ? "At the platform" : "At the stop" }
  let place = underground ? "In the tunnel" : "On the street"
  return dist.isFinite ? "\(place), \(formatDistance(dist)) away" : place
}

/// Where any vehicle is, for the vehicle card: "In the tunnel, between Montgomery and Powell",
/// "On the street, 120 m from Market & 4th", "At the platform at Powell". `next` is its next stop.
/// Port of describeVehicle in web/src/ui/describe.ts.
func describeVehicle(_ vehicle: Vehicle, next: NextStop?, geometry geo: MapGeometry) -> String {
  if let off = offMap(vehicle, geo.manifest) { return off }
  let match = geo.matchShape(vehicle)
  let underground = match.map { $0.shape.level != .street } ?? (vehicle.agency == .bart)
  let dist = next.map { distanceTo(vehicle, stopId: $0.stopId, match: match, geometry: geo) } ?? .nan
  if let next, dist.isFinite && dist < 30 { return "\(underground ? "At the platform" : "At the stop") at \(next.placeName)" }
  let place = underground ? "In the tunnel" : "On the street"
  if let match {
    let around = stationsAround(match, geometry: geo)
    if let behind = around.behind, let ahead = around.ahead { return "\(place), between \(behind) and \(ahead)" }
  }
  if let next, dist.isFinite { return "\(place), \(formatDistance(dist)) from \(next.placeName)" }
  return place
}
