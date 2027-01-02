import SwiftUI
import UIKit

/// The ground and the lines of the phone's home.
@MainActor enum PhoneArt {
  private static func color(_ hex: String, _ alpha: Double = 1) -> UIColor { UIColor(Color(hex: hex)).withAlphaComponent(alpha) }

  /// Sky and water behind the art, whose north edge is under the search.
  static func water(_ ctx: CGContext, in bounds: CGRect, night: Bool) {
    gradient(ctx, [(0, color("#c9e5ef")), (min(1, 100 / max(1, bounds.height)), color("#a3d4e2")), (min(1, 385 / max(1, bounds.height)), color("#75bacc")),
                   (1, color("#75bacc"))], from: 0, to: bounds.height)
  }

  /// The aerial a little lighter and warmer, and its north and south edges faded into the water. `edge` is where the north one is on screen.
  static func soften(_ ctx: CGContext, in bounds: CGRect, edge: Double, scale: Double, night: Bool) {
    let art = CGRect(x: 0, y: edge, width: bounds.width, height: CityCamera.extent.height * scale).intersection(bounds)
    guard !art.isNull else { return }
    ctx.setFillColor(color("#d9ecf0", 0.1).cgColor)
    ctx.fill(art)
    ctx.setFillColor(color("#fff2d1", 0.12).cgColor)
    ctx.fill(art)
    let fade = CityCamera.extent.height * scale * 0.06
    // South of the city it is only in view beside a card, and below there is the water of the lower half.
    let end = edge + CityCamera.extent.height * scale
    for (from, to, water) in [(edge, edge + fade, "#abd8e5"), (end, end - fade, "#75bacc")] where max(from, to) > 0 && min(from, to) < bounds.height {
      ctx.saveGState()
      ctx.clip(to: CGRect(x: 0, y: min(from, to), width: bounds.width, height: fade))
      gradient(ctx, [(0, color(water)), (1, color(water, 0))], from: from, to: to)
      ctx.restoreGState()
    }
  }

  private static func gradient(_ ctx: CGContext, _ stops: [(at: Double, color: UIColor)], from: Double, to: Double) {
    guard let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: stops.map(\.color.cgColor) as CFArray,
                                    locations: stops.map { CGFloat($0.at) }) else { return }
    ctx.drawLinearGradient(gradient, start: CGPoint(x: 0, y: from), end: CGPoint(x: 0, y: to), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
  }

  private static func ink(_ mode: String) -> UIColor {
    switch mode {
    case "bart": color("#263e69")
    case "train": color("#c64242")
    case "f": color("#bd7305")
    case "cable": color("#794796")
    default: color("#067865")
    }
  }

  /// Every line in its service's colour, or faint behind an open stop's.
  static func network(_ ctx: CGContext, _ routes: [(path: CGPath, mode: String)], scale: Double, quiet: Bool, night: Bool) {
    let unit = CityCamera.trackUnit(scale) / CityCamera.trackUnit(0.284) / scale
    func stroke(_ path: CGPath, _ width: Double, _ color: UIColor) {
      ctx.addPath(path)
      ctx.setLineWidth(width * unit)
      ctx.setStrokeColor(color.cgColor)
      ctx.strokePath()
    }
    ctx.saveGState()
    ctx.setAlpha(quiet ? 0.25 : 0.95)
    // As one picture, so that lines over each other don't add up.
    ctx.beginTransparencyLayer(auxiliaryInfo: nil)
    for (path, mode) in routes { stroke(path, mode == "metro" ? 5.1 : 5.8, CityCanvas.edge(night: night)) }
    for (path, mode) in routes {
      stroke(path, mode == "metro" ? 2.8 : 3.6, ink(mode))
      guard mode != "metro" else { continue }
      ctx.saveGState()
      if mode == "bart" || mode == "train" {
        ctx.setLineCap(.butt)
        ctx.setLineDash(phase: 0, lengths: [4 * unit, 3 * unit])
      }
      stroke(path, 1.1, .white)
      ctx.restoreGState()
    }
    ctx.endTransparencyLayer()
    ctx.restoreGState()
  }

