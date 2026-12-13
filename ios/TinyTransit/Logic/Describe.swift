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

/// Where an option's vehicle is now, in a few words for the trip list. `vehicle` is the vehicle as
/// drawn, or nil when the snapshot has no position for it.
func describeWhere(_ option: TripOption, vehicle: Vehicle?, geometry geo: MapGeometry) -> String {
  if option.vehicleId == nil { return "No vehicle assigned yet" }
  if option.status == .assigned { return "Finishing another run first" }
  guard let vehicle else { return "Not reporting a position" }

  let m = geo.manifest
  let board = geo.stop(option.boardStopId)
  let match = geo.matchShape(vehicle)

  if vehicle.source == .estimated, let match {
    var behind: (s: Double, name: String)?
    var ahead: (s: Double, name: String)?
    for place in geo.staticData.places where place.station {
      guard let on = nearestOnLine(match.line, geo.toEN(place)), on.dist <= 150 else { continue }
      if on.s <= match.on.s && (behind == nil || on.s > behind!.s) { behind = (on.s, place.name) }
      if on.s > match.on.s && (ahead == nil || on.s < ahead!.s) { ahead = (on.s, place.name) }
    }
    if let behind, let ahead { return "Between \(behind.name) and \(ahead.name)" }
    if let ahead { return "On the way to \(ahead.name)" }
  }

  var dist = board.map { metresBetween(vehicle, $0) } ?? .nan
  if let board, let match, let on = nearestOnLine(match.line, geo.toEN(board)), on.dist < 150 {
    dist = abs(on.s - match.on.s)
  }

  let p = project(m, vehicle)
  let off: String? =
    p.y < 0 ? "Off the top of the map" : p.y > m.height ? "Off the bottom of the map" : (p.x < 0 || p.x > m.width) ? "Off the map" : nil
  if let off { return dist.isFinite ? "\(off), \(formatDistance(dist))" : off }

  let underground = match.map { $0.shape.level != .street } ?? false
  if dist.isFinite && dist < 30 { return underground ? "At the platform" : "At the stop" }
  let place = underground ? "In the tunnel" : "On the street"
  return dist.isFinite ? "\(place), \(formatDistance(dist)) away" : place
}
