import Foundation

// Where the art ends, the map dissolves into slowly drifting fog instead of a hard edge, as on the
// page (web/src/map/fog.ts). The art's end is the outline of its drawn part (lidar/extent.json), not
// the image's box: the undrawn corners inside the box are fog too, with the same soft edge.
//
// Distances are in screen points from the art's outline, so the fog band is the same on any phone
// at any zoom. Positive distances are inside the art.
enum Fog {
  /// Inside the edge, the fog stays fully opaque this far, so the art's ragged rim never shows.
  static let solid = 6.0
  /// Where the even fog has cleared. Past this only the drifting wisps remain.
  static let solidReach = 68.0
  /// Where the wisps have cleared too: the art is untouched from here in.
  static let inner = 104.0
  /// Points between the places where the distance to the art's outline is worked out.
  static let cell = 12.0
  /// Zoomed far out, the band's points would reach a long way into the art: a narrow piece, such as
  /// the waterfront strip at Brannan, would vanish under the fog. So on the ground the even fog
  /// clears within `evenMetres` of the edge and the wisps within `wispMetres`; there the band
  /// narrows on screen instead. The wisps reach further, so the edge still breaks up into cloud.
  static let evenMetres = 30.0
  static let wispMetres = 80.0

  /// Fog colour (the even fill) and the light and shadow of the billows.
  static let base: [UInt8] = [234, 238, 243]
  static let lit: [UInt8] = [255, 255, 255]
  static let shade: [UInt8] = [206, 214, 226]

  /// Smootherstep from 1 at `a` to 0 at `b`.
  static func fall(_ d: Double, _ a: Double, _ b: Double) -> Double {
    if d <= a { return 1 }
    if d >= b { return 0 }
    let t = (d - a) / (b - a)
    return 1 - t * t * t * (t * (t * 6 - 15) + 10)
  }

  /// Opacity of the even fog `d` points inside the art's outline (negative: outside the art).
  static func edgeAlpha(_ d: Double) -> Double { fall(d, solid, solidReach) }

  /// How much of the drifting cloud texture shows `d` points inside the art's outline.
  static func cloudAlpha(_ d: Double) -> Double { fall(d, solid, inner) }

  /// One drifting copy of the cloud texture.
  struct Layer: Sendable {
    /// One texture square across, in metres on the ground.
    let metres: Double
    /// Drift in metres per second.
    let drift: (x: Double, y: Double)
    /// Moves this much faster than the ground when the map pans, as if a little higher up.
    let parallax: Double
    let alpha: Double
  }

  static let layers = [
    Layer(metres: 170, drift: (0.9, 0.25), parallax: 1, alpha: 1),
    Layer(metres: 95, drift: (-0.55, 0.4), parallax: 1.12, alpha: 0.7),
  ]

  /// The cloud texture's side, in texels.
  static let texture = 256
  /// On-screen size range of the first layer's square, in points; the second scales with it.
  static let tileMin = 320.0
  static let tileMax = 720.0

  /// Where a layer's texture square starts on screen and how big it is, in points, for the map at
  /// `scale` with its middle at `centre` on a screen whose middle is `mid`, `t` seconds in.
  static func place(_ l: Layer, scale: Double, pxPerMetre: Double, centre: Pt, mid: Pt, t: Double) -> (x: Double, y: Double, size: Double) {
    // Tied to the ground, but held within a size band on screen: zoomed far in the billows would
    // swell into a plain gradient, zoomed far out shrink into grain.
    // A map with no px per metre counts one px as a metre, as on the page.
    let ppm = pxPerMetre > 0 ? pxPerMetre : 1
    let first = min(tileMax, max(tileMin, layers[0].metres * ppm * scale))
    let size = first * (l.metres / layers[0].metres)
    func wrap(_ v: Double) -> Double { (v.truncatingRemainder(dividingBy: size) + size).truncatingRemainder(dividingBy: size) }
    return (
      wrap(mid.x + (centre.x - mid.x) * l.parallax + l.drift.x * t * (size / l.metres)),
      wrap(mid.y + (centre.y - mid.y) * l.parallax + l.drift.y * t * (size / l.metres)),
      size
    )
  }
}

