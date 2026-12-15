import Foundation

// Moving water on the bay, as the page draws it (web/src/map/water.ts): slow swells of light and
// shade, and wavelets that roll towards the shore, appearing and fading as they go. It goes over
// the map tiles wherever the art's water mask says water, and under the tunnel band and vehicles.
//
// This file is the part with no drawing in it: the mask's description, the three textures (made
// once, the same pixels the page makes wherever the tests run: WaterTests.swift pins them), and how the layers are sized and drift. Map/WaterNode.swift
// puts them on screen.

/// map/water.json: an 8-bit grey image at a fraction of the map's size, 255 = open water, 0 = land.
struct WaterMeta: Equatable, Sendable {
  /// Path of the mask image in the bundle, as the page's base URL has it ("map/water.png").
  let path: String
  /// Map px per mask px.
  let scale: Double
  /// Where to restore the flat bay colour underneath the translucent waves, in map px.
  var flatWater: ImageRect?
}

/// The fields the layer needs from map/water.json, or nil when it is not a water mask description.
func parseWaterMeta(_ data: Data) -> WaterMeta? {
  guard let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
    let path = j["path"] as? String, !path.isEmpty,
    let n = j["scale"] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue > 0
  else { return nil }
  var meta = WaterMeta(path: path, scale: n.doubleValue)
  if let box = j["flatWater"] as? [NSNumber], box.count == 4,
    box.allSatisfy({ CFGetTypeID($0) != CFBooleanGetTypeID() && $0.doubleValue.isFinite }) {
    let r = ImageRect(x0: box[0].doubleValue, y0: box[1].doubleValue, x1: box[2].doubleValue, y1: box[3].doubleValue)
    if r.x0 >= 0, r.y0 >= 0, r.x1 > r.x0, r.y1 > r.y0 { meta.flatWater = r }
  }
  return meta
}

/// The box of mask px that holds all the water: x1 and y1 are one past the last column and row.
struct WaterBounds: Equatable, Sendable {
  let x0: Int
  let y0: Int
  let x1: Int
  let y1: Int
  var width: Int { x1 - x0 }
  var height: Int { y1 - y0 }
}

/// Where the water is in a mask of grey values, or nil when there is none.
func waterBounds(_ mask: [UInt8], width: Int, height: Int) -> WaterBounds? {
  var x0 = width
  var y0 = height
  var x1 = -1
  var y1 = -1
  for y in 0..<height {
    let row = y * width
    var first = -1
    var last = -1
    for x in 0..<width where mask[row + x] != 0 {
      if first < 0 { first = x }
      last = x
    }
    guard first >= 0 else { continue }
    x0 = min(x0, first)
    x1 = max(x1, last)
    y0 = min(y0, y)
    y1 = max(y1, y)
  }
  return x1 < 0 ? nil : WaterBounds(x0: x0, y0: y0, x1: x1 + 1, y1: y1 + 1)
}

/// The water's part of the mask as opaque grey pixels (RGBX, top row first), ready to be a texture.
/// A box with a side longer than `maxSide` is scaled down by a whole number, averaging, so it
/// always fits one texture; `factor` is that number, in mask px per texel.
func waterMaskTexels(_ mask: [UInt8], width: Int, bounds b: WaterBounds, maxSide: Int) -> (pixels: [UInt8], width: Int, height: Int, factor: Int) {
  let f = max(1, (max(b.width, b.height) + maxSide - 1) / maxSide)
  let w = (b.width + f - 1) / f
  let h = (b.height + f - 1) / f
  var out = [UInt8](repeating: 255, count: w * h * 4)
  for y in 0..<h {
    for x in 0..<w {
      var sum = 0
      // A last column or row cut short by the box's edge counts the missing px as land.
      for dy in 0..<f where b.y0 + y * f + dy < b.y1 {
        let row = (b.y0 + y * f + dy) * width
        for dx in 0..<f where b.x0 + x * f + dx < b.x1 { sum += Int(mask[row + b.x0 + x * f + dx]) }
      }
      let v = UInt8((sum + f * f / 2) / (f * f))
      let i = (y * w + x) * 4
      out[i] = v
      out[i + 1] = v
      out[i + 2] = v
    }
  }
  return (out, w, h, f)
}

// MARK: - The textures, made once

/// The page's random numbers (rng in web/src/map/fog.ts), so the textures come out the same.
func waterRng(_ seed: UInt32) -> () -> Double {
  var a = seed
  return {
    a = a &+ 0x6d2b_79f5
    var t = a
    t = (t ^ (t >> 15)) &* (t | 1)
    t ^= t &+ ((t ^ (t >> 7)) &* (t | 61))
    return Double(t ^ (t >> 14)) / 4_294_967_296
  }
}

