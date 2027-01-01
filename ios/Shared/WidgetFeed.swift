// How the widget gets a stop's departures: the same answer that the app's map asks for, worked out on this iPhone, so
// the server never hears which stop it is for.
import Foundation

actor WidgetFeed {
  typealias Send = @Sendable (URLRequest) async throws -> (Data, URLResponse)
  /// The feed's text, the stop and the server's time.
  typealias Read = @Sendable (String, [WidgetStop], Double) throws -> [[StopLine]]

  enum Answer: Sendable, Equatable {
    /// It was taken off the widget, or nothing was ever chosen.
    case noStop
    /// Nobody is signed in or subscribed here, or not any more. Only opening the app helps.
    case locked
    /// `reached` is false when the server couldn't be asked and this is the last answer.
    case board(StopBoard, reached: Bool)
    case unreachable
  }

  /// Seconds that one answer does for all widgets, which iOS often asks together.
  static let reuse = 30.0
  /// Seconds after which Muni's predictions are in, when nobody else was using the app. The first answer doesn't wait for them.
  static let predictions = 6.0

  private let store: WidgetStore
  private let send: Send
  private let read: Read
  private let now: @Sendable () -> Date
  private let sleep: @Sendable (Double) async -> Void
  private var asking: Task<Result, Never>?

  private enum Result { case done, locked, failed }
  private struct Status: Error { let code: Int }

  init(store: WidgetStore = .shared,
       send: @escaping Send = { try await URLSession.shared.data(for: $0) },
       read: @escaping Read,
       now: @escaping @Sendable () -> Date = { .now },
       sleep: @escaping @Sendable (Double) async -> Void = { try? await Task.sleep(for: .seconds($0)) }) {
    (self.store, self.send, self.read, self.now, self.sleep) = (store, send, read, now, sleep)
  }

  func answer(for id: String) async -> Answer {
    guard let stop = store.stops.first(where: { $0.id == id }) else { return .noStop }
    guard store.key != nil else { return .locked }
    if let kept = kept(stop), (0..<Self.reuse).contains(now().timeIntervalSince(kept.updated)) { return .board(kept, reached: true) }
    let joined = asking != nil
    var result = await asked()
    // The one that was under way may not have had this stop yet.
    if joined, result == .done, store.key != nil, kept(stop) == nil { result = await asked() }
    // They may have signed out meanwhile.
    guard result != .locked, store.key != nil else { return .locked }
    guard let board = kept(stop) else { return .unreachable }
    return .board(board, reached: result == .done)
  }

  /// The request under way, or a new one.
  private func asked() async -> Result {
    let task = asking ?? Task {
      let result = await ask()
      asking = nil
      return result
    }
    asking = task
    return await task.value
  }

  /// What was kept for this stop as it is now, not as it was before it was changed.
  private func kept(_ stop: WidgetStop) -> StopBoard? { store.boards.first { $0.stop == stop } }

  /// For every stop at once, as one answer from the server has them all.
  private func ask() async -> Result {
    guard let key = store.key else { return .locked }
    let stops = store.stops
    do {
      var boards = try await boards(of: stops, key)
      if Self.awaitsPredictions(boards) {
        await sleep(Self.predictions)
        if let later = try? await self.boards(of: stops, key) { boards = later }
      }
      // Nothing is left behind for whoever uses this iPhone next.
      guard store.key == key else { return .locked }
      store.boards = boards
      guard store.key == key else { store.boards = []; return .locked }
      return .done
    } catch is Locked {
      if store.key == key { store.lock() }
      return .locked
    } catch {
      return .failed
    }
  }

  private struct Locked: Error {}

  /// Muni's times at these stops are all estimates, though its feed works. Lines that only have their timetable left,
  /// as late at night, have no predictions to wait for.
  static func awaitsPredictions(_ boards: [StopBoard]) -> Bool {
    let muni = boards.flatMap(\.lines).filter { !["bart", "train"].contains($0.mode) && !$0.behind && $0.times.contains { $0.scheduled != true } }
    return !muni.isEmpty && !muni.contains { $0.times.contains(where: \.live) }
  }

  private func boards(of stops: [WidgetStop], _ key: WidgetKey) async throws -> [StopBoard] {
    let (data, response) = try await feed(key)
    let arrived = now()
    // Times are the server's. The phone's clock can be off.
    let server = Self.date(of: response) ?? arrived
    let ahead = arrived.timeIntervalSince(server)
    let off = abs(ahead) < 2 ? 0 : ahead
    let lines = try read(String(decoding: data, as: UTF8.self), stops, server.timeIntervalSince1970)
    guard lines.count == stops.count else { throw Status(code: 0) }
    return zip(stops, lines).map { stop, lines in
      StopBoard(stop: stop, updated: arrived, lines: lines.map { line in
        var line = line
        for i in line.times.indices { line.times[i].at += off }
        return line
      })
    }
  }

  private func feed(_ key: WidgetKey) async throws -> (Data, HTTPURLResponse) {
    let url = key.server.appending(path: "api/sf-vehicles").appending(queryItems: [URLQueryItem(name: "buses", value: "1")])
    // The app leaves its own here too, which saves asking for one.
    if let pass = store.pass, Self.isGood(pass, at: now()) {
      do { return try await get(url, pass) } catch let status as Status where status.code == 402 {}
    }
    let pass = try await newPass(key)
    guard store.key == key else { throw Locked() }
    store.pass = pass
    // They may have signed out between the two, and a pass opens the live map for an hour.
    guard store.key == key else {
      if store.pass == pass { store.pass = nil }
      throw Locked()
    }
    do { return try await get(url, pass) } catch let status as Status where status.code == 402 { throw Locked() }
  }

  /// A pass starts with when it ends. The server decides, so this only saves a request that it would refuse.
  static func isGood(_ pass: String, at now: Date) -> Bool {
    pass.split(separator: ".").first.flatMap { Double($0) }.map { $0 > now.timeIntervalSince1970 + 30 } ?? false
  }

  private func newPass(_ key: WidgetKey) async throws -> String {
    struct Pass: Decodable { let pass: String }
    let url = key.server.appending(path: "api/pass")
    do {
      let data = switch key.proof {
      case .session(let token): try await call(url, "POST", bearer: token).0
      case .record(let transaction): try await call(url, "POST", body: ["transaction": transaction]).0
      }
      return try JSONDecoder().decode(Pass.self, from: data).pass
    } catch let status as Status where [400, 401, 402].contains(status.code) {
      // Signed out, not paid, or a record that the server can't check.
      throw Locked()
    }
  }

  private func get(_ url: URL, _ pass: String) async throws -> (Data, HTTPURLResponse) { try await call(url, "GET", bearer: pass) }

  private func call(_ url: URL, _ method: String, bearer: String? = nil, body: [String: String]? = nil) async throws -> (Data, HTTPURLResponse) {
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
    request.httpMethod = method
    request.httpShouldHandleCookies = false
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    if let bearer { request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization") }
    if let body {
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try JSONEncoder().encode(body)
    }
    let (data, response) = try await send(request)
    guard let http = response as? HTTPURLResponse else { throw Status(code: 0) }
    guard (200..<300).contains(http.statusCode) else { throw Status(code: http.statusCode) }
    return (data, http)
  }

  static func date(of response: HTTPURLResponse) -> Date? {
    guard let text = response.value(forHTTPHeaderField: "Date") else { return nil }
    let format = DateFormatter()
    format.locale = Locale(identifier: "en_US_POSIX")
    format.timeZone = TimeZone(identifier: "GMT")
    format.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
    return format.date(from: text)
  }
}
