// Port of web/src/vehicles/surface-rails.ts. The arch over the bay is a cutaway of
// the Transbay Tube, not a change in level: BART stays underground throughout.
import SpriteKit

struct SurfaceGeometry: Sendable {
  struct Portal {
    var at: Pt
    /// SpriteKit rotation from the local downward axis towards the open track.
    var angle: Double
    var tube: Bool
  }

  struct Lane {
    var line: String
    var runs: [[Pt]]
    var front: Bool
  }

  var portals: [Portal] = []
  var lanes: [Lane] = []

  static let strokeWidth = 11.0
  static let maxScale = 1.6
  static let halfWidth = strokeWidth * maxScale / 2

  /// Only the painted runs need tile copies. Never join them across holes in the art.
  var bodies: [TunnelFade.Body] {
    lanes.flatMap { lane in
      lane.runs.map { TunnelFade.Body(level: .street, pts: $0, half: Self.halfWidth) }
    }
  }

  init(tracks: Tracks, drawn: [ImageRect], mask: OcclusionMask, deck: FourthStreetDeck?) {
    let geo = tracks.geometry
    let m = geo.manifest
    func visible(_ p: Pt) -> Bool { isDrawn(drawn, p) && !mask.hidden(x: p.x, y: p.y, z: 0) }

    // Portal rims must clear the buildings even at overview zoom.
    func clear(_ p: Pt, _ radius: Double) -> Bool {
      let k = mask.scale
      for y in Int(floor((p.y - radius) / k))...Int(floor((p.y + radius) / k)) {
        for x in Int(floor((p.x - radius) / k))...Int(floor((p.x + radius) / k)) {
          if mask.hidden(x: Double(x) * k, y: Double(y) * k, z: 0) { return false }
        }
      }
      return true
    }

    func portal(_ at: Pt, _ towards: Pt, tube: Bool) {
      guard visible(at), !portals.contains(where: { hypot(at.x - $0.at.x, at.y - $0.at.y) < 6 * m.pxPerMetre }) else { return }
      portals.append(Portal(at: at, angle: atan2(towards.x - at.x, towards.y - at.y), tube: tube))
    }

    if let i = geo.staticData.shapes.firstIndex(where: { $0.direction == .outbound && $0.id.hasSuffix(":tube") }) {
      let pts = offsetLine(geo.lines[i], 3).map { enToPx(m, $0) }
      if pts.count > 1 {
        let centre = Track(pts)
        let s = centre.locate(project(m, TunnelFade.bartShore)).s
        // Move bayward until the rim at overview zoom clears the pier.
        for d in stride(from: 24.0, through: 160.0, by: mask.scale) {
          let at = centre.pointAt(s - d)
          if clear(at, 52) {
            portal(at, centre.pointAt(s - d - 50), tube: true)
            break
          }
        }
      }
    }

    for lt in tracks.all where lt.agency == .muni && (lt.line == "N" || lt.line == "J" || lt.line == "T") {
      var runs: [[Pt]] = []
      let track = lt.track
      for (i, st) in lt.stretches.enumerated() where st.level == .street {
        // Lanes blend between levels. Finish the rails at the band endpoint, which may
        // be a few metres from the split in the vehicle track.
        func end(_ s: Double, side: Int) -> Double {
          guard lt.stretches.indices.contains(i + side) else { return s }
          let other = lt.stretches[i + side]
          guard other.level == .metro else { return s }
          // The T first emerges into view on the Brannan side of the I-80 deck.
          if let deck, let span = deck.spans[lt.index], span.split == s {
            let ramp = deck.ramp
            let mouth = span.mouth
            // The left-facing arch extends at most 20 px in front of the opening.
            if lt.direction == .outbound && clear(Pt(x: ramp.x + 30, y: ramp.y), 50) {
              portal(ramp, track.pointAt(mouth - Double(side) * 150), tube: false)
            }
            return mouth
          }
          let mid = offsetLine(geo.lines[other.shapeIndex], lt.direction == .outbound ? 9 : -9)
          guard let point = side == -1 ? mid.last : mid.first else { return s }
          let at = enToPx(m, point)
          if lt.direction == .outbound { portal(at, track.pointAt(s - Double(side) * 150), tube: false) }
          return track.locate(at, from: max(0, s - 120), to: min(track.length, s + 120)).s
        }
        let from = end(track.sAt(st.from), side: -1)
        let to = end(track.sAt(st.to), side: 1)
        let steps = Int(ceil((to - from) / mask.scale))
        guard steps > 0 else { continue }
        var run: [Pt] = []
        for j in 0...steps {
          let pt = track.pointAt(from + (to - from) * (Double(j) / Double(steps)))
          // The same veil as the tunnel band fades the track behind buildings.
          if isDrawn(drawn, pt) {
            run.append(pt)
          } else if !run.isEmpty {
            runs.append(run)
            run = []
          }
        }
        if !run.isEmpty { runs.append(run) }
      }
      // Where both lines share the same tracks at Duboce, show one colour on each.
      lanes.append(Lane(line: lt.line, runs: runs, front: (lt.line == "J" && lt.direction == .outbound) || (lt.line == "N" && lt.direction == .inbound)))
    }
    lanes.sort { !$0.front && $1.front }
  }
}

