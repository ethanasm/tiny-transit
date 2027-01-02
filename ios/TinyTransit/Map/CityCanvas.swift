import SwiftUI
import UIKit

/// Keep the camera outside the view. Returning to the corridor releases the tile
/// textures, but the next All SF visit opens at the same place and zoom.
@MainActor @Observable
final class CityMapState {
  var camera = CityCamera()
  /// The map of the phone's home as it opened, for as long as the rider leaves it there.
  var homeOpened: CityCamera?
  var selected: CityRail.Stop?
  var vehicleID: String?
  /// The vehicle whose card was opened first, kept while stepping along its line.
  private(set) var openedID: String?
  /// Whether the map keeps the card's vehicle in the middle. Moving the map by hand stops it.
  var following = false
  /// The station board the card was opened from, and the direction chosen on it.
  private(set) var board: Board?
  var modeFilter: String?
  /// What was pressed on the phone's home, until the view has seen to it.
  var phoneTap: PhoneTap?
  /// A station whose board to open once the map is up.
  var requested: CityPlanner.Place?
  /// The widget that asked for it, whose line the phone's home then opens.
  var requestedWidget: WidgetStop?
  /// Goes up with every tap on a widget, which the search and the notices make way for.
  var widgetTaps = 0

  struct Board {
    let stop: CityRail.Stop
    let direction: String?
  }

  func clearSelection() {
    selected = nil
    vehicleID = nil
    openedID = nil
    following = false
    board = nil
  }

  /// `stepping` keeps the way back to the vehicle opened first.
  func openCard(_ id: String, from board: Board? = nil, stepping: Bool = false) {
    if !stepping || openedID == nil { openedID = id }
    selected = nil
    vehicleID = id
    following = true
    self.board = board
  }

  /// A stop's board, showing one way out of it.
  func openBoard(_ stop: CityRail.Stop, direction: String?) {
    clearSelection()
    modeFilter = nil
    board = Board(stop: stop, direction: direction)
    selected = stop
  }

  /// Back to the board the card was opened from, if there was one.
  func closeCard() {
    guard vehicleID != nil else { return }
    vehicleID = nil
    openedID = nil
    following = false
    selected = board?.stop
  }

  /// The direction to choose on `stop`'s board: the one it had when the card opened over it.
  func returningDirection(at stop: CityRail.Stop) -> String? {
    defer { board = nil }
    return board?.stop == stop ? board?.direction : nil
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
  let hiddenAgencies: HiddenAgencies
  let followers: CityPlanner.Followers?
  let now: Double
  let tileHost: URL?
  let location: CityPlanner.Point?
  let trip: CityPlanner.Trip?
  let openMap: CGRect
  /// What shows of the map now, and the buttons over it. Nil is `openMap`, and no buttons.
  var uncovered: CGRect? = nil
  var controls: CGRect? = nil
  let stationBrowsing: Bool
  /// The phone's home or a stop opened from it. Nil for the map as it is everywhere else.
  var phone: PhoneMap? = nil

  func makeUIView(context: Context) -> CityCanvas { CityCanvas(rail: rail, bus: bus, styles: styles, state: state, tileHost: tileHost) }

  static func dismantleUIView(_ view: CityCanvas, coordinator: ()) {
    view.cancelTiles()
  }

  func updateUIView(_ view: CityCanvas, context: Context) {
    view.location = location
    view.trip = trip
    view.openMap = openMap
    view.uncovered = uncovered
    view.controls = controls
    view.phone = phone
    view.update(camera: state.camera, selected: state.selected, night: night, safe: safe,
                vehicles: vehicles, selectedID: state.vehicleID, now: now, modeFilter: state.modeFilter,
                onlyRegionalBuses: hiddenAgencies.onlyRegionalBuses, stationBrowsing: stationBrowsing, hidden: hiddenAgencies,
                followers: followers)
  }
}

final class CityCanvas: UIView {
  fileprivate var location: CityPlanner.Point?
  fileprivate var trip: CityPlanner.Trip? {
    didSet { if trip != oldValue { routeMask = nil } }
  }
  /// What the map is framed in, and where a vehicle it follows is held.
  var openMap: CGRect?
  /// What shows of the map at the sheet's present height, for names and VoiceOver.
  var uncovered: CGRect?
  var controls: CGRect?
  var phone: PhoneMap?
  private let phoneMarks = PhoneMarksView()
  /// The phone's map has names and marks of its own, not the stations, for the whole city and for an open stop or a trip.
  private var phoneMarked: Bool { phone != nil && !vehicleSelected && trip == nil && (camera.isOverview || phone?.pin != nil || phone?.trip != nil) }
  /// A vehicle's card and a trip have their stops at every scale.
  var stationOpacity: Double { phone == nil || vehicleSelected || trip != nil ? 1 : camera.stationNames }
  private let state: CityMapState
  private let rail: CityRail
  private let overview: UIImage?
  private let fog = CityFog()
  private struct Track {
    let mode: String
    let points: [[CGPoint]]
    let path: CGPath

    init(mode: String, paths: [[[Double]]]) {
      self.mode = mode
      let vertices = paths.map { line in
        line.compactMap { $0.count == 2 ? CGPoint(x: $0[0], y: $0[1]) : nil }
      }
      let path = CGMutablePath()
      for line in vertices { path.addLines(between: line) }
      self.path = path
      points = mode == "bart" || mode == "f" ? vertices : []
    }

