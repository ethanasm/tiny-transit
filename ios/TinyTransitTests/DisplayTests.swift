import Foundation
import Synchronization
import Testing
@testable import TinyTransit

/// Answers Metro Board's routes, and notes what it was asked.
private final class BoardServer: Sendable {
  private struct State { var answers: [String: (Int, String)]; var asked: [String] = []; var down = false }
  private let state: Mutex<State>
  init(_ answers: [String: (Int, String)]) { state = Mutex(State(answers: answers)) }

  var asked: [String] { state.withLock { $0.asked } }
  func answer(_ route: String, _ status: Int, _ body: String = "{}") { state.withLock { $0.answers[route] = (status, body) } }
  func cut(_ down: Bool) { state.withLock { $0.down = down } }

  var api: AccountAPI {
    AccountAPI(baseURL: URL(string: "https://example.test")!) { request in
      let route = "\(request.httpMethod ?? "") \(request.url!.path())"
      let body = request.httpBody.flatMap { String(data: $0, encoding: .utf8) } ?? ""
      let signed = request.value(forHTTPHeaderField: "Authorization") == "Bearer t"
      let (status, text) = try self.state.withLock { s in
        s.asked.append(body.isEmpty ? route : "\(route) \(body)")
        if s.down { throw URLError(.notConnectedToInternet) }
        return signed ? s.answers[route] ?? (404, "{}") : (401, "{}")
      }
      return (Data(text.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }
  }
}

@MainActor private final class OneToken: Vault {
  var token: String? = "t"
}

@MainActor private final class NoShop: Shop {
  var customerID: String? { nil }
  func start(as account: String?) async throws {}
  func plans() async throws -> [Plan] { [] }
  func buy(_ plan: Plan) async throws -> Bool { false }
  func restore() async throws {}
  func forget() async {}
}

@Suite("Displays")
@MainActor
struct DisplayTests {
  private let server = BoardServer([
    "GET /api/board/displays": (200, #"{"displays":[{"id":"old","kind":"tv","pairedAt":1,"seenAt":100}],"most":5}"#),
    "POST /api/board/find": (200, #"{"id":"new","kind":"computer","startedAt":90}"#),
    "POST /api/board/confirm": (200, #"{"confirmed":true}"#),
    "POST /api/board/remove": (200, #"{"removed":true}"#),
  ])
  private let vault = OneToken()

  private func desk() throws -> DisplayDesk {
    let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
    defaults.set(true, forKey: "accountsInstalled")
    return DisplayDesk(access: Access(api: server.api, shop: NoShop(), vault: vault, defaults: defaults, record: { nil }, recordFailing: { false }))
  }

  @Test func pairsByItsCode() async throws {
    let desk = try desk()
    desk.code = "482 917"
    #expect(desk.code == "482917")
    await desk.check()
    #expect(desk.waiting?.id == "new" && desk.note == nil)
    await desk.confirm()
    #expect(desk.waiting == nil && desk.code.isEmpty)
    #expect(desk.note == .init(text: "Display connected."))
    #expect(desk.displays.map(\.id) == ["old"])
    #expect(server.asked == [#"POST /api/board/find {"code":"482917"}"#, #"POST /api/board/confirm {"id":"new"}"#, "GET /api/board/displays"])
  }

  @Test func asksForNothingWithoutSixDigits() async throws {
    let desk = try desk()
    desk.code = "12"
    await desk.check()
    #expect(desk.note?.failed == true && server.asked.isEmpty)
    desk.code = "12345678x"
    #expect(desk.code == "123456")
  }

  @Test func decliningConfirmsNothing() async throws {
    let desk = try desk()
    desk.code = "482917"
    await desk.check()
    desk.decline()
    await desk.confirm()
    #expect(desk.waiting == nil && desk.code.isEmpty)
    #expect(server.asked.count == 1)
  }

  @Test func aRefusedCodeIsGoneAndOneWithoutAnAnswerIsNot() async throws {
    let desk = try desk()
    desk.code = "482917"
    await desk.check()
    server.cut(true)
    await desk.confirm()
    #expect(desk.waiting != nil && desk.note?.failed == true)
    server.cut(false)
    server.answer("POST /api/board/confirm", 410)
    await desk.confirm()
    #expect(desk.waiting == nil)
    #expect(desk.note?.text.hasPrefix("Code expired") == true)
  }

  @Test func revokesOnlyOnceTheServerHas() async throws {
    let desk = try desk()
    await desk.load()
    let old = try #require(desk.displays.first)
    server.answer("POST /api/board/remove", 500)
    await desk.revoke(old)
    #expect(desk.displays.count == 1 && desk.note?.failed == true)
    server.answer("POST /api/board/remove", 200)
    await desk.revoke(old)
    #expect(desk.displays.isEmpty && desk.note?.text == "Display revoked.")
  }

  @Test func anEndedSessionSignsOut() async throws {
    vault.token = "gone"
    let desk = try desk()
    server.answer("GET /api/account", 200)
    desk.code = "482917"
    await desk.check()
    #expect(desk.waiting == nil && desk.note?.text.hasPrefix("You’re signed out") == true)
  }

  @Test func theAccountSaysWhetherThereAreDisplays() throws {
    func account(_ more: String) throws -> AccountAPI.Account {
      try JSONDecoder().decode(AccountAPI.Account.self, from: Data(#"{"signedIn":true,"providers":[]\#(more)}"#.utf8))
    }
    #expect(try account("").board == nil)
    #expect(try account(#","board":true"#).board == true)
  }

  @Test func saysHowLongAgo() {
    #expect([-5, 40, 130, 7300, 90_000, 200_000].map { Display.ago($0) } == ["0s ago", "40s ago", "2 min ago", "2 hours ago", "1 day ago", "2 days ago"])
  }
}
