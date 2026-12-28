import SwiftUI
import UIKit

/// All SF reserves color for the service, including its selected track and
/// card. Cable cars would otherwise share the F streetcar's gold.
struct CityBadge {
  let text, color, textColor: String
  let regional: RegionalBus?

  init(line: String, styles: [String: LineInfo], service: CaltrainService? = nil) {
    regional = RegionalBus(line: line)
    if let regional {
      text = String(line.dropFirst(3))
      color = regional.color
      textColor = "#ffffff"
      return
    }
    let style = styles[line]
    text = line == "Caltrain" ? "CT" + (service?.symbol ?? "") : BadgeShape.bartLabels[line] ?? line
    switch line {
    case "Caltrain":
      color = switch service {
      case .local: "#C82032"
      case .limited: "#B23C18"
      case .express: "#A00F43"
      case nil: "#c21e2d"
      }
      textColor = "#ffffff"
    case "PH", "PM", "CA":
      color = "#794796"
      textColor = "#ffffff"
    default:
      color = style?.color ?? "#005b95"
      textColor = style?.textColor ?? "#ffffff"
    }
  }
}

/// Transparent layer for moving vehicles. Keep the terrain, lines and
/// station labels out of the animation loop, especially at street scale.
final class CityVehicles: UIView {
  typealias Vehicle = CitySnapshot.Vehicle
  private let modes: [String: String]
  private let tracks: [String: [Line]]
  private let styles: [String: LineInfo]
  private var fixes: [Vehicle] = []
  private var movements: [String: CityMotion] = [:]
  private var drawOrder: [Vehicle] = []
  private var camera = CityCamera()
  private var selected: String?
  private var followers: Set<String> = []
  private var time = 0.0
  private var animation: Task<Void, Never>?
  private var hits: [Hit] = []
  private var badges: [String: UIImage] = [:]
  let pulses = CityPulses()
  var modeFilter: String?
  var onlyRegionalBuses = false
  var separateTracks = false
  private var miniature: Bool { camera.scale < 6 }
  var reserved: [CGRect] = []
  var onSelectedPosition: ((CGPoint?) -> Void)?

  private struct Hit {
    let frame: CGRect
    let id: String
    let centre: CGPoint

    init(_ frame: CGRect, _ id: String, centre: CGPoint? = nil) {
      self.frame = frame
      self.id = id
      self.centre = centre ?? CGPoint(x: frame.midX, y: frame.midY)
    }
  }

  private struct Layout {
    let mode: String
    let head: CityPose
    let height, offset, opacity: Double
    let count: Int
    let separateTracks: Bool

    func transform(_ pose: CityPose, camera: CityCamera) -> CGAffineTransform {
      let p = separateTracks ? camera.trackPoint(pose.x, pose.y, mode: mode) : camera.screen(pose.x, pose.y)
      // Separate opposing BART trains sharing one drawn centreline.
      // On Market, also leave space for streetcars and Metro down the middle.
      let extra = separateTracks && offset > 0
        ? CityCamera.marketTaper(pose.x, pose.y, mode: mode) * max(8, camera.scale * 0.25 + 2) : 0
      let shift = offset + extra
      return CGAffineTransform(translationX: p.x - pose.forward.y * shift, y: p.y + pose.forward.x * shift)
        .rotated(by: pose.angle * .pi / 180)
    }

    func car(_ i: Int, motion: CityMotion, camera: CityCamera, clock: Double) -> (CGAffineTransform, Double)? {
      // Caltrain has equal-length cars. BART's intermediate cars are shorter.
      let behind = mode == "train" ? Double(i) * (height + min(5, max(1.5, height * 0.055)))
        : i == 0 ? 0 : height * (0.95 + Double(i - 1) * 0.875)
      guard let pose = motion.pose(at: clock, behind: behind / camera.scale) else { return nil }
      let alpha = opacity * camera.vehicleAlpha(pose)
      guard alpha > 0 else { return nil }
      return (transform(pose, camera: camera), alpha)
    }
  }

