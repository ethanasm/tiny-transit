// Port of web/src/ui/market.ts and the parts of web/src/motion/track.ts it needs: Market Street as
// one line through the map, and the maths for moving the camera along it with the slider.
import Foundation

/// A polyline in full-resolution map px; `s` is distance along it in px.
struct Track: Sendable, Hashable {
  let pts: [Pt]
  /// Pixel distance at each point.
  let cum: [Double]
  let length: Double

  init(_ points: [Pt]) {
    precondition(points.count >= 2, "a track needs two points")
    pts = points
    var cum = [0.0]
    for i in points.indices.dropFirst() { cum.append(cum[i - 1] + hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)) }
    self.cum = cum
    length = cum.last!
  }

  /// Index of the segment holding s; s outside the track falls in the first or last segment.
  private func seg(_ s: Double) -> Int {
    var lo = 0
    var hi = cum.count - 2
    while lo < hi {
      let mid = (lo + hi + 1) >> 1
      if cum[mid] <= s { lo = mid } else { hi = mid - 1 }
    }
    while lo < cum.count - 2 && cum[lo + 1] - cum[lo] == 0 { lo += 1 }
    return lo
  }

  /// The point at distance s. Past either end it carries on along the end segment.
  func pointAt(_ s: Double) -> Pt {
    let i = seg(s)
    let a = pts[i]
    let b = pts[i + 1]
    let len = cum[i + 1] - cum[i]
    let u = len > 0 ? (s - cum[i]) / len : 0
    return Pt(x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u)
  }

  /// The nearest point of the track to p between `from` and `to`: its distance along, and p's
  /// signed offset in px, positive to the left of travel as seen on screen.
  func locate(_ p: Pt, from: Double = 0, to: Double? = nil) -> (s: Double, offset: Double) {
    let to = to ?? length
    var best = (s: 0.0, offset: 0.0, d: Double.infinity)
    for i in 0..<(pts.count - 1) {
      let c0 = cum[i]
      let c1 = cum[i + 1]
      let len = c1 - c0
      if len == 0 || c1 < from || c0 > to { continue }
      let a = pts[i]
      let b = pts[i + 1]
      let tx = (b.x - a.x) / len
      let ty = (b.y - a.y) / len
      let along = max(max(0, from - c0), min(min(len, to - c0), (p.x - a.x) * tx + (p.y - a.y) * ty))
      let qx = a.x + tx * along
      let qy = a.y + ty * along
      let d = hypot(p.x - qx, p.y - qy)
      if d < best.d { best = (c0 + along, (p.x - qx) * ty - (p.y - qy) * tx, d) }
    }
    return (best.s, best.offset)
  }
}

/// A station this close to the F's shape is on Market Street.
let stationSnapMetres = 40.0
/// Labelled first when labels would collide, in this order.
let mainStations = ["embarcadero", "montgomery", "powell", "civic-center", "van-ness"]

struct CorridorStation: Codable, Sendable, Hashable, Identifiable {
  var id: String
  var name: String
  /// Map px along the corridor track.
  var s: Double
}

struct Corridor: Sendable, Hashable {
  /// Market St in map px, from the top of the screen down, clipped to the map.
  var track: Track
  /// Stations on the clipped stretch, top to bottom.
  var stations: [CorridorStation]
}

/// A stretch of the corridor track, in map px along it.
struct CorridorRange: Codable, Sendable, Hashable {
  var lo: Double
  var hi: Double
}

struct ImageBounds: Sendable, Hashable {
  var x0: Double
  var y0: Double
  var x1: Double
  var y1: Double
}

/// What the slider maths reads from a camera.
protocol CorridorCamera {
  var scale: Double { get }
  var width: Double { get }
  var height: Double { get }
  var insets: MapCamera.Insets { get }
  var imageWidth: Double { get }
  var imageHeight: Double { get }
  var openMiddle: Pt { get }
  func toImage(_ s: Pt) -> Pt
}

extension MapCamera: CorridorCamera {}

