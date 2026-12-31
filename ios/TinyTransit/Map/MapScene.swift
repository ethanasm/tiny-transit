// The illustrated map in SpriteKit: tiles, the tunnel band, vehicle sprites, badges and station
// labels. The view maths is MapCamera, in UIKit points with y down, as on the web page. The scene's
// anchor is its top-left corner, so a screen point (x, y) is scene point (x, -y), and the world node
// holds image px at (x, -y) under the camera's scale and offset.
import SpriteKit
import UIKit

/// A vehicle as it is drawn in one frame: where the fleet has it, and how much of it shows.
private struct Shown {
  /// The vehicle's id, or for one fading out after it left (a ghost) its id and a number.
  var key: String
  enum Source {
    case corridor(Vehicle)
    case regional(MarketBus, RegionalBus)
  }
  var source: Source
  var id: String {
    switch source {
    case .corridor(let vehicle): vehicle.id
    case .regional(let bus, _): bus.id
    }
  }
  var route: String {
    switch source {
    case .corridor(let vehicle): vehicle.line
    case .regional(let bus, _): bus.line
    }
  }
  var placement: Placement
  var fresh: Freshness
  var line: LineInfo?
  var layout: TrainLayout
  /// 0 to 1: fading in or out, at the art's edge, across a correction.
  var show: Double
  /// The fleet's presence alone: how far into sight it is.
  var presence: Double
  var ghost: Bool
  /// The track it runs on (its index in Tracks.all), if any.
  var track: Int?
  var s: Double?
  /// 0 in the open, 1 behind a building or underground (Behind): drawn dimmed with an outline, never hidden.
  var behind = 0.0
}

/// What a vehicle's node is built from. The node is rebuilt only when this changes.
private struct NodeLook: Equatable {
  var cars: [SpriteName]
  var mirror: Bool
  var selected: Bool
  var estimated: Bool
}

@MainActor
private final class VehicleNode {
  let node = SKNode()
  var sprites: [SKSpriteNode] = []
  /// The selected vehicle's blue glow.
  var halo: SKShapeNode?
  /// The dashed outline of an estimated position, in the open.
  var dashed: SKShapeNode?
  /// Out of sight: a white outline over a dark edge.
  var behindEdge: SKShapeNode?
  var behindLine: SKShapeNode?
  var look: NodeLook?
  /// The zoom its outlines were drawn for: their pads and lines are in screen points.
  var scale = 0.0
  /// The car layout its outlines were last drawn for (outlineKey); nil when they need drawing.
  var outlineKey: [Int32]?

  var hasOutlines: Bool { halo != nil || dashed != nil || behindLine != nil }
  var outlines: [SKShapeNode] { [halo, dashed, behindEdge, behindLine].compactMap { $0 } }
}

/// A vehicle less in sight than this can't be tapped: it is fading in or out (TAP_PRESENCE in layer.ts).
let tapPresence = 0.35

/// The server clock the model hands the scene, read by the motion clock.
private final class ClockSource {
  var now: () -> Double = { Date().timeIntervalSince1970 }
}

/// The camera as SwiftUI sees it: the slider's thumb and the rail follow it. Updated only when it changes.
@MainActor
@Observable
final class CameraFeed {
  fileprivate(set) var cam: MapCamera
  init(_ cam: MapCamera) { self.cam = cam }
}

/// What the bars, the sheet or the docked panel cover of the map.
struct MapCover: Equatable {
  var insets: MapCamera.Insets
  var docked: Bool
}

@MainActor
final class MapScene: SKScene {
  let geometry: MapGeometry
  var manifest: MapManifest { geometry.manifest }
  private(set) var cam: MapCamera

  /// Called when the user moves the map by hand.
  var onUserMove: (() -> Void)?
  /// Called with the id of a vehicle the user tapped.
  var onTapVehicle: ((String) -> Void)?
  /// Called when a tap lands on no vehicle.
  var onTapEmpty: (() -> Void)?

  private let world = SKNode()
  private let tileLayer = SKNode()
  private let vehicleLayer = SKNode()
  private let overlay = SKNode()
  private(set) var night = false
  private var windows: WindowIndex?
  private var tiles: [String: SKSpriteNode] = [:]
  /// The moving water on the bay, once its mask has been read.
  private var water: WaterLayer?
  /// The fog where the art ends, once its cloud texture is made.
  private var fog: FogLayer?
  private let tunnelLayer = SKNode()
  private var tunnel: (body: SKShapeNode, rails: SKShapeNode, edges: SKShapeNode, divider: SKShapeNode, platforms: SKShapeNode)?
  /// Where the band runs, and the tile copies that fade it over buildings once the mask is read.
  private var bandCells = BandCells()
  /// Half the band's outline in map px (TunnelPaths.outlineHalf): the veil stays on near it (TunnelFade.openOffBand).
  private var bandHalf = 0.0
  private var bandBodies: [TunnelFade.Body] = []
  private var veil: TunnelVeil?
  private var veils: [String: SKSpriteNode] = [:]
  private var vehicleNodes: [String: VehicleNode] = [:]
  private var badgeNodes: [String: SKSpriteNode] = [:]
  /// The line each badge was drawn for, by the same key.
  private var badgeLines: [String: String] = [:]
  private lazy var stations = MarketStations(manifest, places: geometry.staticData.places)
  private lazy var streetSigns = MarketStreetSigns(manifest)
  private var labelNodes: [(node: SKSpriteNode, at: Pt)] = []
  /// Every vehicle moving along its track: fed each snapshot, asked where each is every frame.
  private var fleet: Fleet
  private let tracks: Tracks
  /// Where the tracks are one: worked out once, for every fleet built on these tracks.
  private let shared: SharedTracks
  private let extent: [ImageRect]?
  /// The latest snapshot taken: the fleet is built again from it when Reduce Motion changes, and a
  /// selected vehicle that is not drawn is followed where the feed has it.
  private var lastSnapshot: Snapshot?
  /// Reduce Motion, read when the scene is made and kept up to date by its notification.
  private var reduceMotion: Bool
  /// How hot the phone is running, kept up to date by its notification: the frame rate drops when hot.
  private var thermal = ProcessInfo.processInfo.thermalState
  private let lines: [String: LineInfo]
  private let clockSource: ClockSource
  private let motionClock: MotionClock
  /// The vehicles as drawn in the latest frame, ghosts included.
  private var shown: [Shown] = []
  /// The layout of each vehicle in the latest frame, by id. Ghosts are left out.
  private var layouts: [String: TrainLayout] = [:]
  private var selectedId: String?
  private var calloutNode: SKSpriteNode?
  private var calloutText: String?
  private var textures = TextureCache()
  private var occlusion: OcclusionMask?
  private var surfaceRails: SurfaceRails?
  private var behind: Behind