  private func layout(_ motion: CityMotion, at clock: Double) -> Layout? {
    let fix = motion.fix
    let mode = fix.isBus ? "bus" : modes[fix.line] ?? "metro"
    if let selected {
      guard selected == fix.key || (followers.contains(fix.key) && fix.opacity(at: time + clock) == 1) else { return nil }
    } else {
      guard modeFilter == nil || modeFilter == mode, !fix.isBus || camera.showBuses || onlyRegionalBuses else { return nil }
    }
    let opacity = fix.opacity(at: time + clock)
    guard opacity > 0, let head = motion.pose(at: clock) else { return nil }
    let bart = mode == "bart"
    let caltrain = mode == "train"
    let height = min(74, max(19, camera.scale * (bart || caltrain ? 1.9 : 2.6)))
    let count = miniature ? 1 : caltrain ? 7 : bart ? 5 : 1
    let reach = height * Double(count) + 30
    guard bounds.insetBy(dx: -reach, dy: -reach).contains(camera.screen(head.x, head.y)) else { return nil }
    return Layout(mode: mode, head: head, height: height,
                  offset: bart && count > 1 && selected == nil ? height * 0.105 + 2 : 0, opacity: opacity, count: count,
                  separateTracks: separateTracks)
  }

  /// Reserve all carriages, including the tail around a bend. Reconsider
  /// names on map updates only, so animation frames do not shuffle them.
  func labelObstacles(avoiding controls: [CGRect] = []) -> [CGRect] {
    let clock = CACurrentMediaTime()
    if miniature { return shields(at: clock, avoiding: controls).map(\.frame) }
    var boxes: [CGRect] = []
    for motion in movements.values {
      guard let layout = layout(motion, at: clock) else { continue }
      let h = layout.height
      let w = max(12, h * (layout.mode == "cable" ? 0.35 : 0.27) + 4)
      let rect = CGRect(x: -w/2, y: -h/2 - 5, width: w, height: h + 7)
      for i in 0..<layout.count {
        guard let (pose, _) = layout.car(i, motion: motion, camera: camera, clock: clock) else { continue }
        boxes.append(rect.applying(pose))
      }
    }
    return boxes
  }