/// How far inside the drawn part each point of a grid over the screen is, in points.
struct FogGrid: Sendable {
  /// Points across and down. Point (i, j) is at (i * cell, j * cell) on screen.
  let cols: Int
  let rows: Int
  let cell: Double
  /// Row by row, top first; positive inside the art, negative outside, held within +-2 * Fog.inner.
  let depth: [Double]
  /// The even fog reads depth times this (1 or more), so it clears within Fog.evenMetres.
  let even: Double
  /// Whether any of the screen has fog on it.
  let any: Bool
}

/// The distance to the art's outline over a grid covering a w x h screen, for a camera that puts
/// map point (x, y) at screen (x * scale + ox, y * scale + oy). With the map's px per metre, the
/// band is held to Fog.evenMetres and Fog.wispMetres on the ground. Only outline pieces near the
/// screen are measured: further than Fog.inner the fog no longer changes, so a point with none near
/// is just "deep inside" or "far outside". The same as fogGrid on the page.
func fogGrid(
  _ d: Drawn, scale s: Double, ox: Double, oy: Double, width w: Double, height h: Double, cell: Double = Fog.cell, pxPerMetre: Double = 0
) -> FogGrid {
  let cols = Int((w / cell).rounded(.up)) + 1
  let rows = Int((h / cell).rounded(.up)) + 1
  var depth = [Double](repeating: 0, count: cols * rows)
  // Points of depth per point on screen: more than 1 where the band would reach past its metres.
  func held(_ px: Double, _ metres: Double) -> Double { pxPerMetre > 0 ? max(1, px / (metres * pxPerMetre * s)) : 1 }
  let k = held(Fog.inner, Fog.wispMetres)
  let even = held(Fog.solidReach, Fog.evenMetres) / k
  let cap = 2 * Fog.inner
  let reach = cap / s / k
  let v = ImageRect(x0: -ox / s - reach, y0: -oy / s - reach, x1: (w - ox) / s + reach, y1: (h - oy) / s + reach)
  let edges = d.edges.filter { $0.x1 >= v.x0 && $0.x0 <= v.x1 && $0.y1 >= v.y0 && $0.y0 <= v.y1 }
  let rects = d.rects.filter { $0.x1 >= v.x0 && $0.x0 <= v.x1 && $0.y1 >= v.y0 && $0.y0 <= v.y1 }
  // At overview zoom, round the square end of the Broadway extension beside Pier 7.
  // Only this exposed edge gets the taper. Leave the camera, tracks and close-up view alone.
  let taper = Fog.fall(s, 0.24, 0.75)
  let spur = ImageRect(x0: 12900, y0: 23428, x1: 14332, y1: 23428)
  let roundTip = taper > 0 && d.edges.contains(spur)
  var any = false
  for j in 0..<rows {
    let y = (Double(j) * cell - oy) / s
    for i in 0..<cols {
      let x = (Double(i) * cell - ox) / s
      var best = reach
      for e in edges {
        let dx = x - max(e.x0, min(e.x1, x))
        let dy = y - max(e.y0, min(e.y1, y))
        if abs(dx) < best && abs(dy) < best { best = min(best, hypot(dx, dy)) }
      }
      let inside = rects.contains { x >= $0.x0 && x <= $0.x1 && y >= $0.y0 && y <= $0.y1 }
      if roundTip && inside && x > spur.x0 - 1350 && y > spur.y0 - 1450 {
        // Smooth union of the inset inland edge and an ellipse along the F tracks.
        // Take the lesser depth so the clouds can never reveal undrawn ground.
        let stem = spur.x0 - x - 375 * Fog.fall(abs(y - spur.y0), 0, 1450)
        // Keep the 200 px strip through both Broadway stops at its original depth.
        let tip = 1532 * (1 - hypot(max(0, x - 12800) / 1532, max(0, abs(y - 24282) - 100) / 570))
        let blend = max(0, 1 - abs(stem - tip) / 1100)
        best += taper * min(0, max(stem, tip) + 275 * blend * blend - best)
      }
      let dep = min(cap, best * s * k) * (inside ? 1 : -1)
      depth[j * cols + i] = dep
      if dep < Fog.inner { any = true }
    }
  }
  return FogGrid(cols: cols, rows: rows, cell: cell, depth: depth, even: even, any: any)
}