  static func walks(_ ctx: CGContext, _ walks: [[CGPoint]], scale: Double) {
    ctx.saveGState()
    for (width, white) in [(6.5, true), (3.6, false)] {
      for points in walks {
        let path = CGMutablePath()
        path.addLines(between: points)
        ctx.addPath(path)
        ctx.setLineDash(phase: 0, lengths: white ? [] : [0.1 / scale, 6.5 / scale])
        ctx.setLineWidth(width / scale)
        ctx.setStrokeColor(white ? UIColor.white.withAlphaComponent(0.85).cgColor : color("#11263d").cgColor)
        ctx.strokePath()
      }
    }
    ctx.restoreGState()
  }

  static func picked(_ ctx: CGContext, _ routes: [PhoneMap.Route], scale: Double) {
    let unit = CityCamera.trackUnit(scale) / CityCamera.trackUnit(0.284) / scale
    for (width, white) in [(8.8, true), (5.2, false)] {
      for route in routes {
        for points in route.paths {
          let path = CGMutablePath()
          path.addLines(between: points)
          ctx.addPath(path)
          ctx.setLineWidth(width * unit)
          ctx.setStrokeColor((white ? UIColor.white : UIColor(Color(hex: route.color))).cgColor)
          ctx.strokePath()
        }
      }
    }
  }
}

/// The open stop's pin and the ends of its route, over the vehicles that pass them.
final class PhonePinView: UIView {
  fileprivate var paint: ((CGContext) -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    backgroundColor = .clear
    isUserInteractionEnabled = false
    contentMode = .redraw
  }

  required init?(coder: NSCoder) { nil }

  override func draw(_ rect: CGRect) {
    if let ctx = UIGraphicsGetCurrentContext() { paint?(ctx) }
  }
}

/// What lies on that ground under the vehicles: names, the open stop's stops and arrows, and the rider.
final class PhoneMarksView: UIView {
  private struct Hit {
    let tap: PhoneTap
    let centre: CGPoint
    let label: String
  }
  private struct Label {
    let text: String
    let box: CGRect
  }

  private var map = PhoneMap()
  private var camera = CityCamera()
  private var night = false
  private var hits: [Hit] = []
  /// VoiceOver's way to a vehicle. Fingers go by where its marker is.
  private var spoken: [Hit] = []
  let pinView = PhonePinView()
  override var isHidden: Bool { didSet { pinView.isHidden = isHidden } }
  /// What the vehicles' markers keep clear of.
  private(set) var reserved: [CGRect] = []
  private var names: [Label] = []
  private var ends: [Label] = []
  private var held: Set<String> = []
  private var buttons: [String: MarkButton] = [:]

  /// Names in the places that the design gives them, which keep clear of the lines.
  private static let homeNames: [(String, Double, Double)] = [
    ("Richmond", 440, 368), ("Sunset", 300, 662), ("Mission", 945, 680), ("Golden Gate Park", 520, 489), ("Downtown", 838, 378),
  ]
  private static let stopNames: [(String, Double, Double)] = [("Richmond", 488, 345), ("Mission", 935, 718), ("Parkside", 513, 865)]

  private static let largeHomeNames: [(String, Double, Double)] = [
    ("Richmond", 436, 368), ("Sunset", 310, 658), ("Mission", 949, 679), ("Golden Gate Park", 464, 493), ("Downtown", 899, 373), ("Presidio", 539, 300),
    ("North Beach", 953, 270), ("Twin Peaks", 620, 722), ("Castro", 759, 640), ("Bayview", 1123, 782), ("Parkside", 509, 862),
    ("Treasure Island", 1238, 120), ("Pacific Heights", 783, 320), ("Mission Bay", 1037, 575), ("Balboa Park", 666, 918), ("Portola", 966, 911),
    ("Lake Merced", 387, 934),
  ]
  private static let parks: Set = ["Golden Gate Park", "Presidio", "Balboa Park", "Lake Merced"]
  private static let largeStopNames = largeHomeNames.map { $0.0 == "Sunset" ? ("Sunset", 310, 699) : $0 }

  private var unit: Double { map.large ? 1.2 : 1 }
  private var endFont: UIFont { .systemFont(ofSize: map.large ? 15 : 13, weight: .bold) }
  private var nameFont: UIFont { .systemFont(ofSize: map.large ? 15 : 12, weight: map.large ? .bold : .heavy) }