  init(rail: CityRail, bus: CityBus, styles: [String: LineInfo]) {
    self.styles = styles
    modes = Dictionary(rail.routes.map { ($0.line, $0.mode) }, uniquingKeysWith: { a, _ in a })
    let railPaths = rail.routes.map { ($0.line, CityMotion.lines($0.paths)) }
    let busPaths = bus.routes.map { ($0.line, CityMotion.lines($0.paths)) }
    tracks = Dictionary(railPaths + busPaths, uniquingKeysWith: { a, _ in a })
    super.init(frame: .zero)
    isOpaque = false
    backgroundColor = .clear
    isUserInteractionEnabled = false
    contentMode = .redraw
    for name in [UIAccessibility.reduceMotionStatusDidChangeNotification, UIApplication.didBecomeActiveNotification] {
      NotificationCenter.default.addObserver(self, selector: #selector(refreshPulses), name: name, object: nil)
    }
    NotificationCenter.default.addObserver(self, selector: #selector(clearPulses),
                                           name: UIApplication.willResignActiveNotification, object: nil)
  }

  required init?(coder: NSCoder) { nil }

  func hit(at p: CGPoint) -> String? {
    guard camera.containsOnMap(p) else { return nil }
    guard miniature else { return hits.last(where: { $0.frame.contains(p) })?.id }
    // Dots sit closer together than a fingertip, so the nearest one wins.
    // On a tie keep the vehicle painted on top, which comes first.
    func nearest(_ candidates: [Hit]) -> String? {
      candidates.min { hypot($0.centre.x - p.x, $0.centre.y - p.y) < hypot($1.centre.x - p.x, $1.centre.y - p.y) }?.id
    }
    // Padding may overlap another shield, but never let it steal a tap
    // on the ink of that shield or on a neighbouring station name.
    if let id = nearest(hits.filter { $0.frame.contains(p) }) { return id }
    guard !reserved.contains(where: { $0.contains(p) }) else { return nil }
    return nearest(hits.filter {
      $0.frame.insetBy(dx: min(0, ($0.frame.width - 44) / 2), dy: min(0, ($0.frame.height - 44) / 2)).contains(p)
    })
  }

  func update(camera: CityCamera, selected: String?, vehicles: [Vehicle], now: Double, followers: Set<String> = []) {
    self.camera = camera
    let selectionChanged = self.selected != selected || self.followers != followers
    self.selected = selected
    self.followers = followers
    if selectionChanged || fixes != vehicles {
      // Paint the chosen vehicle last, so it owns overlap and hit testing.
      hits.removeAll(keepingCapacity: true)
      if let selected {
        drawOrder = vehicles.filter { followers.contains($0.key) && $0.key != selected }
          + vehicles.filter { $0.key == selected }
      } else {
        let rail = vehicles.filter { !$0.isBus }
        drawOrder = rail.filter { $0.opacity(at: now) == 1 } + rail.filter { $0.opacity(at: now) != 1 }
          + vehicles.filter(\.isBus)
      }
    }
    time = now - CACurrentMediaTime()
    defer { setNeedsDisplay() }
    guard fixes != vehicles else { return }
    let clock = CACurrentMediaTime()
    let reduced = UIAccessibility.isReduceMotionEnabled
    var next: [String: CityMotion] = [:]
    var finish = clock
    for fix in vehicles {
      let motion = CityMotion(fix: fix, last: movements[fix.key], tracks: tracks[fix.line] ?? [],
                              clock: clock, now: now, reduceMotion: reduced)
      finish = max(finish, motion.started + motion.duration)
      next[fix.key] = motion
    }
    movements = next
    fixes = vehicles
    animation?.cancel()
    guard finish > clock else { return }
    animation = Task { [weak self] in
      while !Task.isCancelled, let self, window != nil {
        setNeedsDisplay()
        if CACurrentMediaTime() >= finish { break }
        try? await Task.sleep(for: .milliseconds(40))
      }
    }
  }

  @objc private func refreshPulses() { setNeedsDisplay() }

  @objc private func clearPulses() {
    pulses.update([], clock: 0, now: 0, reduced: false)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      animation?.cancel()
      clearPulses()
    } else {
      setNeedsDisplay()
    }
  }

  private struct BadgeTarget {
    let fix: Vehicle
    var id: String { fix.key }
    let lead, forward: CGPoint
    let length, opacity: Double
    var carriage = false
  }

