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
  /// When the last glide to a new report ends.
  private var finish = 0.0
  private var markers = CityMarkerMotion()
  private var signs = CitySignMotion()
  private var settling: Bool { miniature ? markers.moving : signs.moving }
  private var hits: [Hit] = []
  private var badges: [String: UIImage] = [:]
  let pulses = CityPulses()
  var modeFilter: String?
  var onlyRegionalBuses = false
  /// Shows streetcars and cable cars however far out the map is.
  var alwaysStreetRail = false
  var separateTracks = false
  private var miniature: Bool { camera.scale < 6 }
  var reserved: [CGRect] = []
  /// Where the selected vehicle is on the map as it glides between reports.
  var onSelectedMove: ((CityPose) -> Void)?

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
      guard modeFilter != nil || !CityRail.isStreetRail(mode) || camera.showStreetRail || alwaysStreetRail else { return nil }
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
    if miniature { return arrange(at: clock, avoiding: controls).map(\.placement.frame) }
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

  func line(of id: String) -> String? { fixes.first { $0.key == id }?.line }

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
    self.finish = finish
    animation?.cancel()
    animation = nil
    if finish > clock { animate() }
  }

  /// Redraw while vehicles glide, and until every marker has settled.
  private func animate() {
    // Hidden it is never drawn, so its markers would never settle.
    guard animation == nil, !isHidden else { return }
    animation = Task { [weak self] in
      while !Task.isCancelled, let self, window != nil {
        setNeedsDisplay()
        if CACurrentMediaTime() >= finish && !settling {
          animation = nil
          break
        }
        try? await Task.sleep(for: .milliseconds(settling ? 20 : 40))
      }
    }
  }

  /// The phone's map of the whole city has marks of its own.
  func show(_ shown: Bool) {
    guard isHidden == shown else { return }
    isHidden = !shown
    pulses.layer.isHidden = !shown
    if shown {
      setNeedsDisplay()
      if finish > CACurrentMediaTime() { animate() }
    } else {
      animation?.cancel()
      animation = nil
      hits.removeAll()
      clearPulses()
    }
  }

  /// A vehicle's marker with its line's name, as this map draws it.
  func marker(_ fix: Vehicle) -> (image: UIImage, size: CGSize) { (largeImage(fix), largeSize(fix)) }

  @objc private func refreshPulses() { setNeedsDisplay() }

  @objc private func clearPulses() {
    pulses.update([], clock: 0, now: 0, reduced: false)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      animation?.cancel()
      animation = nil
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
    /// Which car it is on, counting from the front.
    var car = 0
    var carriage: Bool { car > 0 }
  }

  override func draw(_ rect: CGRect) {
    guard let ctx = UIGraphicsGetCurrentContext() else { return }
    defer { if settling && window != nil { animate() } }
    hits.removeAll(keepingCapacity: true)
    let clock = CACurrentMediaTime()
    let active = window?.windowScene?.activationState == .foregroundActive
    if let selected, let pose = movements[selected]?.pose(at: clock) { onSelectedMove?(pose) }
    if miniature {
      drawShields(ctx, at: clock, active: active)
      return
    }
    var targets: [BadgeTarget] = []
    var cars: [(String, CGRect)] = []
    var heads: [(id: String, at: CGPoint)] = []
    var marks: [CityPulses.Mark] = []
    for fix in drawOrder {
      guard let motion = movements[fix.key], let layout = layout(motion, at: clock) else { continue }
      let head = layout.head, height = layout.height
      let front = layout.transform(head, camera: camera)
      let lead = CGPoint(x: front.tx, y: front.ty)
      heads.append((fix.key, lead))
      let chosen = selected == fix.key
      let opacity = layout.opacity * camera.vehicleAlpha(head)
      if active, chosen, layout.opacity == 1, opacity > 0, bounds.contains(lead) {
        marks.append(.init(id: fix.key, centre: lead, opacity: opacity, reported: fix.time, live: liveSeconds(fix.line), selectedRadius: height / 2 + 5))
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
                                     length: h, opacity: alpha, car: i))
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
    pulses.update(marks, clock: clock, now: time + clock, reduced: UIAccessibility.isReduceMotionEnabled)
    var spots: [CitySignMotion.Spot] = []
    var owners: [BadgeTarget] = []
    for target in targets {
      guard let head = heads.first(where: { $0.id == target.id })?.at else { continue }
      for (side, frame) in badgeFrames(target).enumerated() where bounds.contains(frame) && onMap(frame) {
        spots.append(.init(id: target.id, key: target.car * 3 + side, frame: frame, head: head, isBus: target.fix.isBus))
        owners.append(target)
      }
    }
    let badges = signs.step(spots, heads: heads, at: clock, scale: camera.scale,
                            reduced: UIAccessibility.isReduceMotionEnabled) { frame, id in
      !reserved.contains { $0.intersects(frame) } && !cars.contains { $0.0 != id && $0.1.intersects(frame) }
    }
    for badge in badges {
      if let spot = badge.spot {
        drawBadge(ctx, owners[spot], at: badge.centre, alpha: badge.opacity, tied: true)
        hits.append(Hit(spots[spot].frame.insetBy(dx: -3, dy: -3), badge.id))
      } else if let target = targets.first(where: { $0.id == badge.id }) {
        // Its place is gone, and so is the car end that it was tied to.
        drawBadge(ctx, target, at: badge.centre, alpha: badge.opacity, tied: false)
      }
    }
  }

  private func drawBadge(_ ctx: CGContext, _ target: BadgeTarget, at centre: CGPoint, alpha: Double, tied: Bool) {
    let opacity = target.opacity * alpha
    if tied {
      // Tie offset badges to the correct nose, especially when two trains
      // pass in opposite directions or two buses pull up at the same stop.
      let ahead = target.carriage ? 0 : target.length / 2 + 5
      let nose = CGPoint(x: target.lead.x + target.forward.x * ahead, y: target.lead.y + target.forward.y * ahead)
      let points = [nose, centre]
      ctx.saveGState()
      ctx.setAlpha(opacity)
      ctx.setStrokeColor(CityPulses.ink.cgColor)
      ctx.setLineWidth(3)
      ctx.strokeLineSegments(between: points)
      ctx.setStrokeColor(UIColor.white.cgColor)
      ctx.setLineWidth(1.5)
      ctx.strokeLineSegments(between: points)
      ctx.restoreGState()
    }
    ctx.saveGState()
    ctx.translateBy(x: centre.x, y: centre.y)
    ctx.scaleBy(x: Self.signScale, y: Self.signScale)
    Self.draw(largeImage(target.fix), alpha: opacity)
    ctx.restoreGState()
  }

  /// Ahead of the nose, then on either side. A carriage has only its sides.
  private func badgeFrames(_ target: BadgeTarget) -> [CGRect] {
    let mark = largeSize(target.fix)
    let width = (mark.width + 2 * CityMarks.largeEdge) * Self.signScale, height = (mark.height + 2 * CityMarks.largeEdge) * Self.signScale
    let lead = target.lead, direction = target.forward
    let reach = hypot(direction.x * width, direction.y * height) / 2
    let distance = target.length / 2 + 8 + reach
    let shoulder = target.carriage ? 0 : target.length / 2 + 6
    let offset = max(21, (abs(direction.y) * width + abs(direction.x) * height) / 2 + target.length * 0.13 + 5)
    let places: [(Double, Double)] = target.carriage ? [(shoulder, offset), (shoulder, -offset)]
      : [(distance, 0.0), (shoulder, offset), (shoulder, -offset)]
    return places.map { ahead, side in
      CGRect(x: lead.x + direction.x * ahead - side * direction.y - width / 2,
             y: lead.y + direction.y * ahead + side * direction.x - height / 2,
             width: width, height: height)
    }
  }

  /// The arrowhead goes round the outline as the train turns. An offset follower keeps its
  /// original map position as the anchor of a short connecting line.
  private struct Shield {
    let fix: Vehicle
    let mode: String
    /// The shape with its white edge, and the room it needs with its arrowhead.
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
  }

  /// Search short concentric rings, reserving the pointer as well as the
  /// body. A shield shifted into the fog would no longer be tappable. One that
  /// has a place keeps it until something is in the way, and goes back to the
  /// line only once there is room to spare.
  private func offset(for frame: CGRect, held: CityMarkers.Hold?, avoiding taken: [CGRect]) -> CGPoint? {
    func fits(_ box: CGRect, room: Double = 0) -> Bool {
      let padded = box.insetBy(dx: -4 - room, dy: -3 - room)
      return bounds.contains(box) && camera.containsOnMap(CGPoint(x: box.midX, y: box.midY))
        && !taken.contains { $0.intersects(padded) }
    }
    if let held, held.tier != .dot {
      if held.offset != .zero && fits(frame, room: 4) { return .zero }
      let box = frame.offsetBy(dx: held.offset.x, dy: held.offset.y)
      if bounds.contains(box), camera.containsOnMap(CGPoint(x: box.midX, y: box.midY)),
         !taken.contains(where: { $0.intersects(box) }) { return held.offset }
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

  private struct HeadKey: Hashable { let mode: String, width: Double, degrees: Int }
  private var headBases: [HeadKey: Double] = [:]
  /// `CityMarks.base` to the nearest degree, worked out once for each.
  private func headBase(_ mode: String, _ size: CGSize, _ angle: Double) -> Double {
    let degrees = Int((angle * 180 / .pi).rounded()), key = HeadKey(mode: mode, width: size.width, degrees: degrees)
    if let known = headBases[key] { return known }
    let base = CityMarks.base(mode, size, Double(degrees) * .pi / 180)
    headBases[key] = base
    return base
  }

  /// The marker at its reported position, pointing along the track.
  private func badge(_ fix: Vehicle, _ layout: Layout, scale: Double, tier: CityMarkers.Tier = .full) -> Shield {
    let transform = layout.transform(layout.head, camera: camera)
    let mark = largeSize(fix)
    let width = (mark.width + 2 * CityMarks.largeEdge) * scale, height = (mark.height + 2 * CityMarks.largeEdge) * scale
    let body = CGRect(x: transform.tx - width / 2, y: transform.ty - height / 2, width: width, height: height)
    let spare = (CityMarks.margin - CityMarks.largeEdge) * scale, room = body.insetBy(dx: -spare, dy: -spare)
    let base = headBase(layout.mode, mark, atan2(transform.b, transform.a))
    let pointer = transform.scaledBy(x: scale, y: scale).translatedBy(x: 0, y: -base)
    return Shield(fix: fix, mode: layout.mode, body: body, frame: room.union(CityMarks.headBox.applying(pointer)), pointer: pointer,
                  opacity: layout.opacity * camera.vehicleAlpha(layout.head), tier: tier)
  }

  /// Where the layout puts a vehicle's marker, before any easing.
  private struct Marked {
    let fix: Vehicle
    let layout: Layout
    let centre: CGPoint
    /// The scale of its full badge.
    let scale: Double
    let placement: CityMarkers.Placement
  }

  /// Use the same placement for labels, painting, pulse anchors and taps.
  /// Every vehicle on screen gets a marker, down to a dot in a crowd.
  private func arrange(at clock: Double, avoiding reserved: [CGRect]) -> [Marked] {
    // Another line or selection is another map. Start it in its own layout.
    markers.show("\(selected ?? "") \(modeFilter ?? "")", scale: camera.scale,
                 reduced: UIAccessibility.isReduceMotionEnabled)
    let normalScale = min(1, max(0.82, 0.82 + (camera.scale - 0.7) * 0.45))
    // The chosen vehicle is last in the sprite paint order. Reserve it
    // first for shields so a close follower never moves the chosen marker.
    let order = selected == nil ? drawOrder : Array(drawOrder.reversed())
    let candidates: [(fix: Vehicle, layout: Layout)] = order.compactMap { fix in
      guard let motion = movements[fix.key], let layout = layout(motion, at: clock) else { return nil }
      let transform = layout.transform(layout.head, camera: camera)
      guard layout.opacity * camera.vehicleAlpha(layout.head) > 0,
            bounds.contains(CGPoint(x: transform.tx, y: transform.ty)) else { return nil }
      return (fix, layout)
    }
    let full = candidates.map { badge($0.fix, $0.layout, scale: selected == $0.fix.key ? 1.16 : normalScale) }
    let items = candidates.indices.map { i in
      let (fix, layout) = candidates[i]
      return CityMarkers.Item(centre: CGPoint(x: full[i].body.midX, y: full[i].body.midY),
                              forward: layout.head.forward, isBus: fix.isBus, full: full[i].frame, small: CityMarks.smallBox(layout.mode),
                              priority: (fix.isBus ? 2 : 0) + (layout.opacity < 1 ? 1 : 0),
                              held: markers.held(fix.key, at: clock, scale: camera.scale))
    }
    let placements: [CityMarkers.Placement]
    if let selected {
      placements = placeFollowers(items, first: candidates.first?.fix.key == selected, avoiding: reserved)
    } else {
      placements = CityMarkers.place(items, bounds: bounds, blocked: reserved) { onMap($0) }
    }
    return candidates.indices.map { i in
      Marked(fix: candidates[i].fix, layout: candidates[i].layout, centre: items[i].centre,
             scale: selected == candidates[i].fix.key ? 1.16 : normalScale, placement: placements[i])
    }
  }

  /// The chosen vehicle, if it is on screen, stays in place. The ones behind
  /// it keep their full badges beside the line for as long as there is room.
  private func placeFollowers(_ items: [CityMarkers.Item], first chosen: Bool, avoiding reserved: [CGRect]) -> [CityMarkers.Placement] {
    var taken = reserved
    var placed = [CityMarkers.Placement?](repeating: nil, count: items.count)
    var waiting = Set<Int>()
    for (i, item) in items.enumerated() {
      var delta = CGPoint.zero
      if !chosen || i > 0 {
        if let held = item.held, held.tier == .dot {
          // Without a place it stays in line, instead of starting its wait over.
          waiting.insert(i)
          if !held.ready { continue }
        }
        guard let free = offset(for: item.full, held: item.held, avoiding: taken) else { continue }
        delta = free
      }
      let frame = item.full.offsetBy(dx: delta.x, dy: delta.y)
      taken.append(frame)
      let centre = CGPoint(x: item.centre.x + delta.x, y: item.centre.y + delta.y)
      placed[i] = CityMarkers.Placement(tier: .full, centre: centre, frame: frame)
    }
    let rest = items.indices.filter { placed[$0] == nil }
    let dots = CityMarkers.dots(rest.map { items[$0] }, bounds: bounds, avoiding: taken) { onMap($0) }
    for (i, centre) in zip(rest, dots) {
      placed[i] = CityMarkers.Placement(tier: .dot, centre: centre, frame: CityMarkers.dotFrame(centre, items[i].small), wants: waiting.contains(i))
    }
    return placed.compactMap { $0 }
  }

  /// The marker as it is drawn now, on its way to where the layout wants it.
  private func shield(_ mark: Marked, _ drawn: CityMarkerMotion.Drawn) -> Shield {
    var shield = badge(mark.fix, mark.layout, scale: drawn.scale, tier: mark.placement.tier)
    let delta = CGPoint(x: drawn.centre.x - mark.centre.x, y: drawn.centre.y - mark.centre.y)
    if delta != .zero {
      shield.move(by: delta)
      if selected == nil { shield.anchor = nil }
    }
    return shield
  }

  private static let signScale = 0.8

  private func drawShields(_ ctx: CGContext, at clock: Double, active: Bool) {
    var marks: [CityPulses.Mark] = []
    let arranged = arrange(at: clock, avoiding: reserved)
    let items = arranged.map {
      CityMarkerMotion.Item(id: $0.fix.key, centre: $0.centre, world: CGPoint(x: $0.layout.head.x, y: $0.layout.head.y),
                            full: $0.scale, placement: $0.placement)
    }
    let drawn = markers.step(items, at: clock, scale: camera.scale, reduced: UIAccessibility.isReduceMotionEnabled)
    let shields = zip(arranged, drawn).map { (shield: shield($0, $1), size: $1.scale, full: $0.scale) }
    // The small marker fades in over the large one as it shrinks away, so one
    // of the two is always solid.
    let visible = shields.filter { $0.size > CityMarkerMotion.dotScale }
    let dots = shields.filter { $0.size < CityMarkerMotion.fullOnly }
    // Paint all connectors underneath the badges, including the primary.
    for (shield, _, _) in visible where shield.tier != .dot {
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
    for (shield, size, full) in visible {
      let fix = shield.fix
      let alpha = shield.opacity * min(1, (size - CityMarkerMotion.dotScale) / 0.12)
      // Rings mark the full badges, and grow faint as one shrinks.
      let ring = min(1, max(0, (size - CityMarkerMotion.dotScale) / (full - CityMarkerMotion.dotScale)))
      let centre = CGPoint(x: shield.body.midX, y: shield.body.midY)
      let chosen = selected == fix.key
      if active && (chosen || (ring > 0 && camera.pulseOpacity > 0)) {
        marks.append(.init(id: fix.key, centre: centre, opacity: shield.opacity * (chosen ? 1 : ring * camera.pulseOpacity),
                           reported: fix.time, live: liveSeconds(fix.line), selectedRadius: chosen ? 21 : nil))
      }
      ctx.saveGState()
      ctx.translateBy(x: centre.x, y: centre.y)
      ctx.scaleBy(x: size, y: size)
      if chosen && !followers.isEmpty {
        // The selected vehicle stays distinct between pulses, and when
        // Reduce Motion is enabled or its last report is fading.
        ctx.addPath(CityMarks.outline(shield.mode, largeSize(fix), grown: CityMarks.largeEdge + 2.5))
        ctx.setFillColor(CityPulses.gold.cgColor)
        ctx.fillPath()
      }
      ctx.restoreGState()
      ctx.saveGState()
      ctx.concatenate(shield.pointer)
      Self.draw(headImage(fix), alpha: alpha)
      ctx.restoreGState()
      ctx.saveGState()
      ctx.translateBy(x: centre.x, y: centre.y)
      ctx.scaleBy(x: size, y: size)
      Self.draw(largeImage(fix), alpha: alpha)
      ctx.restoreGState()
      if size > CityMarkerMotion.tapsAsDot { hits.append(Hit(shield.frame, fix.key, centre: centre)) }
    }
    // Dots go over the badges. Paint the first one last, so a fresh train
    // stays on top wherever several have to share one spot.
    for (shield, size, _) in dots.reversed() {
      let image = smallImage(shield.fix, shield.mode, turned: atan2(shield.pointer.b, shield.pointer.a))
      let side = image.size
      image.draw(in: CGRect(x: shield.body.midX - side.width / 2, y: shield.body.midY - side.height / 2, width: side.width, height: side.height),
                 blendMode: .normal, alpha: shield.opacity * min(1, (CityMarkerMotion.fullOnly - size) / 0.12))
    }
    // A target smaller than the ink lets the nearer of two touching dots win.
    hits += dots.filter { $0.size <= CityMarkerMotion.tapsAsDot }.map {
      let centre = CGPoint(x: $0.shield.body.midX, y: $0.shield.body.midY)
      return Hit(CityMarkers.dotFrame(centre, CGSize(width: 6, height: 6)), $0.shield.fix.key)
    }
    pulses.update(marks, clock: clock, now: time + clock, reduced: UIAccessibility.isReduceMotionEnabled)
  }

  /// Draws a marker's image with its middle on the origin.
  private static func draw(_ image: UIImage, alpha: Double) {
    image.draw(at: CGPoint(x: -image.size.width / 2, y: -image.size.height / 2), blendMode: .normal, alpha: alpha)
  }

  private func cached(_ key: String, _ size: CGSize, _ paint: (CGContext) -> Void) -> UIImage {
    if let image = badges[key] { return image }
    let image = UIGraphicsImageRenderer(size: size).image { context in
      context.cgContext.translateBy(x: size.width / 2, y: size.height / 2)
      paint(context.cgContext)
    }
    badges[key] = image
    return image
  }

  /// The outline in its line's color, with a white edge and a hard shadow.
  private static func paint(_ ctx: CGContext, _ mode: String, _ size: CGSize, edge: Double, color: UIColor) {
    ctx.saveGState()
    ctx.translateBy(x: 0, y: CityMarks.shadow)
    ctx.addPath(CityMarks.outline(mode, size, grown: edge + CityMarks.shadow))
    ctx.setFillColor(shade.cgColor)
    ctx.fillPath()
    ctx.restoreGState()
    for (grown, fill) in [(edge, UIColor.white), (0, color)] {
      ctx.addPath(CityMarks.outline(mode, size, grown: grown))
      ctx.setFillColor(fill.cgColor)
      ctx.fillPath()
    }
  }

  private static let shade = UIColor(red: 6 / 255, green: 14 / 255, blue: 32 / 255, alpha: 0.4)

  private func style(_ fix: Vehicle) -> CityBadge { CityBadge(line: fix.line, styles: styles, service: fix.caltrainService) }

  private func mode(_ fix: Vehicle) -> String { fix.isBus ? "bus" : modes[fix.line] ?? "metro" }

  private func key(_ fix: Vehicle) -> String { fix.line + (fix.isBus ? ":bus" : "") + (fix.caltrainService?.symbol ?? "") }

  /// The small marker. The shape stays upright and only the arrow in it turns, in steps of ten degrees.
  private func smallImage(_ fix: Vehicle, _ mode: String, turned: Double) -> UIImage {
    let step = Int((turned / (.pi / 18)).rounded() + 36) % 36
    return cached("dot:\(step):" + key(fix), CGSize(width: 26, height: 26)) { ctx in
      let style = style(fix)
      Self.paint(ctx, mode, CityMarks.small(mode), edge: CityMarks.smallEdge, color: UIColor(Color(hex: style.color)))
      ctx.rotate(by: Double(step) * .pi / 18)
      ctx.addPath(CityMarks.arrow)
      ctx.setFillColor(UIColor(Color(hex: style.textColor)).cgColor)
      ctx.fillPath()
    }
  }

  /// The arrowhead of a large marker, pointing up from the middle.
  private func headImage(_ fix: Vehicle) -> UIImage {
    cached("head:" + key(fix), CGSize(width: 20, height: 20)) { ctx in
      let color = UIColor(Color(hex: style(fix).color))
      ctx.setLineJoin(.round)
      for (width, stroke) in [(6.5, Self.shade), (5, .white), (1.6, color)] {
        ctx.addPath(CityMarks.head)
        ctx.setLineWidth(width)
        ctx.setStrokeColor(stroke.cgColor)
        ctx.strokePath()
      }
      ctx.addPath(CityMarks.head)
      ctx.setFillColor(color.cgColor)
      ctx.fillPath()
    }
  }

  private var sizes: [String: CGSize] = [:]

  private func largeSize(_ fix: Vehicle) -> CGSize {
    let key = key(fix)
    if let size = sizes[key] { return size }
    let style = style(fix), mode = mode(fix)
    let width = switch mode {
    case "train": fix.caltrainService == nil ? 34.0 : 40
    default: max(22, ceil((style.text as NSString).size(withAttributes: letters(style)).width) + 10) + (style.regional == nil ? 0 : 20)
    }
    let size = CityMarks.large(mode, width: width)
    sizes[key] = size
    return size
  }

  private func letters(_ style: CityBadge) -> [NSAttributedString.Key: Any] {
    [.font: UIFont.systemFont(ofSize: style.text.count == 1 ? 16 : 12, weight: .heavy),
     .foregroundColor: UIColor(Color(hex: style.textColor))]
  }

  /// The large marker without its arrowhead, also the route sign beside a vehicle at street zoom.
  private func largeImage(_ fix: Vehicle) -> UIImage {
    let mark = largeSize(fix)
    return cached("large:" + key(fix), CGSize(width: mark.width + 8, height: mark.height + 8)) { ctx in
      let style = style(fix), mode = mode(fix)
      Self.paint(ctx, mode, mark, edge: CityMarks.largeEdge, color: UIColor(Color(hex: style.color)))
      let icon = style.regional.flatMap { UIImage(named: $0.icon) }
      icon?.draw(in: CGRect(x: -mark.width / 2 + 4, y: -9, width: 18, height: 18))
      let text = style.text as NSString, attributes = letters(style), size = text.size(withAttributes: attributes)
      text.draw(at: CGPoint(x: ((icon == nil ? 0 : 20) - size.width) / 2, y: (mode == "cable" ? 1 : 0) - size.height / 2),
                withAttributes: attributes)
    }
  }
}
