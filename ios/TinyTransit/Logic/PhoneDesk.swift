import Foundation
import Observation

/// The account, signing in and the offer over the new home: which page or dialog is open, and what its buttons do.
/// Who has access is for `Access` to say, as on every other screen.
@MainActor
@Observable
final class PhoneDesk {
  enum Page: Hashable, Sendable { case account, login, link, manage, settings, help }
  enum Pop: Hashable, Sendable {
    case offer, signIn, none, pending, cancelled, failed, out, change, delete
    /// On the way to a subscription, and over once they have access.
    var sells: Bool {
      switch self {
      case .offer, .signIn, .none, .pending, .cancelled, .failed: true
      case .out, .change, .delete: false
      }
    }
  }
  struct Said: Equatable, Sendable {
    let text: String
    var wrong = true
    /// The same words again are new ones to read out.
    var time = 0
  }
  /// What opened the offer.
  struct Ask {
    /// They have access now.
    var onPass: (@MainActor () -> Void)?
    /// Closed without it.
    var onDismiss: (@MainActor () -> Void)?
  }

  let access: Access
  private(set) var pages: [Page] = []
  private(set) var pop: Pop?
  private(set) var plans: [Plan] = []
  private(set) var chosen: String?
  private(set) var loading = false
  /// One thing at a time: what is under way can't be joined by another, also once its page or dialog is closed.
  private(set) var busy = false
  /// How the last button went, in the dialog if one is open and else on the page.
  private(set) var said: Said?
  /// What the rider pressed on the map closed the pages, and is where VoiceOver goes.
  @ObservationIgnored private(set) var closedForMap = false
  @ObservationIgnored private var ask = Ask()
  /// Counts what was opened and closed. An answer that comes after the next one has nothing left to change.
  @ObservationIgnored private var turn = 0

  init(access: Access) { self.access = access }

  var page: Page? { pages.last }
  var plan: Plan? { plans.first { $0.id == chosen } }

  // MARK: - Pages

  func openAccount() {
    guard pages.isEmpty else { return }
    closedForMap = false
    pages = [.account]
    over()
    Task { await access.openAccount() }
  }

  func open(_ page: Page) {
    pages.append(page)
    over()
  }

  func back() {
    _ = pages.popLast()
    over()
  }

  func close() { close(forMap: false) }

  /// A dialog over the page stays, with what it has under way.
  func close(forMap: Bool) {
    guard !pages.isEmpty else { return }
    closedForMap = forMap
    pages = []
    if pop == nil { over() }
  }

  /// What was said belongs to what was open before.
  private func over() {
    turn += 1
    said = nil
  }

  func say(_ text: String) { said = Said(text: text, wrong: false, time: (said?.time ?? 0) + 1) }

  // MARK: - Dialogs

  func openOffer(_ ask: Ask = Ask()) {
    self.ask = ask
    chosen = nil
    show(.offer)
    Task { await loadPlans() }
  }

  func show(_ next: Pop, _ said: Said? = nil) {
    pop = next
    over()
    self.said = said
  }

  func dismiss() {
    guard pop != nil else { return }
    let ask = ask
    shut()
    ask.onDismiss?()
  }

  private func shut() {
    (pop, ask) = (nil, Ask())
    over()
  }

  /// They have access: the offer has nothing left to sell.
  private func passed() {
    let ask = ask
    shut()
    ask.onPass?()
  }

  // MARK: - What the buttons do

  func loadPlans() async {
    let turn = turn
    loading = true
    defer { if turn == self.turn { loading = false } }
    do {
      let found = try await access.plans()
      guard turn == self.turn else { return }
      plans = found
      chosen = found.first { $0.id == chosen }?.id ?? found.first { $0.period == .year }?.id ?? found.first?.id
    } catch {
      if turn == self.turn { said = Said(text: error.localizedDescription) }
    }
  }

  func choose(_ plan: Plan) {
    // Apple's sheet is opening with the other one.
    if !busy { chosen = plan.id }
  }

  func buy() async {
    guard let plan, !busy else { return }
    // They got access another way while the offer was open.
    guard access.locked else { return passed() }
    await run { turn in
      if self.access.account?.access == true {
        // Who this is may have a subscription already, or had one until just now.
        await self.access.loadAccount()
        _ = try? await self.access.newPass(after: self.access.currentPass())
        guard turn == self.turn else { return }
        guard self.access.locked else { return self.passed() }
        if self.access.account?.access == true {
          self.said = Said(text: "Your account already has a subscription. Try Restore purchases in a minute.")
          return
        }
      }
      do {
        let bought = try await self.access.buy(plan)
        guard turn == self.turn else { return }
        guard bought else { return self.show(.cancelled) }
        if self.access.locked {
          self.said = Said(text: "You’ve paid, but live departures haven’t opened yet. Try Restore purchases in a minute.")
        } else {
          self.passed()
        }
      } catch ShopError.pending {
        if turn == self.turn { self.show(.pending) }
      } catch {
        if turn == self.turn { self.show(.failed, Said(text: error.localizedDescription)) }
      }
    }
  }

  /// Back to the plans, with the same one chosen.
  func tryAgain() {
    show(.offer)
    Task { await loadPlans() }
  }

