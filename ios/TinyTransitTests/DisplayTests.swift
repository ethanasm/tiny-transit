import Foundation
import Synchronization
import Testing
@testable import TinyTransit

/// Answers Metro Board's routes, and notes what it was asked.
private final class BoardServer: Sendable {
  private struct State { var answers: [String: (Int, String)]; var asked: [String] = []; var down = false; var held: [String: CheckedContinuation<Void, Never>] = [:]; var holds: Set<String> = [] }
  private let state: Mutex<State>
  init(_ answers: [String: (Int, String)]) { state = Mutex(State(answers: answers)) }

  var asked: [String] { state.withLock { $0.asked } }
  func answer(_ route: String, _ status: Int, _ body: String = "{}") { state.withLock { $0.answers[route] = (status, body) } }
  func cut(_ down: Bool) { state.withLock { $0.down = down } }

  /// Keeps the next answer on this route back until `release`, as it was when it was asked for.
  func hold(_ route: String) { state.withLock { _ = $0.holds.insert(route) } }
  func isHeld(_ route: String) -> Bool { state.withLock { $0.held[route] != nil } }
  func release(_ route: String) { state.withLock { $0.held.removeValue(forKey: route) }?.resume() }

  var api: AccountAPI {
    AccountAPI(baseURL: URL(string: "https://example.test")!) { request in
      let route = "\(request.httpMethod ?? "") \(request.url!.path())"
      let body = request.httpBody.flatMap { String(data: $0, encoding: .utf8) } ?? ""
      let signed = request.value(forHTTPHeaderField: "Authorization") == "Bearer t"
      let (status, text) = try self.state.withLock { s in
        s.asked.append(body.isEmpty ? route : "\(route) \(body)")
        if s.down { throw URLError(.notConnectedToInternet) }
        // Who asks is for the account's route to say.
        return signed || route == "GET /api/account" ? s.answers[route] ?? (404, "{}") : (401, "{}")
      }
      if self.state.withLock({ $0.holds.remove(route) }) != nil {
        await withCheckedContinuation { c in self.state.withLock { $0.held[route] = c } }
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

  private func desk() throws -> DisplayDesk { DisplayDesk(access: try access()) }
  private func access() throws -> Access {
    let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
    defaults.set(true, forKey: "accountsInstalled")
    return Access(api: server.api, shop: NoShop(), vault: vault, defaults: defaults, record: { nil }, recordFailing: { false })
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
    desk.code = "٤٨٢ ९१७"
    #expect(desk.code == "482917")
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
    // Its first confirmation may have arrived.
    #expect(desk.note == .init(text: "This display may already be connected. Check the list below."))
    desk.code = "482917"
    server.answer("POST /api/board/find", 200, #"{"id":"other","kind":"tv","startedAt":90}"#)
    await desk.check()
    await desk.confirm()
    #expect(desk.waiting == nil && desk.note?.text.hasPrefix("Code expired") == true)
  }

  @Test func revokesOnlyOnceTheServerHas() async throws {
    let desk = try desk()
    await desk.load()
    let old = try #require(desk.displays.first)
    server.answer("POST /api/board/remove", 500)
    await desk.revoke(old)
    #expect(desk.displays.count == 1 && desk.note?.failed == true && desk.note?.text.hasPrefix("Couldn’t revoke") == true)
    server.answer("POST /api/board/remove", 200)
    await desk.revoke(old)
    #expect(desk.displays.isEmpty && desk.note?.text == "Display revoked.")
  }

  @Test func aLateListBringsNoRevokedDisplayBack() async throws {
    let desk = try desk(), list = "GET /api/board/displays"
    await desk.load()
    let old = try #require(desk.displays.first)
    server.hold(list)
    let late = Task { await desk.load() }
    while !server.isHeld(list) { await Task.yield() }
    await desk.revoke(old)
    server.release(list)
    await late.value
    #expect(desk.displays.isEmpty && !desk.unlisted)
  }

  @Test func aLateListOfAnAccountThatWasLeftIsDropped() async throws {
    let desk = try desk(), list = "GET /api/board/displays"
    server.hold(list)
    let late = Task { await desk.follow("a") }
    while !server.isHeld(list) { await Task.yield() }
    await desk.follow(nil)
    server.release(list)
    await late.value
    #expect(desk.displays.isEmpty)
  }

  @Test func saysThatTheSessionEndedWhenTheListFindsOut() async throws {
    let desk = try desk()
    vault.token = "gone"
    server.hold("GET /api/account")
    let first = Task { await desk.follow("a") }
    while !server.isHeld("GET /api/account") { await Task.yield() }
    // The page turns to signing in, and drops what it was doing, before the first is through.
    first.cancel()
    await desk.follow(nil)
    server.release("GET /api/account")
    await first.value
    #expect(desk.note?.text.hasPrefix("You’re signed out") == true)
  }

  @Test func twoQuickPressesAskOnce() async throws {
    let desk = try desk(), confirm = "POST /api/board/confirm"
    desk.code = "482917"
    await desk.check()
    server.hold(confirm)
    let first = Task { await desk.confirm() }
    while !server.isHeld(confirm) { await Task.yield() }
    await desk.confirm()
    desk.decline()
    await desk.check()
    #expect(desk.waiting != nil && desk.work == .confirm)
    server.release(confirm)
    await first.value
    #expect(server.asked.filter { $0.hasPrefix(confirm) }.count == 1)
    #expect(server.asked.filter { $0.hasPrefix("POST /api/board/find") }.count == 1)
  }

  @Test func saysWhenTheListWasNeverRead() async throws {
    let desk = try desk()
    server.cut(true)
    await desk.load()
    #expect(desk.unlisted)
    server.cut(false)
    await desk.load()
    #expect(!desk.unlisted && desk.displays.count == 1)
    // A list that was read stays when a later try fails.
    server.cut(true)
    await desk.load()
    #expect(!desk.unlisted && desk.displays.count == 1)
  }

  @Test func anEndedSessionSignsOutAndLeavesNothing() async throws {
    server.answer("GET /api/account", 200, #"{"signedIn":true,"id":"a","providers":[]}"#)
    let access = try access(), desk = DisplayDesk(access: access)
    await access.loadAccount()
    await desk.follow("a")
    #expect(access.signedIn && desk.displays.count == 1)
    vault.token = "gone"
    server.answer("GET /api/account", 200, #"{"signedIn":false,"providers":[]}"#)
    desk.code = "482917"
    await desk.check()
    #expect(vault.token == nil && !access.signedIn)
    await desk.follow(nil)
    #expect(desk.displays.isEmpty && desk.waiting == nil && desk.code.isEmpty)
    #expect(desk.note?.text.hasPrefix("You’re signed out") == true)
    // Someone else signs in, and their list can't be read.
    vault.token = "t"
    server.cut(true)
    await desk.follow("b")
    #expect(desk.displays.isEmpty && desk.unlisted && desk.note == nil)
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