@MainActor
final class SurfaceRails {
  let node = SKNode()
  private var strokes: [(SKShapeNode, CGFloat)] = []
  private var arches: [SKNode] = []
  private var unit = 1.0

  /// SpriteKit can tear the stroke at redundant joins on long straights. Keep
  /// every sample for the mask, but give the path only the ends and bends.
  static func strokePoints(_ run: [Pt]) -> [Pt] {
    run.indices.compactMap { i in
      let p = run[i]
      guard i > 0, i + 1 < run.count else { return p }
      let a = run[i - 1], b = run[i + 1]
      let dx = p.x - a.x, dy = p.y - a.y
      let ex = b.x - p.x, ey = b.y - p.y
      if dx * ex + dy * ey > 0 && abs(dx * ey - dy * ex) < 1e-7 { return nil }
      return p
    }
  }

  init(_ geometry: SurfaceGeometry) {
    node.name = "surfaceRails"
    node.zPosition = 2.4 // above the tunnel bands, below the building veil
    let both = CGMutablePath()
    let inlays = geometry.lanes.map { lane in
      let path = CGMutablePath()
      for run in lane.runs {
        for (i, p) in Self.strokePoints(run).enumerated() {
          let at = CGPoint(x: p.x, y: -p.y)
          if i == 0 { path.move(to: at) } else { path.addLine(to: at) }
        }
      }
      both.addPath(path)
      return (lane.line, path)
    }

    func stroke(_ path: CGPath, _ hex: UInt32, _ width: CGFloat, _ z: CGFloat) {
      guard !path.isEmpty else { return }
      let rail = SKShapeNode(path: path)
      rail.strokeColor = color(hex)
      rail.lineWidth = width
      rail.lineJoin = .round
      rail.lineCap = .butt
      rail.zPosition = z
      node.addChild(rail)
      strokes.append((rail, width))
    }
    stroke(both, 0x38455b, SurfaceGeometry.strokeWidth, 0)
    stroke(both, 0xebede8, 8, 0.01)
    for (i, inlay) in inlays.enumerated() {
      let tint: UInt32 = switch inlay.0 {
      case "J": 0xee9429
      case "T": 0xbf2b45
      default: 0x12659c
      }
      stroke(inlay.1, tint, 5, 0.02 + CGFloat(i) * 0.001)
    }
    for portal in geometry.portals { addPortal(portal) }
  }

  func layout(scale: Double) {
    let next = max(1, min(SurfaceGeometry.maxScale, 0.32 / scale))
    guard next != unit else { return }
    unit = next
    for (rail, width) in strokes { rail.lineWidth = width * unit }
    for arch in arches { arch.setScale(unit) }
  }

  private func color(_ hex: UInt32) -> UIColor {
    UIColor(red: CGFloat(hex >> 16) / 255, green: CGFloat((hex >> 8) & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1)
  }

  private func addPortal(_ p: SurfaceGeometry.Portal) {
    let mount = SKNode()
    mount.position = CGPoint(x: p.at.x, y: -p.at.y)
    mount.zRotation = p.angle
    mount.zPosition = 2.7 - node.zPosition // portals stay above the veil
    node.addChild(mount)
    if p.tube {
      for y: CGFloat in [39, 77, 115, 153] {
        for (width, hex) in [(5.0, UInt32(0x233e56)), (2.0, UInt32(0xbceaf4))] {
          let sleeve = SKSpriteNode(color: color(hex), size: CGSize(width: 40, height: width))
          sleeve.alpha = 0.67
          sleeve.position.y = -y - width / 2
          sleeve.zPosition = width == 5 ? 0 : 0.01
          mount.addChild(sleeve)
        }
      }
    }
    let arch = SKNode()
    mount.addChild(arch)
    arches.append(arch)
    let path = CGMutablePath()
    path.move(to: CGPoint(x: -23, y: -10))
    path.addCurve(to: CGPoint(x: 23, y: -10), control1: CGPoint(x: -23, y: 26), control2: CGPoint(x: 23, y: 26))
    func rim(_ hex: UInt32, _ width: CGFloat, _ z: CGFloat) -> SKShapeNode {
      let n = SKShapeNode(path: path)
      n.strokeColor = color(hex)
      n.lineWidth = width
      n.zPosition = z
      arch.addChild(n)
      return n
    }
    rim(0x222f43, 11, 0).fillColor = color(0x111b2c)
    _ = rim(p.tube ? 0x73afc6 : 0xa9b3c2, 7, 0.01)
    rim(0xf4fafc, 2, 0.02).position.y = 2
    for x: CGFloat in [-23, 23] {
      let light = SKShapeNode(circleOfRadius: 3.5)
      light.fillColor = color(0xffe28c)
      light.strokeColor = color(0x222f43)
      light.lineWidth = 2
      light.position = CGPoint(x: x, y: -6)
      light.zPosition = 0.03
      arch.addChild(light)
    }
  }
}