/// Value noise that repeats every `cells` cells, sampled in cell units (valueNoise in fog.ts).
func valueNoise(cells: Int, _ rand: () -> Double) -> (Double, Double) -> Double {
  // Single precision, as the page's Float32Array holds them.
  var grid = [Float](repeating: 0, count: cells * cells)
  for i in grid.indices { grid[i] = Float(rand()) }
  func at(_ i: Int, _ j: Int) -> Double {
    Double(grid[((j % cells + cells) % cells) * cells + ((i % cells + cells) % cells)])
  }
  return { x, y in
    let i = Int(floor(x))
    let j = Int(floor(y))
    let fx = x - Double(i)
    let fy = y - Double(j)
    let u = fx * fx * (3 - 2 * fx)
    let v = fy * fy * (3 - 2 * fy)
    let a = at(i, j) + (at(i + 1, j) - at(i, j)) * u
    let b = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * u
    return a + (b - a) * v
  }
}

private func fbm(_ cells: [Int], _ rand: () -> Double) -> (Double, Double, Double) -> Double {
  let octaves = cells.map { (c: Double($0), n: valueNoise(cells: $0, rand)) }
  return { u, v, sy in
    var sum = 0.0
    var amp = 1.0
    var norm = 0.0
    for o in octaves {
      sum += o.n(u * o.c, v * o.c * sy) * amp
      norm += amp
      amp *= 0.5
    }
    return sum / norm
  }
}