  override init(frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    backgroundColor = .clear
    isUserInteractionEnabled = false
    contentMode = .redraw
    pinView.paint = { [weak self] in self?.drawOver($0) }
  }

  required init?(coder: NSCoder) { nil }

  func update(_ map: PhoneMap, camera: CityCamera, night: Bool, vehicles: [CitySnapshot.Vehicle], area: CGRect, controls: CGRect?) {
    self.map = map
    self.camera = camera
    self.night = night
    hits = []
    spoken = []
    names = []
    ends = []
    // Clear of the search over the map and the sheet under it.
    let inside = CGRect(x: 6, y: area.minY, width: max(1, area.width - 12), height: max(1, area.height))
    var taken: [CGRect] = ([controls].compactMap { $0 } + map.covered).map { $0.insetBy(dx: -6, dy: -6) }
    if let trip = map.trip { layoutTrip(trip, vehicles, inside, &taken) } else if let pin = map.pin { layoutStop(pin, vehicles, inside, &taken) } else { layoutHome(vehicles, inside, &taken) }
    if camera.isOverview, map.trip == nil {
      let names = map.large ? (map.pin == nil ? Self.largeHomeNames : Self.largeStopNames) : map.pin == nil ? Self.homeNames : Self.stopNames
      for (name, x, y) in names { layoutName(name, camera.screen(x, y), inside, taken) }
    }
    // On a trip its vehicle comes first. Kept clear of the line's badge it would be a dot as it passes.
    reserved = map.trip != nil ? [] : taken + (camera.overviewNames > 0.5 ? names.map(\.box) : [])
    setNeedsDisplay()
    pinView.setNeedsDisplay()
  }

  private func box(_ p: CGPoint, _ side: Double) -> CGRect { CGRect(origin: p, size: .zero).insetBy(dx: -side / 2, dy: -side / 2) }

  private func layoutHome(_ vehicles: [CitySnapshot.Vehicle], _ inside: CGRect, _ taken: inout [CGRect]) {
    var points: [CGPoint] = []
    if let here = map.here {
      let p = camera.screen(here.x, here.y)
      if inside.contains(p) {
        if let nearest = map.nearest { hits.append(Hit(tap: .here, centre: p, label: nearest + ", nearest stop")) }
        points.append(p)
        taken.append(box(p, 30))
      }
    }
    guard camera.isOverview else { return }
    // One of each line is enough to hear, wherever it is. The list has the rest.
    let rail = vehicles.filter { !$0.isBus }
    let order = PhoneMarks.order + Set(rail.map(\.line)).subtracting(PhoneMarks.order).sorted()
    let room = inside.insetBy(dx: 16, dy: 18)
    let placed = rail.map { (id: $0.key, line: $0.line, at: camera.screen($0.x, $0.y)) }.filter { mark in !taken.contains { $0.contains(mark.at) } }
    let picked = PhoneMarks.pick(placed, order: order, keeping: held, avoiding: points, in: room, apart: 0)
    held = Set(picked)
    for id in picked { if let fix = vehicles.first(where: { $0.key == id }) { speak(fix) } }
  }

  private func speak(_ fix: CitySnapshot.Vehicle) {
    let label = [BadgeShape.bartLabels[fix.line] == nil ? fix.line : fix.line + " line", fix.destination.map { "to " + shortSign($0) }].compactMap { $0 }.joined(separator: " ")
    spoken.append(Hit(tap: .vehicle(fix.key), centre: camera.screen(fix.x, fix.y), label: label))
  }

  private func layoutStop(_ pin: PhoneMap.Pin, _ vehicles: [CitySnapshot.Vehicle], _ inside: CGRect, _ taken: inout [CGRect]) {
    let p = camera.screen(pin.at.x, pin.at.y)
    if inside.contains(p) { hits.append(Hit(tap: .pin, centre: p, label: pin.label)) }
    // Small enough for a marker to find a place beside it.
    taken.append(box(p, 32))
    for fix in vehicles where inside.contains(camera.screen(fix.x, fix.y)) { speak(fix) }
    // With several lines open their ends would cover the map.
    guard map.routes.count == 1, let route = map.routes.first else { return }
    for end in route.ends {
      let at = camera.screen(end.at.x, end.at.y)
      guard inside.contains(at) else { continue }
      let size = (end.name as NSString).size(withAttributes: [.font: endFont])
      let whole = CGSize(width: ceil(size.width) + 18, height: ceil(size.height) + 8 * unit)
      let below = CGPoint(x: 0, y: 24 * unit), above = CGPoint(x: -14, y: -38)
      let offsets = at.x < p.x ? [below, above] : [above, below]
      guard let spot = PhoneMarks.place(whole, around: at, offsets: offsets, avoiding: taken, in: inside) else { continue }
      ends.append(Label(text: end.name, box: spot))
      taken.append(spot)
    }
  }