    func projected(_ camera: CityCamera) -> CGPath {
      guard !points.isEmpty, camera.scale < 7 else { return path }
      let offset = CGMutablePath()
      for line in points {
        offset.addLines(between: line.map { camera.trackPosition($0.x, $0.y, mode: mode) })
      }
      return offset
    }
  }

  private let routes: [Track]
  private var modeFilter: String?
  /// A station or trip narrows the map to its own vehicles, so there's nothing to declutter.
  private var alwaysStreetRail: Bool { trip != nil || selected != nil || hiddenAgencies.hidesTrains }
  private var separateTracks: Bool { modeFilter == nil && highlight == nil && trip == nil }
  private let byLine: [String: CityRail.Route]
  private let busPath: CGPath
  private let bus: CityBus
  private let styles: [String: LineInfo]
  struct Highlight {
    let line, mode, color: String
    let direction: Int?
    let path: CGPath
  }
  private(set) var highlight: Highlight?
  private typealias Platform = (stop: CityRail.Stop, scale: Double)
  private let stops: [Platform]
  private var routeStops: [Platform] = []
  private let corners: [CityRail.Stop]
  /// The bus stops on show: at street scale, unless a line, a trip or a kind of train is picked out.
  private var shownCorners: [CityRail.Stop] {
    highlight != nil || trip != nil || modeFilter != nil || hiddenAgencies.contains(.buses) || !camera.showBusRoutes ? [] : corners
  }
  private var displayedStops: [Platform] { routeStops.isEmpty ? stops : routeStops }
  private var routeDetail: CityPlanner.Followers?
  private let fleet: CityVehicles
  private let stations = CityStations()
  private var routeMask: (camera: CityCamera, size: CGSize, line: String?, mode: String?, context: CGContext)?
  private(set) var hitLabels: [(rect: CGRect, stop: CityRail.Stop)] = []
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
  private var stationBrowsing = true
  private var stationButtons: [String: StationButton] = [:]
  private let stationModes: [String: [String]]
  private var hiddenAgencies: HiddenAgencies = []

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
    self.rail = rail.aligningStops()
    self.bus = bus
    corners = bus.corners(beside: rail).filter { CityCamera.contains($0.x, $0.y) }
    self.styles = styles
    self.state = state
    overview = (try? BundleData.url("sf/overview.jpg")).flatMap { UIImage(contentsOfFile: $0.path) }
    byLine = Dictionary(rail.routes.map { ($0.line, $0) }, uniquingKeysWith: { first, _ in first })
    let modes = byLine.mapValues(\.mode)
    stationModes = Dictionary(grouping: rail.stops, by: \.name).mapValues { platforms in
      let services = Set(platforms.flatMap(\.lines).compactMap { modes[$0] })
      return services.sorted()
    }
    stops = self.rail.stops.filter { CityCamera.contains($0.x, $0.y) }.map { ($0, $0.labelScale(modes: modes)) }.sorted { $0.1 < $1.1 }
    routes = ["bart", "train", "metro", "cable", "f"].compactMap { mode in
      let paths = rail.displayPaths(for: mode)
      return paths.isEmpty ? nil : Track(mode: mode, paths: paths)
    }
    super.init(frame: .zero)
    layer.addSublayer(fleet.pulses.layer)
    addSubview(phoneMarks)
    addSubview(fleet)
    addSubview(phoneMarks.pinView)
    fleet.onSelectedMove = { [weak self] in self?.follow($0) }
    Task.detached(priority: .utility) { [weak self] in
      await self?.installClouds(Fog.cloud)
    }
    isAccessibilityElement = false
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

  /// Keep the card's vehicle in the middle of the open map through each glide. The map redraws
  /// with the camera, so move it only once the vehicle is a point away.
  private func follow(_ pose: CityPose) {
    guard state.following, let openMap, state.camera.size != .zero else { return }
    let at = state.camera.screen(pose.x, pose.y)
    guard hypot(at.x - openMap.midX, at.y - openMap.midY) > 1 else { return }
    var camera = state.camera
    camera.focus([.init(x: pose.x, y: pose.y)], in: openMap, maxScale: camera.scale)
    if camera != state.camera { state.camera = camera }
  }

  @objc private func drag(_ g: UIPanGestureRecognizer) {
    state.following = false
    state.camera.pan(g.translation(in: self))
    g.setTranslation(.zero, in: self)
  }

  @objc private func pinch(_ g: UIPinchGestureRecognizer) {
    let p = g.location(in: self)
    if g.state == .changed, let last = pinchCentre, g.numberOfTouches > 1 {
      state.following = false
      state.camera.zoom(g.scale, at: last)
      state.camera.pan(CGPoint(x: p.x - last.x, y: p.y - last.y))
    }
    pinchCentre = p
    g.scale = 1
  }

