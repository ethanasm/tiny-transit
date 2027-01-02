import Foundation
import Testing
@testable import TinyTransit

@Suite("The new home's account and offer")
@MainActor
struct PhoneDeskTests {
  private let defaults: UserDefaults
  private let shop = FakeShop()
  private static let pass = #"{"pass":"p1","expiresAt":1}"#
  private static let stranger = #"{"signedIn":false,"providers":["google","apple"],"currency":"usd"}"#
  private static let member = #"{"signedIn":true,"id":"u1","providers":["google"],"identities":[{"provider":"google","email":"rider@example.com"}],"access":true,"free":false,"subscriptions":[]}"#

  init() throws {
    defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
    defaults.set(true, forKey: "accountsInstalled")
  }

  /// Locked, unless `open`.
  private func desk(_ server: Server, token: String? = nil, open: Bool = false) async -> PhoneDesk {
    let access = Access(api: server.api, shop: shop, vault: MemoryVault(token), defaults: defaults,
                        record: { open ? PurchaseRecord(transaction: "signed") : nil }, recordFailing: { false })
    if !open { server.answer("POST /api/pass", 402) }
    _ = try? await access.newPass(after: nil)
    await access.loadAccount()
    return PhoneDesk(access: access)
  }
  private func settled(_ desk: PhoneDesk) async { while desk.plans.isEmpty || desk.loading { await Task.yield() } }

  @Test func pagesGoBackOneByOne() async {
    let desk = await desk(Server(["GET /api/account": (200, Self.stranger)]))
    desk.openAccount()
    desk.open(.settings)
    #expect(desk.page == .settings)
    desk.back()
    #expect(desk.page == .account)
    desk.back()
    #expect(desk.page == nil)
  }

  @Test func theOfferStartsOnYearlyAndOpensOnceBought() async {
    let server = Server(["GET /api/account": (200, Self.stranger)])
    let desk = await desk(server)
    #expect(desk.standing == nil)
    var (passed, dismissed) = (0, 0)
    desk.openOffer(.init(onPass: { passed += 1 }, onDismiss: { dismissed += 1 }))
    await settled(desk)
    #expect(desk.plan?.period == .year)
    server.answer("POST /api/pass", 200, Self.pass)
    shop.refusal = nil
    await desk.buy()
    // Without a record on this iPhone the server still says no, and the offer says what to do.
    #expect(desk.pop == .offer && desk.said?.wrong == true && passed == 0)
    desk.dismiss()
    #expect(desk.pop == nil && dismissed == 1)
    desk.dismiss()
    #expect(dismissed == 1)
  }

  @Test func saysHowAPurchaseEnded() async {
    let desk = await desk(Server(["GET /api/account": (200, Self.stranger)]))
    desk.openOffer()
    await settled(desk)
    shop.completes = false
    await desk.buy()
    #expect(desk.pop == .cancelled && !desk.busy)
    desk.tryAgain()
    await settled(desk)
    shop.refusal = .pending
    await desk.buy()
    #expect(desk.pop == .pending)
    await desk.check()
    #expect(desk.pop == .pending && desk.said?.wrong == false)
    desk.tryAgain()
    await settled(desk)
    shop.refusal = .noPlans
    await desk.buy()
    #expect(desk.pop == .failed && desk.said?.text == ShopError.noPlans.localizedDescription)
  }

  @Test func anAnswerToAClosedOfferChangesNothing() async {
    let server = Server(["GET /api/account": (200, Self.stranger)])
    let desk = await desk(server)
    var passed = 0
    desk.openOffer(.init(onPass: { passed += 1 }))
    await settled(desk)
    server.hold("POST /api/pass")
    shop.completes = true
    let buying = Task { await desk.restore() }
    while !desk.busy { await Task.yield() }
    desk.dismiss()
    server.release("POST /api/pass")
    await buying.value
    #expect(desk.pop == nil && !desk.busy && desk.said == nil && passed == 0)
  }

  @Test func restoringFindsNothingOrSaysThatItIsActive() async {
    let server = Server(["GET /api/account": (200, Self.stranger)])
    let desk = await desk(server)
    desk.openOffer()
    await settled(desk)
    await desk.restore()
    #expect(desk.pop == Optional.some(.none))

    server.answer("POST /api/pass", 200, Self.pass)
    let paid = await self.desk(server, open: true)
    #expect(paid.standing == "Manage subscription")
    paid.openAccount()
    paid.open(.manage)
    await paid.restore()
    #expect(paid.pop == nil && paid.page == .manage && paid.said?.wrong == false)
  }