  /// After a purchase that waits for someone's approval.
  func check() async {
    await run { turn in
      await self.access.recheck()
      guard turn == self.turn else { return }
      if self.access.locked {
        self.said = Said(text: "It hasn’t come through yet. It opens by itself once it’s approved.", wrong: false)
      } else {
        self.passed()
      }
    }
  }

  func reload() async { await run { _ in await self.access.loadAccount() } }

  func restore() async {
    await run { turn in
      do {
        let active = try await self.access.restore()
        guard turn == self.turn else { return }
        if !active { self.show(.none) } else if self.pop != nil { self.passed() } else {
          self.said = Said(text: "Your subscription is active. Nothing new was charged.", wrong: false)
        }
      } catch {
        if turn == self.turn { self.said = Said(text: error.localizedDescription) }
      }
    }
  }

  /// After access or the account changed, also while something else covered the home: a payment that was approved or
  /// fixed, or someone who signed in, from a page or from the offer.
  func settle() {
    // Who signs in may have a subscription, which is asked for last.
    guard !access.joining else { return }
    if !access.locked, let pop, pop.sells { return passed() }
    guard access.signedIn else { return }
    if pop == .signIn { tryAgain() } else if page == .login { back() }
  }

  /// Goes on when its dialog is closed, so a failure brings the dialog back to say so.
  func leave(_ how: Pop) async {
    await run { _ in
      do {
        if how == .delete { try await self.access.deleteAccount() } else { try await self.access.signOut() }
        self.shut()
        self.pages = how == .change ? [.account, .login] : []
      } catch {
        self.show(how, Said(text: how == .delete ? "Deleting your account may not have finished. Check your connection and try again."
          : "Couldn’t sign out. Check your connection and try again."))
      }
    }
  }

  private func run(_ work: (Int) async -> Void) async {
    guard !busy else { return }
    let turn = turn
    busy = true
    defer { busy = false }
    said = nil
    await work(turn)
  }

  // MARK: - Words

  /// Those that still run, or whose store still tries to get paid. The server lists the ended ones too.
  var current: [AccountAPI.Account.Subscription] {
    (access.account?.subscriptions ?? []).filter { $0.willRenew || $0.paymentProblem || $0.expiresAt > Date.now.timeIntervalSince1970 }
  }
  /// Through Apple, also for someone without an account.
  var paysApple: Bool {
    current.contains(where: \.fromApple) || (!access.signedIn && !access.unread && (!access.locked || access.failing == .apple))
  }
  var paysWebsite: Bool { current.contains { !$0.fromApple } }
  /// Apple takes the next payment unless they stop it.
  var appleCharges: Bool { current.contains { $0.fromApple && ($0.willRenew || $0.paymentProblem) } }

  /// Apple's own sheet does it. Without an account only Apple knows whether it renews.
  var managed: String {
    if access.failing == .apple { return "Fix payment with Apple" }
    guard let s = current.first(where: \.fromApple) else { return "Manage with Apple" }
    return s.willRenew ? "Cancel renewal" : "Resume renewal"
  }

  /// What the account's row for the subscription says, or nil when there is none to manage.
  var standing: String? {
    let subscriptions = access.account?.subscriptions ?? []
    if access.account?.free == true { return "This account is free" }
    if access.failing != nil { return "Payment didn’t go through" }
    if !access.locked { return "Manage subscription" }
    return subscriptions.isEmpty ? nil : "Your subscription has ended"
  }

  nonisolated static func rate(_ plan: Plan) -> String { "\(plan.price)/\(plan.period.rawValue)" }

  nonisolated static func title(_ plan: Plan) -> String {
    plan.trialDays.map { "\($0) days free, then \(rate(plan))" } ?? rate(plan)
  }

  nonisolated static func button(_ plan: Plan) -> String {
    plan.trialDays == nil ? "Subscribe and pay \(rate(plan))" : "Start free trial, then \(rate(plan))"
  }

  /// Apple charges for a renewal that is cancelled in the last day before it.
  nonisolated static func terms(_ plan: Plan, now: Date = .now) -> String {
    let day = plan.trialDays.map { "on \(now.addingTimeInterval(Double($0) * 86_400).formatted(date: .long, time: .omitted))" } ?? "today"
    return "We’ll charge your Apple Account \(plan.price) \(day). Renews every \(plan.period.rawValue) at \(rate(plan)) until canceled. Cancel at least 24 hours before renewal in Subscriptions."
  }

  /// "Signed in · rider@example.com"
  nonisolated static func who(_ account: AccountAPI.Account?) -> String {
    guard let account, account.signedIn else { return "Exploring without sign-in" }
    let names = AccountView.signedInWith(account.identities ?? []).map { $0.email ?? $0.ways.replacing("Signed in with ", with: "") }
    return names.isEmpty ? "Signed in" : "Signed in · \(names.joined(separator: ", "))"
  }

  nonisolated static func link(_ account: AccountAPI.Account?) -> String {
    let how = AccountView.signedInWith(account?.identities ?? []).first.map { line in
      " " + line.ways.replacing("Signed in ", with: "") + (line.email.map { " as \($0)" } ?? "")
    } ?? ""
    return "On the website, open Account and sign in\(how). Your subscription then works on both devices, and you won’t be charged again."
  }
}