  override func draw(_ rect: CGRect) {
    guard let ctx = UIGraphicsGetCurrentContext() else { return }
    hits.removeAll(keepingCapacity: true)
    let clock = CACurrentMediaTime()
    let active = window?.windowScene?.activationState == .foregroundActive
    if miniature {
      drawShields(ctx, at: clock, active: active)
      return
    }
    var targets: [BadgeTarget] = []
    var cars: [(String, CGRect)] = []
    var taken = reserved
    var selectedPosition: CGPoint?
    var marks: [CityPulses.Mark] = []
    for fix in drawOrder {
      guard let motion = movements[fix.key], let layout = layout(motion, at: clock) else { continue }
      let head = layout.head, height = layout.height
      let front = layout.transform(head, camera: camera)
      let lead = CGPoint(x: front.tx, y: front.ty)
      let chosen = selected == fix.key
      let opacity = layout.opacity * camera.vehicleAlpha(head)
      if chosen && opacity > 0 && bounds.contains(lead) { selectedPosition = lead }
      if active, chosen, layout.opacity == 1, opacity > 0, bounds.contains(lead) {
        marks.append(.init(id: fix.key, centre: lead, opacity: opacity, reported: fix.time, selectedRadius: height / 2 + 5))
      }
      if opacity > 0 && bounds.contains(lead) {
        targets.append(BadgeTarget(fix: fix, lead: lead, forward: head.forward,
                                   length: height, opacity: opacity))
      }
      for i in (0..<layout.count).reversed() {
        guard let (transform, alpha) = layout.car(i, motion: motion, camera: camera, clock: clock) else { continue }
        let sprite = switch layout.mode {
        case "bus": RegionalBus(line: fix.line)?.sprite ?? "bus"
        case "train": i == 0 || i == layout.count - 1 ? "caltrain" : "caltrain_mid"
        case "bart": i == 0 ? "bart_lead" : "bart_mid"
        case "cable": "cable"
        case "f": "pcc"
        default: "lrv"
        }
        guard let image = UIImage(named: sprite) else { continue }
        let h = sprite == "bart_mid" ? height * 313 / 362 : height
        let w = h * image.size.width / image.size.height
        let frame = CGRect(x: -w/2, y: -h/2, width: w, height: h)
        let car = frame.applying(transform)
        // Try a side badge if the lead car or its badge would be off screen.
        let center = CGPoint(x: transform.tx, y: transform.ty)
        if i > 0, bounds.contains(center) {
          targets.append(BadgeTarget(fix: fix, lead: center,
                                     forward: CGPoint(x: -transform.c, y: -transform.d),
                                     length: h, opacity: alpha, carriage: true))
        }
        cars.append((fix.key, car))
        hits.append(Hit(car.insetBy(dx: -10, dy: -10), fix.key))
        ctx.saveGState()
        ctx.setAlpha(alpha)
        ctx.concatenate(transform)
        let outline = UIBezierPath(roundedRect: frame.insetBy(dx: -1.5, dy: -1.5), cornerRadius: 3)
        (chosen ? CityPulses.gold : .white).setFill()
        outline.fill()
        UIColor(white: 0.08, alpha: 0.85).setStroke()
        outline.lineWidth = 1
        outline.stroke()
        if i == 0 {
          // A small arrow at the nose remains readable without a badge.
          let arrow = UIBezierPath()
          let y = frame.minY - 2
          arrow.move(to: CGPoint(x: -4, y: y))
          arrow.addLine(to: CGPoint(x: 0, y: y - 5))
          arrow.addLine(to: CGPoint(x: 4, y: y))
          arrow.close()
          UIColor.white.setFill()
          arrow.fill()
          arrow.stroke()
        }
        // Only Caltrain artwork points up. Reverse the last cab to face outwards.
        if layout.mode != "train" || (i > 0 && i == layout.count - 1) { ctx.rotate(by: .pi) }
        image.draw(in: frame)
        ctx.restoreGState()
      }
    }
    onSelectedPosition?(selectedPosition)
    pulses.update(marks, clock: clock, now: time + clock, reduced: UIAccessibility.isReduceMotionEnabled)
    var labeled = Set<String>()
    for target in targets where !labeled.contains(target.id) {
      if let box = reserveBadge(target, cars: cars, taken: &taken) {
        labeled.insert(target.id)
        drawBadge(ctx, target, in: box)
      }
    }
  }

  private func drawBadge(_ ctx: CGContext, _ target: BadgeTarget, in box: CGRect) {
    // Tie offset badges to the correct nose, especially when two trains
    // pass in opposite directions or two buses pull up at the same stop.
    let ahead = target.carriage ? 0 : target.length / 2 + 5
    let nose = CGPoint(x: target.lead.x + target.forward.x * ahead, y: target.lead.y + target.forward.y * ahead)
    let points = [nose, CGPoint(x: box.midX, y: box.midY)]
    ctx.saveGState()
    ctx.setAlpha(target.opacity)
    ctx.setStrokeColor(CityPulses.ink.cgColor)
    ctx.setLineWidth(3)
    ctx.strokeLineSegments(between: points)
    ctx.setStrokeColor(UIColor.white.cgColor)
    ctx.setLineWidth(1.5)
    ctx.strokeLineSegments(between: points)
    ctx.restoreGState()
    badgeImage(target.fix, compact: true).draw(in: box, blendMode: .normal, alpha: target.opacity)
    hits.append(Hit(box.insetBy(dx: -3, dy: -3), target.id))
  }