  @Test func aFailedDeletionSaysSoAlsoOnceItsDialogIsClosed() async {
    let server = Server(["GET /api/account": (200, Self.member), "POST /api/pass": (200, Self.pass), "DELETE /api/account": (500, "{}")])
    let desk = await desk(server, token: "t", open: true)
    desk.openAccount()
    desk.show(.delete)
    server.hold("DELETE /api/account")
    let deleting = Task { await desk.leave(.delete) }
    await server.asked("DELETE /api/account")
    desk.dismiss()
    server.release("DELETE /api/account")
    await deleting.value
    #expect(desk.pop == .delete && desk.said?.wrong == true && desk.access.signedIn)
  }

  @Test func anotherRiderSignsInNext() async {
    let server = Server(["GET /api/account": (200, Self.member), "POST /api/pass": (200, Self.pass), "POST /api/auth/sign-out": (200, "{}")])
    let desk = await desk(server, token: "t", open: true)
    desk.openAccount()
    desk.show(.change)
    server.answer("GET /api/account", 200, Self.stranger)
    await desk.leave(.change)
    #expect(desk.pop == nil && desk.page == .login && !desk.access.signedIn)
    desk.settle()
    #expect(desk.page == .login)
    // Also from the paywall, which covers the home.
    server.answer("GET /api/account", 200, Self.member)
    await desk.access.finishSignIn(token: "t2")
    desk.settle()
    #expect(desk.page == .account)
  }

  @Test func aSubscriberWhoSignsInFromTheOfferIsSoldNothing() async {
    let server = Server(["GET /api/account": (200, Self.stranger)])
    let desk = await desk(server)
    var passed = 0
    desk.openOffer(.init(onPass: { passed += 1 }))
    await settled(desk)
    desk.show(.signIn)
    server.answer("GET /api/account", 200, Self.member)
    server.answer("POST /api/pass", 200, Self.pass)
    server.hold("POST /api/pass")
    let before = server.routes.count { $0 == "POST /api/pass" }
    let signing = Task { await desk.access.finishSignIn(token: "t") }
    while server.routes.count(where: { $0 == "POST /api/pass" }) == before { await Task.yield() }
    #expect(desk.access.signedIn && desk.access.locked)
    desk.settle()
    #expect(desk.pop == .signIn)
    server.release("POST /api/pass")
    await signing.value
    desk.settle()
    #expect(desk.pop == nil && passed == 1)
  }

