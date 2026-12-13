// The illustrated map in SpriteKit: tiles, the tunnel band, vehicle sprites, badges and station
// labels. The view maths is MapCamera, in UIKit points with y down, as on the web page. The scene's
// anchor is its top-left corner, so a screen point (x, y) is scene point (x, -y), and the world node
// holds image px at (x, -y) under the camera's scale and offset.
import SpriteKit
import UIKit

struct MapVehicle: Sendable, Equatable {
  var vehicle: Vehicle
  var placement: Placement
  var fresh: Freshness
  var line: LineInfo?
}

/// The camera as SwiftUI sees it: the slider's thumb and the rail follow it. Updated only when it changes.
@MainActor
@Observable
final class CameraFeed {
  fileprivate(set) var cam: MapCamera
  init(_ cam: MapCamera) { self.cam = cam }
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
  private var tiles: [String: SKSpriteNode] = [:]
  /// The moving water on the bay, once its mask has been read.
  private var water: WaterLayer?
  private var tunnel: (body: SKShapeNode, rails: SKShapeNode, edges: SKShapeNode, divider: SKShapeNode, platforms: SKShapeNode)?
  private var vehicleNodes: [String: SKNode] = [:]
  private var badgeNodes: [String: SKSpriteNode] = [:]
  private var labelNodes: [(node: SKSpriteNode, at: Pt)] = []
  private var items: [MapVehicle] = []
  private var layouts: [String: TrainLayout] = [:]
  private var selectedId: String?
  private var calloutNode: SKSpriteNode?
  private var calloutText: String?
  private var textures = TextureCache()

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
  /// Where the view points after going to a place, until the map is moved or follows a vehicle.
  private var placeAim: Pt?

  init(geometry: MapGeometry, size: CGSize, extent: [ImageRect]? = nil) {
    self.geometry = geometry
    drawn = drawnRects(extent, width: geometry.manifest.width, height: geometry.manifest.height)
    cam = MapCamera(imageWidth: geometry.manifest.width, imageHeight: geometry.manifest.height, width: size.width, height: size.height, extent: extent)
    opening = openingView(geometry.manifest, cam.bands, geometry.staticData.places)
    feed = CameraFeed(cam)
    super.init(size: size)
    anchorPoint = CGPoint(x: 0, y: 1)
    scaleMode = .resizeFill
    backgroundColor = UIColor(red: 0x3b / 255, green: 0x3f / 255, blue: 0x47 / 255, alpha: 1)
    addChild(world)
    addChild(overlay)
    world.addChild(tileLayer)
    world.addChild(vehicleLayer)
    overlay.zPosition = 100
    buildTunnel()
    buildLabels()
    loadWater()
    // Open as the page does: on the Ferry Building, the foot of Market above it and the bay below,
    // when the art reaches that far, else on Embarcadero station at the usual zoom. Going to a place
    // (centre(on:)) leaves it.
    cam.zoom(by: Self.placeZoom / cam.scale, at: Pt(x: 0, y: 0))
    openingAim = opening.centre
    frameOpening()
    cam.centre(on: opening.centre)
    layout()
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("not used") }

  override func didChangeSize(_ oldSize: CGSize) {
    guard size.width > 0, size.height > 0 else { return }
    cam.resize(width: size.width, height: size.height)
    aimAtOpening()
    layout()
  }

  // MARK: - Camera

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
    cam.centre(on: p)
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
    if UIAccessibility.isReduceMotionEnabled {
      glide = nil
      cam.centre(on: p)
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
    guard let openingAim else { return }
    frameOpening()
    cam.centre(on: openingAim)
  }

  private func frameOpening() {
    guard let s = openingScale(opening, height: cam.height, top: cam.insets.top, docked: docked, usual: Self.placeZoom) else { return }
    framed = true
    cam.zoom(by: s / cam.scale, at: Pt(x: 0, y: 0))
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
    for item in items {
      guard let t = layouts[item.vehicle.id],
        let d = tapDistance(t, lead: item.placement.point, scale: cam.scale, toScreen: { cam.toScreen($0) }, tap: at)
      else { continue }
      if best == nil || d < best!.d { best = (item.vehicle.id, d) }
    }
    if let best { onTapVehicle?(best.id) } else { onTapEmpty?() }
  }

  /// Puts every layer where the camera says, and loads or drops tiles.
  private func layout() {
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
    stepGlide(currentTime)
    follow()
    // With reduced motion the water holds still, as on the page.
    water?.step(currentTime, scale: cam.scale, still: UIAccessibility.isReduceMotionEnabled)
  }

