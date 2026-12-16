import SwiftUI
import UIKit

/// Keep the camera outside the view. Returning to the corridor releases the tile
/// textures, but the next All SF visit opens at the same place and zoom.
@MainActor @Observable
final class CityMapState {
  var camera = CityCamera()
  var selected: CityRail.Stop?
  var vehicleID: String?
  var cardRaised = false

  func clearSelection() {
    selected = nil
    vehicleID = nil
  }
}

struct CityMapView: UIViewRepresentable {
  let state: CityMapState
  let rail: CityRail
  let bus: CityBus
  let styles: [String: LineInfo]
  let night: Bool
  let safe: EdgeInsets
  let vehicles: [CitySnapshot.Vehicle]
  let now: Double
  let tileHost: URL?
  let placement: CityCardPlacement

  func makeUIView(context: Context) -> CityCanvas { CityCanvas(rail: rail, bus: bus, styles: styles, state: state, tileHost: tileHost) }

  static func dismantleUIView(_ view: CityCanvas, coordinator: ()) {
    view.cancelTiles()
  }

  func updateUIView(_ view: CityCanvas, context: Context) {
    view.placement = placement
    view.update(camera: state.camera, selected: state.selected, night: night, safe: safe,
                vehicles: vehicles, selectedID: state.vehicleID, now: now)
  }
}

final class CityCanvas: UIView {
  var placement: CityCardPlacement?
  private let state: CityMapState
  private let rail: CityRail
  private let overview: UIImage?
  private let fog = CityFog()
  private let routes: [(route: CityRail.Route, path: CGPath)]
  private let byLine: [String: CityRail.Route]
  private let busPath: CGPath
  private let bus: CityBus
  private let styles: [String: LineInfo]
  struct Highlight {
    let line, mode, color: String
    let path: CGPath
  }
  private(set) var highlight: Highlight?
  private let stops: [(stop: CityRail.Stop, scale: Double)]
  private let fleet: CityVehicles
  private var hitLabels: [(rect: CGRect, stop: CityRail.Stop)] = []
  private var tiles: [CityCamera.Tile: UIImage] = [:]
  private let loader: CityTiles
  private let detail: CityDetail?
  private var pending: [CityCamera.Tile: Task<Void, Never>] = [:]
  private var retryAfter: [CityCamera.Tile: Double] = [:]
  private var visible: Set<CityCamera.Tile> = []
  private var camera = CityCamera()
  private var selected: CityRail.Stop?
  private var night = false
  private var safe = EdgeInsets()
  private var vehicleSelected = false
  private var now = 0.0
  private var pinchCentre: CGPoint?

