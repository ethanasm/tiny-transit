import SwiftUI
import UIKit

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
  private var time = 0.0
  private var animation: Task<Void, Never>?
  private var hits: [(CGRect, String)] = []
  private var badges: [String: UIImage] = [:]
  private var icons: [String: UIImage] = [:]
  let pulses = CityPulses()
  // Leave room for the white rim outside the dark body outline.
  private let iconPadding = 3.0
  private var miniature: Bool { camera.scale < 6 }
  var reserved: [CGRect] = []
  var onSelectedPosition: ((CGPoint?) -> Void)?

  private struct Layout {
    let mode: String
    let head: CityPose
    let height, offset, opacity: Double
    let count: Int

    func transform(_ pose: CityPose, camera: CityCamera) -> CGAffineTransform {
      let p = camera.screen(pose.x, pose.y)
      // Separate opposing BART trains sharing one drawn centreline.
      return CGAffineTransform(translationX: p.x - pose.forward.y * offset, y: p.y + pose.forward.x * offset)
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
    guard !fix.isBus || camera.showBuses || selected == fix.key, let head = motion.pose(at: clock) else { return nil }
    let opacity = fix.opacity(at: time + clock)
    guard opacity > 0 else { return nil }
    let mode = fix.isBus ? "bus" : modes[fix.line] ?? "metro"
    let bart = mode == "bart"
    let caltrain = mode == "train"
    let height = miniature ? iconImage(mode: mode, lead: true).size.height - 2 * iconPadding
      : min(74, max(19, camera.scale * (bart || caltrain ? 1.9 : 2.6)))
    // Illustrative consists at street and neighbourhood scales, one icon at city scale.
    let count = camera.showBuses ? (caltrain ? 7 : bart ? 5 : 1) : 1
    let reach = height * Double(count) + 30
    guard bounds.insetBy(dx: -reach, dy: -reach).contains(camera.screen(head.x, head.y)) else { return nil }
    return Layout(mode: mode, head: head, height: height,
                  offset: bart && count > 1 ? height * 0.105 + 2 : 0, opacity: opacity, count: count)
  }

  /// Reserve all carriages, including the tail around a bend. Reconsider
  /// names on map updates only, so animation frames do not shuffle them.
  func labelObstacles() -> [CGRect] {
    let clock = CACurrentMediaTime()
    var boxes: [CGRect] = []
    for motion in movements.values {
      guard let layout = layout(motion, at: clock) else { continue }
      if !camera.showBuses && motion.fix.key == selected {
        // Keep a pocket beside the selected pin for its route badge even
        // when several major stations would otherwise surround it at Fit.
        let p = camera.screen(layout.head.x, layout.head.y)
        boxes.append(CGRect(x: p.x - 32, y: p.y - 32, width: 64, height: 64))
        continue
      }
      if !camera.showBuses {
        boxes.append(overviewFrame(layout))
        continue
      }
      let h = layout.height
      let w = miniature ? (motion.fix.key == selected ? 21.0 : 14.0) : max(12, h * (layout.mode == "cable" ? 0.35 : 0.27) + 4)
      let rect = CGRect(x: -w/2, y: -h/2 - 5, width: w, height: h + 7)
      for i in 0..<layout.count {
        guard let (pose, _) = layout.car(i, motion: motion, camera: camera, clock: clock) else { continue }
        boxes.append(rect.applying(pose))
      }
    }
    return boxes
  }

  // Use the same rotated silhouette, including its outline, when laying
  // out the labels and when checking for collisions with the selected pin.
  private func overviewFrame(_ layout: Layout) -> CGRect {
    let size = iconImage(mode: layout.mode, lead: true).size
    return CGRect(x: -size.width / 2, y: -size.height / 2, width: size.width, height: size.height)
      .applying(layout.transform(layout.head, camera: camera))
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
    return hits.reversed().first { $0.0.contains(p) }?.1
  }

  func update(camera: CityCamera, selected: String?, vehicles: [Vehicle], now: Double) {
    self.camera = camera
    self.selected = selected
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
    // Badges are placed in priority order. Rail gets first choice.
    drawOrder = vehicles.filter { !$0.isBus } + vehicles.filter(\.isBus)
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
    let id, line: String
    let lead, forward: CGPoint
    let length, opacity: Double
  }

  override func draw(_ rect: CGRect) {
    guard let ctx = UIGraphicsGetCurrentContext() else { return }
    hits.removeAll(keepingCapacity: true)
    let clock = CACurrentMediaTime()
    var targets: [BadgeTarget] = []
    var pinBadge: (BadgeTarget, CGRect)?
    var overviewCars: [(String, CGRect)] = []
    var taken = reserved
    let active = window?.windowScene?.activationState == .foregroundActive
    var pin: (centre: CGPoint, alpha: Double, id: String)?
    var selectedPosition: CGPoint?
    var marks: [CityPulses.Mark] = []
    // At Fit, reserve the selected badge before drawing nearby cars. A
    // downtown group can otherwise block every side of the gold pin.
    var order = drawOrder
    if !camera.showBuses, let selected, let index = order.firstIndex(where: { $0.key == selected }) {
      let chosen = order.remove(at: index)
      order.insert(chosen, at: 0)
    }
    for fix in order {
      guard let motion = movements[fix.key], let layout = layout(motion, at: clock) else { continue }
      let head = layout.head, height = layout.height
      let front = layout.transform(head, camera: camera)
      let lead = CGPoint(x: front.tx, y: front.ty)
      let chosen = selected == fix.key
      let opacity = layout.opacity * camera.vehicleAlpha(head)
      if chosen && opacity > 0 && bounds.contains(lead) { selectedPosition = lead }
      if !camera.showBuses && !chosen {
        let icon = overviewFrame(layout)
        if taken.contains(where: { $0.intersects(icon) }) { continue }
      }
      if chosen && opacity > 0 && miniature {
        pin = (lead, opacity, fix.key)
        if camera.showBuses {
          taken.append(CGRect(x: lead.x - 11, y: lead.y - 11, width: 22, height: 22))
        }
      }
      if active, layout.opacity == 1, opacity > 0, bounds.contains(lead), chosen || !camera.showBuses {
        let radius = miniature ? 9 : height / 2 + 5
        marks.append(.init(id: fix.key, centre: lead, opacity: chosen ? opacity : opacity * camera.pulseOpacity,
                           reported: fix.time, selectedRadius: chosen ? radius : nil))
      }
      if opacity > 0 && (camera.showBuses || bounds.contains(lead)) {
        let target = BadgeTarget(id: fix.key, line: fix.line, lead: lead, forward: head.forward,
                                 length: chosen && !camera.showBuses ? 16 : height, opacity: opacity)
        if chosen && !camera.showBuses {
          if let box = reserveBadge(target, cars: [], taken: &taken) {
            pinBadge = (target, box)
          }
          taken.append(CGRect(x: lead.x - 11, y: lead.y - 11, width: 22, height: 22))
        } else {
          targets.append(target)
        }
      }
      if chosen && !camera.showBuses { continue } // Keep the route badge beside the pin.
      for i in (0..<layout.count).reversed() {
        guard let (transform, alpha) = layout.car(i, motion: motion, camera: camera, clock: clock) else { continue }
        if miniature {
          let icon = iconImage(mode: layout.mode, lead: i == 0)
          let frame = CGRect(x: -icon.size.width / 2, y: -icon.size.height / 2, width: icon.size.width, height: icon.size.height)
          let box = frame.applying(transform)
          if !camera.showBuses { overviewCars.append((fix.key, box)) }
          hits.append((box.insetBy(dx: -9, dy: -9), fix.key))
          ctx.saveGState()
          ctx.concatenate(transform)
          icon.draw(in: frame, blendMode: .normal, alpha: alpha)
          ctx.restoreGState()
          continue
        }
        let sprite = switch layout.mode {
        case "bus": "bus"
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
        hits.append((frame.applying(transform).insetBy(dx: -10, dy: -10), fix.key))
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
    for target in targets {
      if let box = reserveBadge(target, cars: overviewCars, taken: &taken) {
        drawBadge(target, in: box)
      }
    }
    // Reserve the selected badge first, but give its taps priority over
    // the extra touch padding around a neighbouring car.
    if let (target, box) = pinBadge { drawBadge(target, in: box) }
    // Draw and hit-test the pin last, even over a nearby vehicle or badge.
    if let pin {
      ctx.saveGState()
      ctx.translateBy(x: pin.centre.x, y: pin.centre.y)
      ctx.setAlpha(pin.alpha)
      let dot = CGRect(x: -7, y: -7, width: 14, height: 14)
      ctx.setFillColor(CityPulses.gold.cgColor)
      ctx.fillEllipse(in: dot)
      ctx.setStrokeColor(CityPulses.ink.cgColor)
      ctx.setLineWidth(2)
      ctx.strokeEllipse(in: dot)
      ctx.setFillColor(UIColor.white.cgColor)
      ctx.fillEllipse(in: CGRect(x: -2.5, y: -2.5, width: 5, height: 5))
      ctx.restoreGState()
      hits.append((CGRect(x: pin.centre.x - 16, y: pin.centre.y - 16, width: 32, height: 32), pin.id))
    }
  }

  private func drawBadge(_ target: BadgeTarget, in box: CGRect) {
    badgeImage(target.line).draw(in: box, blendMode: .normal, alpha: target.opacity)
    hits.append((box.insetBy(dx: -3, dy: -3), target.id))
  }

  private func reserveBadge(_ target: BadgeTarget, cars: [(String, CGRect)], taken: inout [CGRect]) -> CGRect? {
    let overview = !camera.showBuses
    let scale = overview ? 0.85 : 1.0
    let badge = badgeImage(target.line)
    let width = badge.size.width * scale, height = badge.size.height * scale
    let lead = target.lead, direction = target.forward
    let reach = hypot(direction.x * width, direction.y * height) / 2
    let gap = overview ? (target.id == selected ? 3.0 : 2.0) : 8.0
    let distance = target.length / 2 + gap + reach
    let dx = overview ? max(18, width / 2 + 8) : width + 3
    let dy = overview ? max(18, height / 2 + 8) : height + 3
    let shoulder = overview ? target.length / 2 : distance
    var options = [(distance, 0.0), (shoulder, 1.0), (shoulder, -1.0)]
    if overview {
      // At the edge of the map, the nose can point into the fog.
      options += [(-shoulder, 1), (-shoulder, -1), (-distance, 0)]
    }
    for (ahead, side) in options {
      let box = CGRect(x: lead.x + direction.x * ahead - side * direction.y * dx - width / 2,
                       y: lead.y + direction.y * ahead + side * direction.x * dy - height / 2,
                       width: width, height: height)
      let ink = box.insetBy(dx: 2 * scale, dy: 2 * scale)
      guard bounds.contains(box), camera.containsOnMap(box.origin),
            camera.containsOnMap(CGPoint(x: box.maxX, y: box.maxY)),
            !taken.contains(where: { $0.intersects(ink) }),
            !cars.contains(where: { $0.0 != target.id && $0.1.intersects(ink) }) else { continue }
      taken.append(box)
      return box
    }
    return nil
  }

  /// Cache small, north-facing glyphs in two fixed sizes. The wide contrasting
  /// nose and chevron remain legible when the detailed sprite would be a few pixels wide.
  private func iconImage(mode: String, lead: Bool) -> UIImage {
    let medium = camera.showBuses
    let key = "\(mode)-\(lead)-\(medium)"
    if let image = icons[key] { return image }
    let color = switch mode {
    case "train": "#d33332"
    case "bart": "#0865b5"
    case "cable": "#85448b"
    case "f": "#c67520"
    case "bus": "#546779"
    default: "#007568"
    }
    let train = mode == "train" || mode == "bart"
    let cable = mode == "cable"
    let width: CGFloat = train ? (medium ? 7 : 9) : cable ? (medium ? 13 : 12) : (medium ? 11 : 10)
    let height: CGFloat = train ? (medium ? (lead ? 19 : 15) : 20) : cable ? 16 : (medium ? 19 : 18)
    let size = CGSize(width: width + 2 * iconPadding, height: height + 2 * iconPadding)
    let image = UIGraphicsImageRenderer(size: size).image { context in
      let ctx = context.cgContext
      ctx.translateBy(x: size.width / 2, y: iconPadding)
      let x = width / 2
      let body = UIBezierPath()
      let rise = lead ? x * 0.85 : 0
      body.move(to: CGPoint(x: -x, y: rise))
      if lead { body.addLine(to: .zero) }
      body.addLine(to: CGPoint(x: x, y: rise))
      if mode == "f" {
        body.addArc(withCenter: CGPoint(x: 0, y: height - x), radius: x, startAngle: 0, endAngle: .pi, clockwise: true)
      } else {
        let inset = cable ? 0.0 : 1.0
        body.addLine(to: CGPoint(x: x, y: height - inset))
        body.addLine(to: CGPoint(x: x - inset, y: height))
        body.addLine(to: CGPoint(x: -x + inset, y: height))
        body.addLine(to: CGPoint(x: -x, y: height - inset))
      }
      body.close()
      body.lineJoinStyle = .round
      UIColor.white.setStroke()
      body.lineWidth = medium ? 3.5 : 5.5
      body.stroke()
      CityPulses.ink.setStroke()
      body.lineWidth = medium ? 2 : 2.8
      body.stroke()
      UIColor(Color(hex: color)).setFill()
      body.fill()

      if lead {
        let arrow = UIBezierPath()
        arrow.move(to: CGPoint(x: 1.6 - x, y: rise + 2))
        arrow.addLine(to: CGPoint(x: 0, y: 3))
        arrow.addLine(to: CGPoint(x: x - 1.6, y: rise + 2))
        arrow.lineCapStyle = .round
        arrow.lineJoinStyle = .round
        UIColor.white.setStroke()
        arrow.lineWidth = medium ? 1.65 : 2.2
        arrow.stroke()
      }
      // Distinct roof panels differentiate modes even with the badges hidden.
      let bottom = height - 3
      ctx.setFillColor(CityPulses.ink.cgColor)
      if mode == "f" {
        ctx.fillEllipse(in: CGRect(x: -2, y: bottom - 3, width: 4, height: 4))
      } else if train {
        ctx.fill(CGRect(x: -x, y: height * 0.56, width: width, height: 2))
        ctx.setFillColor(UIColor.white.cgColor)
        ctx.fill(CGRect(x: 1 - x, y: height * 0.56 + 0.5, width: width - 2, height: 1))
      } else {
        ctx.fill(CGRect(x: 1 - x, y: bottom - 1, width: width - 2, height: 2.5))
      }
    }
    icons[key] = image
    return image
  }

  private func badgeImage(_ line: String) -> UIImage {
    let compactTrain = line == "Caltrain" && !camera.showBuses
    let key = compactTrain ? "CT" : line
    if let cached = badges[key] { return cached }
    let style = styles[line]
    let text = (BadgeShape.bartLabels[line] ?? key) as NSString
    let shape = BadgeShape(text as String)
    let attrs: [NSAttributedString.Key: Any] = [
      .font: UIFont.systemFont(ofSize: 12, weight: .heavy),
      .foregroundColor: UIColor(Color(hex: style?.textColor ?? "#ffffff")),
    ]
    let size = text.size(withAttributes: attrs)
    let width = max(20, ceil(size.width) + (shape == .wide ? 11 : 0))
    let rect = CGRect(x: 2, y: 2, width: width, height: 20)
    let image = UIGraphicsImageRenderer(size: CGSize(width: width + 4, height: 24)).image { _ in
      let path = UIBezierPath(roundedRect: rect, cornerRadius: shape.radius(20, wide: 10))
      let fallback = line == "Caltrain" ? (compactTrain ? "#b4212b" : "#d33332") : "#005b95"
      UIColor(Color(hex: style?.color ?? fallback)).setFill()
      path.fill()
      UIColor(white: 0.08, alpha: 1).setStroke()
      path.lineWidth = 1.5
      path.stroke()
      text.draw(at: CGPoint(x: rect.midX - size.width / 2, y: rect.midY - size.height / 2), withAttributes: attrs)
    }
    badges[key] = image
    return image
  }
}