// MARK: - The cloud texture, made once

/// The page's seeded generator (mulberry32), so the clouds are the same each time.
private struct Mulberry {
  var a: UInt32
  mutating func next() -> Double {
    a = a &+ 0x6d2b_79f5
    var t = a
    t = (t ^ (t >> 15)) &* (t | 1)
    t ^= t &+ ((t ^ (t >> 7)) &* (t | 61))
    return Double(t ^ (t >> 14)) / 4_294_967_296
  }
}

/// Value noise that repeats every `cells` cells, sampled in cell units.
private struct ValueNoise {
  let cells: Int
  /// Float, as the page's Float32Array, so the clouds come out the same to the byte.
  let grid: [Float]
  init(cells: Int, rand: inout Mulberry) {
    self.cells = cells
    grid = (0..<(cells * cells)).map { _ in Float(rand.next()) }
  }
  func at(_ i: Int, _ j: Int) -> Double {
    let c = cells
    return Double(grid[((j % c) + c) % c * c + ((i % c) + c) % c])
  }
  func callAsFunction(_ x: Double, _ y: Double) -> Double {
    let i = Int(x.rounded(.down))
    let j = Int(y.rounded(.down))
    let fx = x - Double(i)
    let fy = y - Double(j)
    let u = fx * fx * (3 - 2 * fx)
    let v = fy * fy * (3 - 2 * fy)
    let a = at(i, j) + (at(i + 1, j) - at(i, j)) * u
    let b = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * u
    return a + (b - a) * v
  }
}

extension Fog {
  /// A seamless square of soft cloud as RGBA, top row first: alpha is the cloud's density, colour
  /// its light and shade (lit from the top left). The page's cloudTexture, the same noise.
  static func cloudTexture(_ size: Int, seed: UInt32 = 7) -> [UInt8] {
    var rand = Mulberry(a: seed)
    let octaves = [3, 6, 12, 24, 48].map { ValueNoise(cells: $0, rand: &rand) }
    func fbm(_ u: Double, _ v: Double, skip: Int = 0, upTo: Int = 5) -> Double {
      var sum = 0.0
      var amp = 1.0
      var norm = 0.0
      for k in skip..<upTo {
        let o = octaves[k]
        sum += o(u * Double(o.cells), v * Double(o.cells)) * amp
        norm += amp
        amp *= 0.5
      }
      return sum / norm
    }
    // Float, as the page's Float32Arrays.
    var density = [Float](repeating: 0, count: size * size)
    var broad = [Float](repeating: 0, count: size * size)
    for y in 0..<size {
      for x in 0..<size {
        let u = Double(x) / Double(size)
        let v = Double(y) / Double(size)
        let wu = fbm(u + 0.37, v + 0.11, skip: 1) - 0.5
        let wv = fbm(u + 0.71, v + 0.53, skip: 1) - 0.5
        density[y * size + x] = Float(fbm(u + wu * 0.3, v + wv * 0.3))
        broad[y * size + x] = Float(fbm(u + wu * 0.3, v + wv * 0.3, skip: 0, upTo: 3))
      }
    }
    func b(_ x: Int, _ y: Int) -> Double { Double(broad[((y % size) + size) % size * size + ((x % size) + size) % size]) }
    let k = max(1, Int((Double(size) / 40).rounded()))
    var out = [UInt8](repeating: 0, count: size * size * 4)
    for y in 0..<size {
      for x in 0..<size {
        let here = Double(density[y * size + x])
        let a = min(1, max(0, (here - 0.38) / 0.28))
        let alpha = a * a * (3 - 2 * a)
        let s = min(1, max(0, 0.55 + (b(x, y) - b(x - k, y - k)) * 5))
        let i = (y * size + x) * 4
        for c in 0..<3 {
          let v = s < 0.5 ? Double(shade[c]) + Double(Int(base[c]) - Int(shade[c])) * s * 2 : Double(base[c]) + Double(Int(lit[c]) - Int(base[c])) * (s - 0.5) * 2
          out[i + c] = UInt8(max(0, min(255, v.rounded(.toNearestOrEven))))
        }
        out[i + 3] = UInt8(max(0, min(255, (alpha * 255).rounded(.toNearestOrEven))))
      }
    }
    return out
  }
}