  /// Following keeps the selected vehicle in view; recentre brings it to the middle once.
  private(set) var following = false
  private var recentre = false
  /// An eased move of the middle of the open map to an image point, from the slider's station labels.
  private var glide: (from: Pt, to: Pt, start: TimeInterval?, duration: Double)?
  let feed: CameraFeed
  /// Set once the map is moved by hand (or by the slider); cleared when it is centred on a place.
  private(set) var handMoved = false
  /// Pinched to another zoom by hand. A pan does not count.
  private(set) var zoomedByHand = false
  /// Where the app opens with no place chosen (Logic/Opening.swift).
  let opening: Opening
  /// Where the opening view points, until the map is moved, a place is chosen or a vehicle is selected.
  private var openingAim: Pt?
  /// True while the opening view's own zoom is in effect: going to a place then returns to the usual zoom.
  private var framed = false
  /// The planner is in a panel beside the map, not a sheet over it.
  private var docked = false
  /// Points per image px when the app opens on a place.
  static let placeZoom = 0.8
  /// The rectangles the art fills: its extent, or the whole image.
  private let drawn: [ImageRect]
  private lazy var busArea = drawnArea(drawn, width: manifest.width, height: manifest.height)
  private var marketBuses: [String: MarketBusRun] = [:]
  /// Where the view points after going to a place, until the map is moved or follows a vehicle.
  private var placeAim: Pt?