  /// Reads the art's water mask and makes the textures off the main thread, then puts the water on
  /// the map. Art with no mask, or one that can't be read, gets no moving water.
  private func loadWater() {
    guard let json = try? BundleData.url("map/water.json") else { return }
    let pxPerMetre = manifest.pxPerMetre
    Task.detached(priority: .utility) { [weak self] in
      guard let parts = WaterParts.load(json: json, file: { try? BundleData.url($0) }) else { return }
      await self?.addWater(parts, pxPerMetre: pxPerMetre)
    }
  }

  private func addWater(_ parts: WaterParts, pxPerMetre: Double) {
    guard water == nil, let layer = WaterLayer(parts, pxPerMetre: pxPerMetre) else { return }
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
    cam.centre(on: Pt(x: g.from.x + (g.to.x - g.from.x) * e, y: g.from.y + (g.to.y - g.from.y) * e))
    if u >= 1 { glide = nil }
    layout()
  }

  private func follow() {
    guard following, let id = selectedId, let item = items.first(where: { $0.vehicle.id == id }) else { return }
    let target = layouts[id]?.middle ?? item.placement.point
    let s = cam.toScreen(target)
    let mid = cam.openMiddle
    let dx = mid.x - s.x
    let dy = mid.y - s.y
    let openH = cam.height - cam.insets.bottom
    let outside = abs(dx) > cam.width * 0.3 || abs(dy) > openH * 0.3
    guard recentre || outside else { return }
    let reduce = UIAccessibility.isReduceMotionEnabled
    placeAim = nil
    cam.pan(by: reduce ? dx : dx * 0.12, reduce ? dy : dy * 0.12)
    let after = cam.toScreen(target)
    if hypot(after.x - s.x, after.y - s.y) < 0.3 { recentre = false }  // arrived, or held by the map edge
    layout()
  }