  @objc private func tap(_ g: UITapGestureRecognizer) {
    guard trip == nil else { return }
    let point = g.location(in: self)
    let id = fleet.hit(at: point)
    // A vehicle beside the rider's dot or the pin can be meant. With both ways open the pin has nothing to do.
    if phone != nil, !vehicleSelected {
      let near = phoneMarks.hit(at: point, within: 12).flatMap { $0 == .pin && phone?.oneWay != true ? nil : $0 }
      if let hit = near ?? (id == nil ? phoneMarks.hit(at: point) : nil) {
        state.phoneTap = hit
        return
      }
      if phoneMarked {
        // Beside everything, it closes an open stop, as closer in.
        if let id { state.phoneTap = .vehicle(id) } else if state.selected != nil { state.clearSelection() }
        return
      }
    }
    if let id {
      // With a card open, another vehicle of its line is a step along it.
      let line = fleet.line(of: id)
      state.openCard(id, from: id == state.vehicleID ? state.board : nil,
                     stepping: line != nil && line == state.vehicleID.flatMap { fleet.line(of: $0) })
      return
    }
    let label = hitLabels.first { $0.rect.contains(point) }?.stop
    if !routeStops.isEmpty {
      var closest: CityRail.Stop?
      var radius = 16.0
      for (stop, _) in routeStops {
        guard let p = stopPoint(stop) else { continue }
        let d = hypot(p.x - point.x, p.y - point.y)
        if d < radius { radius = d; closest = stop }
      }
      selectStation(label ?? closest)
    } else {
      selectStation(label ?? rail.closest(to: point, camera: camera, corners: shownCorners, project: stopPoint))
    }
  }

  private func selectStation(_ stop: CityRail.Stop?) {
    // Bus stops have no rail arrival board. Keep the bus selected and
    // zoom to the named stop instead of offering unrelated predictions.
    if let stop, highlight?.mode == "bus" {
      state.following = false
      state.camera.focus([.init(x: stop.x, y: stop.y)], in: openMap ?? bounds, maxScale: max(6, state.camera.scale))
      return
    }
    if stop == nil, state.vehicleID != nil {
      state.closeCard()
    } else {
      state.clearSelection()
      state.selected = stop
    }
    // The station board includes every approaching line, including other modes.
    state.modeFilter = nil
  }

  // The canvas draws the platforms itself. Give each station one stable native
  // button even when its label was displaced or hidden by a moving train.
  private final class StationButton: UIAccessibilityElement {
    var stop: CityRail.Stop?

    override func accessibilityActivate() -> Bool {
      guard let map = accessibilityContainer as? CityCanvas, let stop,
            map.state.selected == nil, map.stationButtons[stop.name] === self else { return false }
      map.selectStation(stop)
      return true
    }
  }

  private var browsing: Bool { stationBrowsing && trip == nil && selected == nil }

  // Stations the sheet or the panel covers can't be reached.
  private var stationArea: CGRect {
    let visible = bounds.intersection(uncovered ?? openMap ?? bounds)
    return visible.isEmpty ? .zero : visible
  }

  private func updateStationButtons() {
    let area = stationArea
    if phoneMarked {
      stationButtons.removeAll()
      accessibilityElements = phoneMarks.elements(in: self, area: area, drawn: { [weak self] in self?.fleet.centre(of: $0) }) { [weak self] in self?.state.phoneTap = $0 }
      return
    }
    guard browsing, !area.isEmpty, camera.size != .zero else {
      stationButtons.removeAll()
      accessibilityElements = []
      return
    }
    var visible: [String: StationButton] = [:]
    let corners = shownCorners
    for stop in displayedStops.map(\.stop) + corners {
      guard visible[stop.name] == nil, let point = stopPoint(stop), area.contains(point),
            controls?.contains(point) != true else { continue }
      let button: StationButton
      if let existing = stationButtons[stop.name] {
        button = existing
      } else {
        button = StationButton(accessibilityContainer: self)
        button.accessibilityTraits = .button
        button.accessibilityIdentifier = "city-station-" + stop.name
      }
      // Reused VoiceOver buttons must reflect changes made in the map menu.
      let isBus = highlight?.mode == "bus"
      let isCorner = !corners.isEmpty && self.rail.isBusStop(stop)
      button.accessibilityLabel = stop.name + (isBus || isCorner ? " bus stop" : " station")
      button.accessibilityHint = isBus ? "Zoom to stop" : "Show arrivals"
      button.accessibilityValue = isBus ? nil : isCorner ? stop.lines.joined(separator: ", ") : stationModes[stop.name]?.filter { !hiddenAgencies.hidesRailMode($0) }
        .map(CityRail.serviceName).joined(separator: ", ")
      button.stop = stop
      button.accessibilityFrameInContainerSpace = CGRect(origin: point, size: .zero)
        .insetBy(dx: -22, dy: -22).intersection(area)
      visible[stop.name] = button
    }
    stationButtons = visible
    accessibilityElements = visible.values.sorted {
      let a = $0.accessibilityFrameInContainerSpace, b = $1.accessibilityFrameInContainerSpace
      if a.midY != b.midY { return a.midY < b.midY }
      if a.midX != b.midX { return a.midX < b.midX }
      return ($0.accessibilityLabel ?? "") < ($1.accessibilityLabel ?? "")
    }
    // Closer in, the phone's map has the stations again, and still the rider.
    if phone != nil, !vehicleSelected { accessibilityElements?.append(contentsOf: phoneMarks.elements(in: self, area: area, drawn: { [weak self] in self?.fleet.centre(of: $0) }) { [weak self] in self?.state.phoneTap = $0 }) }
  }