/// Market St from the static data: the F's outbound shape, trimmed to its first and last stations,
/// then clipped to the part the map covers. Nil when there is no F shape or none of it is on the map.
func buildCorridor(_ staticData: StaticData, _ m: MapManifest) -> Corridor? {
  let shapes = staticData.shapes
    .filter { $0.agency == .muni && $0.line == "F" && $0.direction == .outbound && $0.points.count >= 2 }
    .stableSorted { $0.seq < $1.seq }
  var pts: [EN] = []
  for shape in shapes {
    for p in shape.points.map({ toMetres(m.origin, $0) }) {
      if let prev = pts.last, hypot(prev.e - p.e, prev.n - p.n) <= 0.5 { continue }
      pts.append(p)
    }
  }
  guard pts.count >= 2 else { return nil }
  let whole = Line(pts)

  let stations = staticData.places.filter(\.station).compactMap { p -> (Place, OnLine)? in
    guard let on = nearestOnLine(whole, toMetres(m.origin, p)), on.dist <= stationSnapMetres else { return nil }
    return (p, on)
  }
  var from = 0.0
  var to = whole.length
  if stations.count >= 2 {
    from = stations.map(\.1.s).min()!
    to = stations.map(\.1.s).max()!
  }

  let ground = sliceLine(whole.pts, whole.cum, from, to)
  guard var clipped = clipToRect(ground.map { enToPx(m, $0) }, ImageBounds(x0: 0, y0: 0, x1: m.width, y1: m.height)) else { return nil }
  if clipped[0].y > clipped[clipped.count - 1].y { clipped.reverse() }
  let track = Track(clipped)
  guard track.length >= 1 else { return nil }

  let snapPx = stationSnapMetres * m.pxPerMetre
  var onTrack: [CorridorStation] = []
  for (p, _) in stations {
    let xy = project(m, p)
    if xy.x < 0 || xy.y < 0 || xy.x > m.width || xy.y > m.height { continue }
    let l = track.locate(xy)
    if abs(l.offset) > snapPx { continue }
    onTrack.append(CorridorStation(id: p.id, name: p.name, s: l.s))
  }
  return Corridor(track: track, stations: onTrack.stableSorted { $0.s < $1.s })
}

/// The points of a polyline between arc lengths from and to.
private func sliceLine(_ pts: [EN], _ cum: [Double], _ from: Double, _ to: Double) -> [EN] {
  func at(_ s: Double) -> EN {
    var i = 0
    while i < cum.count - 2 && cum[i + 1] < s { i += 1 }
    let len = cum[i + 1] - cum[i]
    let u = len > 0 ? max(0, min(1, (s - cum[i]) / len)) : 0
    return EN(e: pts[i].e + (pts[i + 1].e - pts[i].e) * u, n: pts[i].n + (pts[i + 1].n - pts[i].n) * u)
  }
  var out = [at(from)]
  for i in pts.indices where cum[i] > from && cum[i] < to { out.append(pts[i]) }
  out.append(at(to))
  return out
}

/// Where a segment from a to b is inside the rectangle, as parameters 0..1 along it (Liang-Barsky).
/// An infinite bound does not constrain.
private func clipSegment(_ a: Pt, _ b: Pt, _ r: ImageBounds) -> (Double, Double)? {
  var t0 = 0.0
  var t1 = 1.0
  let dx = b.x - a.x
  let dy = b.y - a.y
  for (p, q) in [(-dx, a.x - r.x0), (dx, r.x1 - a.x), (-dy, a.y - r.y0), (dy, r.y1 - a.y)] {
    if !q.isFinite { continue }
    if p == 0 {
      if q < 0 { return nil }
      continue
    }
    let t = q / p
    if p < 0 { t0 = max(t0, t) } else { t1 = min(t1, t) }
    if t0 > t1 { return nil }
  }
  return (t0, t1)
}

/// A polyline clipped to a rectangle: the longest run that stays inside.
func clipToRect(_ px: [Pt], _ r: ImageBounds) -> [Pt]? {
  func lerp(_ a: Pt, _ b: Pt, _ t: Double) -> Pt { Pt(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t) }
  var runs: [(px: [Pt], len: Double)] = []
  var open = false
  for i in 0..<max(0, px.count - 1) {
    guard let (t0, t1) = clipSegment(px[i], px[i + 1], r) else {
      open = false
      continue
    }
    let a = lerp(px[i], px[i + 1], t0)
    let b = lerp(px[i], px[i + 1], t1)
    if !open || t0 > 0 {
      runs.append(([a], 0))
      open = true
    }
    runs[runs.count - 1].px.append(b)
    runs[runs.count - 1].len += hypot(b.x - a.x, b.y - a.y)
    if t1 < 1 { open = false }
  }
  guard let best = runs.stableSorted(by: { $0.len > $1.len }).first, best.len > 0 else { return nil }
  return best.px
}