  /// The names of where to board, change and get off, and those on the way where there is room.
  private func layoutTrip(_ trip: PhoneMap.Journey, _ vehicles: [CitySnapshot.Vehicle], _ inside: CGRect, _ taken: inout [CGRect]) {
    let buttons = taken, stops = trip.places.filter { !$0.way }
    for place in stops { taken.append(box(camera.screen(place.at.x, place.at.y), 20 * unit)) }
    for badge in trip.badges { taken.append(box(camera.screen(badge.at.x, badge.at.y), 34 * unit)) }
    if let fix = vehicles.first(where: { $0.key == trip.vehicle }) { taken.append(box(camera.screen(fix.x, fix.y), 40 * unit)) }
    let spots = PhoneMarks.tripNames(stops.map { place in
      let size = (place.name as NSString).size(withAttributes: [.font: endFont])
      return (camera.screen(place.at.x, place.at.y), CGSize(width: ceil(size.width) + 18, height: ceil(size.height) + 8 * unit))
    }, unit: unit, avoiding: taken, buttons: buttons, in: inside)
    for case let (place, spot?) in zip(stops, spots) {
      ends.append(Label(text: place.name, box: spot))
      taken.append(spot)
    }
    for place in trip.places where place.way {
      let at = camera.screen(place.at.x, place.at.y), size = (place.name as NSString).size(withAttributes: [.font: nameFont])
      let side = size.width / 2 + 10 * unit
      guard inside.contains(at), let spot = PhoneMarks.place(size, around: at, offsets: [CGPoint(x: -side, y: 0), CGPoint(x: side, y: 0)], avoiding: taken, in: inside) else { continue }
      names.append(Label(text: place.name, box: spot))
      taken.append(spot.insetBy(dx: -2, dy: -3))
    }
  }

  private func drawTrip(_ ctx: CGContext, _ trip: PhoneMap.Journey) {
    for place in trip.places where !place.way {
      let at = camera.screen(place.at.x, place.at.y)
      ctx.setFillColor(UIColor.white.cgColor)
      ctx.fillEllipse(in: box(at, 17 * unit))
      ctx.setStrokeColor(UIColor(Color(hex: "#11263d")).cgColor)
      ctx.setLineWidth(2.6)
      ctx.strokeEllipse(in: box(at, 17 * unit))
    }
    for badge in trip.badges {
      let at = camera.screen(badge.at.x, badge.at.y), font = UIFont.systemFont(ofSize: 14 * unit, weight: .heavy)
      let size = (badge.text as NSString).size(withAttributes: [.font: font])
      let frame = CGRect(x: at.x, y: at.y, width: 0, height: 0).insetBy(dx: -max(14 * unit, size.width / 2 + 6), dy: -14 * unit)
      shadowed(ctx) {
        UIColor.white.setFill()
        UIBezierPath(roundedRect: frame.insetBy(dx: -2, dy: -2), cornerRadius: 10 * unit).fill()
      }
      UIColor(Color(hex: badge.color)).setFill()
      UIBezierPath(roundedRect: frame, cornerRadius: 8 * unit).fill()
      (badge.text as NSString).draw(at: CGPoint(x: at.x - size.width / 2, y: at.y - size.height / 2), withAttributes: [.font: font, .foregroundColor: UIColor(Color(hex: badge.textColor))])
    }
  }

  private func layoutName(_ text: String, _ p: CGPoint, _ inside: CGRect, _ taken: [CGRect]) {
    let size = (text as NSString).size(withAttributes: [.font: nameFont])
    let box = CGRect(x: p.x - size.width / 2, y: p.y - size.height / 2, width: size.width, height: size.height)
    guard inside.contains(box), !taken.contains(where: { $0.intersects(box.insetBy(dx: -3, dy: -1)) }) else { return }
    names.append(Label(text: text, box: box))
  }