  private func reserveBadge(_ target: BadgeTarget, cars: [(String, CGRect)], taken: inout [CGRect]) -> CGRect? {
    let size = badgeImage(target.fix, compact: true).size
    let width = size.width, height = size.height
    let lead = target.lead, direction = target.forward
    let reach = hypot(direction.x * width, direction.y * height) / 2
    let distance = target.length / 2 + 8 + reach
    let shoulder = target.carriage ? 0 : target.length / 2 + 6
    let offset = max(21, (abs(direction.y) * width + abs(direction.x) * height) / 2 + target.length * 0.13 + 5)
    for (ahead, side) in [(distance, 0.0), (shoulder, offset), (shoulder, -offset)] {
      if target.carriage && side == 0 { continue }
      let box = CGRect(x: lead.x + direction.x * ahead - side * direction.y - width / 2,
                       y: lead.y + direction.y * ahead + side * direction.x - height / 2,
                       width: width, height: height)
      let ink = box.insetBy(dx: 1, dy: 1)
      guard bounds.contains(box), camera.containsOnMap(box.origin),
            camera.containsOnMap(CGPoint(x: box.maxX, y: box.maxY)),
            !taken.contains(where: { $0.intersects(ink) }),
            !cars.contains(where: { $0.0 != target.id && $0.1.intersects(ink) }) else { continue }
      taken.append(box)
      return box
    }
    return nil
  }

  /// The pointer rotates with the train. An offset follower keeps its
  /// original map position as the anchor of a short connecting line.
  private struct Shield {
    let fix: Vehicle
    let image: UIImage
    var body, frame: CGRect
    var pointer: CGAffineTransform
    let opacity: Double
    var tier = CityMarkers.Tier.full
    var anchor: CGPoint? = nil

    mutating func move(by delta: CGPoint) {
      anchor = CGPoint(x: body.midX, y: body.midY)
      body = body.offsetBy(dx: delta.x, dy: delta.y)
      frame = frame.offsetBy(dx: delta.x, dy: delta.y)
      pointer.tx += delta.x
      pointer.ty += delta.y
    }

    /// The smallest marker, for a vehicle with no room for its badge.
    func dot(at centre: CGPoint, image: UIImage) -> Shield {
      let frame = CityMarkers.dotFrame(centre)
      // Keep the heading but not the size of the badge.
      let scale = hypot(pointer.a, pointer.b)
      let turn = CGAffineTransform(a: pointer.a / scale, b: pointer.b / scale, c: pointer.c / scale, d: pointer.d / scale,
                                   tx: centre.x, ty: centre.y)
      return Shield(fix: fix, image: image, body: frame, frame: frame, pointer: turn, opacity: opacity, tier: .dot)
    }
  }

  /// Search short concentric rings, reserving the pointer as well as the
  /// body. A shield shifted into the fog would no longer be tappable.
  private func offset(for frame: CGRect, avoiding taken: [CGRect]) -> CGPoint? {
    func fits(_ box: CGRect) -> Bool {
      let padded = box.insetBy(dx: -4, dy: -3)
      return bounds.contains(box) && camera.containsOnMap(CGPoint(x: box.midX, y: box.midY))
        && !taken.contains { $0.intersects(padded) }
    }
    if fits(frame) { return .zero }
    for ring in 1...3 {
      let r = CGFloat(ring)
      for i in 0..<(8 * ring) {
        let a = CGFloat(i) * .pi / (4 * r)
        let dx = cos(a) * r * (frame.width + 10)
        let dy = sin(a) * r * (frame.height + 10)
        if fits(frame.offsetBy(dx: dx, dy: dy)) { return CGPoint(x: dx, y: dy) }
      }
    }
    return nil
  }