  override func accessibilityScroll(_ direction: UIAccessibilityScrollDirection) -> Bool {
    let area = stationArea
    guard browsing, !area.isEmpty, state.camera.size != .zero else { return false }
    let movement: CGPoint
    switch direction {
    case .left: movement = CGPoint(x: -area.width * 0.75, y: 0)
    case .right: movement = CGPoint(x: area.width * 0.75, y: 0)
    case .up: movement = CGPoint(x: 0, y: -area.height * 0.75)
    case .down: movement = CGPoint(x: 0, y: area.height * 0.75)
    default: return false
    }
    let previous = state.camera.centre
    state.following = false
    state.camera.pan(movement)
    guard state.camera.centre != previous else { return false }
    UIAccessibility.post(notification: .pageScrolled, argument: nil)
    return true
  }

  @objc private func doubleTap(_ g: UITapGestureRecognizer) {
    state.following = false
    state.camera.zoom(2, at: g.location(in: self))
  }

  func update(camera: CityCamera, selected: CityRail.Stop?, night: Bool, safe: EdgeInsets,
              vehicles: [CitySnapshot.Vehicle], selectedID: String?, now: Double, modeFilter: String? = nil,
              onlyRegionalBuses: Bool = false, stationBrowsing: Bool = true, hidden: HiddenAgencies = [],
              followers: CityPlanner.Followers? = nil) {
    if alwaysStreetRail != (trip != nil || selected != nil || hidden.hidesTrains) { routeMask = nil }
    hiddenAgencies = hidden
    self.stationBrowsing = stationBrowsing
    self.camera = camera
    self.selected = selected
    self.night = night
    self.safe = safe
    let vehicle = selectedID.flatMap { id in vehicles.first { $0.key == id && $0.opacity(at: now) > 0 } }
    vehicleSelected = vehicle != nil
    if self.modeFilter != modeFilter {
      self.modeFilter = modeFilter
      routeMask = nil
    }
    selectLine(for: phone?.whole == true ? nil : vehicle, details: vehicle == nil ? nil : followers)
    fleet.modeFilter = modeFilter
    // An open stop's buses and a trip's vehicles show at any scale.
    fleet.onlyRegionalBuses = onlyRegionalBuses || phone?.pin != nil || phone?.trip != nil
    fleet.alwaysStreetRail = alwaysStreetRail || phone?.trip != nil
    fleet.separateTracks = separateTracks
    fleet.update(camera: camera, selected: vehicle?.key, vehicles: vehicles, now: now, followers: Set((followers?.ids ?? []) + (followers?.ahead ?? [])))
    self.now = now
    phoneMarks.isHidden = phone == nil || vehicle != nil || trip != nil
    if let phone, !phoneMarks.isHidden {
      phoneMarks.update(phone, camera: camera, night: night, vehicles: phoneMarked ? vehicles.filter { $0.opacity(at: now) == 1 && fleet.shows($0) } : [],
                        area: uncovered ?? bounds, controls: controls)
    }
    updateStationButtons()
    loadTiles()
    setNeedsDisplay()
  }

  /// Prefer the selected direction, retaining all branches for that direction.
  /// Legacy data without direction metadata still shows the entire line.
  private func selectLine(for vehicle: CitySnapshot.Vehicle?, details: CityPlanner.Followers?) {
    if routeDetail != details || highlight?.line != vehicle?.line {
      routeDetail = details
      routeStops = []
      if let vehicle, let details {
        routeStops = details.stops.enumerated().compactMap { index, stop -> Platform? in
          guard CityCamera.contains(stop.x, stop.y) else { return nil }
          let end = index == 0 || index == details.stops.count - 1
          return (.init(name: stop.name, x: stop.x, y: stop.y, lines: [vehicle.line], major: end), end ? 0 : 1)
        }
      }
    }
    guard let vehicle else { highlight = nil; return }
    let line = vehicle.line
    let route = byLine[line]
    let mode = vehicle.isBus ? "bus" : route?.mode ?? "metro"
    let color = CityBadge(line: line, styles: styles, service: vehicle.caltrainService).color
    let direction: Int? = details.flatMap { (0...1).contains($0.direction) ? $0.direction : nil }
    if highlight?.line == line && highlight?.mode == mode && highlight?.color == color && highlight?.direction == direction { return }
    routeMask = nil
    func directed(_ paths: [[[Double]]], _ directions: [Int]?) -> [[[Double]]] {
      guard let direction, let directions, directions.count == paths.count, directions.contains(direction) else { return paths }
      return paths.indices.compactMap { directions[$0] == direction ? paths[$0] : nil }
    }
    // Bus paths are fragments. Shared pavement may occur only once in
    // the artwork even when both directions use it.
    let paths = vehicle.isBus ? bus.routes.filter { $0.line == line }.flatMap(\.paths)
                              : rail.routes.filter { $0.line == line }.flatMap { directed($0.paths, $0.directions) }
    guard !paths.isEmpty else { highlight = nil; return }
    let path = CGMutablePath()
    for points in paths {
      path.addLines(between: points.compactMap { $0.count == 2 ? CGPoint(x: $0[0], y: $0[1]) : nil })
    }
    highlight = Highlight(line: line, mode: mode, color: color, direction: direction, path: path)
  }

