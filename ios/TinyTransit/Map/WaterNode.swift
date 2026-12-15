import CoreGraphics
import Foundation
import ImageIO
import SpriteKit
import os

/// Everything the water needs, as plain pixels, so it can be made off the main thread.
struct WaterParts: Sendable {
  var flatWater: ImageRect?
  /// The water's part of the mask: opaque grey, top row first.
  let mask: [UInt8]
  let maskWidth: Int
  let maskHeight: Int
  /// The box the mask covers, in map px.
  let x: Double
  let y: Double
  let width: Double
  let height: Double
  /// The three textures, packed for the shader and padded by a texel all round.
  let swell: [UInt8]
  let marks: [UInt8]
  let fade: [UInt8]

  /// A longer box of water than this is scaled down to fit one texture.
  static let maxSide = 4096

  /// Reads map/water.json and the mask it names. Nil when the files can't be read or there is no
  /// water in the mask: the map is then drawn without moving water, which is logged, since the art
  /// said it had some.
  static func load(json: URL, file: (String) -> URL?) -> WaterParts? {
    guard let parts = read(json: json, file: file) else {
      Logger(subsystem: "me.ethanasm.tinytransit", category: "map").error("map/water.json is in the bundle but gives no usable water mask; the bay is drawn without moving water")
      return nil
    }
    return parts
  }

  private static func read(json: URL, file: (String) -> URL?) -> WaterParts? {
    guard let data = try? Data(contentsOf: json), let meta = parseWaterMeta(data), let url = file(meta.path),
      let source = CGImageSourceCreateWithURL(url as CFURL, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
    else { return nil }
    let w = image.width
    let h = image.height
    var grey = [UInt8](repeating: 0, count: w * h)
    let drawn = grey.withUnsafeMutableBytes { raw -> Bool in
      guard
        let ctx = CGContext(
          data: raw.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(),
          bitmapInfo: CGImageAlphaInfo.none.rawValue)
      else { return false }
      ctx.interpolationQuality = .none
      ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
      return true
    }
    guard drawn, let bounds = waterBounds(grey, width: w, height: h) else { return nil }
    let cut = waterMaskTexels(grey, width: w, bounds: bounds, maxSide: maxSide)
    let n = Water.texture
    return WaterParts(
      flatWater: meta.flatWater, mask: cut.pixels, maskWidth: cut.width, maskHeight: cut.height,
      x: Double(bounds.x0) * meta.scale, y: Double(bounds.y0) * meta.scale,
      // The texels cover whole blocks, which can reach a little past the box.
      width: Double(cut.width * cut.factor) * meta.scale, height: Double(cut.height * cut.factor) * meta.scale,
      swell: Water.padded(Water.swellChannels(Water.swellTexture(n)), size: n),
      marks: Water.padded(Water.alphaChannel(Water.waveletTexture(n)), size: n),
      fade: Water.padded(Water.alphaChannel(Water.fadeTexture(n)), size: n))
  }
}

/// The moving water on screen: one sprite over the water's part of the map, in map px like the
/// tiles, drawn by a shader that drifts the page's layers over each other (compose in
/// web/src/map/water.ts) and keeps them to the mask. Nothing is computed per frame but the time.
@MainActor
final class WaterLayer {
  let node: SKSpriteNode
  private let lighting = SKUniform(name: "u_night", float: 0)
  var night = false { didSet { lighting.floatValue = night ? 1 : 0 } }
  private let time = SKUniform(name: "u_t", float: 0)
  private let ground = SKUniform(name: "u_ground", float: 1)
  private let pxPerMetre: Double
  private var t = 0.0
  private var last: TimeInterval?

  init?(_ parts: WaterParts, pxPerMetre: Double) {
    let p = Water.texture + 2
    guard let mask = Self.texture(parts.mask, parts.maskWidth, parts.maskHeight), let swell = Self.texture(parts.swell, p, p),
      let marks = Self.texture(parts.marks, p, p), let fade = Self.texture(parts.fade, p, p)
    else { return nil }
    self.pxPerMetre = pxPerMetre
    node = SKSpriteNode(texture: mask, size: CGSize(width: parts.width, height: parts.height))
    node.anchorPoint = CGPoint(x: 0, y: 1)
    node.position = CGPoint(x: parts.x, y: -parts.y)
    // Over the tiles (0 and 1), under the tunnel band (2) and the vehicles.
    node.zPosition = 1.5
    if let r = parts.flatWater {
      let patch = SKSpriteNode(color: .white, size: CGSize(width: r.x1 - r.x0, height: r.y1 - r.y0))
      // Match the bay on the tiles in both lighting modes, before the translucent swells.
      patch.shader = SKShader(source: """
        void main() {
          vec3 bay = mix(vec3(118.0, 178.0, 204.0), vec3(43.0, 81.0, 145.0), u_night);
          gl_FragColor = vec4(bay / 255.0, 1.0);
        }
        """, uniforms: [lighting])
      patch.anchorPoint = CGPoint(x: 0, y: 1)
      patch.position = CGPoint(x: r.x0 - parts.x, y: parts.y - r.y0)
      patch.zPosition = -0.1  // Above the tiles and below the translucent swells.
      node.addChild(patch)
    }
    let shader = SKShader(source: Self.source())
    shader.uniforms = [
      lighting, time, ground,
      SKUniform(name: "u_origin", vectorFloat2: vector_float2(Float(parts.x), Float(parts.y))),
      SKUniform(name: "u_size", vectorFloat2: vector_float2(Float(parts.width), Float(parts.height))),
      SKUniform(name: "u_swell", texture: swell),
      SKUniform(name: "u_marks", texture: marks),
      SKUniform(name: "u_fade", texture: fade),
    ]
    node.shader = shader
  }

