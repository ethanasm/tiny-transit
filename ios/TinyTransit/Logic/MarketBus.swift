import Foundation

/// Live positions only. Keep these separate from corridor trips, which
/// know about Muni and BART stops, boarding and connections.
struct MarketBusFeed: Decodable, Sendable {
  let vehicles: [MarketBus]

  private enum CodingKeys: String, CodingKey { case vehicles }

  init(from decoder: any Decoder) throws {
    vehicles = try decoder.container(keyedBy: CodingKeys.self).decode(Readable<MarketBus>.self, forKey: .vehicles).elements
  }
}

struct MarketBus: Decodable, Sendable, Located {
  let id, line: String
  let destination: String?
  let time, lat, lon, bearing: Double

  var route: String { String(line.dropFirst(3)) }

  var agency: RegionalBus? {
    guard let agency = RegionalBus(line: line),
      id.hasPrefix(agency == .goldenGate ? "ggt:" : "samtrans:") else { return nil }
    return agency
  }

  func card(now: Double, following: Bool) -> VehicleCardModel? {
    guard let agency else { return nil }
    let age = now - time
    return VehicleCardModel(
      vehicleId: id, badge: route, color: RGB(hex: agency.color) ?? .neutral, textColor: .white,
      title: "\(agency.name) \(route)", subtitle: destination ?? "Regional bus",
      status: age < liveSeconds(line) ? .live : .faded, statusText: "Last reported \(ageText(age))",
      statusNote: "", whereText: "", stops: [], footer: "", noStops: "Stop predictions are unavailable for regional buses.",
      yours: nil, following: following, regionalIcon: agency.icon)
  }
}

/// Blend nearby fixes only, stopping at the last report. A longer jump
/// would send the bus through buildings without a corridor route shape.
struct MarketBusRun {
  let bus: MarketBus
  let agency: RegionalBus
  let target: Placement
  private var start: Double
  private var from: Placement?
  private var duration = 0.0

  init?(_ bus: MarketBus, previous: MarketBusRun?, geometry: MapGeometry, area: Drawn, now: Double, reduced: Bool) {
    guard let agency = bus.agency else { return nil }
    let point = project(geometry.manifest, bus)
    guard drawnDepth(area, point) > 0 else { return nil }
    let angle = geometry.screenAngle(of: bearingVector(bus.bearing))
    self.bus = bus
    self.agency = agency
    target = Placement(x: point.x, y: point.y, screenAngle: angle, view: viewFor(angle), level: .street, lane: 0)
    start = now
    guard !reduced, let previous, previous.bus.line == bus.line, previous.bus.destination == bus.destination else { return }
    let seconds = bus.time - previous.bus.time
    if seconds == 0, previous.target == target {
      start = previous.start
      from = previous.from
      duration = previous.duration
      return
    }
    let p = previous.position(now)
    guard seconds > 0, seconds <= 90, hypot(point.x - p.x, point.y - p.y) < 120 * geometry.manifest.pxPerMetre else { return }
    from = p
    duration = min(15, seconds)
  }

  func position(_ now: Double) -> Placement {
    guard let from, now < start + duration else { return target }
    let t = max(0, (now - start) / duration)
    let turn = (target.screenAngle - from.screenAngle + 540).truncatingRemainder(dividingBy: 360) - 180
    let angle = (from.screenAngle + t * turn + 360).truncatingRemainder(dividingBy: 360)
    return Placement(x: from.x + t * (target.x - from.x), y: from.y + t * (target.y - from.y),
                     screenAngle: angle, view: viewFor(angle), level: .street, lane: 0)
  }
}