  /// A marker shifted into the fog would no longer be tappable.
  private func onMap(_ box: CGRect) -> Bool {
    camera.containsOnMap(box.origin) && camera.containsOnMap(CGPoint(x: box.maxX, y: box.maxY))
  }

  /// The badge at its reported position, pointing along the track.
  private func badge(_ fix: Vehicle, _ layout: Layout, scale: Double, tier: CityMarkers.Tier = .full) -> Shield {
    let transform = layout.transform(layout.head, camera: camera)
    let image = badgeImage(fix, compact: false)
    let size = image.size
    let body = CGRect(x: transform.tx - size.width * scale / 2, y: transform.ty - size.height * scale / 2,
                      width: size.width * scale, height: size.height * scale)
    let forward = layout.head.forward
    let radius = cornerRadius(layout.mode)
    let edge = radius + (size.width / 2 - radius) * abs(forward.x) + (size.height / 2 - radius) * abs(forward.y)
    let pointer = transform.scaledBy(x: scale, y: scale).translatedBy(x: 0, y: -edge)
    let frame = body.union(CGRect(x: -7, y: -11, width: 14, height: 14).applying(pointer))
    return Shield(fix: fix, image: image, body: body, frame: frame, pointer: pointer,
                  opacity: layout.opacity * camera.vehicleAlpha(layout.head), tier: tier)
  }

  /// Use the same placement for labels, painting, pulse anchors and taps.
  /// Every vehicle on screen gets a marker, down to a dot in a crowd.
  private func shields(at clock: Double, avoiding reserved: [CGRect]) -> [Shield] {
    // The chosen vehicle is last in the sprite paint order. Reserve it
    // first for shields so a close follower never moves the chosen marker.
    let order = selected == nil ? drawOrder : Array(drawOrder.reversed())
    let candidates: [(Vehicle, Layout)] = order.compactMap { fix in
      guard let motion = movements[fix.key], let layout = layout(motion, at: clock) else { return nil }
      let transform = layout.transform(layout.head, camera: camera)
      guard layout.opacity * camera.vehicleAlpha(layout.head) > 0,
            bounds.contains(CGPoint(x: transform.tx, y: transform.ty)) else { return nil }
      return (fix, layout)
    }
    let normalScale = min(1, max(0.82, 0.82 + (camera.scale - 0.7) * 0.45))
    if let selected {
      var taken = reserved
      var placed: [Shield] = []
      var crowded: [(Shield, CGPoint)] = []
      for (fix, layout) in candidates {
        var shield = badge(fix, layout, scale: selected == fix.key ? 1.16 : normalScale)
        if selected != fix.key {
          guard let delta = offset(for: shield.frame, avoiding: taken) else {
            crowded.append((shield, layout.head.forward))
            continue
          }
          if delta != .zero { shield.move(by: delta) }
        }
        taken.append(shield.frame)
        placed.append(shield)
      }
      var dots: [CGPoint] = []
      for (shield, forward) in crowded {
        let centre = CityMarkers.dot(at: CGPoint(x: shield.body.midX, y: shield.body.midY), forward: forward,
                                     bounds: bounds, avoiding: taken, dots: dots) { onMap($0) }
        dots.append(centre)
        placed.append(shield.dot(at: centre, image: dotImage(shield.fix)))
      }
      return placed
    }
    let full = candidates.map { badge($0.0, $0.1, scale: normalScale) }
    let mini = candidates.map { badge($0.0, $0.1, scale: CityMarkers.miniScale, tier: .mini) }
    let items = candidates.indices.map { i in
      CityMarkers.Item(centre: CGPoint(x: full[i].body.midX, y: full[i].body.midY),
                       forward: candidates[i].1.head.forward, isBus: full[i].fix.isBus,
                       full: full[i].frame, mini: mini[i].frame)
    }
    let placements = CityMarkers.place(items, bounds: bounds, blocked: reserved) { onMap($0) }
    return placements.indices.map { i in
      switch placements[i].tier {
      case .full: full[i]
      case .mini: mini[i]
      case .dot: full[i].dot(at: placements[i].centre, image: dotImage(full[i].fix))
      }
    }
  }

