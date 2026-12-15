import SpriteKit

/// The fog where the art ends (Logic/Fog.swift): one sprite over the whole screen, drawn by a
/// shader. Where the art is on screen is worked out on a coarse grid when the camera moves, into a
/// small texture the shader smooths up; the two drifting cloud layers come from one texture made
/// once. No offscreen pass: it costs one full-screen draw, and none when no edge is near.
@MainActor
final class FogLayer {
  let node: SKSpriteNode
  private let lighting = SKUniform(name: "u_night", float: 0)
  var night = false { didSet { lighting.floatValue = night ? 1 : 0 } }
  private let drawn: Drawn
  private let pxPerMetre: Double
  private let shader: SKShader
  /// The even fog's opacity (red) and how much cloud shows (green) at each grid point, rows top first.
  private var grid: SKMutableTexture?
  private var gridSize = (cols: 0, rows: 0)
  private var gridKey = SIMD8<Double>(repeating: .nan)
  private let size = SKUniform(name: "u_size", vectorFloat2: .zero)
  private let cells = SKUniform(name: "u_grid", vectorFloat3: .zero)
  private let layer0 = SKUniform(name: "u_l0", vectorFloat3: .zero)
  private let layer1 = SKUniform(name: "u_l1", vectorFloat3: .zero)
  /// Declared from the start, so the shader compiles before the first grid exists; its texture is
  /// swapped when the grid changes size.
  private let depth: SKUniform
  private var t = 0.0
  private var last: TimeInterval?

  /// `cloud` is Fog.cloudTexture(Fog.texture), made off the main thread.
  init?(drawn: Drawn, pxPerMetre: Double, cloud: [UInt8]) {
    guard cloud.count == Fog.texture * Fog.texture * 4, let clouds = Self.padded(cloud, Fog.texture) else { return nil }
    self.drawn = drawn
    self.pxPerMetre = pxPerMetre
    let blank = SKTexture(rect: CGRect(x: 0, y: 0, width: 1, height: 1), in: clouds)
    depth = SKUniform(name: "u_depth", texture: blank)
    // Textured, so the shader gets texture coordinates across the sprite.
    node = SKSpriteNode(texture: blank, size: CGSize(width: 1, height: 1))
    node.anchorPoint = CGPoint(x: 0, y: 1)
    node.position = .zero
    // Over the map (tiles, water, tunnel band, vehicles), under the badges and labels.
    node.zPosition = 50
    node.isHidden = true
    shader = SKShader(source: Self.source())
    shader.uniforms = [lighting, size, cells, layer0, layer1, depth, SKUniform(name: "u_cloud", texture: clouds)]
    node.shader = shader
  }

  /// Fit the fog to the camera, and move the clouds on to `now`. With `still` (reduced motion) they
  /// hold where they are; a gap between frames does not jump them.
  func step(_ now: TimeInterval, cam: MapCamera, still: Bool) {
    if let last, !still { t += min(0.1, max(0, now - last)) }
    last = now
    let key = SIMD8<Double>(cam.scale, cam.ox, cam.oy, cam.width, cam.height, 0, 0, 0)
    if key != gridKey {
      gridKey = key
      let g = fogGrid(drawn, scale: cam.scale, ox: cam.ox, oy: cam.oy, width: cam.width, height: cam.height, pxPerMetre: pxPerMetre)
      node.isHidden = !g.any
      if g.any { upload(g) }
      node.size = CGSize(width: cam.width, height: cam.height)
      size.vectorFloat2Value = vector_float2(Float(cam.width), Float(cam.height))
    }
    guard !node.isHidden else { return }
    let centre = cam.toScreen(Pt(x: cam.imageWidth / 2, y: cam.imageHeight / 2))
    let mid = Pt(x: cam.width / 2, y: cam.height / 2)
    for (l, u) in zip(Fog.layers, [layer0, layer1]) {
      let p = Fog.place(l, scale: cam.scale, pxPerMetre: pxPerMetre, centre: centre, mid: mid, t: t)
      u.vectorFloat3Value = vector_float3(Float(p.x), Float(p.y), Float(p.size))
    }
  }

