// Port of web/src/ui/strip.ts and spread() from web/src/ui/sheet.ts: the corridor strip. A trip's
// line drawn as a straight rail of its stations, Embarcadero end first, with each option's vehicle
// placed along it.
import Foundation

/// A place this close to the line is a stop on the strip.
private let stopSnapMetres = 150.0
/// A vehicle farther than this from the line is not placed on the strip.
private let vehicleSnapMetres = 300.0
/// Stops closer together than this along the line are one stop on the strip.
private let mergeMetres = 60.0
/// With more stops than this, only the ends, the origin and the destination are labelled.
let stripMaxLabels = 7

enum StopRole: String, Codable, Sendable, Hashable {
  case origin, dest, inside, outside
}

struct StripStop: Codable, Sendable, Hashable, Identifiable {
  var id: String
  var name: String
  /// Short enough to sit under a pip: "Embarc.", "Civic Ctr".
  var short: String
  /// 0 at the Embarcadero end, 1 at the other.
  var x: Double
  var role: StopRole
  var labelled: Bool
}

struct Strip: Sendable, Hashable {
  /// Same key, same strip.
  var key: String
  var stops: [StripStop]
  /// The ridden stretch, origin to destination, as [low, high].
  var span: [Double]
  var line: Line
  /// Distance along the line of each stop, in step with `stops`.
  var at: [Double]
}

private let shortNames = [
  "Embarcadero": "Embarc.", "Montgomery": "Montg.", "Civic Center": "Civic Ctr", "16th St Mission": "16th St",
  "Church & 16th": "Church/16th", "Duboce & Church": "Duboce", "Duboce Park": "Duboce Pk",
]

/// "Market & 3rd / Kearny" is "3rd"; stations have fixed short names.
func shortName(_ name: String) -> String {
  if let s = shortNames[name] { return s }
  var first = name.components(separatedBy: " / ")[0]
  if first.hasPrefix("Market & ") { first = String(first.dropFirst("Market & ".count)) }
  return first
}

/// The line in ground metres, outbound, joined from its shapes; its inbound shapes reversed when it
/// has no outbound ones.
private func outboundLine(_ staticData: StaticData, origin: LatLon, agency: Agency, line: String) -> Line? {
  let mine = staticData.shapes.filter { $0.agency == agency && $0.line == line && $0.points.count >= 2 }
  var shapes = mine.filter { $0.direction == .outbound }.stableSorted { $0.seq < $1.seq }
  var reverse = false
  if shapes.isEmpty {
    shapes = mine.filter { $0.direction == .inbound }.stableSorted { $0.seq > $1.seq }
    reverse = true
  }
  var pts: [EN] = []
  for shape in shapes {
    let sp = shape.points.map { toMetres(origin, $0) }
    for p in reverse ? sp.reversed() : sp {
      if let prev = pts.last, hypot(prev.e - p.e, prev.n - p.n) <= 0.5 { continue }
      pts.append(p)
    }
  }
  return pts.count >= 2 ? Line(pts) : nil
}

