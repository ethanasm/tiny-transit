// The tunnel band fades where it passes over a drawn building, as on the page (TunnelBand in
// web/src/vehicles/layer.ts masks it with bandStrength). SpriteKit has no cheap way to mask the
// band's shape nodes by a picture, so the art goes back over the band instead: each map tile near
// the band is drawn again on top of it, at 1 - strength. That is the same blend: over open ground
// the copy is clear and the band is untouched, and over a building the band keeps `strength` of
// itself. A tile over itself is itself, so the copy changes nothing where there is no band.
import CoreGraphics
import Foundation
import ImageIO
import SpriteKit
import os

/// The band's strength over the map (TunnelFade), as plain pixels, so it can be made off the main thread.
struct TunnelFadeParts: Sendable {
  /// One byte per cell, top row first: 255 on open ground, TunnelFade.overBuildings over a building.
  let strength: [UInt8]
  let width: Int
  let height: Int
  /// Map px per cell, both ways.
  let cellPx: Double
  /// `strength` as opaque RGBX, for the texture: made here, off the main thread.
  let texels: [UInt8]
  /// The mask itself, which street vehicles are tested against (Behind). Nil when occlusion.json
  /// gives no height scale.
  var mask: OcclusionMask? = nil

  /// A grid longer than this a side is not made into a texture.
  static let maxSide = 4096

  /// Reads map/occlusion.json and the mask it names. Nil, logged, when they can't be read: the band
  /// is then drawn at full strength everywhere.
  static func load(
    json: URL, file: (String) -> URL?, mapWidth: Double, mapHeight: Double, bart: BartRun? = nil, water: WaterRun? = nil
  ) -> TunnelFadeParts? {
    guard let parts = read(json: json, file: file, mapWidth: mapWidth, mapHeight: mapHeight, bart: bart, water: water) else {
      Logger(subsystem: "me.ethanasm.tinytransit", category: "map").error("map/occlusion.json is in the bundle but gives no usable mask; the tunnel band is not faded over buildings")
      return nil
    }
    return parts
  }

  /// BART's run to the bay, for TunnelFade.fadeBartStretch: the band's bodies and the run's ends, in map px.
  struct BartRun: Sendable {
    var bodies: [TunnelFade.Body]
    var market: Pt
    var shore: Pt
    var pxPerMetre: Double
  }

  /// The water to keep the veil off (TunnelFade.clearWater): map/water.json, and the band's bodies
  /// and half width in map px, which the veil stays on.
  struct WaterRun: Sendable {
    var json: URL
    var bodies: [TunnelFade.Body]
    var half: Double
  }