  // MARK: - Tiles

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
  }

  private func makeTile(_ t: TileRef) -> SKSpriteNode? {
    guard let url = try? BundleData.url(t.path), let image = UIImage(contentsOfFile: url.path) else { return nil }
    let texture = SKTexture(image: image)
    let level = manifest.levels[t.level]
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
      world.addChild(n)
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

  /// Replaces the vehicles drawn. Positions are static between snapshots until the motion engine is ported.
  func show(_ next: [MapVehicle], selected: String?, callout: String?) {
    let changed = next != items || selected != selectedId
    let selectionChanged = selected != selectedId
    items = next
    selectedId = selected
    calloutText = callout
    if selectionChanged {
      following = selected != nil
      recentre = following
    }
    if changed { rebuildVehicles() }
    layoutOverlay()
  }

  private func rebuildVehicles() {
    vehicleLayer.removeAllChildren()
    vehicleNodes = [:]
    layouts = [:]
    for item in items {
      let mode = item.line?.mode ?? (item.vehicle.agency == .bart ? .bart : .bus)
      let cars = item.vehicle.cars > 0 ? item.vehicle.cars : (item.line?.cars ?? 1)
      let t = trainLayout(item.placement, mode: mode, cars: cars, pxPerMetre: manifest.pxPerMetre)
      layouts[item.vehicle.id] = t
      let node = SKNode()
      // Underground below street; lower on screen draws over higher.
      let base: CGFloat = item.placement.level == .street ? 20 : 10
      node.zPosition = base + CGFloat(t.middle.y / max(manifest.height, 1))
      node.alpha = item.fresh == .faded ? 0.45 : item.fresh == .estimated ? 0.88 : 1
      let selected = item.vehicle.id == selectedId
      if selected { node.addChild(capsule(t, pad: 8, glow: true)) }
      for car in t.cars {
        let sprite = SKSpriteNode(texture: textures.sprite(car.sprite))
        sprite.size = CGSize(width: car.width, height: car.height)
        sprite.position = CGPoint(x: car.centre.x, y: -car.centre.y)
        sprite.zRotation = -t.look.rotate * .pi / 180
        if t.look.mirror { sprite.xScale = -1 }
        sprite.zPosition = 0.001 * CGFloat((car.centre.y - t.middle.y) / max(t.length, 1) + 1)
        node.addChild(sprite)
      }
      if item.fresh == .estimated { node.addChild(capsule(t, pad: 6, glow: false)) }
      vehicleLayer.addChild(node)
      vehicleNodes[item.vehicle.id] = node
    }
  }

  /// The selected vehicle's blue glow, or the dashed outline of an estimated one, around the train.
  private func capsule(_ t: TrainLayout, pad: Double, glow: Bool) -> SKShapeNode {
    let px = 1 / cam.scale
    let w = t.width + pad * px
    let h = t.length + pad * px
    let rect = CGRect(x: -w / 2, y: -h / 2, width: w, height: h)
    let path = CGPath(roundedRect: rect, cornerWidth: glow ? w / 2 : 5 * px, cornerHeight: glow ? w / 2 : 5 * px, transform: nil)
    let shape: SKShapeNode
    if glow {
      shape = SKShapeNode(path: path)
      shape.fillColor = UIColor(red: 60 / 255, green: 160 / 255, blue: 1, alpha: 0.55)
      shape.strokeColor = UIColor(red: 60 / 255, green: 160 / 255, blue: 1, alpha: 0.9)
      shape.glowWidth = 6 * px
      shape.zPosition = -0.01
    } else {
      shape = SKShapeNode(path: path.copy(dashingWithPhase: 0, lengths: [4 * px, 3 * px]))
      shape.strokeColor = UIColor(white: 1, alpha: 0.95)
      shape.lineWidth = 1.5 * px
      shape.zPosition = 0.01
    }
    shape.position = CGPoint(x: t.middle.x, y: -t.middle.y)
    shape.zRotation = -atan2(t.forward.x, -t.forward.y)
    return shape
  }

  /// Badges, station labels and the callout stay the same size on screen.
  private func layoutOverlay() {
    for (node, at) in labelNodes {
      let s = cam.toScreen(at)
      node.position = CGPoint(x: s.x, y: -s.y)
    }
    var seen = Set<String>()
    for item in items {
      guard let t = layouts[item.vehicle.id] else { continue }
      let id = item.vehicle.id
      seen.insert(id)
      let lead = cam.toScreen(item.placement.point)
      let ahead = (t.front * cam.scale) + 14
      let at = CGPoint(x: lead.x + t.forward.x * ahead, y: -(lead.y + t.forward.y * ahead))
      let text = item.vehicle.agency == .bart ? "BART" : (item.line?.line ?? item.vehicle.line)
      let bg = item.line.flatMap { RGB(hex: $0.color) } ?? .neutral
      let fg = item.line.flatMap { RGB(hex: $0.textColor) } ?? .white
      let node = badgeNodes[id] ?? {
        let n = SKSpriteNode(texture: textures.badge(text, bg, fg))
        overlay.addChild(n)
        badgeNodes[id] = n
        return n
      }()
      node.texture = textures.badge(text, bg, fg)
      node.size = node.texture!.size()
      node.position = at
      node.alpha = item.fresh == .faded ? 0.6 : 1
      node.zPosition = id == selectedId ? 2 : 1
    }
    for (id, node) in badgeNodes where !seen.contains(id) {
      node.removeFromParent()
      badgeNodes[id] = nil
    }
    layoutCallout()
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
      Self.pill(text, font: .systemFont(ofSize: 12, weight: .heavy), height: 20, minWidth: 20, padding: 11,
        fill: UIColor(red: bg.r, green: bg.g, blue: bg.b, alpha: 1), textColor: UIColor(red: fg.r, green: fg.g, blue: fg.b, alpha: 1),
        stroke: Self.ink)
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
    stroke: UIColor, radius: CGFloat? = nil
  ) -> SKTexture {
    let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: textColor]
    let textSize = (text as NSString).size(withAttributes: attrs)
    let w = max(minWidth, ceil(textSize.width) + padding)
    let margin: CGFloat = 3  // room for the shadow
    let size = CGSize(width: w + margin * 2, height: height + margin * 2)
    let image = UIGraphicsImageRenderer(size: size).image { ctx in
      let rect = CGRect(x: margin, y: margin, width: w, height: height)
      let path = UIBezierPath(roundedRect: rect, cornerRadius: radius ?? height / 2)
      ctx.cgContext.setShadow(offset: CGSize(width: 0, height: 1), blur: 3, color: UIColor(white: 0, alpha: 0.45).cgColor)
      fill.setFill()
      path.fill()
      ctx.cgContext.setShadow(offset: .zero, blur: 0, color: nil)
      stroke.setStroke()
      path.lineWidth = 1.5
      path.stroke()
      (text as NSString).draw(
        at: CGPoint(x: rect.midX - textSize.width / 2, y: rect.midY - textSize.height / 2), withAttributes: attrs)
    }
    let tex = SKTexture(image: image)
    return tex
  }
}