/// The image points the camera can put in the middle of the open screen without the map edge
/// stopping it. An axis where the image is smaller than the screen does not constrain.
func centrableRect(_ c: some CorridorCamera) -> ImageBounds {
  let mid = c.openMiddle
  let bottom = c.height - c.insets.bottom
  var r = ImageBounds(
    x0: mid.x / c.scale, y0: mid.y / c.scale, x1: c.imageWidth - (c.width - mid.x) / c.scale, y1: c.imageHeight - (bottom - mid.y) / c.scale)
  if r.x0 > r.x1 { (r.x0, r.x1) = (-.infinity, .infinity) }
  if r.y0 > r.y1 { (r.y0, r.y1) = (-.infinity, .infinity) }
  return r
}

/// The stretch of the corridor the camera can centre on at its zoom and insets: the slider's travel.
func reachableRange(_ corridor: Corridor, _ c: some CorridorCamera) -> CorridorRange? {
  let r = centrableRect(c)
  let pts = corridor.track.pts
  let cum = corridor.track.cum
  var lo = Double.infinity
  var hi = -Double.infinity
  for i in 0..<(pts.count - 1) {
    guard let cl = clipSegment(pts[i], pts[i + 1], r) else { continue }
    let len = cum[i + 1] - cum[i]
    lo = min(lo, cum[i] + len * cl.0)
    hi = max(hi, cum[i] + len * cl.1)
  }
  return lo <= hi ? CorridorRange(lo: lo, hi: hi) : nil
}

private func clamp(_ v: Double, _ lo: Double, _ hi: Double) -> Double { max(lo, min(hi, v)) }

/// Where along the corridor the camera is: the point of the track nearest the middle of the open screen.
func cameraS(_ corridor: Corridor, _ c: some CorridorCamera, _ range: CorridorRange) -> Double {
  corridor.track.locate(c.toImage(c.openMiddle), from: range.lo, to: range.hi).s
}

/// 0 at the top of the track, 1 at the bottom.
func fractionOf(_ range: CorridorRange, _ s: Double) -> Double {
  range.hi > range.lo ? clamp((s - range.lo) / (range.hi - range.lo), 0, 1) : 0
}

func sAtFraction(_ range: CorridorRange, _ f: Double) -> Double {
  range.lo + (range.hi - range.lo) * clamp(f, 0, 1)
}

/// The station nearest s along the track.
func nearestStation(_ stations: [CorridorStation], _ s: Double) -> CorridorStation? {
  var best: CorridorStation?
  for st in stations where best == nil || abs(st.s - s) < abs(best!.s - s) { best = st }
  return best
}

/// What VoiceOver says for the slider: "Near Powell".
func sliderValueText(_ stations: [CorridorStation], _ s: Double) -> String {
  nearestStation(stations, s).map { "Near \($0.name)" } ?? "Market Street"
}

/// The next station from s in a direction (+1 down the track, -1 up it), within the range; past
/// the last station, the end of the range.
func stepStation(_ stations: [CorridorStation], _ range: CorridorRange, _ s: Double, _ dir: Int, slack: Double = 2) -> Double {
  let stops = Array(Set([range.lo, range.hi] + stations.map { clamp($0.s, range.lo, range.hi) })).sorted()
  if dir > 0 { return stops.first { $0 > s + slack } ?? range.hi }
  return stops.reversed().first { $0 < s - slack } ?? range.lo
}

/// Whether the stretch on the map is long enough at this zoom to be worth a slider, with a margin
/// so it doesn't flicker on and off during a pinch.
func sliderWorthShowing(_ corridor: Corridor, _ c: some CorridorCamera, shownNow: Bool) -> Bool {
  let ratio = corridor.track.length * c.scale / max(1, c.height)
  return shownNow ? ratio >= 1.35 : ratio >= 1.5
}

/// Which station labels fit along the track without touching: main stations first, then the rest
/// top to bottom. `y` is each label's centre.
func fitLabels(_ items: [(id: String, y: Double)], minGap: Double) -> Set<String> {
  func rank(_ id: String) -> Int { mainStations.firstIndex(of: id) ?? mainStations.count }
  let order = items.stableSorted { rank($0.id) < rank($1.id) }
  var placed: [Double] = []
  var shown = Set<String>()
  for it in order where !placed.contains(where: { abs($0 - it.y) < minGap }) {
    placed.append(it.y)
    shown.insert(it.id)
  }
  return shown
}