private func smooth(_ a: Double, _ b: Double, _ v: Double) -> Double {
  let t = min(1, max(0, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/// A number as a canvas stores it in a pixel: held to 0...255, rounded to nearest, ties to even.
private func byte(_ v: Double) -> UInt8 {
  v.isNaN ? 0 : UInt8(min(255, max(0, v)).rounded(.toNearestOrEven))
}

enum Water {
  /// Size in px of the three textures.
  static let texture = 256
  /// Light on the water and the shade between swells.
  static let lit: [UInt8] = [214, 242, 248]
  static let shade: [UInt8] = [14, 58, 92]
  /// A faint wash under everything: colour and alpha.
  static let wash: (rgb: [UInt8], alpha: Double) = ([38, 122, 158], 0.06)
  /// The view looks down at an angle, so distances up the screen are shortened.
  static let squash = 0.72
  /// On-screen size range of a 100 m texture square, in points: no smaller than grain, no larger than a blur.
  static let square = (min: 150.0, max: 560.0)

  struct Layer: Sendable {
    /// One texture square across, in metres on the ground.
    let metres: Double
    /// Drift in metres per second; up the screen is towards the shore.
    let drift: (x: Double, y: Double)
    let alpha: Double
  }

  /// Two swells crossing slowly.
  static let swells: [Layer] = [
    Layer(metres: 190, drift: (1.5, -0.8), alpha: 0.6),
    Layer(metres: 120, drift: (-1.0, -0.45), alpha: 0.45),
  ]
  /// Two sets of wavelets rolling towards the shore at different speeds, each seen through its own
  /// patchy fade that drifts the other way, so strokes appear, travel a little and fade out.
  static let wavelets: [(marks: Layer, fade: Layer)] = [
    (Layer(metres: 84, drift: (0.5, -1.7), alpha: 0.9), Layer(metres: 150, drift: (-1.3, 0.7), alpha: 1)),
    (Layer(metres: 67, drift: (-0.8, -1.1), alpha: 0.55), Layer(metres: 115, drift: (1.6, 0.4), alpha: 1)),
  ]

  /// Ground metres per map px, as the textures are laid out at this zoom. A texture square is tied
  /// to the ground, but a 100 m square is held within a size band on screen, so zoomed far in or
  /// out the water keeps its grain instead of turning to blur or noise.
  static func groundScale(pxPerMetre: Double, scale: Double) -> Double {
    let ppm = pxPerMetre > 0 ? pxPerMetre : 1
    let per100 = min(square.max, max(square.min, 100 * ppm * scale))
    return 100 * scale / per100
  }

  /// A seamless square of slow swell as RGBA: long bands of light where the surface rises and shade
  /// where it falls, clear in between (swellTexture in water.ts).
  static func swellTexture(_ size: Int = texture, seed: UInt32 = 11) -> [UInt8] {
    let f = fbm([2, 4, 8], waterRng(seed))
    var out = [UInt8](repeating: 0, count: size * size * 4)
    let n = Double(size)
    for y in 0..<size {
      for x in 0..<size {
        let u = Double(x) / n
        let v = Double(y) / n
        // Four times as long across as up and down: swells lie along the shore.
        let d = f(u + (f(u + 0.31, v + 0.67, 1) - 0.5) * 0.2, v, 4) * 2 - 1
        let c = d > 0 ? lit : shade
        let i = (y * size + x) * 4
        out[i] = c[0]
        out[i + 1] = c[1]
        out[i + 2] = c[2]
        out[i + 3] = byte(smooth(0.1, 0.7, abs(d) * 2.4) * (d > 0 ? 105 : 80))
      }
    }
    return out
  }

  /// A seamless square of wavelets as RGBA: short, shallow, soft-ended white strokes, each a little
  /// arc or a tilde, scattered evenly; alpha is the stroke (waveletTexture in water.ts).
  static func waveletTexture(_ size: Int = texture, count: Int = 42, seed: UInt32 = 23) -> [UInt8] {
    let rand = waterRng(seed)
    var out = [UInt8](repeating: 0, count: size * size * 4)
    for i in stride(from: 0, to: out.count, by: 4) {
      out[i] = 255
      out[i + 1] = 255
      out[i + 2] = 255
    }
    let n = Double(size)
    let unit = n / 512  // sizes below are for a 512 px square
    // Spread them on a jittered grid so no two strokes sit on top of each other and none bunch up.
    let cols = Int((Double(count).squareRoot()).rounded(.up))
    let rows = Int((Double(count) / Double(cols)).rounded(.up))
    for k in 0..<count {
      let cx = ((Double(k % cols) + 0.2 + rand() * 0.6) / Double(cols)) * n
      let cy = ((Double(k / cols) + 0.2 + rand() * 0.6) / Double(rows)) * n
      let half = (24 + rand() * 18) * unit
      let rise = (6 + rand() * 4) * unit
      let thick = (3 + rand() * 1.2) * unit
      let tilde = rand() < 0.35
      let strength = 0.65 + rand() * 0.35
      let reach = Int((rise + thick + 1).rounded(.up))
      let span = Int(half.rounded(.up))
      // The page rounds with halves going up.
      let px = Int(floor(cx + 0.5))
      let py = Int(floor(cy + 0.5))
      for dx in -span...span {
        let t = Double(dx) / half  // -1 to 1 along the stroke
        if abs(t) > 1 { continue }
        let yc = tilde ? rise * sin(t * .pi) : -rise * cos((t * .pi) / 2)
        let taper = 1 - t * t  // the stroke thins out to its ends
        for dy in -reach...reach {
          let d = abs(Double(dy) - yc)
          let a = smooth(thick * (0.35 + 0.65 * taper), 0, d - 0.4) * taper.squareRoot() * strength
          if a <= 0 { continue }
          let x = ((px + dx) % size + size) % size
          let y = ((py + dy) % size + size) % size
          let i = (y * size + x) * 4 + 3
          out[i] = byte(max(Double(out[i]), a * 255))
        }
      }
    }
    return out
  }

  /// A seamless square of soft patches as RGBA, alpha only: where it is clear, wavelets under it
  /// don't show. Drifting it across them makes them come and go (fadeTexture in water.ts).
  static func fadeTexture(_ size: Int = texture, seed: UInt32 = 41) -> [UInt8] {
    let f = fbm([3, 6, 12], waterRng(seed))
    var out = [UInt8](repeating: 255, count: size * size * 4)
    let n = Double(size)
    for y in 0..<size {
      for x in 0..<size {
        out[(y * size + x) * 4 + 3] = byte(smooth(0.45, 0.66, f(Double(x) / n, Double(y) / n, 2)) * 255)
      }
    }
    return out
  }

  // MARK: Packed for the shader

  /// The swell with its two tones apart, opaque: red is how much light, green how much shade.
  /// Opaque pixels sidestep any question of premultiplied alpha between here and the GPU.
  static func swellChannels(_ rgba: [UInt8]) -> [UInt8] {
    var out = [UInt8](repeating: 0, count: rgba.count)
    for i in stride(from: 0, to: rgba.count, by: 4) {
      let isLit = rgba[i] == lit[0] && rgba[i + 1] == lit[1] && rgba[i + 2] == lit[2]
      out[i] = isLit ? rgba[i + 3] : 0
      out[i + 1] = isLit ? 0 : rgba[i + 3]
      out[i + 3] = 255
    }
    return out
  }

  /// A texture's alpha as an opaque grey image.
  static func alphaChannel(_ rgba: [UInt8]) -> [UInt8] {
    var out = [UInt8](repeating: 255, count: rgba.count)
    for i in stride(from: 0, to: rgba.count, by: 4) {
      out[i] = rgba[i + 3]
      out[i + 1] = rgba[i + 3]
      out[i + 2] = rgba[i + 3]
    }
    return out
  }

  /// A seamless square with a border one texel wide copied from its far sides, so a shader that
  /// repeats it with `fract` and reads it smoothed blends each edge with the texel that follows it
  /// round the join, and no seam shows.
  static func padded(_ rgba: [UInt8], size: Int) -> [UInt8] {
    let p = size + 2
    var out = [UInt8](repeating: 0, count: p * p * 4)
    for y in 0..<p {
      let sy = (y - 1 + size) % size
      for x in 0..<p {
        let sx = (x - 1 + size) % size
        let s = (sy * size + sx) * 4
        let d = (y * p + x) * 4
        out[d] = rgba[s]
        out[d + 1] = rgba[s + 1]
        out[d + 2] = rgba[s + 2]
        out[d + 3] = rgba[s + 3]
      }
    }
    return out
  }
}
