import Foundation
import Observation

/// What the live data asks for a pass. A pass that was refused is named, so that several requests
/// refused at once ask for one new pass between them.
protocol PassSource: Sendable {
  func currentPass() async -> String?
  func newPass(after refused: String?) async throws -> String
}

/// The server wants a subscription, and neither this iPhone nor the account has one.
struct SubscriptionNeeded: Error {}

/// Who may see the live map. The server decides: while payment is switched off there it never asks
/// for a pass, so nothing here runs and RevenueCat isn't started.
///
/// Only a clear no locks the app. Being offline doesn't, so someone who paid keeps the app in a
/// tunnel, and someone who hasn't finds it still locked the next time.
@MainActor
@Observable
final class Access: PassSource {
  private(set) var locked: Bool {
    didSet { if locked != oldValue { defaults.set(locked, forKey: Self.lockedKey) } }
  }
  /// Whether the server has said that payment is switched on.
  private(set) var billing: Bool
  private(set) var account: AccountAPI.Account?
  /// Someone is signing in, and whether their account opens the map isn't known yet.
  private(set) var joining = false
  /// The last question about the account got no answer.
  private(set) var unreached = false
  /// Set once someone has subscribed. Without an account, the thank-you also asks whether to sign in.
  var thanks: Thanks?

  /// Who is still trying to take a payment that failed. Then there is a payment to fix, and nothing to
  /// buy: a second subscription could be paid for as well.
  var failing: Payer? {
    if let s = account?.subscriptions?.first(where: \.paymentProblem) { return s.fromApple ? .apple : .website }
    return appleFailing ? .apple : nil
  }
  enum Payer { case apple, website }
  /// For an iPhone without an account.
  private var appleFailing = false

  /// Names the purchase of someone without an account, for support and for deleting its record.
  private(set) var supportID: String?

  @ObservationIgnored let api: AccountAPI
  @ObservationIgnored let shop: any Shop
  @ObservationIgnored private let vault: any Vault
  @ObservationIgnored let widgets: WidgetDesk
  @ObservationIgnored private let defaults: UserDefaults
  /// The current App Store subscription on this iPhone, if there is one.
  @ObservationIgnored private let record: @Sendable () async -> PurchaseRecord?
  @ObservationIgnored private let recordFailing: @Sendable () async -> Bool
  /// Runs when someone's session ends: they signed out, deleted their account, or the server ended it.
  @ObservationIgnored var ended: (@MainActor () -> Void)?
  @ObservationIgnored private var pass: String?
  /// Goes up with every sign-in, sign-out and purchase. An answer to a question from before one of
  /// those is about someone else, or about less than there is now, and changes nothing.
  @ObservationIgnored private var era = 0
  @ObservationIgnored private var renewing: (era: Int, task: Task<String, any Error>)?

  private struct Superseded: Error {}

  private static let lockedKey = "subscriptionNeeded"
  /// A payment was failing when the app locked. Kept until it opens, as they may close the app and pay elsewhere.
  private static let failedKey = "paymentFailed"
  private static let installedKey = "accountsInstalled"
  /// RevenueCat hasn't been told yet who signed in, so a purchase made before that may not count for them.
  private static let owedKey = "purchaseMoveOwed"
  /// RevenueCat has a record for this iPhone without an account, so there is a support ID to show.
  private static let anonymousKey = "anonymousCustomer"

  init(api: AccountAPI, shop: any Shop, vault: any Vault = KeychainVault(), defaults: UserDefaults = .standard,
       record: @escaping @Sendable () async -> PurchaseRecord? = AppStoreRecord.current,
       recordFailing: @escaping @Sendable () async -> Bool = AppStoreRecord.isFailing, widgets: WidgetDesk? = nil) {
    self.api = api
    self.shop = shop
    self.vault = vault
    self.defaults = defaults
    self.record = record
    self.recordFailing = recordFailing
    self.widgets = widgets ?? WidgetDesk()
    // The keychain outlives the app. A new install starts signed out.
    if !defaults.bool(forKey: Self.installedKey) {
      vault.token = nil
      self.widgets.forget()
      defaults.set(true, forKey: Self.installedKey)
    }
    let locked = defaults.bool(forKey: Self.lockedKey)
    self.locked = locked
    billing = locked || vault.token != nil
  }