  /// `realClock`: seconds on a clock that only runs forwards, for the motion clock. Tests pass their
  /// own, and their own `reduceMotion`.
  init(
    geometry: MapGeometry, size: CGSize, extent: [ImageRect]? = nil,
    realClock: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime },
    reduceMotion: Bool = UIAccessibility.isReduceMotionEnabled
  ) {
    self.reduceMotion = reduceMotion
    let geometry = TunnelPaths.alignWaterfront(geometry)
    self.geometry = geometry
    drawn = drawnRects(extent, width: geometry.manifest.width, height: geometry.manifest.height)
    cam = MapCamera(imageWidth: geometry.manifest.width, imageHeight: geometry.manifest.height, width: size.width, height: size.height, extent: extent)
    opening = openingView(geometry.manifest, cam.bands, geometry.staticData.places)
    feed = CameraFeed(cam)
    let staticData = geometry.staticData
    // The last of a repeated line wins, as in modeLookup and on the page.
    lines = Dictionary(staticData.lines.map { ("\($0.agency.rawValue):\($0.line)", $0) }, uniquingKeysWith: { _, b in b })
    let tracks = Tracks(geometry: geometry)
    self.tracks = tracks
    behind = Behind(reducedMotion: reduceMotion, deck: FourthStreetDeck(tracks))
    let shared = SharedTracks(tracks.all)
    self.shared = shared
    self.extent = extent
    fleet = Fleet(tracks, modeOf: modeLookup(staticData), reducedMotion: reduceMotion, drawn: extent, shared: shared)
    let source = ClockSource()
    clockSource = source
    motionClock = MotionClock({ source.now() }, real: realClock)
    super.init(size: size)
    anchorPoint = CGPoint(x: 0, y: 1)
    scaleMode = .resizeFill
    backgroundColor = UIColor(red: 0x3b / 255, green: 0x3f / 255, blue: 0x47 / 255, alpha: 1)
    addChild(world)
    addChild(overlay)
    NotificationCenter.default.addObserver(
      self, selector: #selector(reduceMotionChanged), name: UIAccessibility.reduceMotionStatusDidChangeNotification, object: nil)
    NotificationCenter.default.addObserver(
      self, selector: #selector(thermalStateChanged), name: ProcessInfo.thermalStateDidChangeNotification, object: nil)
    world.addChild(tileLayer)
    world.addChild(vehicleLayer)
    overlay.zPosition = 100
    world.addChild(stations.root)
    buildTunnel()
    buildLabels()
    loadWater()
    loadFog()
    loadTunnelFade()
    // Frame Embarcadero and the Ferry Building together until a place is chosen.
    cam.zoom(by: Self.placeZoom / cam.scale, at: Pt(x: 0, y: 0))
    openingAim = opening.centre
    aimAtOpening()
    layout()
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("not used") }

  /// Frames a second to ask the view for. 120 on a ProMotion screen (Info.plist lets an iPhone go
  /// past 60), but 60 with Reduce Motion on, when vehicles step every 3 s and the water holds still
  /// so more frames show nothing, and while the phone is hot.
  nonisolated static func framesPerSecond(reduceMotion: Bool, thermal: ProcessInfo.ThermalState) -> Int {
    reduceMotion || thermal == .serious || thermal == .critical ? 60 : 120
  }

  var framesPerSecond: Int { Self.framesPerSecond(reduceMotion: reduceMotion, thermal: thermal) }

  override func didMove(to view: SKView) {
    super.didMove(to: view)
    view.preferredFramesPerSecond = framesPerSecond
  }

  /// Posted on whichever thread changed it.
  @objc nonisolated private func thermalStateChanged() {
    Task { @MainActor [weak self] in
      guard let self else { return }
      thermal = ProcessInfo.processInfo.thermalState
      view?.preferredFramesPerSecond = framesPerSecond
    }
  }

  override func didChangeSize(_ oldSize: CGSize) {
    guard size.width > 0, size.height > 0 else { return }
    cam.resize(width: size.width, height: size.height)
    aimAtOpening()
    layout()
  }

  // MARK: - Camera

  /// What covers the map now, as MapView was last given it. Taken at the next frame, not from an
  /// onChange: the sheet can settle over several layout passes in one frame as the app opens, when
  /// SwiftUI may skip an onChange, and the map then stayed centred as if there were no sheet.
  var cover: MapCover?

  func setInsets(top: Double, bottom: Double, left: Double = 0, right: Double = 0, docked: Bool = false) {
    let next = MapCamera.Insets(top: top, bottom: bottom, left: left, right: right)
    guard next != cam.insets || docked != self.docked else { return }
    self.docked = docked
    // Until the map is moved by hand, the middle stays put as the panels settle, as on the page.
    // A chosen place is aimed at again, since what the sheet covers changes how far the map goes,
    // and so is the opening view, fitted again to the space the top bar leaves.
    if let placeAim {
      cam.insets = next
      cam.centre(near: placeAim)
    } else if openingAim != nil {
      cam.insets = next
      aimAtOpening()
    } else {
      cam.setInsets(next, keepMiddle: !handMoved)
    }
    layout()
  }

  func pan(by dx: Double, _ dy: Double) {
    glide = nil
    cam.pan(by: dx, dy)
    userMoved()
  }

  func zoom(by factor: Double, at p: CGPoint) {
    glide = nil
    zoomedByHand = true
    cam.zoom(by: factor, at: Pt(x: p.x, y: p.y))
    userMoved()
  }

  /// Go to a place: its own point, or for a stop the art does not reach the nearest drawn point to
  /// it, as near the middle of the open map as the camera gets.
  func centre(on p: some Located) {
    leaveOpening()
    handMoved = false
    let aim = nearestDrawn(drawn, project(manifest, p))
    placeAim = aim
    cam.centre(near: aim)
    layout()
  }

  /// The slider: put a point of Market Street in the middle of the open map at once. Counts as a
  /// move by hand.
  func centreAlong(_ p: Pt) {
    glide = nil
    cam.centreAlong(p)
    userMoved()
  }

  /// The slider's station labels: ease the middle of the open map to a point.
  func glide(to p: Pt) {
    let from = cam.toImage(cam.openMiddle)
    let screenPx = hypot(p.x - from.x, p.y - from.y) * cam.scale
    handMoved = true
    placeAim = nil
    openingAim = nil
    following = false
    recentre = false
    onUserMove?()
    if reduceMotion {
      glide = nil
      cam.centreAlong(p)
      layout()
      return
    }
    glide = (from, p, nil, min(0.65, 0.22 + screenPx * 0.00012))
  }

  private func userMoved() {
    handMoved = true
    placeAim = nil
    openingAim = nil
    following = false
    recentre = false
    onUserMove?()
    layout()
  }

  /// Zoom so the opening frame fits the open map (openingScale), then put it in the middle.
  private func aimAtOpening() {
    guard var aim = openingAim else { return }
    if let s = openingScale(opening, height: cam.height, top: cam.insets.top, docked: docked, usual: Self.placeZoom) {
      framed = true
      cam.zoom(by: s / cam.scale, at: Pt(x: 0, y: 0))
      if !docked { aim.y += Opening.creditsHeight / (2 * cam.scale) }
    }
    cam.centre(on: aim)
  }

  /// Leave the opening view: back to the usual zoom, about the middle of the open map, unless the
  /// map has been zoomed by hand since (a pan keeps the frame's zoom). Going to a place, picking a
  /// trip and selecting a vehicle all leave it, so nothing is followed or planned at its wide frame.
  func leaveOpening() {
    if framed && !zoomedByHand { cam.zoom(by: Self.placeZoom / cam.scale, at: cam.openMiddle) }
    framed = false
    openingAim = nil
    layout()
  }

  /// Whether the middle of the open map is still in the opening's hold, and not zoomed in by hand
  /// past the usual zoom to look at something closely (the page's findHere).
  var inOpeningHoldNow: Bool {
    let close = zoomedByHand && cam.scale > max(Self.placeZoom, cam.minScale) + 1e-6
    return !close && inOpeningHold(opening, cam.toImage(cam.openMiddle))
  }

  func tap(at p: CGPoint) {
    let at = Pt(x: p.x, y: p.y)
    var best: (id: String, d: Double)?
    for item in shown where !item.ghost && item.presence >= tapPresence {
      if case .regional = item.source, let badge = badgeNodes[item.key], !badge.isHidden,
        badge.frame.contains(CGPoint(x: p.x, y: -p.y)) {
        best = (item.id, 0)
        continue
      }
      guard let d = tapDistance(item.layout, lead: item.placement.point, scale: cam.scale, toScreen: { cam.toScreen($0) }, tap: at) else { continue }
      if best == nil || d < best!.d { best = (item.id, d) }
    }
    if let best { onTapVehicle?(best.id) } else { onTapEmpty?() }
  }

  /// Puts every layer where the camera says, and loads or drops tiles.
  private func layout() {
    stations.layout(cam)
    surfaceRails?.layout(scale: cam.scale)
    if feed.cam != cam { feed.cam = cam }
    world.position = CGPoint(x: cam.ox, y: -cam.oy)
    world.setScale(cam.scale)
    updateTiles()
    if let tunnel {
      let px = 1 / cam.scale  // one point in image px
      tunnel.rails.lineWidth = 1.1 * px
      tunnel.divider.lineWidth = 1 * px
      tunnel.edges.lineWidth = 1 * px
      tunnel.platforms.lineWidth = 1.5 * px
    }
    layoutOverlay()
  }

  override func update(_ currentTime: TimeInterval) {
    if let cover {
      let i = cover.insets
      setInsets(top: i.top, bottom: i.bottom, left: i.left, right: i.right, docked: cover.docked)
    }
    stepGlide(currentTime)
    stepVehicles()
    follow()
    layoutOverlay()
    // With reduced motion the water and the fog hold still, as on the page.
    water?.step(currentTime, scale: cam.scale, still: reduceMotion)
    fog?.step(currentTime, cam: cam, still: reduceMotion)
  }

  /// Makes the fog's cloud texture off the main thread, then puts the fog over the map.
  private func loadFog() {
    let area = drawnArea(extent, width: manifest.width, height: manifest.height)
    let pxPerMetre = manifest.pxPerMetre
    Task.detached(priority: .utility) { [weak self] in
      let cloud = Fog.cloud
      await self?.addFog(area, pxPerMetre: pxPerMetre, cloud: cloud)
    }
  }

  private func addFog(_ area: Drawn, pxPerMetre: Double, cloud: [UInt8]) {
    guard fog == nil, let layer = FogLayer(drawn: area, pxPerMetre: pxPerMetre, cloud: cloud) else { return }
    layer.night = night
    fog = layer
    addChild(layer.node)
  }

  /// Reads the art's water mask and makes the textures off the main thread, then puts the water on
  /// the map. Art with no mask, or one that can't be read, gets no moving water.
  private func loadWater() {
    let pxPerMetre = manifest.pxPerMetre
    Task.detached(priority: .utility) { [weak self] in
      guard let url = try? BundleData.url("lidar/water.json"),
        let parts = WaterParts.load(json: url, file: { try? BundleData.url($0) })
      else { return }
      await self?.addWater(parts, pxPerMetre: pxPerMetre)
    }
  }

  /// A missing mask after loading means open streets. While pending, keep vehicle bodies subdued.
  private var maskPending = true

  private var fadeBand: TunnelFadeParts.BandRun {
    TunnelFadeParts.BandRun(bodies: bandBodies, half: bandHalf) { [tracks, drawn, deck = behind.deck] mask in
      SurfaceGeometry(tracks: tracks, drawn: drawn, mask: mask, deck: deck)
    }
  }

  private func installRails(_ surface: SurfaceGeometry?) {
    surfaceRails?.node.removeFromParent()
    surfaceRails = nil
    guard let surface else { return }
    // Include surface-only tiles in the veil, even far from the tunnel band.
    for body in surface.bodies { bandCells.add(body.pts, pad: SurfaceGeometry.halfWidth) }
    let rails = SurfaceRails(surface)
    world.addChild(rails.node)
    rails.layout(scale: cam.scale)
    surfaceRails = rails
  }

  private func loadTunnelFade() {
    guard let json = try? BundleData.url("lidar/occlusion.json") else { return receive(nil) }
    let (w, h) = (Double(manifest.width), Double(manifest.height))
    let bart = TunnelFadeParts.BartRun(
      bodies: bandBodies, market: project(manifest, TunnelFade.bartMarket), shore: project(manifest, TunnelFade.bartShore),
      pxPerMetre: manifest.pxPerMetre)
    let band = fadeBand
    Task.detached(priority: .utility) { [weak self] in
      let parts = TunnelFadeParts.load(json: json, file: { try? BundleData.url($0) }, mapWidth: w, mapHeight: h, bart: bart, band: band)
      await self?.receive(parts)
    }
  }

  /// The art's occlusion mask, read: the tunnel band fades over buildings and street vehicles are
  /// tested against it. Tests call it with the parts they read themselves.
  func receive(_ parts: TunnelFadeParts?) {
    maskPending = false
    if occlusion == nil { occlusion = parts?.mask }
    guard veil == nil else { return }
    guard let parts, let v = TunnelVeil(parts) else {
      tunnelLayer.alpha = CGFloat(TunnelFade.overBuildings) / 255
      return
    }
    veil = v
    tileLayer.addChild(v.layer)
    installRails(parts.surface)
    updateTiles()
    tunnelLayer.alpha = 1
  }

  private func addWater(_ parts: WaterParts, pxPerMetre: Double) {
    guard water == nil, let layer = WaterLayer(parts, pxPerMetre: pxPerMetre) else { return }
    layer.night = night
    water = layer
    world.addChild(layer.node)
  }

  private func stepGlide(_ now: TimeInterval) {
    guard var g = glide else { return }
    if g.start == nil {
      g.start = now
      glide = g
    }
    let u = min(1, (now - g.start!) / g.duration)
    let e = u < 0.5 ? 4 * u * u * u : 1 - pow(-2 * u + 2, 3) / 2
    cam.centreAlong(Pt(x: g.from.x + (g.to.x - g.from.x) * e, y: g.from.y + (g.to.y - g.from.y) * e))
    if u >= 1 { glide = nil }
    layout()
  }

  private func follow() {
    guard following, let id = selectedId else { return }
    // Not drawn this frame (out of sight, on no track): where the feed has it, as on the page.
    let feedAt = lastSnapshot?.vehicles.first { $0.id == id && !beyondCorridor($0, geometry.staticData) }
      .flatMap { geometry.placeVehicle($0)?.point }
    guard let target = layouts[id]?.middle ?? feedAt else { return }
    let s = cam.toScreen(target)
    let mid = cam.openMiddle
    let dx = mid.x - s.x
    let dy = mid.y - s.y
    let openH = cam.height - cam.insets.bottom
    let outside = abs(dx) > cam.width * 0.3 || abs(dy) > openH * 0.3
    guard recentre || outside else { return }
    let reduce = reduceMotion
    placeAim = nil
    cam.pan(by: reduce ? dx : dx * 0.12, reduce ? dy : dy * 0.12)
    let after = cam.toScreen(target)
    if hypot(after.x - s.x, after.y - s.y) < 0.3 { recentre = false }  // arrived, or held by the map edge
    layout()
  }

  // MARK: - Tiles

  /// Replace only the visible textures, including the copies above the tunnel.
  /// The camera, in-flight gestures and vehicle nodes are left alone.
  func setNight(_ value: Bool) async {
    guard value != night else { return }
    if value && windows == nil {
      let map = manifest
      let index = await Task.detached(priority: .userInitiated) { BundleData.windows(map) }.value
      guard !Task.isCancelled else { return }
      windows = index
    }
    // The user may have switched back while the index was being built.
    guard !Task.isCancelled else { return }
    replaceTiles(night: value)
  }

  private func replaceTiles(night value: Bool) {
    night = value
    water?.night = value
    fog?.night = value
    for node in tiles.values { node.removeFromParent() }
    for node in veils.values { node.removeFromParent() }
    tiles.removeAll()
    veils.removeAll()
    updateTiles()
  }

  private func updateTiles() {
    let levels = manifest.levels
    guard !levels.isEmpty else { return }
    let rect = cam.visibleRect
    let want = chooseLevel(levels, devicePxPerImagePx: cam.scale * (view?.contentScaleFactor ?? 3))
    let coarsest = levels.count - 1
    var keep = Set<String>()
    for li in Set([coarsest, want]) {
      for t in visibleTiles(manifest, level: li, rect: rect) {
        keep.insert(t.path)
        if tiles[t.path] == nil, let node = makeTile(t) { tiles[t.path] = node }
      }
    }
    for (path, node) in tiles where !keep.contains(path) {
      node.removeFromParent()
      tiles[path] = nil
    }
    // Over the band, the finest tiles on screen again, so it fades where buildings are (TunnelVeil).
    var veiled = Set<String>()
    if let veil {
      for t in visibleTiles(manifest, level: want, rect: rect) where bandCells.touches(x: t.x, y: t.y, width: t.size, height: t.size) {
        veiled.insert(t.path)
        if veils[t.path] == nil, let tile = tiles[t.path] {
          let v = veil.veil(over: tile)
          veil.layer.addChild(v)
          veils[t.path] = v
        }
      }
    }
    for (path, node) in veils where !veiled.contains(path) {
      node.removeFromParent()
      veils[path] = nil
    }
  }

  private func makeTile(_ t: TileRef) -> SKSpriteNode? {
    guard let url = try? BundleData.url(t.path), let image = UIImage(contentsOfFile: url.path) else { return nil }
    let level = manifest.levels[t.level]
    let texture = SKTexture(image: night ? NightTile.render(image, tile: t, scale: level.scale, windows: windows) : image)
    let node = SKSpriteNode(texture: texture)
    node.anchorPoint = CGPoint(x: 0, y: 1)
    // Overdraw by a hair so tile joins never show the background.
    let hair = 0.5 / max(cam.scale, 0.1)
    node.size = CGSize(width: image.size.width * image.scale / level.scale + hair, height: image.size.height * image.scale / level.scale + hair)
    node.position = CGPoint(x: t.x, y: -t.y)
    node.zPosition = t.level == manifest.levels.count - 1 ? 0 : 1
    if t.level == manifest.levels.count - 1, t.row == level.rows - 1 { addSkirt(under: node, texture: texture, rows: image.size.height * image.scale) }
    tileLayer.addChild(node)
    return node
  }

  /// The camera lets the map's bottom edge rise as far as the sheet, which is glass: below the
  /// image the scene's background would show through it, and at the opening, on the bay at the
  /// foot of the art, that is half the screen. So the image's last row of pixels carries on down,
  /// under each tile of the bottom row of the coarsest level, which is always loaded under the rest.
  private func addSkirt(under tile: SKSpriteNode, texture: SKTexture, rows: Double) {
    guard rows >= 1 else { return }
    // Texture coordinates run up from the bottom: the bottom row of texels.
    let row = SKTexture(rect: CGRect(x: 0, y: 0, width: 1, height: 1 / rows), in: texture)
    row.filteringMode = .nearest
    let skirt = SKSpriteNode(texture: row)
    skirt.anchorPoint = CGPoint(x: 0, y: 1)
    // Deeper than any screen shows below the map at the camera's furthest zoom out.
    skirt.size = CGSize(width: tile.size.width, height: Self.skirtDepth)
    skirt.position = CGPoint(x: 0, y: -tile.size.height + 0.5 / max(cam.scale, 0.1))
    skirt.name = "skirt"
    tile.addChild(skirt)
  }

  /// Image px of the skirt below the map: a whole iPad screen at the camera's furthest zoom out.
  static let skirtDepth = 8000.0

  // MARK: - Tunnel band and labels

  private func buildTunnel() {
    // A first frame can precede the background mask read. Reveal the shapes together only
    // after receive has installed the veil's tiles or chosen the subdued fallback.
    tunnelLayer.name = "tunnel"
    tunnelLayer.alpha = 0
    world.addChild(tunnelLayer)
    let paths = TunnelPaths(geometry: geometry)
    func shape(_ path: CGPath, stroke: UIColor, width: Double, fill: UIColor = .clear, z: CGFloat) -> SKShapeNode {
      let n = SKShapeNode(path: path)
      n.strokeColor = stroke
      n.fillColor = fill
      n.lineWidth = width
      n.lineCap = .butt
      n.lineJoin = .round
      n.isAntialiased = true
      n.zPosition = z
      tunnelLayer.addChild(n)
      return n
    }
    // The body is one stroke per shape, and they overlap. A canvas stroke unions them; SpriteKit would
    // stack their alpha, so turn the strokes into one outline with no overlaps and fill it once.
    let outline = paths.body.copy(strokingWithWidth: paths.bodyWidth, lineCap: .butt, lineJoin: .round, miterLimit: 10).normalized()
    let body = shape(outline, stroke: .clear, width: 0, fill: UIColor(red: 14 / 255, green: 19 / 255, blue: 32 / 255, alpha: 0.68), z: 2)
    let platforms = shape(
      paths.platforms, stroke: UIColor(red: 1, green: 0xe9 / 255, blue: 0xa8 / 255, alpha: 1), width: 1.5,
      fill: UIColor(red: 1, green: 236 / 255, blue: 170 / 255, alpha: 0.26), z: 2.1)
    let rails = shape(paths.rails, stroke: UIColor(white: 1, alpha: 0.3), width: 1.1, z: 2.2)
    let divider = shape(paths.divider, stroke: UIColor(white: 1, alpha: 0.55), width: 1, z: 2.3)
    let edges = shape(paths.edges, stroke: UIColor(white: 1, alpha: 0.4), width: 1, z: 2.3)
    tunnel = (body, rails, edges, divider, platforms)
    bandCells = paths.cells
    bandBodies = paths.bodies
    bandHalf = paths.outlineHalf
  }

  private func buildLabels() {
    let m = manifest
    for place in geometry.staticData.places where place.station {
      let under = place.stops.first { $0.level == .metro } ?? place.stops.first { $0.level == .bart }
      var pos = geometry.toEN(place)
      // The label sits 14 m left of the centreline facing outbound (outside the band), at the station.
      if let under, let on = geometry.nearestOutbound(under.level, pos)?.on {
        let l = leftOf(on.t)
        pos = EN(e: on.e + l.e * 14, n: on.n + l.n * 14)
      }
      let node = SKSpriteNode(texture: textures.label(place.name))
      node.anchorPoint = CGPoint(x: 1, y: 0.5)
      overlay.addChild(node)
      labelNodes.append((node, enToPx(m, pos)))
    }
  }

  // MARK: - Vehicles

  /// Turns following the selected vehicle on (bringing it to the middle) or off.
  func setFollowing(_ on: Bool) {
    following = on && selectedId != nil
    recentre = following
  }

  /// The server's clock, unix seconds. Vehicles move by it, smoothed (MotionClock).
  var serverNow: () -> Double {
    get { clockSource.now }
    set { clockSource.now = newValue }
  }

  /// The vehicles drawn in the latest frame, by id (ghosts left out), each with its lead point in
  /// image px and how much of it shows. For tests: the scene's nodes are its own.
  var drawnVehicles: [String: (at: Pt, show: Double)] {
    Dictionary(shown.filter { !$0.ghost }.map { ($0.id, ($0.placement.point, $0.show)) }, uniquingKeysWith: { a, _ in a })
  }

  /// How far out of sight each vehicle drawn this frame is, by id (ghosts left out): 0 in the open,
  /// 1 behind a building or underground. For tests, as the page's vehicleBehind.
  var vehicleBehind: [String: Double] {
    Dictionary(shown.filter { !$0.ghost }.map { ($0.id, $0.behind) }, uniquingKeysWith: { a, _ in a })
  }

  /// Each vehicle drawn this frame, by id, with its lat and lon where it is drawn: what the card,
  /// the results and the strip go by, so they agree with the map (`moved` in main.ts).
  var movedVehicles: [String: Vehicle] {
    var vehicles: [String: Vehicle] = [:]
    for item in shown where !item.ghost {
      if case .corridor(let v) = item.source { vehicles[v.id] = v }
    }
    return vehicles
  }

  /// Reduce Motion turned on or off while the map is open: the fleet glides or steps from now on.
  @objc private func reduceMotionChanged() {
    let now = UIAccessibility.isReduceMotionEnabled
    guard now != reduceMotion else { return }
    reduceMotion = now
    behind.reducedMotion = now
    view?.preferredFramesPerSecond = framesPerSecond
    fleet = Fleet(tracks, modeOf: modeLookup(geometry.staticData), reducedMotion: now, drawn: extent, shared: shared)
    if let lastSnapshot { take(lastSnapshot) }
  }

  /// Keep the live fleet intact. The same filtered frame drives vehicle
  /// nodes, route badges, occlusion and hit testing, including ghosts.
  var hiddenAgencies: HiddenAgencies = [] {
    didSet {
      guard hiddenAgencies != oldValue, lastSnapshot != nil || !marketBuses.isEmpty else { return }
      stepVehicles()
      layoutOverlay()
    }
  }

  func takeMarketBuses(_ reports: [MarketBus]) {
    let now = motionClock.now()
    var next: [String: MarketBusRun] = [:]
    for bus in reports {
      next[bus.id] = MarketBusRun(bus, previous: marketBuses[bus.id], geometry: geometry, area: busArea,
                                 now: now, reduced: reduceMotion)
    }
    marketBuses = next
    stepVehicles()
    layoutOverlay()
  }

  func marketBus(_ id: String) -> MarketBus? {
    guard let run = marketBuses[id], !hiddenAgencies.contains(run.agency.flag), serverNow() - run.bus.time < 600 else { return nil }
    return run.bus
  }

  /// A new snapshot from the feed: each vehicle's fix and its trip's stops go to the fleet.
  func take(_ snap: Snapshot) {
    lastSnapshot = snap
    fleet.update(snap)
    stepVehicles()  // drawn at once, whether or not the view is running frames
    layoutOverlay()
  }

  /// What is selected and the callout beside it. The vehicles themselves come from the fleet, every frame.
  func show(selected: String?, callout: String?) {
    let selectionChanged = selected != selectedId
    selectedId = selected
    calloutText = callout
    if selectionChanged {
      following = selected != nil
      recentre = following
    }
    layoutOverlay()
  }

  /// Asks the fleet where every vehicle is now and moves its node there.
  private func stepVehicles() {
    let now = motionClock.now()
    var next: [Shown] = []
    var ghosts: [String: Int] = [:]
    for item in fleet.frame(now) {
      let v = item.vehicle
      let line = lines["\(v.agency.rawValue):\(v.line)"]
      if hiddenAgencies.hides(v.agency, line: v.line, mode: line?.mode) { continue }
      var key = v.id
      if item.ghost {
        // The same vehicle can be fading out in more than one place.
        let n = ghosts[v.id, default: 0]
        ghosts[v.id] = n + 1
        key = ghostKey(v.id, n)
      }
      let cars = v.cars > 0 ? v.cars : (line?.cars ?? 1)
      let layout = trainLayout(item.placement, mode: modeOf(v, line), cars: cars, pxPerMetre: manifest.pxPerMetre, track: item.track, s: item.s)
      next.append(
        Shown(
          key: key, source: .corridor(v), placement: item.placement, fresh: freshness(v, serverNow: now), line: line, layout: layout,
          show: item.alpha * item.presence, presence: item.presence, ghost: item.ghost, track: item.lineTrack?.index, s: item.s))
    }
    for run in marketBuses.values {
      let bus = run.bus
      guard !hiddenAgencies.contains(run.agency.flag), now - bus.time < 600 else { continue }
      let p = reduceMotion ? run.target : run.position(now)
      let show = smoothStep(drawnDepth(busArea, p.point) / manifest.pxPerMetre / Fleet.mapEdgeFadeMetres)
      guard show > 0 else { continue }
      let layout = trainLayout(p, mode: .bus, cars: 1, pxPerMetre: manifest.pxPerMetre, regional: run.agency)
      next.append(
        Shown(key: bus.id, source: .regional(bus, run.agency), placement: p,
              fresh: now - bus.time < liveSeconds(bus.line) ? .live : .faded, line: nil, layout: layout,
              show: show, presence: show, ghost: false, track: nil, s: nil))
    }
    if maskPending {
      for i in next.indices { next[i].behind = 1 }
    } else {
      let out = behind.step(
        next.map {
          BehindItem(key: $0.key, id: $0.id, ghost: $0.ghost, street: $0.placement.level == .street,
            point: $0.placement.point, track: $0.track, s: $0.s)
        },
        mask: occlusion, now: now)
      for i in next.indices { next[i].behind = out[i] }
    }
    shown = next
    layouts = [:]
    var keep = Set<String>()
    for item in next {
      keep.insert(item.key)
      if !item.ghost { layouts[item.id] = item.layout }
      place(item)
    }
    for (key, entry) in vehicleNodes where !keep.contains(key) {
      entry.node.removeFromParent()
      vehicleNodes[key] = nil
    }
  }

  /// Moves one vehicle's node to where it is this frame, building its sprites first if its look changed.
  private func place(_ item: Shown) {
    let t = item.layout
    let entry =
      vehicleNodes[item.key]
      ?? {
        let e = VehicleNode()
        vehicleLayer.addChild(e.node)
        vehicleNodes[item.key] = e
        return e
      }()
    let look = NodeLook(cars: t.look.cars, mirror: t.look.mirror, selected: !item.ghost && item.id == selectedId, estimated: item.fresh == .estimated)
    // Outlines are drawn for a zoom: after a pinch of more than a tenth they are drawn again.
    let rescaled = abs(cam.scale / max(entry.scale, 1e-9) - 1) > 0.1
    if entry.look != look || (rescaled && entry.hasOutlines) {
      if entry.look != look {
        entry.node.removeAllChildren()
        entry.sprites = t.cars.map { car in
          let sprite = SKSpriteNode(texture: textures.sprite(car.sprite))
          sprite.size = CGSize(width: car.width, height: car.height)
          if t.look.mirror { sprite.xScale = -1 }
          return sprite
        }
        for sprite in entry.sprites { entry.node.addChild(sprite) }
      } else {
        for shape in entry.outlines { shape.removeFromParent() }
      }
      entry.look = look
      entry.halo = nil
      entry.dashed = nil
      entry.behindEdge = nil
      entry.behindLine = nil
      entry.outlineKey = nil
    }
    if !entry.hasOutlines { entry.scale = cam.scale }
    // Underground below street; lower on screen draws over higher.
    let base: CGFloat = item.placement.level == .street ? 20 : 10
    entry.node.zPosition = base + CGFloat(t.middle.y / max(manifest.height, 1))
    // As on the page (drawVehicles in layer.ts): the selected glow at the vehicle's freshness; the
    // cars dimmed out of sight; the outline out of sight in step with it, dashed for an estimated
    // position, which in the open has its own dashed outline. All times how much of it shows.
    let fresh = item.fresh == .faded ? 0.45 : item.fresh == .estimated ? 0.88 : 1
    let behind = item.behind
    entry.node.alpha = item.show
    let cars = carStrength(fresh: fresh, behind: behind)
    for (sprite, car) in zip(entry.sprites, t.cars) {
      sprite.position = CGPoint(x: car.centre.x, y: -car.centre.y)
      sprite.zRotation = -(t.look.rotate + car.turn) * .pi / 180
      sprite.zPosition = 0.001 * CGFloat((car.centre.y - t.middle.y) / max(t.length, 1) + 1)
      sprite.alpha = cars
    }
    // Only the outlines that show are kept, so none is drawn again while it can't be seen.
    if look.selected && entry.halo == nil { entry.halo = addOutline(entry, z: -0.01) }
    if look.estimated && behind < 1 {
      if entry.dashed == nil { entry.dashed = addOutline(entry, z: 0.01) }
    } else if let dashed = entry.dashed {
      dashed.removeFromParent()
      entry.dashed = nil
    }
    if behind > 0 {
      if entry.behindLine == nil {
        entry.behindEdge = addOutline(entry, z: 0.02)
        entry.behindLine = addOutline(entry, z: 0.021)
      }
    } else if entry.behindLine != nil {
      entry.behindEdge?.removeFromParent()
      entry.behindLine?.removeFromParent()
      entry.behindEdge = nil
      entry.behindLine = nil
    }
    guard entry.hasOutlines, let lead = t.cars.first else { return }
    // Each outline follows the cars round a curve, so its shape changes as the train bends: drawn
    // again only when the cars have moved against each other by a point (outlineKey).
    let key = outlineKey(t, scale: entry.scale)
    if key != entry.outlineKey {
      entry.outlineKey = key
      drawOutlines(entry, t, dashed: look.estimated)
    }
    entry.halo?.alpha = fresh
    entry.dashed?.alpha = 1 - behind
    let edge = behind * (item.fresh == .faded ? 0.6 : 1)
    entry.behindEdge?.alpha = edge
    entry.behindLine?.alpha = edge
    let at = CGPoint(x: lead.centre.x, y: -lead.centre.y)
    let turn = -atan2(t.forward.x, -t.forward.y)
    for shape in [entry.halo, entry.dashed, entry.behindEdge, entry.behindLine] {
      shape?.position = at
      shape?.zRotation = turn
    }
  }

  /// An empty outline in a vehicle's node, drawn by drawOutlines.
  private func addOutline(_ entry: VehicleNode, z: CGFloat) -> SKShapeNode {
    let shape = SKShapeNode()
    shape.zPosition = z
    shape.isAntialiased = true
    shape.lineJoin = .round  // a small step left at a join doesn't sprout a mitre
    entry.node.addChild(shape)
    entry.outlineKey = nil
    return shape
  }

  /// The selected vehicle's blue glow, the dashed outline of an estimated one and the outline of one
  /// out of sight, round the cars as they are laid out now (outlineCorners), in the lead car's frame.
  /// Pads and lines are in points at the zoom the vehicle's outlines are drawn for.
  private func drawOutlines(_ entry: VehicleNode, _ t: TrainLayout, dashed: Bool) {
    let px = 1 / entry.scale
    let dash: [CGFloat] = [4 * px, 3 * px]
    if let halo = entry.halo {
      // A capsule: its ends are half its width round, as the page's halo is.
      let pad = 8 * px
      halo.path = outlinePath(outlineCorners(t, pad: pad), radius: (t.width + pad) / 2, ySign: -1)
      halo.fillColor = UIColor(red: 60 / 255, green: 160 / 255, blue: 1, alpha: 0.55)
      halo.strokeColor = UIColor(red: 60 / 255, green: 160 / 255, blue: 1, alpha: 0.9)
      halo.glowWidth = 6 * px
    }
    if let shape = entry.dashed {
      shape.path = outlinePath(outlineCorners(t, pad: 6 * px), radius: 5 * px, ySign: -1).copy(dashingWithPhase: 0, lengths: dash)
      shape.strokeColor = UIColor(white: 1, alpha: 0.95)
      shape.lineWidth = 1.5 * px
    }
    if let edge = entry.behindEdge, let line = entry.behindLine {
      // behindOutline in layer.ts: a dark edge under the white, so it shows on pale roofs too.
      var path = outlinePath(outlineCorners(t, pad: 3 * px), radius: 4 * px, ySign: -1)
      if dashed { path = path.copy(dashingWithPhase: 0, lengths: dash) }
      edge.path = path
      edge.strokeColor = UIColor(red: 20 / 255, green: 24 / 255, blue: 32 / 255, alpha: 0.55)
      edge.lineWidth = 3 * px
      line.path = path
      line.strokeColor = UIColor(white: 1, alpha: 0.95)
      line.lineWidth = 1.5 * px
    }
  }

  /// Badges, station labels and the callout stay the same size on screen.
  private func layoutOverlay() {
    // The wide opening reveals several extra blocks behind the phone status
    // bar, search field and map switch. Keep their labels out of this strip.
    let openingTop = openingAim != nil && !docked ? cam.insets.top : 0
    for (node, at) in labelNodes {
      let s = cam.toScreen(at)
      node.position = CGPoint(x: s.x, y: -s.y)
      node.isHidden = openingTop > 0 && s.y < openingTop
      for box in stations.boxes where node.frame.insetBy(dx: -4, dy: -4).intersects(box) {
        node.position.y = box.midY + 25
      }
    }
    var seen = Set<String>()
    for item in shown {
      let t = item.layout
      let key = item.key
      seen.insert(key)
      let lead = cam.toScreen(item.placement.point)
      let ahead = (t.front * cam.scale) + 14
      let at = CGPoint(x: lead.x + t.forward.x * ahead, y: -(lead.y + t.forward.y * ahead))
      let node = badgeNodes[key] ?? {
        let n = SKSpriteNode()
        overlay.addChild(n)
        badgeNodes[key] = n
        return n
      }()
      if badgeLines[key] != item.route {
        // Drawn once for a vehicle on a line, not every frame.
        badgeLines[key] = item.route
        switch item.source {
        case .corridor(let vehicle):
          let text = badgeLabel(agency: vehicle.agency, line: item.line?.line ?? vehicle.line)
          let bg = item.line.flatMap { RGB(hex: $0.color) } ?? .neutral
          let fg = item.line.flatMap { RGB(hex: $0.textColor) } ?? .white
          node.texture = textures.badge(text, bg, fg)
        case .regional(let bus, let agency):
          node.texture = textures.regionalBadge(bus, agency)
        }
        node.size = node.texture!.size()
      }
      node.position = at
      node.isHidden = openingTop > 0 && -at.y - node.size.height / 2 < openingTop + 52
      node.alpha = (item.fresh == .faded ? 0.6 : 1) * item.show
      node.zPosition = !item.ghost && item.id == selectedId ? 2 : 1
    }
    for (key, node) in badgeNodes where !seen.contains(key) {
      node.removeFromParent()
      badgeNodes[key] = nil
      badgeLines[key] = nil
    }
    layoutCallout()
    streetSigns.layout(cam, in: overlay, occupied: streetObstacles())
  }

  private func streetObstacles() -> [CGRect] {
    guard cam.scale > 0.4 else { return [] }
    let visible = CGRect(x: -6, y: -cam.height - 6, width: cam.width + 12, height: cam.height + 12)
    var boxes = labelNodes.map { $0.node.frame } + stations.boxes
    if let calloutNode { boxes.append(calloutNode.frame) }
    for node in badgeNodes.values where visible.contains(node.position) { boxes.append(node.frame) }
    for item in shown {
      for car in item.layout.cars {
        let c = cam.toScreen(car.centre)
        guard c.x > -160, c.x < cam.width + 160, c.y > -160, c.y < cam.height + 160 else { continue }
        let angle = (item.layout.look.rotate + car.turn) * .pi / 180
        let a = abs(cos(angle)), b = abs(sin(angle))
        let w = cam.scale * (car.width * a + car.height * b)
        let h = cam.scale * (car.width * b + car.height * a)
        boxes.append(CGRect(x: c.x - w / 2, y: -c.y - h / 2, width: w, height: h))
      }
    }
    return boxes
  }

  private func layoutCallout() {
    guard let id = selectedId, let text = calloutText, let t = layouts[id], let lead = t.cars.first else {
      calloutNode?.removeFromParent()
      calloutNode = nil
      return
    }
    let tex = textures.callout(text)
    let node = calloutNode ?? SKSpriteNode(texture: tex)
    if node.parent == nil { overlay.addChild(node) }
    calloutNode = node
    node.texture = tex
    node.size = tex.size()
    node.anchorPoint = CGPoint(x: 0, y: 0.5)
    node.zPosition = 3
    // Beside the lead car: to its left, unless that runs off the screen.
    let c = cam.toScreen(lead.centre)
    let half = t.width * cam.scale / 2
    let leftX = c.x - half - 6 - tex.size().width
    let x = leftX >= 4 ? leftX : c.x + half + 6
    node.position = CGPoint(x: x, y: -max(16, c.y))
  }
}

/// Textures drawn once: sprites from the asset catalog, badges and labels drawn with UIKit.
@MainActor
private struct TextureCache {
  private var cache: [String: SKTexture] = [:]
  private static let ink = UIColor(red: 0x10 / 255, green: 0x13 / 255, blue: 0x1b / 255, alpha: 1)

  mutating func sprite(_ name: SpriteName) -> SKTexture {
    cached("sprite:\(name.rawValue)") { SKTexture(imageNamed: name.rawValue) }
  }

  mutating func badge(_ text: String, _ bg: RGB, _ fg: RGB) -> SKTexture {
    cached("badge:\(text):\(bg):\(fg)") {
      let kind = BadgeShape(text)
      return Self.pill(text, font: .systemFont(ofSize: 12, weight: .heavy), height: 20, minWidth: 20, padding: kind.long ? 11 : 0,
        fill: UIColor(red: bg.r, green: bg.g, blue: bg.b, alpha: 1), textColor: UIColor(red: fg.r, green: fg.g, blue: fg.b, alpha: 1),
        stroke: Self.ink, outline: BadgeOutline(text, wide: 10))
    }
  }

  mutating func regionalBadge(_ bus: MarketBus, _ agency: RegionalBus) -> SKTexture {
    cached("regional:\(bus.line)") {
      let bg = RGB(hex: agency.color) ?? .neutral
      return Self.pill(bus.route, font: .systemFont(ofSize: 12, weight: .heavy), height: 20, minWidth: 20, padding: 10,
        fill: UIColor(red: bg.r, green: bg.g, blue: bg.b, alpha: 1), textColor: .white,
        stroke: Self.ink, radius: 7, icon: UIImage(named: agency.icon))
    }
  }

  mutating func label(_ text: String) -> SKTexture {
    cached("label:\(text)") {
      Self.pill(text, font: .systemFont(ofSize: 11, weight: .bold), height: 20, minWidth: 0, padding: 14, fill: .white, textColor: Self.ink,
        stroke: Self.ink, radius: 9)
    }
  }

  mutating func callout(_ text: String) -> SKTexture {
    cached("callout:\(text)") {
      Self.pill(text, font: .systemFont(ofSize: 11, weight: .bold), height: 22, minWidth: 0, padding: 16,
        fill: UIColor(red: 0x14 / 255, green: 0x63 / 255, blue: 0xd8 / 255, alpha: 1), textColor: .white, stroke: .white, radius: 10)
    }
  }

  private mutating func cached(_ key: String, _ make: () -> SKTexture) -> SKTexture {
    if let t = cache[key] { return t }
    let t = make()
    cache[key] = t
    return t
  }

  private static func pill(
    _ text: String, font: UIFont, height: CGFloat, minWidth: CGFloat, padding: CGFloat, fill: UIColor, textColor: UIColor,
    stroke: UIColor, radius: CGFloat? = nil, outline: BadgeOutline? = nil, icon: UIImage? = nil
  ) -> SKTexture {
    let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: textColor]
    let textSize = (text as NSString).size(withAttributes: attrs)
    let iconWidth: CGFloat = icon == nil ? 0 : 18
    let w = max(minWidth, ceil(textSize.width) + padding + iconWidth)
    let margin: CGFloat = 3  // room for the shadow
    let size = CGSize(width: w + margin * 2, height: height + margin * 2)
    let image = UIGraphicsImageRenderer(size: size).image { ctx in
      let rect = CGRect(x: margin, y: margin, width: w, height: height)
      let path = outline.map { UIBezierPath(cgPath: $0.path(in: rect).cgPath) } ?? UIBezierPath(roundedRect: rect, cornerRadius: radius ?? height / 2)
      ctx.cgContext.setShadow(offset: CGSize(width: 0, height: 1), blur: 3, color: UIColor(white: 0, alpha: 0.45).cgColor)
      fill.setFill()
      path.fill()
      ctx.cgContext.setShadow(offset: .zero, blur: 0, color: nil)
      stroke.setStroke()
      path.lineWidth = 1.5
      path.stroke()
      icon?.draw(in: CGRect(x: rect.minX + 3, y: rect.midY - 8, width: 16, height: 16))
      (text as NSString).draw(
        at: CGPoint(x: rect.midX + iconWidth / 2 - textSize.width / 2, y: rect.midY - textSize.height / 2), withAttributes: attrs)
    }
    let tex = SKTexture(image: image)
    return tex
  }
}