  private func upload(_ g: FogGrid) {
    if grid == nil || gridSize != (g.cols, g.rows) {
      let tex = SKMutableTexture(size: CGSize(width: g.cols, height: g.rows), pixelFormat: Int32(kCVPixelFormatType_32RGBA))
      tex.filteringMode = .linear
      grid = tex
      gridSize = (g.cols, g.rows)
      depth.textureValue = tex
      cells.vectorFloat3Value = vector_float3(Float(g.cols), Float(g.rows), Float(g.cell))
    }
    // @Sendable: SpriteKit may call the block off the main thread, where a block inferred as
    // main-actor isolated would trap. It captures only the grid, a Sendable value.
    grid?.modifyPixelData { @Sendable raw, length in
      // Rows may be padded out to an aligned length.
      let stride = length / g.rows
      guard let p = raw?.assumingMemoryBound(to: UInt8.self), stride >= g.cols * 4 else { return }
      for j in 0..<g.rows {
        for i in 0..<g.cols {
          let d = g.depth[j * g.cols + i]
          let o = j * stride + i * 4
          p[o] = UInt8((Fog.edgeAlpha(d * g.even) * 255).rounded())
          p[o + 1] = UInt8((Fog.cloudAlpha(d) * 255).rounded())
          p[o + 2] = 0
          p[o + 3] = 255
        }
      }
    }
  }

  /// RGBA pixels, top row first, as a texture with colour times alpha, and with a one-texel border
  /// copied from the opposite side, so the shader can read a repeating square with smoothing and no
  /// seam.
  private static func padded(_ rgba: [UInt8], _ n: Int) -> SKTexture? {
    let p = n + 2
    var out = [UInt8](repeating: 0, count: p * p * 4)
    for y in 0..<p {
      for x in 0..<p {
        let sx = (x - 1 + n) % n
        let sy = (y - 1 + n) % n
        // Colour times alpha: a bitmap context holds only that.
        let i = (sy * n + sx) * 4
        let a = Int(rgba[i + 3])
        for c in 0..<3 { out[(y * p + x) * 4 + c] = UInt8((Int(rgba[i + c]) * a + 127) / 255) }
        out[(y * p + x) * 4 + 3] = rgba[i + 3]
      }
    }
    let image = out.withUnsafeMutableBytes { raw in
      CGContext(
        data: raw.baseAddress, width: p, height: p, bitsPerComponent: 8, bytesPerRow: p * 4, space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)?.makeImage()
    }
    guard let image else { return nil }
    let t = SKTexture(cgImage: image)
    t.filteringMode = .linear
    return t
  }

  /// The fragment shader: the page's compositing (EdgeFog.draw) in one pass. Colour times alpha
  /// throughout.
  nonisolated static func source() -> String {
    func f(_ v: Double) -> String { String(format: "%.6f", v) }
    func rgb(_ c: [UInt8]) -> String { "vec3(\(f(Double(c[0]) / 255)), \(f(Double(c[1]) / 255)), \(f(Double(c[2]) / 255)))" }
    let n = Double(Fog.texture)
    return """
      // Where to read a repeating cloud square: inside its one-texel border. Texture rows run down
      // the picture; texture coordinates run up it. (Only main can see the uniforms.)
      vec2 cloudAt(vec2 uv) {
        vec2 w = (fract(uv) * \(f(n)) + 1.0) / \(f(n + 2));
        return vec2(w.x, 1.0 - w.y);
      }
      void main() {
        // This pixel on screen, in points, y down.
        vec2 p = vec2(v_tex_coord.x, 1.0 - v_tex_coord.y) * u_size;
        // The grid point under it, smoothed between: point (i, j) is texel (i, j)'s middle. A
        // mutable texture's first row is at texture coordinate 0, unlike a picture's.
        vec2 g = (p / u_grid.z + 0.5) / u_grid.xy;
        vec4 here = texture2D(u_depth, g);
        float even = here.r;
        float reach = here.g;
        vec4 o = texture2D(u_cloud, cloudAt((p - u_l0.xy) / u_l0.z)) * \(f(Fog.layers[0].alpha));
        vec4 c = texture2D(u_cloud, cloudAt((p - u_l1.xy) / u_l1.z)) * \(f(Fog.layers[1].alpha));
        o = c + o * (1.0 - c.a);
        o *= reach;
        vec3 base = mix(\(rgb(Fog.base)), vec3(40.0, 60.0, 96.0) / 255.0, u_night);
        o = o + vec4(base * even, even) * (1.0 - o.a);
        o.rgb = mix(o.rgb, vec3(52.0, 80.0, 128.0) * (o.a / 255.0), u_night * 0.72);
        gl_FragColor = o;
      }
      """
  }
}
