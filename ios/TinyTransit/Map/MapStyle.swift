import Foundation

enum MapStyle: String, Sendable {
  // Only Debug bundles the Classic artwork. Older saved "classic" values
  // therefore fail raw-value decoding in Release and use the bundled base.
  #if DEBUG
  case classic
  static let base = Self.classic
  #else
  static let base = Self.lidar
  #endif
  case lidar

  var folder: String {
    #if DEBUG
    if self == .classic { return "map" }
    #endif
    return "lidar"
  }

  var title: String {
    #if DEBUG
    if self == .classic { return "Classic" }
    #endif
    return "LiDAR"
  }

  /// Keep all mask references inside this style, including metadata copied from Classic.
  func maskURL(_ path: String) -> URL? {
    guard let name = path.split(separator: "/").last, name.hasSuffix(".png") else { return nil }
    return try? BundleData.url("\(folder)/\(name)")
  }

  func water() -> WaterParts? {
    guard let url = try? BundleData.url("\(folder)/water.json"),
      var parts = WaterParts.load(json: url, file: maskURL)
    else { return nil }
    // Classic has a corrective patch for debris in its tiles.
    if self == .lidar { parts.flatWater = nil }
    return parts
  }

  func windows(_ manifest: MapManifest) -> WindowIndex {
    WindowIndex(try? BundleData.decode(WindowIndex.File.self, "\(folder)/windows.json"), manifest: manifest)
  }

  /// We keep the camera, fog, vehicle tracks and trip calculations, so only
  /// artwork in exactly the same coordinate system can be substituted.
  static func aligned(_ art: MapManifest, with base: MapManifest) -> Bool {
    art.width == base.width && art.height == base.height && art.tileSize == base.tileSize
      && art.origin == base.origin && art.georef == base.georef && art.pxPerMetre == base.pxPerMetre
      && art.levels.count == base.levels.count && !art.levels.isEmpty
      && zip(art.levels, base.levels).allSatisfy { level, original in
        level.scale == original.scale && level.cols == original.cols && level.rows == original.rows
          && level.path.hasPrefix("lidar/") && !level.path.contains("..")
          && level.path.contains("{col}") && level.path.contains("{row}")
      }
  }

  static func lidarManifest(for base: MapManifest, extent: [ImageRect]?) -> MapManifest? {
    guard let art = try? BundleData.decode(MapManifest.self, "lidar/manifest.json"),
      aligned(art, with: base), let extent,
      let url = try? BundleData.url("lidar/extent.json"), let data = try? Data(contentsOf: url),
      parseExtent(data, width: base.width, height: base.height) == extent,
      ["water.json", "water.png", "occlusion.json", "occlusion.png"].allSatisfy({ (try? BundleData.url("lidar/" + $0)) != nil })
    else { return nil }
    // The coarsest level fills any gap in a sharper level. Check it once
    // before restoring LiDAR directly on launch or offering it in the menu.
    let full = ImageRect(x0: 0, y0: 0, x1: art.width, y1: art.height)
    guard visibleTiles(art, level: art.levels.count - 1, rect: full).allSatisfy({ (try? BundleData.url($0.path)) != nil })
    else { return nil }
    return art
  }
}

struct MapAppearance: Equatable {
  let style: MapStyle
  let night: Bool
}

/// Prepare a coherent set off the main thread. Drop it if the selected
/// style changes again before it is ready.
struct MapStyleLayers: Sendable {
  let water: WaterParts
  let fade: TunnelFadeParts
  let windows: WindowIndex?

  static func load(_ style: MapStyle, manifest: MapManifest, night: Bool,
                   bart: TunnelFadeParts.BartRun, band: TunnelFadeParts.BandRun) -> Self? {
    guard let fadeURL = try? BundleData.url("\(style.folder)/occlusion.json"),
      let water = style.water(),
      !Task.isCancelled,
      let fade = TunnelFadeParts.load(json: fadeURL, file: style.maskURL, mapWidth: manifest.width,
                                     mapHeight: manifest.height, bart: bart, band: band),
      fade.mask != nil, !Task.isCancelled
    else { return nil }
    return Self(water: water, fade: fade, windows: night ? style.windows(manifest) : nil)
  }
}