  private static let nose: CGPath = {
    let path = CGMutablePath()
    path.move(to: CGPoint(x: -5, y: 1))
    path.addLine(to: CGPoint(x: 0, y: -9))
    path.addLine(to: CGPoint(x: 5, y: 1))
    path.closeSubpath()
    return path
  }()

  private func drawShields(_ ctx: CGContext, at clock: Double, active: Bool) {
    var marks: [CityPulses.Mark] = []
    var selectedPosition: CGPoint?
    let markers = shields(at: clock, avoiding: reserved)
    let visible = markers.filter { $0.tier != .dot }
    let dots = markers.filter { $0.tier == .dot }
    // Paint all connectors underneath the badges, including the primary.
    for shield in visible {
      guard let anchor = shield.anchor else { continue }
      let line = [anchor, CGPoint(x: shield.body.midX, y: shield.body.midY)]
      ctx.saveGState()
      ctx.setAlpha(shield.opacity)
      ctx.setStrokeColor(UIColor.white.cgColor)
      ctx.setLineWidth(3)
      ctx.strokeLineSegments(between: line)
      ctx.setStrokeColor(CityPulses.ink.cgColor)
      ctx.setLineWidth(1.5)
      ctx.strokeLineSegments(between: line)
      ctx.restoreGState()
    }
    for shield in visible {
      let fix = shield.fix
      let centre = CGPoint(x: shield.body.midX, y: shield.body.midY)
      let chosen = selected == fix.key
      if chosen { selectedPosition = centre }
      if active && (chosen || (shield.tier == .full && camera.pulseOpacity > 0)) {
        marks.append(.init(id: fix.key, centre: centre, opacity: shield.opacity * (chosen ? 1 : camera.pulseOpacity),
                           reported: fix.time, selectedRadius: chosen ? 21 : nil))
      }
      ctx.saveGState()
      ctx.concatenate(shield.pointer)
      ctx.setAlpha(shield.opacity)
      ctx.setStrokeColor(CityPulses.ink.cgColor)
      ctx.setFillColor(UIColor.white.cgColor)
      ctx.setLineWidth(4)
      ctx.setLineJoin(.round)
      ctx.addPath(Self.nose)
      ctx.strokePath()
      ctx.addPath(Self.nose)
      ctx.fillPath()
      ctx.restoreGState()
      if chosen && !followers.isEmpty {
        // The selected vehicle stays distinct between pulses, and when
        // Reduce Motion is enabled or its last report is fading.
        let rim = UIBezierPath(roundedRect: shield.body.insetBy(dx: 0.5, dy: 0.5), cornerRadius: shield.body.height / 2)
        CityPulses.gold.setStroke()
        rim.lineWidth = 4
        rim.stroke()
      }
      shield.image.draw(in: shield.body, blendMode: .normal, alpha: shield.opacity)
      hits.append(Hit(shield.frame, fix.key, centre: centre))
    }
    // Dots go over the badges. Paint the first one last, so a fresh train
    // stays on top wherever several have to share one spot.
    for dot in dots.reversed() {
      let size = dot.image.size
      ctx.saveGState()
      ctx.concatenate(dot.pointer)
      dot.image.draw(in: CGRect(x: -size.width / 2, y: -size.height / 2, width: size.width, height: size.height),
                     blendMode: .normal, alpha: dot.opacity)
      ctx.restoreGState()
    }
    // A target smaller than the ink lets the nearer of two touching dots win.
    hits += dots.map { Hit($0.frame.insetBy(dx: 1.5, dy: 1.5), $0.fix.key) }
    onSelectedPosition?(selectedPosition)
    pulses.update(marks, clock: clock, now: time + clock, reduced: UIAccessibility.isReduceMotionEnabled)
  }

