import Foundation

/// Where corridor data comes from: the Worker, or a bundled fixture.
protocol TransitSource: Sendable {
  func loadStatic() async throws -> StaticData
  func loadSnapshot() async throws -> Snapshot
}

struct HTTPError: Error, Equatable {
  var status: Int
}

/// The Worker's `/api/static` and `/api/snapshot`. The 511 token stays in the Worker.
struct LiveSource: TransitSource {
  let baseURL: URL
  let session: URLSession
  let timeout: TimeInterval
  /// Asked for a pass only once the server says that it wants one.
  let passes: (any PassSource)?

  init(baseURL: URL, session: URLSession = .shared, timeout: TimeInterval = 10, passes: (any PassSource)? = nil) {
    self.passes = passes
    self.baseURL = baseURL
    self.session = session
    self.timeout = timeout
  }

  func url(_ endpoint: String, buses: String = "1") -> URL {
    let url = baseURL.appending(path: "api").appending(path: endpoint)
    // Keep the original rail-only response compatible with older clients.
    return endpoint.hasSuffix("sf-vehicles") ? url.appending(queryItems: [URLQueryItem(name: "buses", value: buses)]) : url
  }

  private func get<T: Decodable>(_ endpoint: String, as type: T.Type, buses: String = "1") async throws -> T {
    let pass = await passes?.currentPass()
    do {
      return try await get(endpoint, as: type, buses: buses, pass: pass)
    } catch let error as HTTPError where error.status == 402 {
      guard let passes else { throw error }
      return try await get(endpoint, as: type, buses: buses, pass: passes.newPass(after: pass))
    }
  }

  private func get<T: Decodable>(_ endpoint: String, as type: T.Type, buses: String, pass: String?) async throws -> T {
    var request = URLRequest(url: url(endpoint, buses: buses), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    if let pass { request.setValue("Bearer \(pass)", forHTTPHeaderField: "Authorization") }
    let (data, response) = try await session.data(for: request)
    if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
      throw HTTPError(status: http.statusCode)
    }
    return try JSONDecoder().decode(T.self, from: data)
  }

  func loadMarketBuses() async throws -> [MarketBus] {
    try await get("sf-vehicles", as: MarketBusFeed.self, buses: "regional").vehicles
  }

  func loadCityVehicles() async throws -> CitySnapshot { try await get("sf-vehicles", as: CitySnapshot.self) }
  /// Where vehicles are, without times, for the free map. Refused like the rest while that is closed.
  func loadPublicVehicles() async throws -> CitySnapshot { try await get("public/sf-vehicles", as: CitySnapshot.self) }
  func loadService() async throws -> PublicService { try await get("public/service", as: PublicService.self) }
  func loadTrains() async throws -> BartTrains { try await get("bart-trains", as: BartTrains.self) }
  func loadSpacing() async throws -> MuniSpacing { try await get("muni-spacing", as: MuniSpacing.self) }
  func loadStatic() async throws -> StaticData { try await get("static", as: StaticData.self) }
  func loadSnapshot() async throws -> Snapshot { try await get("snapshot", as: Snapshot.self) }
}

/// Bundled data replayed like the web page's `?fixture=1`.
struct FixtureSource: TransitSource {
  let staticData: StaticData
  let replay: FixtureReplay

  func loadStatic() async throws -> StaticData { staticData }
  func loadSnapshot() async throws -> Snapshot { replay.snapshot() }
}