  var signedIn: Bool { account?.signedIn == true }
  /// Someone is signed in here, and the server hasn't said who yet.
  var unread: Bool { billing && account == nil && vault.token != nil }

  // MARK: - Passes

  func currentPass() -> String? { pass }

  func newPass(after refused: String?) async throws -> String {
    while true {
      if let pass, pass != refused { return pass }
      let task: Task<String, any Error>
      let now = era
      if let renewing, renewing.era == now {
        task = renewing.task
      } else {
        task = Task { try await self.askForPass() }
        renewing = (now, task)
      }
      defer { if renewing?.era == now { renewing = nil } }
      do { return try await task.value } catch is Superseded { continue }
    }
  }

  private func askForPass() async throws -> String {
    pass = nil
    billing = true
    let asked = era
    if let token = vault.token {
      do {
        return try open(await api.pass(token: token), asked, with: .session(token))
      } catch let error as HTTPError where error.status == 401 {
        if era == asked { await endSession() }
        throw Superseded()
      } catch let error as HTTPError where error.status == 402 {
        // This iPhone may still have its own subscription.
      }
    }
    if let record = await record() {
      do {
        return try open(await api.pass(record: record), asked, with: .record(record.transaction))
      } catch let error as HTTPError where error.status == 402 || error.status == 400 {
        // Ended, or not one the server can check. The paywall has the ways on: restore or sign in.
      }
    }
    let failing = await recordFailing()
    guard era == asked else { throw Superseded() }
    appleFailing = failing
    if self.failing != nil { defaults.set(true, forKey: Self.failedKey) }
    locked = true
    widgets.lock()
    throw SubscriptionNeeded()
  }

  private func open(_ new: AccountAPI.Pass, _ asked: Int, with proof: WidgetKey.Proof) throws -> String {
    guard era == asked else { throw Superseded() }
    pass = new.pass
    appleFailing = false
    defaults.set(false, forKey: Self.failedKey)
    locked = false
    widgets.open(WidgetKey(server: api.baseURL, proof: proof), pass: new.pass)
    return new.pass
  }

  /// Asks for something that the server keeps by who asked, which a pass doesn't say.
  func asSubscriber<T>(_ ask: (AccountAPI.Credential) async throws -> T) async throws -> T {
    var refused: HTTPError?
    if let token = vault.token {
      do { return try await ask(.session(token)) } catch let error as HTTPError where error.status == 402 || error.status == 401 {
        // This iPhone may still have its own subscription.
        refused = error
      }
    }
    guard let record = await record() else {
      // A session that has run out says nothing about a subscription.
      if let refused, refused.status == 401 { throw refused }
      throw SubscriptionNeeded()
    }
    return try await ask(.record(record))
  }

  /// Asks for something that only an account has. Where the server has ended the session, the account goes too.
  func asAccount<Answer: Sendable>(_ ask: (String) async throws -> Answer) async throws -> Answer {
    guard let token = vault.token else { throw HTTPError(status: 401) }
    do { return try await ask(token) } catch let error as HTTPError where error.status == 401 {
      await loadAccount()
      throw error
    }
  }

  /// When the app comes to the front. Behind the paywall, they may have paid on the website, or the
  /// server may have stopped asking.
  func recheck() async {
    guard locked || defaults.bool(forKey: Self.owedKey) else { return }
    // Someone who fixed a failed payment subscribed long ago.
    let waited = locked && failing == nil && !defaults.bool(forKey: Self.failedKey)
    let asked = era
    await loadAccount()
    if locked { _ = try? await newPass(after: pass) }
    // Someone who signed in or bought meanwhile isn't thanked for this.
    if waited, era == asked, !locked, let s = account?.subscriptions?.first(where: { $0.expiresAt > Date.now.timeIntervalSince1970 }) {
      thanks = Thanks(trial: s.trial, renews: s.willRenew, fromApple: s.fromApple, day: Date(timeIntervalSince1970: s.expiresAt))
    }
  }

  // MARK: - The account

  func loadAccount() async {
    await readAccount()
    if await movePurchase() { await readAccount() }
  }

