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
  let pulses = CityPulses()
  var reserved: [CGRect] = []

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
    guard !fix.isBus || camera.showBusesAndBadges, let head = motion.pose(at: clock) else { return nil }
    let opacity = fix.opacity(at: time + clock)
    guard opacity > 0 else { return nil }
    let mode = fix.isBus ? "bus" : modes[fix.line] ?? "metro"
    let bart = mode == "bart"
    let caltrain = mode == "train"
    let height = min(74, max(camera.showBusesAndBadges ? 19 : 13, camera.scale * (bart || caltrain ? 1.9 : 2.6)))
    // Illustrative consists at street and neighbourhood scales, one icon at city scale.
    let count = camera.showBusesAndBadges ? (caltrain ? 7 : bart ? 5 : 1) : 1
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

  override func draw(_ rect: CGRect) {
    guard let ctx = UIGraphicsGetCurrentContext() else { return }
    hits.removeAll(keepingCapacity: true)
    let clock = CACurrentMediaTime()
    var labels: [(String, UIImage, CGRect, Double)] = []
    var taken = reserved
    let overview = !camera.showBusesAndBadges && window?.windowScene?.activationState == .foregroundActive
    var marks: [CityPulses.Mark] = []
    for fix in drawOrder {
      guard let motion = movements[fix.key], let layout = layout(motion, at: clock) else { continue }
      let head = layout.head, height = layout.height
      let front = layout.transform(head, camera: camera)
      let lead = CGPoint(x: front.tx, y: front.ty)
      if !camera.showBusesAndBadges {
        let icon = CGRect(x: lead.x - 9, y: lead.y - 9, width: 18, height: 18)
        if reserved.contains(where: { $0.intersects(icon) }) { continue }
      }
      for i in (0..<layout.count).reversed() {
        guard let (transform, alpha) = layout.car(i, motion: motion, camera: camera, clock: clock) else { continue }
        let sprite = switch layout.mode {
        case "bus": "bus"
        case "train": i == 0 || i == layout.count - 1 ? "caltrain" : "caltrain_mid"
        case "bart": i == 0 ? "bart_lead" : "bart_mid"
        case "cable": "cable"
        case "f": "pcc"
        default: "lrv"
        }
        guard let image = UIImage(named: sprite) else { continue }
        if overview, i == 0, layout.opacity == 1, bounds.contains(lead) {
          marks.append(.init(id: fix.key, centre: lead, opacity: alpha * camera.pulseOpacity, reported: fix.time))
        }
        let h = sprite == "bart_mid" ? height * 313 / 362 : height
        let w = h * image.size.width / image.size.height
        let frame = CGRect(x: -w/2, y: -h/2, width: w, height: h)
        hits.append((frame.applying(transform).insetBy(dx: -10, dy: -10), fix.key))
        ctx.saveGState()
        ctx.setAlpha(alpha)
        ctx.concatenate(transform)
        let outline = UIBezierPath(roundedRect: frame.insetBy(dx: -1.5, dy: -1.5), cornerRadius: 3)
        (fix.key == selected ? UIColor.systemBlue : .white).setFill()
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
      let opacity = layout.opacity * camera.vehicleAlpha(head)
      guard camera.showBusesAndBadges && opacity > 0 else { continue }
      let badge = badgeImage(fix.line)
      let distance = height / 2 + 8 + hypot(head.forward.x * badge.size.width, head.forward.y * badge.size.height) / 2
      let frame = CGRect(x: lead.x + head.forward.x * distance - badge.size.width / 2,
                         y: lead.y + head.forward.y * distance - badge.size.height / 2,
                         width: badge.size.width, height: badge.size.height)
      let side = CGPoint(x: -head.forward.y * (badge.size.width + 3), y: head.forward.x * (badge.size.height + 3))
      let options = [frame, frame.offsetBy(dx: side.x, dy: side.y), frame.offsetBy(dx: -side.x, dy: -side.y)]
      guard let space = options.first(where: { box in
        bounds.contains(box) && camera.containsOnMap(box.origin)
          && camera.containsOnMap(CGPoint(x: box.maxX, y: box.maxY))
          && !taken.contains(where: { $0.intersects(box.insetBy(dx: 2, dy: 2)) })
      }) else { continue }
      taken.append(space)
      labels.append((fix.key, badge, space, opacity))
    }
    pulses.update(marks, clock: clock, now: time + clock, reduced: UIAccessibility.isReduceMotionEnabled)
    for (id, badge, frame, opacity) in labels {
      badge.draw(in: frame, blendMode: .normal, alpha: opacity)
      hits.append((frame.insetBy(dx: -3, dy: -3), id))
    }
  }

  private func badgeImage(_ line: String) -> UIImage {
    if let cached = badges[line] { return cached }
    let style = styles[line]
    let text = (BadgeShape.bartLabels[line] ?? line) as NSString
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
      UIColor(Color(hex: style?.color ?? (line == "Caltrain" ? "#d33332" : "#005b95"))).setFill()
      path.fill()
      UIColor(white: 0.08, alpha: 1).setStroke()
      path.lineWidth = 1.5
      path.stroke()
      text.draw(at: CGPoint(x: rect.midX - size.width / 2, y: rect.midY - size.height / 2), withAttributes: attrs)
    }
    badges[line] = image
    return image
  }
}