  init(rail: CityRail, bus: CityBus, styles: [String: LineInfo], state: CityMapState, tileHost: URL?) {
    fleet = CityVehicles(rail: rail, bus: bus, styles: styles)
    let buses = CGMutablePath()
    for route in bus.routes {
      for path in route.paths {
        buses.addLines(between: path.compactMap { $0.count == 2 ? CGPoint(x: $0[0], y: $0[1]) : nil })
      }
    }
    busPath = buses
    loader = CityTiles(base: tileHost)
    detail = try? BundleData.decode(CityDetail.self, "sf/detail.json")
    self.rail = rail
    self.bus = bus
    self.styles = styles
    self.state = state
    overview = (try? BundleData.url("sf/overview.jpg")).flatMap { UIImage(contentsOfFile: $0.path) }
    byLine = Dictionary(rail.routes.map { ($0.line, $0) }, uniquingKeysWith: { first, _ in first })
    let modes = byLine.mapValues(\.mode)
    stops = rail.stops.filter { CityCamera.contains($0.x, $0.y) }.map { ($0, $0.labelScale(modes: modes)) }.sorted { $0.1 < $1.1 }
    routes = ["metro", "bart", "cable", "f", "train"].compactMap { mode in
      let lines = rail.routes.filter { $0.mode == mode }
      guard let route = lines.first else { return nil }
      let path = CGMutablePath()
      // All BART lines share one alignment. Draw the bay crossing only once.
      // The first service may terminate at Daly City. Pick a through
      // path starting on the southern edge of the drawing.
      let paths = lines.flatMap(\.paths)
      let through = mode == "bart" ? paths.first { $0.first?.last == CityCamera.extent.height } : nil
      let displayed = mode == "bart" ? [through ?? paths.first ?? []] : paths
      for line in displayed {
        path.addLines(between: line.compactMap { $0.count == 2 ? CGPoint(x: $0[0], y: $0[1]) : nil })
      }
      return (route, path)
    }
    super.init(frame: .zero)
    layer.addSublayer(fleet.pulses.layer)
    addSubview(fleet)
    // Follow the animated marker throughout each glide.
    // Only crossing the card boundary needs a SwiftUI update.
    fleet.onSelectedPosition = { [weak self] point in
      guard let self, let placement else { return }
      let raise = point.map { placement.avoidsPin(at: $0) } ?? false
      if state.cardRaised != raise {
        state.cardRaised = raise
        setNeedsDisplay()
      }
    }
    Task.detached(priority: .utility) { [weak self] in
      await self?.installClouds(Fog.cloud)
    }
    accessibilityIdentifier = "city-map"
    isMultipleTouchEnabled = true
    contentMode = .redraw
    let pan = UIPanGestureRecognizer(target: self, action: #selector(drag(_:)))
    pan.maximumNumberOfTouches = 1
    let pinch = UIPinchGestureRecognizer(target: self, action: #selector(pinch(_:)))
    let tap = UITapGestureRecognizer(target: self, action: #selector(tap(_:)))
    let doubleTap = UITapGestureRecognizer(target: self, action: #selector(doubleTap(_:)))
    doubleTap.numberOfTapsRequired = 2
    tap.require(toFail: doubleTap)
    for gesture in [pan, pinch, tap, doubleTap] as [UIGestureRecognizer] { addGestureRecognizer(gesture) }
  }

  required init?(coder: NSCoder) { nil }

  private func installClouds(_ rgba: [UInt8]) {
    fog.cloud = rgba
    setNeedsDisplay()
  }

  @objc private func drag(_ g: UIPanGestureRecognizer) {
    state.camera.pan(g.translation(in: self))
    g.setTranslation(.zero, in: self)
  }

  @objc private func pinch(_ g: UIPinchGestureRecognizer) {
    let p = g.location(in: self)
    if g.state == .changed, let last = pinchCentre, g.numberOfTouches > 1 {
      state.camera.zoom(g.scale, at: last)
      state.camera.pan(CGPoint(x: p.x - last.x, y: p.y - last.y))
    }
    pinchCentre = p
    g.scale = 1
  }

  @objc private func tap(_ g: UITapGestureRecognizer) {
    let point = g.location(in: self)
    state.clearSelection()
    if let id = fleet.hit(at: point) {
      state.vehicleID = id
      return
    }
    state.selected = hitLabels.first { $0.rect.contains(point) }?.stop ?? rail.closest(to: point, camera: camera)
  }

  @objc private func doubleTap(_ g: UITapGestureRecognizer) {
    state.camera.zoom(2, at: g.location(in: self))
  }

  func update(camera: CityCamera, selected: CityRail.Stop?, night: Bool, safe: EdgeInsets,
              vehicles: [CitySnapshot.Vehicle], selectedID: String?, now: Double) {
    self.camera = camera
    self.selected = selected
    self.night = night
    self.safe = safe
    let vehicle = selectedID.flatMap { id in vehicles.first { $0.key == id && $0.opacity(at: now) > 0 } }
    vehicleSelected = vehicle != nil
    selectLine(for: vehicle)
    fleet.update(camera: camera, selected: selectedID, vehicles: vehicles, now: now)
    self.now = now
    loadTiles()
    setNeedsDisplay()
  }

  /// Build only the selected line, once per change. Keep both directions and
  /// every branch, even when ordinary bus paths and vehicles are zoomed away.
  private func selectLine(for vehicle: CitySnapshot.Vehicle?) {
    guard let vehicle else { highlight = nil; return }
    let line = vehicle.line
    let route = byLine[line]
    let mode = vehicle.isBus ? "bus" : route?.mode ?? "metro"
    if highlight?.line == line && highlight?.mode == mode { return }
    let paths = vehicle.isBus ? bus.routes.filter { $0.line == line }.flatMap(\.paths)
                              : rail.routes.filter { $0.line == line }.flatMap(\.paths)
    guard !paths.isEmpty else { highlight = nil; return }
    let path = CGMutablePath()
    for points in paths {
      path.addLines(between: points.compactMap { $0.count == 2 ? CGPoint(x: $0[0], y: $0[1]) : nil })
    }
    let color = styles[line]?.color ?? route?.color ?? "#005b95"
    highlight = Highlight(line: line, mode: mode, color: color, path: path)
  }

  // UIKit can first size the view after the SwiftUI update; include the strip
  // under the bottom controls as soon as its height is known.
  override func layoutSubviews() {
    super.layoutSubviews()
    fleet.frame = bounds
    fleet.pulses.layer.frame = bounds
    loadTiles()
  }

  func cancelTiles() {
    for task in pending.values { task.cancel() }
    pending.removeAll()
  }

  private func loadTiles() {
    let needed = camera.tiles(pixelRatio: traitCollection.displayScale, detail: detail,
                              viewportHeight: max(camera.size.height, bounds.height))
    if needed != visible {
      visible = needed
      tiles = tiles.filter { needed.contains($0.key) }
      retryAfter = retryAfter.filter { needed.contains($0.key) }
      for key in pending.keys where !needed.contains(key) {
        pending.removeValue(forKey: key)?.cancel()
      }
    }
    // A failed request can retry on the next visible refresh. While pinching,
    // let the zoom settle briefly before requesting any larger image.
    for key in needed where tiles[key] == nil && pending[key] == nil && (retryAfter[key] ?? 0) <= now {
      pending[key] = Task { [weak self, loader] in
        if key.detail { try? await Task.sleep(for: .milliseconds(100)) }
        guard !Task.isCancelled else { return }
        let image = await loader.image(for: key)
        guard !Task.isCancelled, let self else { return }
        pending.removeValue(forKey: key)
        if let image {
          tiles[key] = image
          setNeedsDisplay()
        } else {
          retryAfter[key] = self.now + 15
        }
      }
    }
  }

  private func color(_ route: CityRail.Route?) -> UIColor {
    guard let route else { return .darkGray }
    return UIColor(Color(hex: route.stroke(night: night)))
  }

  override func draw(_ rect: CGRect) {
    guard camera.size != .zero, let ctx = UIGraphicsGetCurrentContext() else { return }
    let scale = camera.scale, origin = camera.screen(0, 0)
    // The art and rail lines extend beyond the camera. Clip rather than
    // stretching the last row into southern San Mateo County.
    let visible = CGRect(origin: .zero, size: CityCamera.visible)
    ctx.saveGState()
    ctx.translateBy(x: origin.x, y: origin.y)
    ctx.scaleBy(x: scale, y: scale)
    ctx.clip(to: visible)
    overview?.draw(in: CGRect(origin: .zero, size: CityCamera.extent))
    for key in tiles.keys.sorted(by: { $0.level < $1.level }) {
      tiles[key]?.draw(in: key.rect)
    }
    ctx.restoreGState()
    if night {
      ctx.setFillColor(UIColor(red: 0.035, green: 0.09, blue: 0.19, alpha: 0.72).cgColor)
      ctx.fill(bounds)
    }
    ctx.saveGState()
    ctx.translateBy(x: origin.x, y: origin.y)
    ctx.scaleBy(x: scale, y: scale)
    ctx.clip(to: visible)
    ctx.setLineCap(.round)
    ctx.setLineJoin(.round)
    drawRoutes(ctx, scale: scale)
    ctx.restoreGState()
    fog.draw(camera: camera, bounds: bounds, night: night)
    drawStops(ctx)
  }

  func drawRoutes(_ ctx: CGContext, scale: Double) {
    // A selection isolates the whole service, including both directions and
    // branches. Restore the other tracks and bus routes when it clears.
    if let highlight {
      Self.drawRoute(ctx, path: highlight.path, mode: highlight.mode, scale: scale,
                     stroke: UIColor(Color(hex: highlight.color)), halo: .white, selected: true)
      return
    }
    if camera.showBusRoutes {
      ctx.setStrokeColor(UIColor(red: 0.9, green: 0.13, blue: 0.17, alpha: night ? 0.85 : 0.72).cgColor)
      ctx.setLineWidth(2.2 / scale)
      ctx.addPath(busPath)
      ctx.strokePath()
    }
    // One casing per mode keeps the shared trunks clear.
    let halo = night ? UIColor(red: 0.08, green: 0.15, blue: 0.25, alpha: 1) : .white
    for (route, path) in routes {
      Self.drawRoute(ctx, path: path, mode: route.mode, scale: scale, stroke: color(route), halo: halo)
    }
  }

  static func drawRoute(_ ctx: CGContext, path: CGPath, mode: String, scale: Double, stroke: UIColor,
                        halo: UIColor, selected: Bool = false) {
    let unit = min(mode == "train" ? 1.15 : 1.6, max(0.55, sqrt(scale)))
    let width = (selected ? 7.0 : mode == "bart" || mode == "train" ? 5.8 : 4.5) * unit
    func paint() {
      if selected {
        ctx.setLineWidth((width + 6) / scale)
        ctx.setStrokeColor(UIColor(white: 0.08, alpha: 0.85).cgColor)
        ctx.addPath(path)
        ctx.strokePath()
      }
      ctx.setLineWidth((width + (selected ? 3 : 2.9 * unit)) / scale)
      ctx.setStrokeColor(halo.cgColor)
      ctx.addPath(path)
      ctx.strokePath()
      ctx.setLineWidth(width / scale)
      ctx.setStrokeColor(stroke.cgColor)
      ctx.addPath(path)
      ctx.strokePath()
    }
    guard mode == "bart" else { return paint() }

    // The alignment fades under the Ferry Building and stays faded
    // through the entire Transbay Tube, all the way to the map edge.
    let shore = 1060.0
    let visible = ctx.boundingBoxOfClipPath
    if visible.minX < shore {
      ctx.saveGState()
      ctx.clip(to: CGRect(x: visible.minX, y: visible.minY, width: shore - visible.minX, height: visible.height))
      paint()
      ctx.restoreGState()
    }
    if visible.maxX > shore {
      ctx.saveGState()
      ctx.clip(to: CGRect(x: shore, y: visible.minY, width: visible.maxX - shore, height: visible.height))
      ctx.setAlpha(0.32)
      // Keep the casing and stroke at one uniform opacity.
      ctx.beginTransparencyLayer(auxiliaryInfo: nil)
      paint()
      ctx.endTransparencyLayer()
      ctx.restoreGState()
    }
  }

  private func drawStops(_ ctx: CGContext) {
    hitLabels.removeAll(keepingCapacity: true)
    let top = max(safe.top + 2, 8)
    let bottom = bounds.height - max(safe.bottom, 14)
    var occupied = [
      CGRect(x: safe.leading + 8, y: top + 52, width: 52, height: 140),
      CGRect(x: 0, y: 0, width: bounds.width, height: top),
      CGRect(x: 0, y: top, width: safe.leading + 60, height: 48),
      CGRect(x: bounds.width - safe.trailing - 60, y: top, width: safe.trailing + 60, height: 48),
      CGRect(x: bounds.midX - 105, y: top - 3, width: 210, height: 50),
    ]
    if vehicleSelected, let placement, !placement.bottom.isEmpty {
      occupied.append(CGRect(x: bounds.midX - 110, y: bottom - 30, width: 220, height: 34))
      occupied.append((state.cardRaised ? placement.raised : placement.bottom).insetBy(dx: -4, dy: -4))
    } else {
      let depth = selected == nil && !vehicleSelected ? 84.0 : 124.0
      occupied.append(CGRect(x: bounds.midX - 220, y: bottom - depth, width: 440, height: 130))
    }
    let obstacles = fleet.labelObstacles(selectedOnly: !camera.showBusesAndBadges)
    // Keep both platform dots tappable but label their shared name only once.
    var named = Set<String>()
    func label(_ text: String, at p: CGPoint, area: Bool, stop: CityRail.Stop? = nil) {
      let font = UIFont.systemFont(ofSize: area ? 10 : 12, weight: .bold)
      let style: [NSAttributedString.Key: Any] = [
        .font: font, .kern: area ? 1.1 : 0,
        .foregroundColor: night ? UIColor.white : UIColor(red: 0.06, green: 0.19, blue: 0.28, alpha: area ? 0.76 : 1),
      ]
      let size = (text as NSString).size(withAttributes: style)
      let inset = 24.0
      guard size.width + 2 * inset <= bounds.width - safe.leading - safe.trailing else { return }
      let shifts = area ? [0.0] : [0, -size.width / 2, size.width / 2]
      let options = shifts.map { shift -> CGRect in
        let x = min(bounds.width - safe.trailing - size.width - inset, max(safe.leading + inset, p.x - size.width / 2 + shift))
        return CGRect(x: x, y: p.y - size.height / 2, width: size.width, height: size.height).insetBy(dx: -6, dy: -3)
      }
      guard let box = options.first(where: { candidate in
        bounds.contains(candidate) && !occupied.contains(where: { $0.intersects(candidate) })
          && !obstacles.contains(where: { $0.intersects(candidate) })
      }) else { return }
      let rect = box.insetBy(dx: 6, dy: 3)
      if let stop, !named.insert(stop.name).inserted { return }
      occupied.append(box.insetBy(dx: -4, dy: -4))
      if let stop { hitLabels.append((box, stop)) }
      let background = night ? UIColor(red: 0.035, green: 0.09, blue: 0.19, alpha: 0.97) : UIColor.white
      if area {
        var halo = style
        halo[.strokeColor] = background
        halo[.strokeWidth] = 30
        (text as NSString).draw(at: rect.origin, withAttributes: halo)
      } else {
        background.setFill()
        UIBezierPath(roundedRect: box, cornerRadius: box.height / 2).fill()
      }
      (text as NSString).draw(at: rect.origin, withAttributes: style)
    }

    for (stop, scale) in stops {
      let p = camera.screen(stop.x, stop.y)
      guard bounds.contains(p) else { continue }
      let route = stop.lines.first.flatMap { byLine[$0] }
      let major = scale == 0
      let chosen = selected == stop
      if !major && !chosen && camera.scale < 1 { continue }
      let radius = chosen ? 6.5 : min(4, max(1.8, sqrt(camera.scale) * 2.2)) + (major ? 1.9 : 0)
      let dot = CGRect(x: p.x - radius, y: p.y - radius, width: radius * 2, height: radius * 2)
      ctx.setFillColor(UIColor.white.cgColor)
      ctx.fillEllipse(in: dot)
      ctx.setStrokeColor(color(route).cgColor)
      ctx.setLineWidth(chosen ? 4 : major ? 1.8 : 1)
      ctx.strokeEllipse(in: dot)
    }
    // The selected name has priority over nearby stop and district labels.
    if let stop = selected {
      let p = camera.screen(stop.x, stop.y)
      if bounds.contains(p) { label(stop.name, at: CGPoint(x: p.x, y: p.y - 24), area: false, stop: stop) }
    }
    for (stop, scale) in stops where stop != selected && camera.scale >= scale {
      let p = camera.screen(stop.x, stop.y)
      guard bounds.contains(p) else { continue }
      label(stop.name, at: CGPoint(x: p.x, y: p.y - 19), area: false, stop: stop)
      if !named.contains(stop.name) {
        label(stop.name, at: CGPoint(x: p.x, y: p.y + 19), area: false, stop: stop)
      }
      if scale == 0 && !named.contains(stop.name) {
        for offset in [-34.0, 34.0] where !named.contains(stop.name) {
          label(stop.name, at: CGPoint(x: p.x, y: p.y + offset), area: false, stop: stop)
        }
      }
    }
    fleet.reserved = occupied
    if camera.scale >= 12 {
      for item in rail.labels where item.name.uppercased() == item.name && CityCamera.contains(item.x, item.y) {
        let p = camera.screen(item.x, item.y)
        if bounds.contains(p) { label(item.name, at: p, area: true) }
      }
    }
  }
}