  private static func read(
    json: URL, file: (String) -> URL?, mapWidth: Double, mapHeight: Double, bart: BartRun?, water: WaterRun?
  ) -> TunnelFadeParts? {
    // occlusion.json names its picture and scale as water.json does, and how far up the screen a metre is.
    guard let data = try? Data(contentsOf: json), let meta = parseWaterMeta(data), let url = file(meta.path),
      let source = CGImageSourceCreateWithURL(url as CFURL, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
      let mask = heights(image)
    else { return nil }
    let g = TunnelFade.grid(maskWidth: image.width, maskHeight: image.height, scale: meta.scale, mapWidth: mapWidth, mapHeight: mapHeight)
    guard g.width <= maxSide, g.height <= maxSide else { return nil }
    var strength = TunnelFade.strength(
      mask.bytes, width: image.width, height: image.height, rowBytes: mask.rowBytes, outWidth: g.width, outHeight: g.height)
    if let b = bart {
      TunnelFade.fadeBartStretch(
        &strength, outWidth: g.width, outHeight: g.height, cellPx: g.cellPx, bodies: b.bodies, market: b.market, shore: b.shore,
        pxPerMetre: b.pxPerMetre)
    }
    if let wr = water, let wd = try? Data(contentsOf: wr.json), let wm = parseWaterMeta(wd), let wu = file(wm.path),
      let ws = CGImageSourceCreateWithURL(wu as CFURL, nil), let wi = CGImageSourceCreateImageAtIndex(ws, 0, nil), let wg = heights(wi)
    {
      let band = TunnelFade.bandCells(outWidth: g.width, outHeight: g.height, cellPx: g.cellPx, bodies: wr.bodies, half: wr.half)
      TunnelFade.clearWater(
        &strength, outWidth: g.width, outHeight: g.height, cellPx: g.cellPx, water: wg.bytes, waterWidth: wi.width, waterHeight: wi.height,
        waterRowBytes: wg.rowBytes, waterScale: wm.scale, band: band)
    }
    var texels = [UInt8](repeating: 255, count: strength.count * 4)
    for (k, v) in strength.enumerated() {
      texels[k * 4] = v
      texels[k * 4 + 1] = v
      texels[k * 4 + 2] = v
    }
    let occlusion = parseOcclusionMeta(data).flatMap {
      OcclusionMask(heights: mask.bytes, width: image.width, height: image.height, rowBytes: mask.rowBytes, scale: $0.scale, kPxPerMetre: $0.kPxPerMetre)
    }
    return TunnelFadeParts(strength: strength, width: g.width, height: g.height, cellPx: g.cellPx, texels: texels, mask: occlusion)
  }

  /// The mask's grey levels as stored: an 8-bit grey PNG is read as it is, since drawing it into a
  /// context could move a level of 1 m to 0 on the way through a colour space.
  private static func heights(_ image: CGImage) -> (bytes: [UInt8], rowBytes: Int)? {
    if image.bitsPerPixel == 8, image.bitsPerComponent == 8, image.colorSpace?.model == .monochrome,
      let data = image.dataProvider?.data, CFDataGetLength(data) >= image.bytesPerRow * image.height
    {
      return ([UInt8](data as Data), image.bytesPerRow)
    }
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
    return drawn ? (grey, w) : nil
  }
}

/// Makes the copies of map tiles that go over the band. One texture and one shader for all of them.
/// Off the band a copy only puts the tile's art back over itself, and the fade texture is open
/// over the water there (TunnelFade.clearWater), so the copies leave the moving water as it is. No
/// crop node: SpriteKit draws one off screen at the size of all it holds, which with the whole band
/// in view (zoomed out, since #74) went past a phone's memory limit.
@MainActor
final class TunnelVeil {
  /// Over the band (2 to 2.3), under the vehicles.
  static let z: CGFloat = 2.5
  /// The copies go in here, at `z`.
  let layer = SKNode()
  private let shader: SKShader

  init?(_ parts: TunnelFadeParts) {
    // An opaque RGBX texture, smoothed, as the water's are.
    var rgbx = parts.texels
    let image = rgbx.withUnsafeMutableBytes { raw in
      CGContext(
        data: raw.baseAddress, width: parts.width, height: parts.height, bitsPerComponent: 8, bytesPerRow: parts.width * 4,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)?.makeImage()
    }
    guard let image else { return nil }
    let fade = SKTexture(cgImage: image)
    fade.filteringMode = .linear
    shader = SKShader(source: Self.source())
    shader.uniforms = [
      SKUniform(name: "u_fade", texture: fade),
      SKUniform(name: "u_fade_size", vectorFloat2: vector_float2(Float(Double(parts.width) * parts.cellPx), Float(Double(parts.height) * parts.cellPx))),
    ]
    shader.attributes = [SKAttribute(name: "a_origin", type: .vectorFloat2), SKAttribute(name: "a_size", type: .vectorFloat2)]
    layer.zPosition = Self.z
  }

  /// A copy of this tile (a sprite in map px, anchored at its top left) to lay over the band: add it to `layer`.
  func veil(over tile: SKSpriteNode) -> SKSpriteNode {
    let v = SKSpriteNode(texture: tile.texture, size: tile.size)
    v.anchorPoint = tile.anchorPoint
    v.position = tile.position
    v.shader = shader
    v.setValue(SKAttributeValue(vectorFloat2: vector_float2(Float(tile.position.x), Float(-tile.position.y))), forAttribute: "a_origin")
    v.setValue(SKAttributeValue(vectorFloat2: vector_float2(Float(tile.size.width), Float(tile.size.height))), forAttribute: "a_size")
    return v
  }

  /// The fragment shader: the tile's art, times how much of the band a building takes away here.
  nonisolated static func source() -> String {
    """
    void main() {
      vec4 art = texture2D(u_texture, v_tex_coord);
      // This pixel in map px, y down; texture coordinates run up the picture.
      vec2 p = a_origin + vec2(v_tex_coord.x, 1.0 - v_tex_coord.y) * a_size;
      vec2 uv = p / u_fade_size;
      float s = texture2D(u_fade, vec2(uv.x, 1.0 - uv.y)).r;
      // Squared: the band's look from when the copies went through a crop node, whose own pass
      // blended them in a second time, so the band kept 1 - (1 - s)^2 of itself, not s.
      float k = 1.0 - s;
      gl_FragColor = art * (k * k);
    }
    """
  }
}
