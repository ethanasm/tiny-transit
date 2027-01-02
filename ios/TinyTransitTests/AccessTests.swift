import Foundation
import Synchronization
import Testing
@testable import TinyTransit

/// A server that answers from a list of routes and notes what it was asked. A route with " record" after it
/// answers only what comes with the App Store's record.
final class Server: Sendable {
  struct Call: Equatable { let route: String; let bearer: String?; let body: [String: String] }
  private struct State { var answers: [String: (Int, String)]; var calls: [Call] = []; var held: Set<String> = [] }
  private let state: Mutex<State>

  init(_ answers: [String: (Int, String)]) { state = Mutex(State(answers: answers)) }

  var calls: [Call] { state.withLock { $0.calls } }
  var routes: [String] { calls.map(\.route) }
  func answer(_ route: String, _ status: Int, _ body: String = "{}") { state.withLock { $0.answers[route] = (status, body) } }
  /// Keeps the next answer on this route, as it is now, until `release`.
  func hold(_ route: String) { state.withLock { _ = $0.held.insert(route) } }
  func release(_ route: String) { state.withLock { _ = $0.held.remove(route) } }
  func asked(_ route: String) async { while !routes.contains(route) { await Task.yield() } }

  var api: AccountAPI {
    AccountAPI(baseURL: URL(string: "https://example.test")!) { request in
      let route = "\(request.httpMethod ?? "") \(request.url!.path())"
      let body = request.httpBody.flatMap { try? JSONDecoder().decode([String: String].self, from: $0) } ?? [:]
      let bearer = request.value(forHTTPHeaderField: "Authorization")
      let (status, text, held) = self.state.withLock { s in
        s.calls.append(Call(route: route, bearer: bearer, body: body))
        let answer = (body["transaction"] == nil ? nil : s.answers["\(route) record"]) ?? s.answers[route] ?? (404, "{}")
        return (answer.0, answer.1, s.held.contains(route))
      }
      if held { while self.state.withLock({ $0.held.contains(route) }) { await Task.yield() } }
      return (Data(text.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }
  }
}

@MainActor final class MemoryVault: Vault {
  var token: String?
  init(_ token: String? = nil) { self.token = token }
}

@MainActor final class FakeShop: Shop {
  /// As RevenueCat's: unknown until it has started in this launch.
  var customerID: String? { running && user == nil ? "anonymous" : nil }
  var running = false
  var user: String?
  var started: [String?] = []
  var forgotten = 0
  var completes = true
  var fails = false
  func start(as account: String?) async throws {
    if fails { throw ShopError.noPlans }
    started.append(account)
    (running, user) = (true, account)
  }
  func plans() async throws -> [Plan] { [Plan(id: "tinytransit_yearly", period: .year, price: "$19.99", trialDays: 14)] }
  var refusal: ShopError?
  func buy(_ plan: Plan) async throws -> Bool {
    if let refusal { throw refusal }
    return completes
  }
  func restore() async throws {}
  var slow = false
  func forget() async {
    forgotten += 1
    while slow { await Task.yield() }
    (running, user) = (true, nil)
  }
}

@Suite("Access")
@MainActor
struct AccessTests {
  private let defaults: UserDefaults
  private let shop = FakeShop()
  private let record = PurchaseRecord(transaction: "signed")
  private static let pass = #"{"pass":"p1","expiresAt":1}"#
  private static let member = #"{"signedIn":true,"id":"u1","providers":["google"],"identities":[{"provider":"google","email":"rider@example.com"}],"access":true,"free":false,"subscriptions":[]}"#
  private static let stranger = #"{"signedIn":false,"providers":["google","apple"],"currency":"usd"}"#

  init() throws {
    let suite = UUID().uuidString
    defaults = try #require(UserDefaults(suiteName: suite))
    // Installed before, so that the session below isn't cleared.
    defaults.set(true, forKey: "accountsInstalled")
  }

  private func access(_ server: Server, token: String? = nil, record: PurchaseRecord? = nil, appleFailing: Bool = false) -> (Access, MemoryVault) {
    let vault = MemoryVault(token)
    return (Access(api: server.api, shop: shop, vault: vault, defaults: defaults, record: { record }, recordFailing: { appleFailing }), vault)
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

  @Test func aFailedPaymentIsToFixAndNothingIsToBuy() async {
    let server = Server(["POST /api/pass": (402, "{}")])
    let (alone, _) = access(server, appleFailing: true)
    _ = try? await alone.newPass(after: nil)
    #expect(alone.locked && alone.failing == .apple)
    // Apple got its money.
    server.answer("POST /api/pass", 200, Self.pass)
    let (paid, _) = access(server, record: record, appleFailing: true)
    _ = try? await paid.newPass(after: nil)
    #expect(!paid.locked && paid.failing == nil)

    let web = #"{"store":"stripe","plan":"monthly","trial":false,"expiresAt":1,"willRenew":true,"paymentProblem":true}"#
    server.answer("GET /api/account", 200, Self.member.replacing(#""subscriptions":[]"#, with: #""subscriptions":[\#(web)]"#))
    let (member, _) = access(server, token: "t")
    await member.loadAccount()
    #expect(member.failing == .website)
    await #expect(throws: ShopError.failing) { try await member.plans() }
    let status = AccountView.status(member.account!.subscriptions![0])
    #expect(status == "Payment didn’t go through. The live map opens again as soon as it does.")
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
    #expect(server.calls == [.init(route: "POST /api/pass", bearer: nil, body: ["transaction": "signed"])])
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
    #expect(!access.locked && !access.signedIn && access.thanks?.trial == true)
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
    access.thanks = Thanks(trial: false, renews: true, fromApple: true, day: nil)
    await access.finishSignIn(token: "new")
    #expect(vault.token == "new" && access.signedIn && !access.locked && access.thanks == nil)
    #expect(shop.started == ["u1"])
    #expect(server.routes == ["GET /api/account", "POST /api/billing/refresh", "GET /api/account", "POST /api/pass"])
    #expect(access.supportID == nil)
  }

  /// The server opens no account for a test purchase, so App Review and TestFlight get in by Apple's record.
  @Test func aTestPurchaseKeepsTheMapOpenAfterSigningIn() async {
    let server = Server(["GET /api/account": (200, Self.member), "POST /api/billing/refresh": (200, #"{"access":false}"#), "POST /api/pass": (402, "{}"), "POST /api/pass record": (200, Self.pass)])
    let (access, _) = access(server, record: record)
    await access.finishSignIn(token: "new")
    #expect(access.signedIn && !access.locked && access.currentPass() == "p1")
    #expect(server.calls.suffix(2) == [.init(route: "POST /api/pass", bearer: "Bearer new", body: [:]), .init(route: "POST /api/pass", bearer: nil, body: ["transaction": "signed"])])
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

  @Test func anotherTryAtDeletingFindsItGone() async throws {
    let (access, vault) = access(Server(["DELETE /api/account": (401, "{}")]), token: "t")
    try await access.deleteAccount()
    #expect(vault.token == nil && shop.forgotten == 1)
  }

  @Test func movingThePurchaseIsTriedAgainUntilItWorks() async {
    let server = Server(["GET /api/account": (200, Self.member), "POST /api/billing/refresh": (200, #"{"access":true}"#), "POST /api/pass": (200, Self.pass)])
    let (access, _) = access(server)
    shop.fails = true
    await access.finishSignIn(token: "new")
    #expect(access.signedIn && !access.locked && shop.started.isEmpty)
    shop.fails = false
    await access.recheck()
    await access.recheck()
    #expect(shop.started == ["u1"])
  }

  @Test func theSupportIDIsThereAfterARelaunch() async {
    let server = Server(["GET /api/account": (200, Self.stranger)])
    let (paid, _) = access(server, record: record)
    _ = try? await paid.plans()
    #expect(paid.supportID == "anonymous")
    // The next launch, with the subscription ended since.
    shop.running = false
    let (later, _) = access(server)
    #expect(later.supportID == nil)
    await later.openAccount()
    #expect(later.supportID == "anonymous")
  }

  @Test func signingInWhileAnOldSessionEndsKeepsTheNewAccount() async {
    let server = Server(["GET /api/account": (200, Self.stranger), "POST /api/billing/refresh": (200, #"{"access":true}"#), "POST /api/pass": (200, Self.pass)])
    let (access, vault) = access(server, token: "old")
    shop.slow = true
    async let early: Void = access.loadAccount()
    while shop.forgotten == 0 { await Task.yield() }
    server.answer("GET /api/account", 200, Self.member)
    await access.finishSignIn(token: "new")
    shop.slow = false
    await early
    #expect(vault.token == "new" && access.signedIn)
  }

  @Test func withoutAPurchaseTheAccountScreenStartsNoShop() async {
    let (access, _) = access(Server(["GET /api/account": (200, Self.stranger)]))
    await access.openAccount()
    #expect(shop.started.isEmpty && access.supportID == nil)
  }

  @Test func anAnswerFromBeforeSigningInChangesNothing() async {
    defaults.set(true, forKey: "subscriptionNeeded")
    let server = Server(["GET /api/account": (200, Self.stranger), "POST /api/billing/refresh": (200, #"{"access":true}"#), "POST /api/pass": (200, Self.pass)])
    let (access, vault) = access(server)
    server.hold("GET /api/account")
    async let early: Void = access.loadAccount()
    await server.asked("GET /api/account")
    server.answer("GET /api/account", 200, Self.member)
    async let signIn: Void = access.finishSignIn(token: "new")
    while vault.token == nil { await Task.yield() }
    server.release("GET /api/account")
    _ = await (early, signIn)
    #expect(vault.token == "new" && access.signedIn && !access.locked)
  }

  @Test func aRenewalFromBeforeSigningOutDoesNotOpenTheMap() async throws {
    let server = Server(["GET /api/account": (200, Self.stranger), "POST /api/auth/sign-out": (200, "{}"), "POST /api/pass": (200, Self.pass)])
    let (access, _) = access(server, token: "old")
    server.hold("POST /api/pass")
    async let early = try? access.newPass(after: nil)
    await server.asked("POST /api/pass")
    try await access.signOut()
    server.release("POST /api/pass")
    #expect(await early == nil)
    #expect(access.currentPass() == nil && access.locked)
  }

  @Test func onlyASessionThatEndsSaysSo() async throws {
    let server = Server(["GET /api/account": (200, Self.member), "POST /api/auth/sign-out": (503, "{}"), "POST /api/pass": (402, "{}")])
    let (access, vault) = access(server, token: "t")
    var ends = 0
    access.ended = { ends += 1 }
    await #expect(throws: (any Error).self) { try await access.signOut() }
    #expect(ends == 0 && vault.token == "t")
    server.answer("POST /api/auth/sign-out", 200)
    try await access.signOut()
    #expect(ends == 1 && vault.token == nil)
    // The server ended it, as after signing out everywhere.
    vault.token = "u"
    server.answer("GET /api/account", 200, Self.stranger)
    await access.loadAccount()
    #expect(ends == 2)
  }

  @Test func plansWaitForTheAccount() async {
    let (access, _) = access(Server(["GET /api/account": (503, "{}")]), token: "t")
    await #expect(throws: ShopError.offline) { try await access.plans() }
    #expect(shop.started.isEmpty)
  }

  @Test func payingOnTheWebsiteIsThankedForAndAFixedPaymentIsNot() async {
    let server = Server(["GET /api/account": (200, Self.member), "POST /api/pass": (402, "{}")])
    let day = Int(Date.now.timeIntervalSince1970) + 86_400
    func bought(problem: Bool) -> String {
      Self.member.replacing(#""subscriptions":[]"#, with: #""subscriptions":[{"store":"stripe","plan":"monthly","trial":true,"expiresAt":\#(day),"willRenew":true,"paymentProblem":\#(problem)}]"#)
    }
    let (new, _) = access(server, token: "t")
    _ = try? await new.newPass(after: nil)
    #expect(new.locked)
    server.answer("GET /api/account", 200, bought(problem: false))
    server.answer("POST /api/pass", 200, Self.pass)
    await new.recheck()
    #expect(!new.locked && new.thanks?.trial == true)

    server.answer("GET /api/account", 200, bought(problem: true))
    server.answer("POST /api/pass", 402, "{}")
    let (old, _) = access(server, token: "t")
    _ = try? await old.newPass(after: nil)
    await old.loadAccount()
    server.answer("GET /api/account", 200, bought(problem: false))
    server.answer("POST /api/pass", 200, Self.pass)
    // Paid on the website with the app closed.
    let (reopened, _) = access(server, token: "t")
    #expect(reopened.locked)
    await reopened.recheck()
    #expect(!reopened.locked && reopened.thanks == nil)
    await old.recheck()
    #expect(!old.locked && old.thanks == nil)

    // Never fixed, and over. What they buy next is new.
    server.answer("GET /api/account", 200, bought(problem: true))
    server.answer("POST /api/pass", 402, "{}")
    let (lapsed, _) = access(server, token: "t")
    await lapsed.loadAccount()
    _ = try? await lapsed.newPass(after: nil)
    server.answer("GET /api/account", 200, Self.member)
    await lapsed.recheck()
    #expect(lapsed.locked && lapsed.thanks == nil)
    server.answer("GET /api/account", 200, bought(problem: false))
    server.answer("POST /api/pass", 200, Self.pass)
    await lapsed.recheck()
    #expect(!lapsed.locked && lapsed.thanks != nil)
  }

  @Test func restoringDoesNotOfferSignIn() async throws {
    let server = Server(["GET /api/account": (200, Self.stranger), "POST /api/pass": (200, Self.pass)])
    let (access, _) = access(server, record: record)
    #expect(try await access.restore())
    #expect(access.thanks == nil)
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
    #expect(throws: SignInError.uninvited) { try code("error=uninvited") }
    #expect(throws: SignInError.failed) { try code("error=other") }
    #expect(throws: SignInError.failed) { try code("") }
  }

  @Test func showsAnAddressOnceWithEveryWayThatLeadsToIt() {
    func lines(_ identities: (String, String?)...) -> [String] {
      AccountView.signedInWith(identities.map { .init(provider: $0.0, email: $0.1) }).map { "\($0.email ?? "-"): \($0.ways)" }
    }
    #expect(lines(("google", "rider@example.com"), ("apple", "Rider@example.com")) == ["rider@example.com: Signed in with Google and Apple"])
    #expect(lines(("google", "rider@example.com"), ("apple", "x@privaterelay.appleid.com"))
      == ["rider@example.com: Signed in with Google", "x@privaterelay.appleid.com: Signed in with Apple"])
    #expect(lines(("apple", nil)) == ["-: Signed in with Apple"])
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
  @Test func theFirstScreenSaysWhatItCosts() {
    func plans(trial: Int?) -> [Plan] {
      [Plan(id: "y", period: .year, price: "$19.99", trialDays: trial), Plan(id: "m", period: .month, price: "$1.99", trialDays: trial)]
    }
    #expect(PaywallView.prices(plans(trial: 14)) == "Then $1.99 a month or $19.99 a year")
    #expect(PaywallView.prices(plans(trial: nil)) == "$1.99 a month or $19.99 a year")
    #expect(PaywallView.offer(plans(trial: 14)) == "Try it free for 14 days")
    #expect(PaywallView.offer(plans(trial: nil)) == "See plans" && PaywallView.offer([]) == "See plans")
  }

  @Test func saysWhenAndHowMuch() {
    let trial = Plan(id: "y", period: .year, price: "$19.99", trialDays: 14)
    #expect(trial.cost == "$19.99 a year")
    let now = Date(timeIntervalSince1970: 1_798_675_200)
    let first = now.addingTimeInterval(14 * 86_400).formatted(date: .long, time: .omitted)
    #expect(PlansView.terms(trial, now: now).hasPrefix("Free until \(first). Then you pay $19.99"))
    #expect(PlansView.button(trial) == "Start free trial, then $19.99 a year")
    let used = Plan(id: "m", period: .month, price: "$1.99", trialDays: nil)
    #expect(PlansView.title(trial) == "14 days free, then $19.99 a year")
    #expect(PlansView.button(used) == "Subscribe and pay $1.99 a month")
    #expect(PlansView.terms(used, now: now).hasPrefix("You pay $1.99 today"))
  }

  /// Apple charges for a trial that is cancelled in its last day.
  @Test func givesApplesDeadlineForCancellingATrial() throws {
    let now = Date(timeIntervalSince1970: 1_798_675_200)
    let end = now.addingTimeInterval(14 * 86_400)
    let day = end.formatted(date: .long, time: .omitted)
    let apple = Thanks(trial: true, renews: true, fromApple: true, day: end)
    #expect(apple.text == "Your free trial has started. The first charge is on \(day). To avoid it, cancel at least 24 hours earlier.")
    #expect(Thanks(Plan(id: "y", period: .year, price: "$19.99", trialDays: 14), now: now).fromApple)
    let website = Thanks(trial: true, renews: true, fromApple: false, day: end)
    #expect(website.text == "Your free trial has started. The first charge is on \(day), unless you cancel before then.")

    func status(_ store: String) throws -> String {
      let json = #"{"store":"\#(store)","plan":"yearly","trial":true,"expiresAt":\#(end.timeIntervalSince1970),"willRenew":true,"paymentProblem":false}"#
      return AccountView.status(try JSONDecoder().decode(AccountAPI.Account.Subscription.self, from: Data(json.utf8)), now: now)
    }
    #expect(try status("app_store") == "The first payment is on \(day). To avoid it, cancel at least 24 hours earlier.")
    #expect(try status("stripe") == "The first payment is on \(day).")
  }
}