/// The strip for a trip on a line from origin to destination: every station the line calls at,
/// plus the origin and destination when they are street stops, evenly spaced in line order. Nil
/// when either end is not on the line.
func buildStrip(_ staticData: StaticData, _ m: MapManifest, agency: Agency, line ref: String, origin originId: String, dest destId: String) -> Strip? {
  guard let line = outboundLine(staticData, origin: m.origin, agency: agency, line: ref) else { return nil }
  var found: [(place: Place, s: Double, first: Double, last: Double)] = []
  for place in staticData.places {
    if !place.station && place.id != originId && place.id != destId { continue }
    let served = place.stops.filter { $0.agency == agency && $0.lines.contains(ref) }
    if served.isEmpty { continue }
    let near = served.compactMap { nearestOnLine(line, toMetres(m.origin, $0)) }.stableSorted { $0.dist < $1.dist }
    if let on = near.first, on.dist <= stopSnapMetres {
      let all = near.filter { $0.dist <= stopSnapMetres }.map(\.s)
      found.append((place, on.s, all.min() ?? on.s, all.max() ?? on.s))
    }
  }
  found = found.stableSorted { $0.s < $1.s }
  // Two places at one spot (a station and a street stop beside it): keep the one the trip uses.
  var kept: [(place: Place, s: Double, first: Double, last: Double)] = []
  for f in found {
    if let prev = kept.last, f.s - prev.s < mergeMetres {
      if f.place.id == originId || f.place.id == destId { kept[kept.count - 1] = f }
      continue
    }
    kept.append(f)
  }
  guard let oi = kept.firstIndex(where: { $0.place.id == originId }), let di = kept.firstIndex(where: { $0.place.id == destId }), oi != di
  else { return nil }
  let lo = min(oi, di)
  let hi = max(oi, di)
  let n = kept.count
  func x(_ i: Int) -> Double { n == 1 ? 0.5 : Double(i) / Double(n - 1) }
  let stops = kept.enumerated().map { i, f -> StripStop in
    let role: StopRole = i == oi ? .origin : i == di ? .dest : (i > lo && i < hi) ? .inside : .outside
    let labelled = n <= stripMaxLabels || i == 0 || i == n - 1 || role == .origin || role == .dest
    return StripStop(id: f.place.id, name: f.place.name, short: shortName(f.place.name), x: x(i), role: role, labelled: labelled)
  }
  return Strip(key: "\(agency.rawValue):\(ref):\(originId):\(destId)", stops: stops, span: [x(lo), x(hi)], line: line,
    // The two ends are measured from the outermost stop of the end place, so a vehicle is beyond the
    // strip only when it is past every stop there (the F's terminal at Castro is two stops 170 m apart).
    at: kept.enumerated().map { i, f in i == 0 ? f.first : i == n - 1 ? f.last : f.s })
}

struct StripPosition: Codable, Sendable, Hashable {
  /// 0 to 1 along the strip.
  var x: Double
  /// Past an end, pinned there.
  var beyond: Bool
}

/// Where a position falls on the strip, between the two stops either side of it. Nil when it is
/// not near the line.
func stripX(_ strip: Strip, _ p: some Located, _ m: MapManifest) -> StripPosition? {
  guard let on = nearestOnLine(strip.line, toMetres(m.origin, p)), on.dist <= vehicleSnapMetres else { return nil }
  let at = strip.at
  let stops = strip.stops
  if on.s <= at[0] { return StripPosition(x: stops[0].x, beyond: at[0] - on.s > mergeMetres) }
  let last = at.count - 1
  if on.s >= at[last] { return StripPosition(x: stops[last].x, beyond: on.s - at[last] > mergeMetres) }
  var i = 0
  while at[i + 1] < on.s { i += 1 }
  let u = (on.s - at[i]) / (at[i + 1] - at[i])
  return StripPosition(x: stops[i].x + (stops[i + 1].x - stops[i].x) * u, beyond: false)
}

/// Pushes apart points closer than `gap`, keeping them inside [lo, hi] and in order. With `widths`,
/// each point is the centre of something that wide: neighbours keep `gap` of clear space between
/// their edges, and the edges stay inside [lo, hi].
func spread(_ xs: [Double], gap: Double, lo: Double, hi: Double, widths: [Double]? = nil) -> [Double] {
  let order = xs.enumerated().map { (x: $0.element, i: $0.offset, w: widths?[$0.offset] ?? 0) }.stableSorted { $0.x < $1.x }
  func half(_ k: Int) -> Double { order[k].w / 2 }
  func apart(_ k: Int) -> Double { half(k - 1) + half(k) + gap }
  var out = order.enumerated().map { k, o in max(lo + half(k), min(hi - half(k), o.x)) }
  for k in out.indices.dropFirst() { out[k] = max(out[k], out[k - 1] + apart(k)) }
  let last = out.count - 1
  if last >= 0 && out[last] > hi - half(last) {
    out[last] = hi - half(last)
    var k = last - 1
    while k >= 0 {
      out[k] = min(out[k], out[k + 1] - apart(k + 1))
      k -= 1
    }
  }
  var res = [Double](repeating: 0, count: xs.count)
  for (k, o) in order.enumerated() { res[o.i] = out[k] }
  return res
}
