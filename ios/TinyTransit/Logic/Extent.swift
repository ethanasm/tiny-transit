// Port of web/src/map/extent.ts: which part of the manifest's rectangle is drawn, for the camera
// and for the vehicles' fade at the art's edge. The art may be T-shaped (Market, a wider bay end, a strip along the Embarcadero) inside its
// bounding rectangle, with the rest painted fog. It says so in lidar/extent.json, next to the tiles:
// { "rects": [[x0, y0, x1, y1], ...] } in full-resolution map px. Without the file the whole
// rectangle counts as drawn. Optional maxVisibleX clips surplus art on the right for the fog,
// camera and vehicles.
import Foundation

/// A horizontal slice of the map and the drawn width across it. Bands run top to bottom without overlap.
typealias Band = ImageRect

/// The drawn part must span at least this share of the map each way to be believed.
private let minShare = 0.1

/// The rectangles in an extent file, clipped to the map. Nil when the content is not a usable extent.
func parseExtent(_ data: Data, width: Double, height: Double) -> [ImageRect]? {
  guard let json = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) else { return nil }
  return parseExtent(json: json, width: width, height: height)
}

func parseExtent(json: Any, width: Double, height: Double) -> [ImageRect]? {
  guard let extent = json as? [String: Any], let list = extent["rects"] as? [Any] else { return nil }
  var right = width
  if let limit = extent["maxVisibleX"] {
    guard let n = limit as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue.isFinite, n.doubleValue > 0 else { return nil }
    right = min(width, n.doubleValue)
  }
  var out: [ImageRect] = []
  for item in list {
    guard let r = item as? [Any], r.count == 4 else { return nil }
    var v: [Double] = []
    for n in r {
      // A JSON true or false is an NSNumber too; only real numbers count.
      guard let n = n as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue.isFinite else { return nil }
      v.append(n.doubleValue)
    }
    let rect = ImageRect(x0: max(0, min(v[0], v[2])), y0: max(0, min(v[1], v[3])), x1: min(right, max(v[0], v[2])), y1: min(height, max(v[1], v[3])))
    if rect.x1 - rect.x0 >= 1, rect.y1 - rect.y0 >= 1 { out.append(rect) }
  }
  guard let top = out.map(\.y0).min(), let end = out.map(\.y1).max(), let widest = out.map({ $0.x1 - $0.x0 }).max() else { return nil }
  // An extent that covers only a sliver of the map would pin the camera to it. Take it for a
  // mistake and fall back to the whole rectangle.
  if end - top < height * minShare || widest < width * minShare { return nil }
  return out
}

/// The rectangles the art fills: the extent's, or the whole map when the art gives none (the
/// rectangles of drawnArea in extent.ts).
func drawnRects(_ rects: [ImageRect]?, width: Double, height: Double) -> [ImageRect] {
  guard let rects, !rects.isEmpty else { return [ImageRect(x0: 0, y0: 0, x1: width, y1: height)] }
  return rects
}

/// The drawn area: its rectangles, and the pieces of their sides that make its outline.
struct Drawn: Sendable, Hashable {
  var rects: [ImageRect]
  /// Each a straight piece of the outline, across or up and down.
  var edges: [ImageRect]
}

/// The parts of [a, b] left after cutting out each of `cuts`.
private func cutOut(_ a: Double, _ b: Double, _ cuts: [(Double, Double)]) -> [(Double, Double)] {
  var left = [(a, b)]
  for (c, d) in cuts {
    left = left.flatMap { p, q in [(p, min(q, c)), (max(p, d), q)] }.filter { p, q in q > p }
  }
  return left
}

/// The drawn area of a map (drawnArea in extent.ts): the extent's rectangles, or the whole map when
/// the art gives none. Its outline is every stretch of a rectangle's side that no other rectangle
/// carries on past.
func drawnArea(_ rects: [ImageRect]?, width: Double, height: Double) -> Drawn {
  let all = drawnRects(rects, width: width, height: height)
  var edges: [ImageRect] = []
  for (i, r) in all.enumerated() {
    let others = all.indices.filter { $0 != i }.map { all[$0] }
    func ys(_ cover: (ImageRect) -> Bool) -> [(Double, Double)] { cutOut(r.y0, r.y1, others.filter(cover).map { ($0.y0, $0.y1) }) }
    func xs(_ cover: (ImageRect) -> Bool) -> [(Double, Double)] { cutOut(r.x0, r.x1, others.filter(cover).map { ($0.x0, $0.x1) }) }
    for (a, b) in ys({ $0.x0 < r.x0 && $0.x1 >= r.x0 }) { edges.append(ImageRect(x0: r.x0, y0: a, x1: r.x0, y1: b)) }
    for (a, b) in ys({ $0.x1 > r.x1 && $0.x0 <= r.x1 }) { edges.append(ImageRect(x0: r.x1, y0: a, x1: r.x1, y1: b)) }
    for (a, b) in xs({ $0.y0 < r.y0 && $0.y1 >= r.y0 }) { edges.append(ImageRect(x0: a, y0: r.y0, x1: b, y1: r.y0)) }
    for (a, b) in xs({ $0.y1 > r.y1 && $0.y0 <= r.y1 }) { edges.append(ImageRect(x0: a, y0: r.y1, x1: b, y1: r.y1)) }
  }
  return Drawn(rects: all, edges: edges)
}