  /// Move the water on to this moment, for the map at this zoom. With `still` (reduced motion) it
  /// holds where it is. A gap between frames, such as the app in the background, does not jump it.
  func step(_ now: TimeInterval, scale: Double, still: Bool) {
    if let last, !still { t += min(0.1, max(0, now - last)) }
    last = now
    let f = Float(t)
    if time.floatValue != f { time.floatValue = f }
    let g = Float(Water.groundScale(pxPerMetre: pxPerMetre, scale: scale))
    if ground.floatValue != g { ground.floatValue = g }
  }

  /// Opaque RGBX pixels, top row first, as a smoothed texture.
  private static func texture(_ rgbx: [UInt8], _ w: Int, _ h: Int) -> SKTexture? {
    var pixels = rgbx
    let image = pixels.withUnsafeMutableBytes { raw in
      CGContext(
        data: raw.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)?.makeImage()
    }
    guard let image else { return nil }
    let t = SKTexture(cgImage: image)
    t.filteringMode = .linear
    return t
  }

  /// The fragment shader, written out from the layers in Logic/Water.swift so there is one list of them.
  nonisolated static func source() -> String {
    func f(_ v: Double) -> String { String(format: "%.6f", v) }
    func rgb(_ c: [UInt8]) -> String { "vec3(\(f(Double(c[0]) / 255)), \(f(Double(c[1]) / 255)), \(f(Double(c[2]) / 255)))" }
    // Where a drifting layer is read: ground metres, less how far it has drifted, in texture squares.
    func at(_ l: Water.Layer) -> String { "tile((g - vec2(\(f(l.drift.x)), \(f(l.drift.y))) * u_t) / \(f(l.metres)))" }
    let n = Double(Water.texture)
    var s = """
      // A repeating texture square, read inside its one-texel border. Texture rows run down the
      // picture; texture coordinates run up it.
      vec2 tile(vec2 uv) {
        vec2 w = (fract(uv) * \(f(n)) + 1.0) / \(f(n + 2));
        return vec2(w.x, 1.0 - w.y);
      }
      void main() {
        float m = texture2D(u_texture, v_tex_coord).r;
        vec4 o = vec4(0.0);
        // Land, most of the box, reads no layer. It can't leave early instead: SpriteKit turns this
        // into a function that must return a value.
        if (m > 0.0) {
          // This pixel on the ground: map px, y down, then metres as the textures are laid out,
          // with distances up the screen shortened.
          vec2 g = (u_origin + vec2(v_tex_coord.x, 1.0 - v_tex_coord.y) * u_size) * u_ground;
          g.y /= \(f(Water.squash));
          // Colour times alpha throughout: each layer goes over what is there.
          o = vec4(\(rgb(Water.wash.rgb)) * \(f(Water.wash.alpha)), \(f(Water.wash.alpha)));
          if (u_night > 0.5) o = vec4(vec3(6.0, 38.0, 76.0) * (0.57 / 255.0), 0.57);

      """
    for l in Water.swells {
      s += """
          {
            vec4 t = texture2D(u_swell, \(at(l)));
            float lit = t.r * \(f(l.alpha));
            float shade = t.g * \(f(l.alpha));
            o = vec4(\(rgb(Water.lit)) * lit + \(rgb(Water.shade)) * shade, lit + shade) + o * (1.0 - lit - shade);
          }

        """
    }
    for w in Water.wavelets {
      s += """
          {
            float a = texture2D(u_marks, \(at(w.marks))).r * texture2D(u_fade, \(at(w.fade))).r * \(f(w.fade.alpha * w.marks.alpha));
            o = vec4(a) + o * (1.0 - a);
          }

        """
    }
    s += """
        }
        if (u_night > 0.5) o = vec4(vec3(9.0, 47.0, 85.0) * (0.36 / 255.0), 0.36) + 0.64 * o;
        // The mask's soft shore fades it out.
        gl_FragColor = o * m;
      }
      """
    return s
  }
}