  private func cornerRadius(_ mode: String) -> CGFloat {
    switch mode {
    case "bart": 4
    case "cable": 5
    case "bus": 6
    case "f": 9
    default: 12.5
    }
  }

  /// Drawn pointing north, then turned with the vehicle. Trains are round
  /// and buses are square, matching their badges.
  private func dotImage(_ fix: Vehicle) -> UIImage {
    let key = "dot:" + fix.line + (fix.isBus ? ":bus" : "") + (fix.caltrainService?.symbol ?? "")
    if let cached = badges[key] { return cached }
    let color = CityBadge(line: fix.line, styles: styles, service: fix.caltrainService).color
    let side = 22.0, half = CityMarkers.dotSize / 2
    let image = UIGraphicsImageRenderer(size: CGSize(width: side, height: side)).image { context in
      context.cgContext.translateBy(x: side / 2, y: side / 2)
      let nose = UIBezierPath()
      nose.move(to: CGPoint(x: -2.75, y: 0.5 - half))
      nose.addLine(to: CGPoint(x: 0, y: -half - 4))
      nose.addLine(to: CGPoint(x: 2.75, y: 0.5 - half))
      nose.close()
      let rect = CGRect(x: -half, y: -half, width: 2 * half, height: 2 * half)
      let body = fix.isBus ? UIBezierPath(roundedRect: rect, cornerRadius: 2.5) : UIBezierPath(ovalIn: rect)
      // Finish each rim on both shapes before the next one, so the two
      // join into a single teardrop.
      let shapes = [nose, body]
      for (rim, width) in [(CityPulses.ink, 4.0), (UIColor.white, 2.25)] {
        rim.setStroke()
        for shape in shapes {
          shape.lineJoinStyle = .round
          shape.lineWidth = width
          shape.stroke()
        }
      }
      UIColor(Color(hex: color)).setFill()
      for shape in shapes { shape.fill() }
    }
    badges[key] = image
    return image
  }

  private func badgeImage(_ fix: Vehicle, compact: Bool) -> UIImage {
    let line = fix.line
    let service = fix.caltrainService
    let key = (compact ? "small:" : "") + line + (service?.symbol ?? "")
    if let cached = badges[key] { return cached }
    let style = CityBadge(line: line, styles: styles, service: service)
    let icon = style.regional.flatMap { UIImage(named: $0.icon) }
    let inset: CGFloat = icon == nil ? 0 : 20
    let text = style.text as NSString
    let mode = modes[line] ?? "bus"
    let attrs: [NSAttributedString.Key: Any] = [
      .font: UIFont.systemFont(ofSize: text.length == 1 ? 16 : 12, weight: .heavy),
      .foregroundColor: UIColor(Color(hex: style.textColor)),
    ]
    let size = text.size(withAttributes: attrs)
    let width: CGFloat = switch mode {
    case "train": service == nil ? 34 : 40
    case "bart": 24
    case "cable": 30
    case "bus": max(22, ceil(size.width) + 10) + inset
    default: 25
    }
    let rect = CGRect(x: 3, y: 3, width: width, height: 25)
    let scale = compact ? 0.8 : 1.0
    let image = UIGraphicsImageRenderer(size: CGSize(width: (width + 6) * scale, height: 31 * scale)).image { context in
      context.cgContext.scaleBy(x: scale, y: scale)
      let path = UIBezierPath(roundedRect: rect, cornerRadius: cornerRadius(mode))
      CityPulses.ink.setStroke()
      path.lineWidth = 6
      path.stroke()
      UIColor(Color(hex: style.color)).setFill()
      path.fill()
      UIColor.white.setStroke()
      path.lineWidth = 3
      path.stroke()
      icon?.draw(in: CGRect(x: rect.minX + 4, y: rect.midY - 9, width: 18, height: 18))
      text.draw(at: CGPoint(x: rect.midX + (inset - size.width) / 2, y: rect.midY - size.height / 2), withAttributes: attrs)
    }
    badges[key] = image
    return image
  }
}