/// How far inside the drawn area a map point is, in map px: its distance to the nearest piece of
/// the outline, negative outside the area. It changes by no more than the distance the point moves,
/// so a fade made from it has no step at an inside corner. For one rectangle (no extent) it is the
/// distance to the map's nearest edge.
func drawnDepth(_ d: Drawn, _ p: Pt) -> Double {
  var best = Double.infinity
  for e in d.edges {
    let dx = p.x - max(e.x0, min(e.x1, p.x))
    let dy = p.y - max(e.y0, min(e.y1, p.y))
    best = min(best, hypot(dx, dy))
  }
  return isDrawn(d.rects, p) ? best : -best
}

/// Whether a map point is on the drawn area, its outline included (drawnDepth >= 0 on the page).
func isDrawn(_ rects: [ImageRect], _ p: Pt) -> Bool {
  rects.contains { p.x >= $0.x0 && p.x <= $0.x1 && p.y >= $0.y0 && p.y <= $0.y1 }
}

/// The point of the drawn area nearest a map point: the point itself when it is drawn.
func nearestDrawn(_ rects: [ImageRect], _ p: Pt) -> Pt {
  var best = p
  var bestD = Double.infinity
  for r in rects {
    let q = Pt(x: max(r.x0, min(r.x1, p.x)), y: max(r.y0, min(r.y1, p.y)))
    let d = hypot(q.x - p.x, q.y - p.y)
    if d < bestD {
      best = d == 0 ? p : q
      bestD = d
    }
  }
  return best
}

/// The drawn area as bands: between each pair of neighbouring rectangle edges (top or bottom), the
/// span from the leftmost to the rightmost rectangle there. Neighbouring bands of the same width are
/// joined. With no rectangles: one band, the whole map.
func bandsOf(_ rects: [ImageRect]?, width: Double, height: Double) -> [Band] {
  guard let rects, !rects.isEmpty else { return [Band(x0: 0, y0: 0, x1: width, y1: height)] }
  let ys = Set(rects.flatMap { [$0.y0, $0.y1] }).sorted()
  var bands: [Band] = []
  for (y0, y1) in zip(ys, ys.dropFirst()) {
    let over = rects.filter { $0.y0 <= y0 && $0.y1 >= y1 }
    guard let x0 = over.map(\.x0).min(), let x1 = over.map(\.x1).max() else { continue }
    if let prev = bands.last, prev.y1 == y0, prev.x0 == x0, prev.x1 == x1 {
      bands[bands.count - 1].y1 = y1
    } else {
      bands.append(Band(x0: x0, y0: y0, x1: x1, y1: y1))
    }
  }
  return bands
}

/// The drawn width of what is on screen: for a view from vy0 down to vy1 (map px), each band's left
/// and right edge weighted by how much of the view it fills. Inside one band that is the band's own
/// width; as the view slides from a narrow band into a wide one the limits widen with it, so the
/// camera is never thrown sideways when a band comes into or leaves the screen.
func xLimits(_ bands: [Band], _ vy0: Double, _ vy1: Double) -> (x0: Double, x1: Double) {
  if bands.count == 1 { return (bands[0].x0, bands[0].x1) }
  var w = 0.0
  var sx0 = 0.0
  var sx1 = 0.0
  for b in bands {
    let o = min(vy1, b.y1) - max(vy0, b.y0)
    if o <= 0 { continue }
    w += o
    sx0 += o * b.x0
    sx1 += o * b.x1
  }
  if w > 0 { return (sx0 / w, sx1 / w) }
  // The view is wholly above, below or between the bands: the nearest one.
  let mid = (vy0 + vy1) / 2
  var best = bands[0]
  var bestD = Double.infinity
  for b in bands {
    let d = mid < b.y0 ? b.y0 - mid : mid > b.y1 ? mid - b.y1 : 0
    if d < bestD {
      best = b
      bestD = d
    }
  }
  return (best.x0, best.x1)
}

/// Bands shorter than this share of the drawn height don't set the minimum zoom.
private let sliver = 0.05

/// The width the minimum zoom fills the screen with: the narrowest band's, leaving out slivers. On a
/// T-shaped map that is the long body, so zooming out stops when Market's drawn width fills the
/// screen, however wide the map is at the bay.
func narrowestWidth(_ bands: [Band]) -> Double {
  let total = bands[bands.count - 1].y1 - bands[0].y0
  let real = bands.filter { $0.y1 - $0.y0 >= total * sliver }
  return (real.isEmpty ? bands : real).map { $0.x1 - $0.x0 }.min() ?? 0
}