  // UIKit can first size the view after the SwiftUI update; include the strip
  // under the bottom controls as soon as its height is known.
  override func layoutSubviews() {
    super.layoutSubviews()
    fleet.frame = bounds
    fleet.pulses.layer.frame = bounds
    phoneMarks.frame = bounds
    phoneMarks.pinView.frame = bounds
    updateStationButtons()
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

  private func stopPoint(_ stop: CityRail.Stop) -> CGPoint? {
    // Hidden local platforms must not steal taps from a nearby major station.
    if let trip, !trip.rides.contains(where: { $0.from == stop.name || $0.to == stop.name }) { return nil }
    if highlight == nil && trip == nil && !camera.showBuses && stop != selected && stop.major != true &&
      !stop.lines.contains(where: { byLine[$0]?.mode == "bart" || byLine[$0]?.mode == "train" }) { return nil }
    if let highlight {
      guard stop.lines.contains(highlight.line) else { return nil }
    } else if let modeFilter {
      guard stop.lines.contains(where: { byLine[$0]?.mode == modeFilter }) else { return nil }
    } else if separateTracks, let line = stop.lines.first, let mode = byLine[line]?.mode {
      return camera.trackPoint(stop.x, stop.y, mode: mode)
    }
    return camera.screen(stop.x, stop.y)
  }

  override func draw(_ rect: CGRect) {
    guard camera.size != .zero, let ctx = UIGraphicsGetCurrentContext() else { return }
    let scale = camera.scale, origin = camera.screen(0, 0)
    // The art and rail lines extend beyond the camera. Clip rather than
    // stretching the last row into southern San Mateo County.
    let visible = CGRect(origin: .zero, size: phone == nil ? CityCamera.visible : CityCamera.extent)
    if phone != nil { PhoneArt.water(ctx, in: bounds, night: night) }
    ctx.saveGState()
    ctx.translateBy(x: origin.x, y: origin.y)
    ctx.scaleBy(x: scale, y: scale)
    ctx.clip(to: visible)
    overview?.draw(in: CGRect(origin: .zero, size: CityCamera.extent))
    for key in tiles.keys.sorted(by: { $0.level < $1.level }) {
      tiles[key]?.draw(in: key.rect)
    }
    ctx.restoreGState()
    if phone != nil { PhoneArt.soften(ctx, in: bounds, edge: origin.y, scale: scale, night: night) }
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
    stations.drawHalls(ctx, scale: scale)
    drawRoutes(ctx, scale: scale)
    ctx.restoreGState()
    if phone == nil { fog.draw(camera: camera, bounds: bounds, night: night) }
    if phoneMarked {
      hitLabels.removeAll(keepingCapacity: true)
      fleet.reserved = phoneMarks.reserved
    } else if stationOpacity < 1 {
      ctx.saveGState()
      ctx.setAlpha(stationOpacity)
      ctx.beginTransparencyLayer(auxiliaryInfo: nil)
      drawStops(ctx)
      ctx.endTransparencyLayer()
      ctx.restoreGState()
    } else { drawStops(ctx) }
    drawPins(ctx)
  }

  private func drawPins(_ ctx: CGContext) {
    func dot(_ p: CityPlanner.Point, _ radius: Double, _ color: UIColor, halo: Bool = false) {
      let at = camera.screen(p.x, p.y)
      let box = CGRect(origin: at, size: .zero).insetBy(dx: -radius, dy: -radius)
      if halo {
        ctx.setFillColor(color.withAlphaComponent(0.32).cgColor)
        ctx.fillEllipse(in: box.insetBy(dx: -13, dy: -13))
      }
      ctx.setFillColor(color.cgColor)
      ctx.fillEllipse(in: box)
      ctx.setStrokeColor(UIColor.white.cgColor)
      ctx.setLineWidth(3)
      ctx.strokeEllipse(in: box)
    }
    if let trip {
      for ride in trip.rides {
        if let p = ride.path.first { dot(p, 5, .systemBlue) }
        if let p = ride.path.last { dot(p, 5, .systemBlue) }
      }
      if let p = trip.legs.first?.path.first { dot(p, 8, .systemBlue) }
      if let p = trip.legs.last?.path.last { dot(p, 10, .systemRed) }
    }
    if let location, phoneMarks.isHidden { dot(location, 8, .systemBlue, halo: true) }
  }

  func drawRoutes(_ ctx: CGContext, scale: Double) {
    // A selection isolates the whole service, including both directions and
    // branches. Restore the other tracks and bus routes when it clears.
    if let highlight {
      Self.drawRoute(ctx, path: highlight.path, mode: highlight.mode, scale: scale,
                     stroke: UIColor(Color(hex: highlight.color)), halo: .white, selected: true)
      return
    }
    if let trip {
      func line(_ points: [CityPlanner.Point]) -> CGPath {
        let path = CGMutablePath()
        path.addLines(between: points.map { CGPoint(x: $0.x, y: $0.y) })
        return path
      }
      func ride(_ leg: CityPlanner.Leg, _ points: [CityPlanner.Point]) {
        guard points.count > 1 else { return }
        Self.drawRoute(ctx, path: line(points), mode: leg.mode, scale: scale,
                       stroke: UIColor(Color(hex: CityBadge(line: leg.line, styles: styles).color)), halo: .white, selected: true)
      }
      if let next = trip.rides.first { ride(next, trip.approach) }
      for leg in trip.legs {
        if leg.walking {
          let path = line(leg.path)
          ctx.saveGState()
          ctx.setLineDash(phase: 0, lengths: [0.2 / scale, 8 / scale])
          for width in [7.0, 4.0] {
            ctx.addPath(path)
            ctx.setLineWidth(width / scale)
            ctx.setStrokeColor((width == 7 ? UIColor.black : .white).cgColor)
            ctx.strokePath()
          }
          ctx.restoreGState()
        } else {
          ride(leg, leg.path)
        }
      }
      return
    }
    if let phone {
      let quiet = phone.pin != nil || phone.trip != nil
      if !quiet { drawBusRoutes(ctx, scale: scale) }
      PhoneArt.network(ctx, routes.filter { quiet && modeFilter != nil || shows($0) }.map { ($0.projected(camera), $0.mode) }, scale: scale, quiet: quiet, night: night)
      if let trip = phone.trip { PhoneArt.walks(ctx, trip.walks, scale: scale) }
      PhoneArt.picked(ctx, phone.routes, scale: scale)
      return
    }
    drawBusRoutes(ctx, scale: scale)
    for route in routes where shows(route) {
      let path = separateTracks ? route.projected(camera) : route.path
      Self.drawRoute(ctx, path: path, mode: route.mode, scale: scale,
                     stroke: Self.ink(mode: route.mode, night: night), halo: Self.edge(night: night))
    }
  }

  /// Streetcar and cable car tracks come and go with their vehicles.
  private func shows(_ route: Track) -> Bool {
    modeFilter == nil ? !CityRail.isStreetRail(route.mode) || camera.showStreetRail || alwaysStreetRail : route.mode == modeFilter
  }

  private func drawBusRoutes(_ ctx: CGContext, scale: Double) {
    guard modeFilter == nil && camera.showBusRoutes else { return }
    ctx.setStrokeColor(UIColor(red: 0.9, green: 0.13, blue: 0.17, alpha: night ? 0.85 : 0.72).cgColor)
    ctx.setLineWidth(2.2 / scale)
    ctx.addPath(busPath)
    ctx.strokePath()
  }

  static func ink(mode: String, night: Bool) -> UIColor {
    if mode == "cable" { return UIColor(Color(hex: night ? "#ecd4ac" : "#7c6146")) }
    return UIColor(Color(hex: night ? "#e6ecf6" : "#35485a"))
  }

  static func edge(night: Bool) -> UIColor {
    night ? UIColor(Color(hex: "#0e1b2c")) : .white
  }

  /// The legend and collision mask use these same screen-space strokes.
  static func drawRoute(_ ctx: CGContext, path: CGPath, mode: String, scale: Double, stroke: UIColor,
                        halo: UIColor, selected: Bool = false) {
    let unit = CityCamera.trackUnit(scale)
    func layer(_ width: Double, _ color: UIColor) {
      ctx.setLineWidth(width * unit / scale)
      ctx.setStrokeColor(color.cgColor)
      ctx.addPath(path)
      ctx.strokePath()
    }
    func paint() {
      if selected {
        layer(12, UIColor(Color(hex: "#122035")))
        layer(10, halo)
        layer(6.5, stroke)
        return
      }
      switch mode {
      case "bart":
        layer(10, halo)
        layer(7.5, stroke)
        layer(2, halo)
      case "train":
        layer(9, halo)
        layer(7, stroke)
        layer(3.5, halo)
        ctx.saveGState()
        ctx.setLineCap(.butt)
        ctx.setLineDash(phase: 0, lengths: [1.3 * unit / scale, 7 * unit / scale])
        layer(9, stroke)
        ctx.restoreGState()
      case "cable":
        layer(6, halo)
        layer(3.8, stroke)
        layer(1, halo)
      case "f":
        layer(6, halo)
        layer(4, stroke)
        layer(1.6, halo)
      default:
        layer(6.5, halo)
        layer(4, stroke)
      }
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

  /// Reuse the route renderer so the clearance includes casings, bends,
  /// the faded BART crossing, and just the selected service when isolated.
  /// One pixel per two points rounds outwards and keeps the mask small.
  private func labelMask() -> CGContext? {
    if let mask = routeMask, mask.camera == camera, mask.size == bounds.size,
       mask.line == highlight?.line, mask.mode == highlight?.mode { return mask.context }
    let w = Int(ceil(bounds.width / 2)), h = Int(ceil(bounds.height / 2))
    guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { return nil }
    let origin = camera.screen(0, 0)
    ctx.translateBy(x: origin.x / 2, y: CGFloat(h) - origin.y / 2)
    ctx.scaleBy(x: camera.scale / 2, y: -camera.scale / 2)
    ctx.clip(to: CGRect(origin: .zero, size: CityCamera.visible))
    ctx.setLineCap(.round)
    ctx.setLineJoin(.round)
    drawRoutes(ctx, scale: camera.scale)
    routeMask = (camera, bounds.size, highlight?.line, highlight?.mode, ctx)
    return ctx
  }

  private func drawStops(_ ctx: CGContext) {
    let mask = labelMask()
    let pixels = mask?.data?.assumingMemoryBound(to: UInt32.self)
    func crossesRoute(_ box: CGRect) -> Bool {
      guard let mask, let pixels else { return false }
      let left = max(0, Int(box.minX / 2)), right = min(mask.width, Int(ceil(box.maxX / 2)))
      let top = max(0, Int(box.minY / 2)), bottom = min(mask.height, Int(ceil(box.maxY / 2)))
      for y in top..<bottom {
        let row = pixels + y * (mask.bytesPerRow / 4)
        for x in left..<right where row[x] != 0 { return true }
      }
      return false
    }
    hitLabels.removeAll(keepingCapacity: true)
    // The new home's search lies over the map.
    let top = max(safe.top, 14, phone == nil ? 0 : uncovered?.minY ?? 0)
    var occupied = [CGRect(x: 0, y: 0, width: bounds.width, height: top)]
    if let controls { occupied.append(controls.insetBy(dx: -6, dy: -4)) }
    occupied += phone?.covered ?? []
    if let openMap = uncovered ?? openMap {
      occupied += [
        CGRect(x: 0, y: openMap.maxY, width: bounds.width, height: max(0, bounds.height - openMap.maxY)),
        CGRect(x: 0, y: 0, width: openMap.minX, height: bounds.height),
        CGRect(x: openMap.maxX, y: 0, width: max(0, bounds.width - openMap.maxX), height: bounds.height),
      ]
    }
    if let location {
      occupied.append(CGRect(origin: camera.screen(location.x, location.y), size: .zero).insetBy(dx: -12, dy: -12))
    }
    // Names and vehicle badges keep clear of the exit signs.
    let signs = stations.drawExits(camera: camera, in: bounds)
    let obstacles = fleet.labelObstacles(avoiding: vehicleSelected ? occupied : [])
    occupied += signs
    // Keep both platform dots tappable but label their shared name only once.
    var named = Set<String>()
    var leaders: [CGRect] = []
    func connect(_ p: CGPoint, to box: CGRect) {
      // Approach the rounded label from the nearest side. Stop the hairline
      // where it reaches the route casing, leaving both route and dot intact.
      let r = min(10, box.height / 2)
      let anchor = CGPoint(x: min(box.maxX - r, max(box.minX + r, p.x)),
                           y: min(box.maxY - r, max(box.minY + r, p.y)))
      let distance = hypot(p.x - anchor.x, p.y - anchor.y)
      guard distance > r + 15 else { return }
      let dx = (p.x - anchor.x) / distance, dy = (p.y - anchor.y) / distance
      var end = anchor
      for step in stride(from: r, to: distance - 6, by: 1.0) {
        let point = CGPoint(x: anchor.x + dx * step, y: anchor.y + dy * step)
        let sample = CGRect(origin: point, size: .zero).insetBy(dx: -1, dy: -1)
        if crossesRoute(sample) || occupied.contains(where: { $0.intersects(sample) }) { break }
        end = point
      }
      guard hypot(end.x - anchor.x, end.y - anchor.y) > r + 3 else { return }
      leaders.append(CGRect(origin: anchor, size: .zero).union(CGRect(origin: end, size: .zero)).insetBy(dx: -2, dy: -2))
      ctx.setStrokeColor(UIColor(white: night ? 1 : 0.08, alpha: 0.76).cgColor)
      ctx.setLineWidth(1.25)
      ctx.strokeLineSegments(between: [anchor, end])
    }
    func label(_ text: String, at p: CGPoint, stop: CityRail.Stop? = nil, major: Bool = false, wrap: Bool = false) {
      let area = stop == nil
      guard area || !named.contains(text) else { return }
      let font = UIFont.systemFont(ofSize: area ? 10 : camera.showBuses ? 12 : 11, weight: .bold)
      let style: [NSAttributedString.Key: Any] = [
        .font: font, .kern: area ? 1.1 : 0,
        .foregroundColor: night ? UIColor.white : UIColor(red: 0.06, green: 0.19, blue: 0.28, alpha: area ? 0.76 : 1),
      ]
      let rows = wrap ? text.split(whereSeparator: { $0 == "–" || $0 == "/" })
        .map { $0.trimmingCharacters(in: .whitespaces) } : [text]
      // A loop, not `map`: Xcode 26's compiler takes a closure over `style` for a data race.
      var widths: [CGFloat] = []
      for row in rows { widths.append((row as NSString).size(withAttributes: style).width) }
      let size = CGSize(width: widths.max() ?? 0, height: CGFloat(rows.count) * font.lineHeight)
      let inset = 14.0
      guard size.width + 2 * inset <= bounds.width - safe.leading - safe.trailing else { return }
      let half = size.width / 2
      var options: [(Double, Double)] = []
      if area { options.append((0, 0)) }
      for dy in [-21.0, 21.0] {
        for dx in [0, -half, half] { options.append((dx, dy)) }
      }
      if !area {
        // A diagonal or vertical line often cuts all three centred boxes.
        // Try beside the platform, then move the name around the junction.
        for dy in [0.0, -18, 18] {
          options += [(-half - 18, dy), (half + 18, dy)]
        }
        if major {
          for dy in [-33.0, 33.0, -44.0, 44.0] {
            for dx in [0, -half / 2, half / 2, -half, half, -half - 18, half + 18] { options.append((dx, dy)) }
          }
          for dy in [0.0, -16, 16, -28, 28] {
            options += [(-half - 32, dy), (half + 32, dy), (-half - 44, dy), (half + 44, dy)]
          }
        }
      }
      var placement: CGRect?
      for (dx, dy) in options {
        let x = min(bounds.width - safe.trailing - size.width - inset, max(safe.leading + inset, p.x - half + dx))
        let box = CGRect(x: x, y: p.y + dy - size.height / 2, width: size.width, height: size.height)
          .insetBy(dx: -6, dy: -3)
        guard bounds.contains(box), !occupied.contains(where: { $0.intersects(box) }),
              !leaders.contains(where: { $0.intersects(box) }),
              !obstacles.contains(where: { $0.intersects(box.insetBy(dx: -4, dy: -4)) }),
              !crossesRoute(box) else { continue }
        placement = box
        break
      }
      guard let box = placement else {
        if major && !wrap && (text.contains("–") || text.contains("/")) {
          label(text, at: p, stop: stop, major: true, wrap: true)
        }
        return
      }
      let rect = box.insetBy(dx: 6, dy: 3)
      if let stop {
        named.insert(stop.name)
        hitLabels.append((box, stop))
        connect(p, to: box)
      }
      occupied.append(box.insetBy(dx: -4, dy: -4))
      let background = night ? UIColor(red: 0.035, green: 0.09, blue: 0.19, alpha: 0.97) : UIColor.white
      if area {
        var halo = style
        halo[.strokeColor] = background
        halo[.strokeWidth] = 30
        (text as NSString).draw(at: rect.origin, withAttributes: halo)
      } else {
        background.setFill()
        UIBezierPath(roundedRect: box, cornerRadius: min(10, box.height / 2)).fill()
      }
      for (i, row) in rows.enumerated() {
        let point = CGPoint(x: rect.midX - widths[i] / 2, y: rect.minY + CGFloat(i) * font.lineHeight)
        (row as NSString).draw(at: point, withAttributes: style)
      }
    }

    let dotFill = Self.edge(night: night)
    let dotStroke = Self.ink(mode: "metro", night: night)
    // A bus stop opened from the list of departures nearby can be on show further out.
    let corner = selected.flatMap { rail.isBusStop($0) ? $0 : nil }
    for stop in shownCorners.filter({ $0 != corner }) + (corner.map { [$0] } ?? []) {
      let p = camera.screen(stop.x, stop.y)
      guard bounds.contains(p) else { continue }
      let radius = stop == selected ? 6.5 : 3.2
      let dot = CGRect(x: p.x - radius, y: p.y - radius, width: radius * 2, height: radius * 2)
      ctx.setFillColor(dotFill.cgColor)
      ctx.fillEllipse(in: dot)
      ctx.setStrokeColor((stop == selected ? UIColor.systemBlue : UIColor(red: 0.9, green: 0.13, blue: 0.17, alpha: 1)).cgColor)
      ctx.setLineWidth(stop == selected ? 4 : 1.4)
      ctx.strokeEllipse(in: dot)
    }
    var overviewNames = Set<String>()
    for (stop, scale) in displayedStops {
      guard let p = stopPoint(stop), bounds.contains(p) else { continue }
      let major = scale == 0 || trip != nil
      let chosen = selected == stop
      if highlight == nil && !camera.showBuses && !chosen {
        guard major, selected?.name != stop.name, overviewNames.insert(stop.name).inserted else { continue }
      }
      let radius = chosen ? 6.5 : min(4, max(1.8, sqrt(camera.scale) * 2.2)) + (major ? 1.9 : 0)
      let dot = CGRect(x: p.x - radius, y: p.y - radius, width: radius * 2, height: radius * 2)
      ctx.setFillColor(dotFill.cgColor)
      ctx.fillEllipse(in: dot)
      ctx.setStrokeColor((chosen ? UIColor.systemBlue : dotStroke).cgColor)
      ctx.setLineWidth(chosen ? 4 : major ? 1.8 : 1)
      ctx.strokeEllipse(in: dot)
    }
    // The selected name has priority over nearby stop and district labels.
    if let stop = selected, let p = stopPoint(stop), bounds.contains(p) {
      label(stop.name, at: p, stop: stop, major: true)
    }
    for (stop, scale) in displayedStops where stop != selected && (camera.scale >= scale || trip != nil || highlight != nil) {
      if let p = stopPoint(stop), bounds.contains(p) { label(stop.name, at: p, stop: stop, major: scale == 0) }
    }
    if highlight == nil && modeFilter == nil && trip == nil && camera.scale >= 12 {
      for item in rail.labels where item.name.uppercased() == item.name && CityCamera.contains(item.x, item.y) {
        let p = camera.screen(item.x, item.y)
        if bounds.contains(p) { label(item.name, at: p) }
      }
    }
    fleet.reserved = occupied
  }
}