  @Test func someoneWithoutASubscriptionSignsInAndIsBackAtTheOffer() async {
    let server = Server(["GET /api/account": (200, Self.stranger)])
    let desk = await desk(server)
    desk.openOffer()
    desk.show(.signIn)
    server.answer("GET /api/account", 200, Self.member.replacing(#""access":true"#, with: #""access":false"#))
    await desk.access.finishSignIn(token: "t")
    desk.settle()
    #expect(desk.pop == .offer)
  }

  @Test func anOfferThatIsNoLongerNeededSellsNothing() async {
    let server = Server(["GET /api/account": (200, Self.stranger)])
    let desk = await desk(server)
    var passed = 0
    desk.openOffer(.init(onPass: { passed += 1 }))
    await settled(desk)
    // An account that the server lets in, before this iPhone has its pass.
    server.answer("GET /api/account", 200, Self.member)
    await desk.access.finishSignIn(token: "t")
    await desk.buy()
    #expect(desk.pop == .offer && desk.said?.wrong == true && desk.access.thanks == nil)
    server.answer("POST /api/pass", 200, Self.pass)
    await desk.access.recheck()
    #expect(!desk.access.locked)
    await desk.buy()
    #expect(desk.pop == nil && passed == 1)
  }

  @Test func nothingElseStartsWhileADeletionIsUnderWay() async {
    let server = Server(["GET /api/account": (200, Self.member), "POST /api/pass": (200, Self.pass), "DELETE /api/account": (200, "{}"), "POST /api/auth/sign-out": (200, "{}")])
    let desk = await desk(server, token: "t", open: true)
    desk.openAccount()
    desk.show(.delete)
    server.hold("DELETE /api/account")
    let deleting = Task { await desk.leave(.delete) }
    await server.asked("DELETE /api/account")
    desk.dismiss()
    #expect(desk.busy)
    desk.show(.out)
    await desk.leave(.out)
    #expect(!server.routes.contains("POST /api/auth/sign-out"))
    server.answer("GET /api/account", 200, Self.stranger)
    server.release("DELETE /api/account")
    await deleting.value
    #expect(!desk.busy && desk.pop == nil && desk.page == nil)
  }

  @Test func anEndedSubscriptionIsNotOneThatCharges() async {
    func member(_ subscriptions: String) -> String { Self.member.replacing(#""subscriptions":[]"#, with: #""subscriptions":[\#(subscriptions)]"#) }
    func sub(_ store: String, _ expires: Double, _ renews: Bool, failing: Bool = false) -> String {
      #"{"store":"\#(store)","plan":"yearly","trial":false,"expiresAt":\#(expires),"willRenew":\#(renews),"paymentProblem":\#(failing)}"#
    }
    let now = Date.now.timeIntervalSince1970, ended = now - 86_400, later = now + 86_400
    let server = Server(["POST /api/pass": (200, Self.pass)])
    func with(_ subscriptions: String) async -> PhoneDesk {
      server.answer("GET /api/account", 200, member(subscriptions))
      return await desk(server, token: "t", open: true)
    }
    let over = await with(sub("app_store", ended, false))
    #expect(!over.paysApple && !over.appleCharges)
    let moved = await with(sub("app_store", ended, false) + "," + sub("stripe", later, true))
    #expect(!moved.paysApple && moved.paysWebsite)
    let cancelled = await with(sub("app_store", later, false))
    #expect(cancelled.paysApple && !cancelled.appleCharges && cancelled.managed == "Resume renewal")
    let running = await with(sub("app_store", later, true))
    #expect(running.appleCharges && running.managed == "Cancel renewal")
    // Stripe is still trying to get paid.
    let retried = await with(sub("stripe", ended, false, failing: true))
    #expect(retried.paysWebsite && !retried.paysApple)
  }

  @Test func someoneSignedInIsNotShownAsSignedOutWhileOffline() async {
    let server = Server(["GET /api/account": (500, "{}"), "POST /api/pass": (200, Self.pass)])
    let desk = await desk(server, token: "t", open: true)
    #expect(desk.access.unread && desk.access.unreached && !desk.paysApple)
    server.answer("GET /api/account", 200, Self.member)
    await desk.reload()
    #expect(!desk.access.unread && !desk.access.unreached && desk.access.signedIn)
  }

  @Test func aSavedSessionWaitsForNothingWhilePaymentIsOff() async {
    let desk = await desk(Server(["GET /api/account": (404, "{}"), "POST /api/pass": (200, Self.pass)]), token: "t", open: true)
    #expect(!desk.access.billing && !desk.access.unread)
  }

  @Test func someoneWhoseSubscriptionJustEndedCanBuyAnother() async {
    let server = Server(["GET /api/account": (200, Self.member)])
    let desk = await desk(server, token: "t")
    #expect(desk.access.locked && desk.access.account?.access == true)
    desk.openOffer()
    await settled(desk)
    server.answer("GET /api/account", 200, Self.member.replacing(#""access":true"#, with: #""access":false"#))
    shop.completes = false
    await desk.buy()
    // Apple's sheet opened, and they closed it.
    #expect(desk.pop == .cancelled)
  }

  @Test func theSameNewsTwiceIsNewsTwice() async {
    let desk = await desk(Server(["GET /api/account": (200, Self.stranger)]))
    desk.say("Done.")
    let first = desk.said
    desk.say("Done.")
    #expect(desk.said != first && desk.said?.text == "Done.")
  }

  @Test func closingThePageKeepsTheDialogOverIt() async {
    let desk = await desk(Server(["GET /api/account": (200, Self.stranger)]))
    desk.openAccount()
    desk.openOffer()
    desk.close()
    #expect(desk.page == nil && desk.pop == .offer)
  }

  @Test func saysWhatItCostsAndWhen() {
    let yearly = Plan(id: "y", period: .year, price: "$19.99", trialDays: 14), monthly = Plan(id: "m", period: .month, price: "$1.99", trialDays: nil)
    let now = Date(timeIntervalSince1970: 1_798_804_800)
    let day = now.addingTimeInterval(14 * 86_400).formatted(date: .long, time: .omitted)
    #expect(PhoneDesk.title(yearly) == "14 days free, then $19.99/year")
    #expect(PhoneDesk.button(yearly) == "Start free trial, then $19.99/year")
    #expect(PhoneDesk.terms(yearly, now: now) == "We’ll charge your Apple Account $19.99 on \(day). Renews every year at $19.99/year until canceled. Cancel at least 24 hours before renewal in Subscriptions.")
    #expect(PhoneDesk.title(monthly) == "$1.99/month")
    #expect(PhoneDesk.button(monthly) == "Subscribe and pay $1.99/month")
    #expect(PhoneDesk.terms(monthly, now: now).hasPrefix("We’ll charge your Apple Account $1.99 today. Renews every month"))
  }

  @Test func namesWhoIsSignedIn() throws {
    let member = try JSONDecoder().decode(AccountAPI.Account.self, from: Data(Self.member.utf8))
    #expect(PhoneDesk.who(member) == "Signed in · rider@example.com")
    #expect(PhoneDesk.who(nil) == "Exploring without sign-in")
    #expect(PhoneDesk.link(member).contains("sign in with Google as rider@example.com."))
  }
}