  // MARK: - Pressing

  /// The nearest mark within a fingertip, or within less where a vehicle may be meant.
  func hit(at p: CGPoint, within reach: Double = 24) -> PhoneTap? {
    guard !isHidden else { return nil }
    return hits.map { (tap: $0.tap, gap: hypot($0.centre.x - p.x, $0.centre.y - p.y)) }.filter { $0.gap <= reach }.min { $0.gap < $1.gap }?.tap
  }

  private final class MarkButton: UIAccessibilityElement {
    var press: (() -> Void)?
    /// Where a vehicle is drawn now. It glides on from its last report, and the box goes with it.
    var drawn: (() -> CGRect?)?
    override var accessibilityFrame: CGRect {
      get {
        guard let box = drawn?(), let map = accessibilityContainer as? UIView else { return super.accessibilityFrame }
        return UIAccessibility.convertToScreenCoordinates(box, in: map)
      }
      set { super.accessibilityFrame = newValue }
    }
    override func accessibilityActivate() -> Bool {
      guard let press else { return false }
      press()
      return true
    }
  }

  /// The same marks for VoiceOver, which keeps its place on one while the map is drawn again.
  func elements(in container: UIView, area: CGRect, drawn: @escaping (String) -> CGPoint?, press: @escaping (PhoneTap) -> Void) -> [UIAccessibilityElement] {
    var next: [String: MarkButton] = [:]
    let out = (hits + spoken).map { hit in
      let id = "\(hit.tap)"
      let button = buttons[id] ?? MarkButton(accessibilityContainer: container)
      button.accessibilityTraits = .button
      button.accessibilityLabel = hit.label
      button.accessibilityIdentifier = switch hit.tap {
      case .here: "phone-here"
      case .pin: "phone-pin"
      case .vehicle(let id): "phone-vehicle-" + id
      }
      button.accessibilityFrameInContainerSpace = box(hit.centre, 44).intersection(area)
      button.press = { press(hit.tap) }
      if case .vehicle(let id) = hit.tap {
        button.drawn = { [weak self] in
          guard let self, let at = drawn(id) else { return nil }
          let box = self.box(at, 44).intersection(area)
          return box.isNull ? nil : box
        }
      }
      next[id] = button
      return button
    }
    buttons = next
    return out
  }

  // MARK: - Drawing

  override func draw(_ rect: CGRect) {
    guard let ctx = UIGraphicsGetCurrentContext() else { return }
    for route in map.routes { drawRoute(ctx, route) }
    if let trip = map.trip { drawTrip(ctx, trip) }
    if !names.isEmpty {
      ctx.saveGState()
      ctx.setAlpha(map.trip == nil ? camera.overviewNames : 1)
      for name in names { drawName(name) }
      ctx.restoreGState()
    }
    drawHere(ctx)
  }

  private func drawOver(_ ctx: CGContext) {
    if let pin = map.pin { drawPin(ctx, pin) }
    for end in ends { drawEnd(ctx, end) }
  }

  private func drawRoute(_ ctx: CGContext, _ route: PhoneMap.Route) {
    let color = UIColor(Color(hex: route.color)).cgColor
    let near = bounds.insetBy(dx: -40, dy: -40)
    let pin = map.pin.map { camera.screen($0.at.x, $0.at.y) }
    var stops = PhoneMarks.spaced(route.stops.map { camera.screen($0.x, $0.y) }.filter(near.contains), apart: map.oneWay ? 24 : 15)
    if map.oneWay {
      for path in route.paths {
        let points = path.map { camera.screen($0.x, $0.y) }
        for (at, angle) in PhoneMarks.arrows(points, every: 64, avoiding: pin.map { [$0] } ?? []) where near.contains(at) {
          stops.removeAll { hypot($0.x - at.x, $0.y - at.y) < 14 }
          ctx.saveGState()
          ctx.translateBy(x: at.x, y: at.y)
          ctx.rotate(by: angle)
          let arrow = CGMutablePath()
          arrow.addLines(between: [CGPoint(x: -5, y: -4.5), CGPoint(x: 4, y: 0), CGPoint(x: -5, y: 4.5)])
          arrow.closeSubpath()
          ctx.setLineJoin(.round)
          ctx.addPath(arrow)
          ctx.setStrokeColor(color)
          ctx.setLineWidth(5)
          ctx.strokePath()
          ctx.addPath(arrow)
          ctx.setFillColor(UIColor.white.cgColor)
          ctx.fillPath()
          ctx.restoreGState()
        }
      }
    }
    for p in stops {
      let dot = box(p, 5.6 * unit)
      ctx.setFillColor(UIColor.white.cgColor)
      ctx.fillEllipse(in: dot)
      ctx.setStrokeColor(color)
      ctx.setLineWidth(1.7)
      ctx.strokeEllipse(in: dot)
    }
  }

