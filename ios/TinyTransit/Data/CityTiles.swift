import UIKit

/// Only terrain close-ups are remote. Requests use the public artwork host,
/// never the live transit API, and contain only a tile address and app build.
actor CityTiles {
  typealias Tile = CityCamera.Tile
  private let base: URL?
  private let session: URLSession
  private let decoded = NSCache<NSString, UIImage>()

  static func host(fixture: FixtureKind?) -> URL? {
    #if targetEnvironment(simulator)
    // A local development server with web/public as its document root.
    if let value = AppConfig.fixtureValue("sfDetailURL"), let url = URL(string: value),
       ["localhost", "127.0.0.1"].contains(url.host()), ["http", "https"].contains(url.scheme) {
      return url
    }
    #endif
    return fixture == nil ? AppConfig.defaultBaseURL : nil
  }

  init(base: URL?, session: URLSession? = nil) {
    self.base = base
    if let session {
      self.session = session
    } else {
      let config = URLSessionConfiguration.default
      config.urlCache = URLCache(memoryCapacity: 4 << 20, diskCapacity: 128 << 20, directory: nil)
      config.httpMaximumConnectionsPerHost = 4
      config.httpShouldSetCookies = false
      config.timeoutIntervalForRequest = 12
      self.session = URLSession(configuration: config)
    }
    decoded.totalCostLimit = 48 << 20
  }

  /// The actor serializes image decompression off the main thread while
  /// URLSession can fetch several adjacent tiles at once.
  func image(for tile: Tile) async -> UIImage? {
    guard !Task.isCancelled else { return nil }
    let key = tile.path as NSString
    if let image = decoded.object(forKey: key) { return image }
    let image: UIImage?
    if let local = try? BundleData.url(tile.path) {
      image = UIImage(contentsOfFile: local.path)
    } else if tile.detail, let base {
      let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "1"
      let url = base.appending(path: tile.path).appending(queryItems: [URLQueryItem(name: "build", value: build)])
      let policy: URLRequest.CachePolicy = base == AppConfig.defaultBaseURL ? .returnCacheDataElseLoad : .reloadIgnoringLocalCacheData
      let request = URLRequest(url: url, cachePolicy: policy)
      guard let (data, response) = try? await session.data(for: request),
            !Task.isCancelled, (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
      image = UIImage(data: data)
    } else {
      return nil
    }
    guard let image, image.size.width == tile.rect.width * Double(1 << tile.level),
          image.size.height == tile.rect.height * Double(1 << tile.level),
          let ready = image.preparingForDisplay() else { return nil }
    decoded.setObject(ready, forKey: key, cost: Int(image.size.width * image.size.height * 4))
    return ready
  }
}
