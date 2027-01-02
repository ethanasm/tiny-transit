import Foundation

/// The Worker's accounts and passes. The app sends its session or its pass in a header, never a cookie.
struct AccountAPI: Sendable {
  typealias Send = @Sendable (URLRequest) async throws -> (Data, URLResponse)

  /// Opens the live data for about an hour.
  struct Pass: Decodable, Sendable, Equatable {
    let pass: String
  }

  struct Account: Decodable, Sendable, Equatable {
    struct Identity: Decodable, Sendable, Equatable {
      let provider: String
      let email: String?
    }

    struct Subscription: Decodable, Sendable, Equatable {
      let store: String
      let plan: String?
      let trial: Bool
      let expiresAt: Double
      let willRenew: Bool
      let paymentProblem: Bool
      var fromApple: Bool { store == "app_store" }
    }

    let signedIn: Bool
    let providers: [String]
    /// What RevenueCat knows the person by, so that a purchase here counts for their account.
    let id: String?
    let identities: [Identity]?
    let access: Bool?
    let free: Bool?
    let subscriptions: [Subscription]?
    /// Whether the server has Metro Board switched on. It says nothing while it hasn't.
    var board: Bool? = nil
  }

  private struct Session: Decodable { let token: String }
  private struct AccessAnswer: Decodable { let access: Bool }
  private struct Nothing: Decodable {}
  private struct Displays: Decodable { let displays: [Display] }

  /// Who is asking, where a pass isn't enough because it doesn't say.
  enum Credential: Sendable {
    case session(String)
    case record(PurchaseRecord)
  }

  let baseURL: URL
  private let send: Send

  init(baseURL: URL, send: @escaping Send = { try await URLSession.shared.data(for: $0) }) {
    self.baseURL = baseURL
    self.send = send
  }

  private func call<T: Decodable>(_ method: String, _ path: String, token: String? = nil, headers: [String: String] = [:], body: (any Encodable)? = nil) async throws -> T {
    var request = URLRequest(url: baseURL.appending(path: "api").appending(path: path), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
    request.httpMethod = method
    request.httpShouldHandleCookies = false
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
    if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    if let body {
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try JSONEncoder().encode(body)
    }
    let (data, response) = try await send(request)
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    guard (200..<300).contains(status) else { throw HTTPError(status: status) }
    return try JSONDecoder().decode(T.self, from: data)
  }

  func account(token: String?) async throws -> Account { try await call("GET", "account", token: token) }

  func pass(token: String) async throws -> Pass { try await call("POST", "pass", token: token) }

  /// For someone who paid on this iPhone and hasn't signed in.
  func pass(record: PurchaseRecord) async throws -> Pass {
    try await call("POST", "pass", body: ["transaction": record.transaction])
  }

  /// Has the server ask RevenueCat again, and says whether the account has access now.
  func refresh(token: String) async throws -> Bool {
    let answer: AccessAnswer = try await call("POST", "billing/refresh", token: token)
    return answer.access
  }

  func signIn(_ provider: SignInProvider, code: String, verifier: String) async throws -> String {
    let session: Session = try await call("POST", "auth/app/\(provider.rawValue)", body: ["code": code, "verifier": verifier])
    return session.token
  }

  func signOut(token: String) async throws { let _: Nothing = try await call("POST", "auth/sign-out", token: token) }
  func deleteAccount(token: String) async throws { let _: Nothing = try await call("DELETE", "account", token: token) }

  /// When the Worker stops following the trip, unix seconds.
  func updateTrip(key: String, body: UpdateRequest, _ credential: Credential) async throws -> Double {
    struct Tracked: Decodable { let expiresAt: Double }
    let token: String? = if case .session(let token) = credential { token } else { nil }
    let tracked: Tracked = try await call("PUT", "trip-updates", token: token, headers: ["trip-key": key], body: body)
    return tracked.expiresAt
  }

  func endTripUpdates(key: String) async throws { let _: Nothing = try await call("DELETE", "trip-updates", headers: ["trip-key": key]) }

  /// The screens that show departures for this account.
  func displays(token: String) async throws -> [Display] {
    let answer: Displays = try await call("GET", "board/displays", token: token)
    return answer.displays
  }

  /// The screen that shows this code now.
  func findDisplay(code: String, token: String) async throws -> WaitingDisplay {
    try await call("POST", "board/find", token: token, body: ["code": code])
  }

  func confirmDisplay(_ id: String, token: String) async throws { let _: Nothing = try await call("POST", "board/confirm", token: token, body: ["id": id]) }
  func removeDisplay(_ id: String, token: String) async throws { let _: Nothing = try await call("POST", "board/remove", token: token, body: ["id": id]) }

  /// The body of `POST /api/ride`. Someone who never signed in shows what they bought.
  private struct RideRequest: Encodable {
    let ride: SharedRide
    let transaction: String?

    private enum CodingKeys: CodingKey { case transaction }

    func encode(to encoder: any Encoder) throws {
      try ride.encode(to: encoder)
      var container = encoder.container(keyedBy: CodingKeys.self)
      try container.encodeIfPresent(transaction, forKey: .transaction)
    }
  }

  func shareRide(_ ride: SharedRide, _ credential: Credential) async throws -> RideLink {
    switch credential {
    case .session(let token): try await call("POST", "ride", token: token, body: RideRequest(ride: ride, transaction: nil))
    case .record(let record): try await call("POST", "ride", body: RideRequest(ride: ride, transaction: record.transaction))
    }
  }

  func endRide(key: String) async throws { let _: Nothing = try await call("DELETE", "ride", headers: ["ride-key": key]) }

  /// What the server says about a link, or about none: 400 then, and 404 while sharing is switched off. Nil when it can't be reached.
  func rideStatus(link: String? = nil) async -> Int? {
    do {
      let _: Nothing = try await call("GET", "ride", headers: link.map { ["ride-token": $0] } ?? [:])
      return 200
    } catch { return (error as? HTTPError)?.status }
  }

  /// Google signs people in on a web page, which ends at `/signed-in`.
  func googlePage(challenge: String) -> URL {
    baseURL.appending(path: "api/auth/google").appending(queryItems: [URLQueryItem(name: "app", value: challenge)])
  }
}

enum SignInProvider: String, Sendable {
  case apple, google
  var name: String { self == .apple ? "Apple" : "Google" }
}

/// The App Store's signed proof of a subscription, which the server checks by itself.
struct PurchaseRecord: Sendable, Equatable {
  let transaction: String
}

extension RideShare {
  convenience init(access: Access, defaults: UserDefaults) {
    let api = access.api
    self.init(server: Server(
      isOn: {
        switch await api.rideStatus() {
        case 400: true
        case 404: false
        default: nil
        }
      },
      make: { ride in try await access.asSubscriber { try await api.shareRide(ride, $0) } },
      end: { try await api.endRide(key: $0) },
      isOver: { [410, 404].contains(await api.rideStatus(link: $0)) }), site: api.baseURL, defaults: defaults)
  }
}
