import Foundation
import Synchronization
import Testing
@testable import TinyTransit

/// A server that answers from a list of routes and notes what it was asked.
private final class Server: Sendable {
  struct Call: Equatable { let route: String; let bearer: String?; let body: [String: String] }
  private struct State { var answers: [String: (Int, String)]; var calls: [Call] = [] }
  private let state: Mutex<State>

  init(_ answers: [String: (Int, String)]) { state = Mutex(State(answers: answers)) }

  var calls: [Call] { state.withLock { $0.calls } }
  var routes: [String] { calls.map(\.route) }
  func answer(_ route: String, _ status: Int, _ body: String = "{}") { state.withLock { $0.answers[route] = (status, body) } }

  var api: AccountAPI {
    AccountAPI(baseURL: URL(string: "https://example.test")!) { request in
      let route = "\(request.httpMethod ?? "") \(request.url!.path())"
      let body = request.httpBody.flatMap { try? JSONDecoder().decode([String: String].self, from: $0) } ?? [:]
      let bearer = request.value(forHTTPHeaderField: "Authorization")
      let (status, text) = self.state.withLock { s in
        s.calls.append(Call(route: route, bearer: bearer, body: body))
        return s.answers[route] ?? (404, "{}")
      }
      return (Data(text.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }
  }
}

@MainActor private final class MemoryVault: Vault {
  var token: String?
  init(_ token: String? = nil) { self.token = token }
}

@MainActor private final class FakeShop: Shop {
  var customerID: String? = "anonymous"
  var started: [String?] = []
  var identified: [String] = []
  var forgotten = 0
  var completes = true
  func start(as account: String?) async throws { started.append(account) }
  func plans() async throws -> [Plan] { [Plan(id: "tinytransit_yearly", period: .year, price: "$19.99", trialDays: 14)] }
  func buy(_ plan: Plan) async throws -> Bool { completes }
  func restore() async throws {}
  func identify(_ account: String) async throws { identified.append(account) }
  func forget() async { forgotten += 1 }
}

@Suite("Access")
@MainActor
struct AccessTests {
  private let defaults: UserDefaults
  private let shop = FakeShop()
  private let record = PurchaseRecord(transaction: "signed", renewal: "renewal")
  private static let pass = #"{"pass":"p1","expiresAt":1}"#
  private static let member = #"{"signedIn":true,"id":"u1","providers":["google"],"identities":[{"provider":"google","email":"rider@example.com"}],"access":true,"free":false,"subscriptions":[]}"#
  private static let stranger = #"{"signedIn":false,"providers":["google","apple"],"currency":"usd"}"#

  init() throws {
    let suite = UUID().uuidString
    defaults = try #require(UserDefaults(suiteName: suite))
    // Installed before, so that the session below isn't cleared.
    defaults.set(true, forKey: "accountsInstalled")
  }

  private func access(_ server: Server, token: String? = nil, record: PurchaseRecord? = nil) -> (Access, MemoryVault) {
    let vault = MemoryVault(token)
    return (Access(api: server.api, shop: shop, vault: vault, defaults: defaults, record: { record }), vault)
  }

  @Test func startsOpenAndAsksForNothing() async {
    let server = Server([:])
    let (access, _) = access(server)
    #expect(!access.locked && !access.billing)
    #expect(access.currentPass() == nil)
    #expect(server.calls.isEmpty && shop.started.isEmpty)
  }

  @Test func locksOnlyWhenTheServerSaysNo() async {
    let server = Server(["POST /api/pass": (402, "{}")])
    let (access, _) = access(server, token: "t", record: record)
    await #expect(throws: SubscriptionNeeded.self) { try await access.newPass(after: nil) }
    #expect(access.locked)
    #expect(server.calls.map(\.bearer) == ["Bearer t", nil])
    // Remembered for the next launch, online or not.
    #expect(self.access(server).0.locked)
  }

  @Test func aServerInTroubleLocksNobody() async {
    let server = Server(["POST /api/pass": (503, "{}")])
    let (access, vault) = access(server, token: "t", record: record)
    await #expect(throws: HTTPError(status: 503)) { try await access.newPass(after: nil) }
    #expect(!access.locked && vault.token == "t")
  }

  @Test func paysWithTheAppStoresRecordWithoutAnAccount() async throws {
    let server = Server(["POST /api/pass": (200, Self.pass)])
    let (access, _) = access(server, record: record)
    #expect(try await access.newPass(after: nil) == "p1")
    #expect(server.calls == [.init(route: "POST /api/pass", bearer: nil, body: ["transaction": "signed", "renewal": "renewal"])])
    #expect(!access.locked)
  }

  @Test func requestsRefusedTogetherShareOneNewPass() async throws {
    let server = Server(["POST /api/pass": (200, Self.pass)])
    let (access, _) = access(server, record: record)
    async let first = access.newPass(after: nil)
    async let second = access.newPass(after: nil)
    #expect(try await [first, second] == ["p1", "p1"])
    // One that was refused with an older pass gets the newer one.
    #expect(try await access.newPass(after: "p0") == "p1")
    #expect(server.calls.count == 1)
  }

  @Test func anEndedSessionIsForgottenAndTheRecordStillCounts() async {
    let server = Server(["POST /api/pass": (401, "{}")])
    let (access, vault) = access(server, token: "t")
    await #expect(throws: SubscriptionNeeded.self) { try await access.newPass(after: nil) }
    #expect(vault.token == nil && access.locked)
  }

  @Test func opensAgainWhenPaymentIsSwitchedOff() async {
    defaults.set(true, forKey: "subscriptionNeeded")
    let (access, _) = access(Server([:]))
    #expect(access.locked)
    await access.recheck()
    #expect(!access.locked && !access.billing)
  }

  @Test func opensAgainAfterPayingOnTheWebsite() async {
    defaults.set(true, forKey: "subscriptionNeeded")
    let server = Server(["GET /api/account": (200, Self.member), "POST /api/pass": (200, Self.pass)])
    let (access, _) = access(server, token: "t")
    await access.recheck()
    #expect(!access.locked && access.signedIn)
  }

  @Test func payingOffersSignInOnce() async throws {
    defaults.set(true, forKey: "subscriptionNeeded")
    let server = Server(["GET /api/account": (200, Self.stranger), "POST /api/pass": (200, Self.pass)])
    let (access, _) = access(server, record: record)
    let plan = try #require(try await access.plans().first)
    #expect(try await access.buy(plan))
    #expect(!access.locked && access.offersSignIn)
    #expect(access.supportID == "anonymous")
  }

  @Test func changingYourMindChangesNothing() async throws {
    defaults.set(true, forKey: "subscriptionNeeded")
    shop.completes = false
    let server = Server([:])
    let (access, _) = access(server)
    let plan = try #require(try await access.plans().first)
    #expect(try await !access.buy(plan))
    #expect(access.locked && server.calls.isEmpty)
  }

  @Test func signingInMovesThePurchaseToTheAccount() async {
    let server = Server(["GET /api/account": (200, Self.member), "POST /api/billing/refresh": (200, #"{"access":true}"#), "POST /api/pass": (200, Self.pass)])
    let (access, vault) = access(server)
    access.offersSignIn = true
    await access.finishSignIn(token: "new")
    #expect(vault.token == "new" && access.signedIn && !access.locked && !access.offersSignIn)
    #expect(shop.identified == ["u1"])
    #expect(server.routes == ["GET /api/account", "POST /api/billing/refresh", "GET /api/account", "POST /api/pass"])
    #expect(access.supportID == nil)
  }

  @Test func deletingTheAccountForgetsIt() async throws {
    let server = Server(["GET /api/account": (200, Self.stranger), "DELETE /api/account": (200, #"{"deleted":true}"#), "POST /api/pass": (402, "{}")])
    let (access, vault) = access(server, token: "t")
    try await access.deleteAccount()
    #expect(vault.token == nil && shop.forgotten == 1 && access.locked && !access.signedIn)
    #expect(server.calls.first == .init(route: "DELETE /api/account", bearer: "Bearer t", body: [:]))
  }

  @Test func aFailedDeletionKeepsTheAccount() async {
    let (access, vault) = access(Server(["DELETE /api/account": (503, "{}")]), token: "t")
    await #expect(throws: HTTPError(status: 503)) { try await access.deleteAccount() }
    #expect(vault.token == "t" && shop.forgotten == 0)
  }

  @Test func aNewInstallStartsSignedOut() {
    defaults.removeObject(forKey: "accountsInstalled")
    let (_, vault) = access(Server([:]), token: "left over")
    #expect(vault.token == nil)
    let (_, second) = access(Server([:]), token: "t")
    #expect(second.token == "t")
  }
}

@Suite("Signing in")
struct SignInTests {
  @Test func theChallengeIsTheServersHashOfTheVerifier() {
    // RFC 7636, appendix B.
    let attempt = SignInAttempt(verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
    #expect(attempt.challenge == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
    #expect(SignInAttempt().verifier.count == 43)
    #expect(SignInAttempt().verifier != SignInAttempt().verifier)
  }

  @Test func readsTheEndOfGooglesPage() throws {
    func code(_ query: String) throws -> String { try SignInAttempt.code(from: URL(string: "https://example.test/signed-in?\(query)")!) }
    #expect(try code("code=a.b-c_d") == "a.b-c_d")
    #expect(throws: SignInError.cancelled) { try code("error=cancelled") }
    #expect(throws: SignInError.expired) { try code("error=expired") }
    #expect(throws: SignInError.failed) { try code("error=other") }
    #expect(throws: SignInError.failed) { try code("") }
  }
}

@Suite("Recorded demo")
struct DemoFeedTests {
  private static let file = #"""
  {"recordedAt":1500000000,"seconds":60,"frames":[
    {"at":0,"changed":[{"id":"a","line":"N","x":1,"y":2,"angle":0,"time":1500000000,"stops":{"Powell":1500000090}},{"id":"b","line":"J","x":3,"y":4,"angle":0,"time":1500000000}],"gone":[],"upcoming":[]},
    {"at":30,"changed":[{"id":"a","line":"N","x":5,"y":2,"angle":0,"time":1500000030}],"gone":["b"],"upcoming":[]}
  ]}
  """#

  @Test func playsAsIfItWereNowAndStartsOver() async throws {
    let demo = try DemoFeed(data: Data(Self.file.utf8), began: 2_000_000_000)
    let first = try await demo.feed(at: 2_000_000_010)
    #expect(first.round == 0 && first.snapshot.vehicles.map(\.key) == ["a", "b"])
    #expect(first.snapshot.vehicles[0].time == 2_000_000_000 && first.snapshot.vehicles[0].x == 1)
    #expect(first.snapshot.vehicles[0].stops == ["Powell": 2_000_000_090])
    let later = try await demo.feed(at: 2_000_000_031)
    #expect(later.snapshot.vehicles.map(\.x) == [5])
    let again = try await demo.feed(at: 2_000_000_061)
    #expect(again.round == 1 && again.snapshot.vehicles.count == 2)
    #expect(again.snapshot.vehicles[0].time == 2_000_000_060)
  }

  @Test func refusesWhatIsNotARecording() {
    #expect(throws: (any Error).self) { try DemoFeed(data: Data("{}".utf8), began: 0) }
  }
}

@Suite("What the plans say")
struct PlanTextTests {
  @Test func saysWhenAndHowMuch() {
    let trial = Plan(id: "y", period: .year, price: "$19.99", trialDays: 14)
    #expect(trial.cost == "$19.99 a year")
    let now = Date(timeIntervalSince1970: 1_798_675_200)
    let first = now.addingTimeInterval(14 * 86_400).formatted(date: .long, time: .omitted)
    #expect(PlansView.terms(trial, now: now).hasPrefix("Free until \(first). Then you pay $19.99"))
    #expect(PlansView.button(trial) == "Start free trial, then $19.99 a year")
    let used = Plan(id: "m", period: .month, price: "$1.99", trialDays: nil)
    #expect(PlansView.button(used) == "Subscribe and pay $1.99 a month")
    #expect(PlansView.terms(used, now: now).hasPrefix("You pay $1.99 today"))
  }
}