  private func readAccount() async {
    let asked = era
    do {
      let answer = try await api.account(token: vault.token)
      guard era == asked else { return }
      unreached = false
      billing = true
      if vault.token != nil && !answer.signedIn { return await endSession(leaving: answer) }
      account = answer
      if locked {
        if failing != nil {
          defaults.set(true, forKey: Self.failedKey)
        } else if account?.subscriptions?.contains(where: { $0.expiresAt > Date.now.timeIntervalSince1970 }) != true {
          // The payment was never fixed and its subscription is over, so the next one is new.
          defaults.set(false, forKey: Self.failedKey)
        }
      }
    } catch let error as HTTPError where error.status == 404 {
      guard era == asked else { return }
      unreached = false
      billing = false
      account = nil
      defaults.set(false, forKey: Self.failedKey)
      locked = false
    } catch {
      // Offline, or the server is having trouble: what we knew stands.
      if era == asked { unreached = true }
    }
  }

  /// Tells RevenueCat who signed in, until that has worked once. True when the server has news since.
  private func movePurchase() async -> Bool {
    guard defaults.bool(forKey: Self.owedKey), let id = account?.id, let token = vault.token else { return false }
    let asked = era
    do { try await shop.start(as: id) } catch { return false }
    guard era == asked else { return false }
    defaults.set(false, forKey: Self.owedKey)
    defaults.set(false, forKey: Self.anonymousKey)
    supportID = nil
    return (try? await api.refresh(token: token)) != nil
  }

  /// `token` is the new session. The purchase on this iPhone, if any, moves to the account.
  func finishSignIn(token: String) async {
    joining = true
    defer { joining = false }
    era += 1
    vault.token = token
    pass = nil
    thanks = nil
    defaults.set(true, forKey: Self.owedKey)
    await loadAccount()
    _ = try? await newPass(after: nil)
  }

  func signOut() async throws {
    if let token = vault.token { try await api.signOut(token: token) }
    await leave()
  }

  /// The server cancels a subscription bought on the website. Only Apple can cancel one bought here.
  func deleteAccount() async throws {
    if let token = vault.token {
      do {
        try await api.deleteAccount(token: token)
      } catch let error as HTTPError where error.status == 401 {
        // Already gone: the answer to an earlier try got lost.
      }
    }
    await leave()
  }

  private func leave() async {
    await endSession()
    await loadAccount()
    _ = try? await newPass(after: nil)
  }

  /// What someone buys next must not be put down to the account that was here.
  private func endSession(leaving stranger: AccountAPI.Account? = nil) async {
    era += 1
    vault.token = nil
    account = stranger
    pass = nil
    supportID = nil
    defaults.set(false, forKey: Self.failedKey)
    defaults.set(false, forKey: Self.anonymousKey)
    defaults.set(false, forKey: Self.owedKey)
    widgets.forget()
    ended?()
    await shop.forget()
  }

  // MARK: - Paying

  /// Starts selling, under the account if there is one.
  private func startShop() async throws {
    if vault.token != nil, account?.id == nil {
      await loadAccount()
      if vault.token != nil, account?.id == nil { throw ShopError.offline }
    }
    try await shop.start(as: account?.id)
    supportID = shop.customerID
    if supportID != nil { defaults.set(true, forKey: Self.anonymousKey) }
  }

  /// For the account screen. The support ID is only there once RevenueCat has started, so start it for
  /// someone it already knows, also when their subscription has ended. After reinstalling, only
  /// restoring gives an ID that holds the purchase, and that is theirs to choose: it takes the
  /// subscription from an account they had it in.
  func openAccount() async {
    await loadAccount()
    if billing, !signedIn, vault.token == nil, defaults.bool(forKey: Self.anonymousKey) { try? await startShop() }
  }

  func plans() async throws -> [Plan] {
    try await startShop()
    guard failing == nil else { throw ShopError.failing }
    return try await shop.plans()
  }

  /// False when they changed their mind on Apple’s sheet, or Apple stopped the purchase itself.
  func buy(_ plan: Plan) async throws -> Bool {
    try await startShop()
    guard failing == nil else { throw ShopError.failing }
    guard try await shop.buy(plan) else { return false }
    await paid()
    if !locked { thanks = Thanks(plan) }
    return true
  }

  /// False when this Apple account has no subscription.
  func restore() async throws -> Bool {
    try await startShop()
    try await shop.restore()
    await paid()
    return !locked
  }

  private func paid() async {
    era += 1
    pass = nil
    if let token = vault.token { _ = try? await api.refresh(token: token) }
    // The App Store's own record opens the map, even when RevenueCat's news is slow.
    _ = try? await newPass(after: nil)
    await loadAccount()
  }
}