  private func drawName(_ name: Label) {
    let park = map.large && Self.parks.contains(name.text)
    let ink = night ? UIColor.white : UIColor(Color(hex: park ? "#285235" : "#25394b")), edge = night ? UIColor(Color(hex: "#0e1b2c")) : UIColor.white
    // An outlined M or W would have spikes.
    let around = [(-1.5, 0), (1.5, 0), (0, -1.5), (0, 1.5), (-1, -1), (1, -1), (-1, 1), (1, 1)] as [(Double, Double)]
    for (x, y) in around {
      (name.text as NSString).draw(at: CGPoint(x: name.box.minX + x, y: name.box.minY + y), withAttributes: [.font: nameFont, .foregroundColor: edge])
    }
    (name.text as NSString).draw(at: name.box.origin, withAttributes: [.font: nameFont, .foregroundColor: ink])
  }

  private func drawHere(_ ctx: CGContext) {
    guard let here = map.here else { return }
    let p = camera.screen(here.x, here.y)
    // The pin is on the rider's own stop.
    if let pin = map.pin, hypot(camera.screen(pin.at.x, pin.at.y).x - p.x, camera.screen(pin.at.x, pin.at.y).y - p.y) < 34 { return }
    let blue = UIColor(Color(hex: "#0877ff"))
    ctx.setFillColor(blue.withAlphaComponent(0.17).cgColor)
    ctx.fillEllipse(in: box(p, 37 * unit))
    shadowed(ctx) {
      ctx.setFillColor(UIColor.white.cgColor)
      ctx.fillEllipse(in: box(p, 17 * unit))
    }
    ctx.setFillColor(blue.cgColor)
    ctx.fillEllipse(in: box(p, 12 * unit))
  }

  private func drawPin(_ ctx: CGContext, _ pin: PhoneMap.Pin) {
    let p = camera.screen(pin.at.x, pin.at.y)
    ctx.setFillColor(UIColor(Color(hex: map.routes.first?.color ?? "#005b95")).withAlphaComponent(0.2).cgColor)
    ctx.fillEllipse(in: box(p, 49 * unit))
    shadowed(ctx) {
      ctx.setFillColor(UIColor.white.cgColor)
      ctx.fillEllipse(in: box(p, 35 * unit))
    }
    ctx.setFillColor(UIColor(Color(hex: "#11263d")).cgColor)
    ctx.fillEllipse(in: box(p, 29 * unit))
    let style = UIImage.SymbolConfiguration(pointSize: 15 * unit, weight: .bold)
    guard let symbol = UIImage(systemName: pin.symbol, withConfiguration: style)?.withTintColor(.white, renderingMode: .alwaysOriginal) else { return }
    symbol.draw(at: CGPoint(x: p.x - symbol.size.width / 2, y: p.y - symbol.size.height / 2))
  }

  private func drawEnd(_ ctx: CGContext, _ end: Label) {
    shadowed(ctx) {
      (night ? UIColor(Color(hex: "#101b33")) : UIColor(Color(hex: "#fffefa"))).setFill()
      UIBezierPath(roundedRect: end.box, cornerRadius: 10).fill()
    }
    (end.text as NSString).draw(at: CGPoint(x: end.box.minX + 9, y: end.box.minY + 4 * unit),
                                withAttributes: [.font: endFont, .foregroundColor: night ? UIColor.white : UIColor(Color(hex: "#112d44"))])
  }

  private func shadowed(_ ctx: CGContext, _ paint: () -> Void) {
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: 1), blur: 4, color: UIColor(Color(hex: "#06162a")).withAlphaComponent(0.4).cgColor)
    paint()
    ctx.restoreGState()
  }
}
