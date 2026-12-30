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
  /// Set after paying without an account: the app asks once whether to sign in.
  var offersSignIn = false

  @ObservationIgnored let api: AccountAPI
  @ObservationIgnored let shop: any Shop
  @ObservationIgnored private let vault: any Vault
  @ObservationIgnored private let defaults: UserDefaults
  /// The current App Store subscription on this iPhone, if there is one.
  @ObservationIgnored private let record: @Sendable () async -> PurchaseRecord?
  @ObservationIgnored private var pass: String?
  @ObservationIgnored private var renewing: Task<String, any Error>?

  private static let lockedKey = "subscriptionNeeded"
  private static let installedKey = "accountsInstalled"

  init(api: AccountAPI, shop: any Shop, vault: any Vault = KeychainVault(), defaults: UserDefaults = .standard,
       record: @escaping @Sendable () async -> PurchaseRecord? = AppStoreRecord.current) {
    self.api = api
    self.shop = shop
    self.vault = vault
    self.defaults = defaults
    self.record = record
    // The keychain outlives the app. A new install starts signed out.
    if !defaults.bool(forKey: Self.installedKey) {
      vault.token = nil
      defaults.set(true, forKey: Self.installedKey)
    }
    let locked = defaults.bool(forKey: Self.lockedKey)
    self.locked = locked
    billing = locked || vault.token != nil
  }

  var signedIn: Bool { account?.signedIn == true }
  /// Names the purchase of someone without an account, for support and for deleting it.
  var supportID: String? { signedIn ? nil : shop.customerID }

  // MARK: - Passes

  func currentPass() -> String? { pass }

  func newPass(after refused: String?) async throws -> String {
    if let pass, pass != refused { return pass }
    if let renewing { return try await renewing.value }
    let task = Task { try await self.askForPass() }
    renewing = task
    defer { renewing = nil }
    return try await task.value
  }

  private func askForPass() async throws -> String {
    pass = nil
    billing = true
    if let token = vault.token {
      do {
        return open(try await api.pass(token: token))
      } catch let error as HTTPError where error.status == 401 {
        forgetSession()
      } catch let error as HTTPError where error.status == 402 {
        // This iPhone may still have its own subscription.
      }
    }
    if let record = await record() {
      do {
        return open(try await api.pass(record: record))
      } catch let error as HTTPError where error.status == 402 || error.status == 400 {
        // Ended, or not one the server knows.
      }
    }
    locked = true
    throw SubscriptionNeeded()
  }

  private func open(_ new: AccountAPI.Pass) -> String {
    pass = new.pass
    locked = false
    return new.pass
  }

  /// When a locked app comes to the front: they may have paid on the website, or the server may have
  /// stopped asking.
  func recheck() async {
    guard locked else { return }
    await loadAccount()
    if locked { _ = try? await newPass(after: pass) }
  }

  // MARK: - The account

  func loadAccount() async {
    do {
      let answer = try await api.account(token: vault.token)
      billing = true
      account = answer
      if !answer.signedIn { vault.token = nil }
    } catch let error as HTTPError where error.status == 404 {
      billing = false
      account = nil
      locked = false
    } catch {
      // Offline, or the server is having trouble: what we knew stands.
    }
  }

  /// `token` is the new session. The purchase on this iPhone, if any, moves to the account.
  func finishSignIn(token: String) async {
    vault.token = token
    pass = nil
    offersSignIn = false
    await loadAccount()
    if let id = account?.id { try? await shop.identify(id) }
    _ = try? await api.refresh(token: token)
    await loadAccount()
    _ = try? await newPass(after: nil)
  }

  func signOut() async throws {
    if let token = vault.token { try await api.signOut(token: token) }
    await leave()
  }

  /// The server cancels a subscription bought on the website. Only Apple can cancel one bought here.
  func deleteAccount() async throws {
    if let token = vault.token { try await api.deleteAccount(token: token) }
    await leave()
  }

  private func leave() async {
    forgetSession()
    await shop.forget()
    await loadAccount()
    _ = try? await newPass(after: pass)
  }

  private func forgetSession() {
    vault.token = nil
    account = nil
    pass = nil
  }

  // MARK: - Paying

  func plans() async throws -> [Plan] {
    try await shop.start(as: account?.id)
    return try await shop.plans()
  }

  /// False when they changed their mind on Apple's sheet.
  func buy(_ plan: Plan) async throws -> Bool {
    guard try await shop.buy(plan) else { return false }
    await paid()
    return true
  }

  /// False when this Apple account has no subscription.
  func restore() async throws -> Bool {
    try await shop.start(as: account?.id)
    try await shop.restore()
    await paid()
    return !locked
  }

  private func paid() async {
    if let token = vault.token { _ = try? await api.refresh(token: token) }
    // The App Store's own record opens the map, even when RevenueCat's news is slow.
    _ = try? await newPass(after: pass)
    await loadAccount()
    if !locked && !signedIn { offersSignIn = true }
  }
}
