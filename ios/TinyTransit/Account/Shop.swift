import Foundation
import RevenueCat

/// A subscription on sale, in the App Store's own words and currency.
struct Plan: Identifiable, Sendable, Equatable {
  enum Period: String, Sendable { case month, year }
  let id: String
  let period: Period
  let price: String
  /// Days free before the first payment, or nil when this Apple account has had its trial.
  let trialDays: Int?

  var name: String { period == .year ? "Yearly" : "Monthly" }
  /// "$19.99 a year"
  var cost: String { "\(price) a \(period.rawValue)" }
}

/// What to say to someone who has just subscribed.
struct Thanks: Identifiable, Sendable, Equatable {
  let trial: Bool
  let renews: Bool
  let fromApple: Bool
  /// The first charge, the renewal or the end, when it's known.
  let day: Date?
  var id: Date? { day }

  var text: String {
    guard let day = day?.formatted(date: .long, time: .omitted) else { return "Your subscription is running." }
    if !renews { return "You have access until \(day)." }
    if trial {
      // Apple charges for a trial that is cancelled in its last day. The website's can be cancelled until the end.
      return fromApple
        ? "Your free trial has started. The first charge is on \(day). To avoid it, cancel at least 24 hours earlier."
        : "Your free trial has started. The first charge is on \(day), unless you cancel before then."
    }
    return "Your subscription is running and renews on \(day)."
  }
}

extension Thanks {
  /// Bought here a moment ago.
  init(_ plan: Plan, now: Date = .now) {
    let calendar = Calendar(identifier: .gregorian)
    let day = if let days = plan.trialDays {
      calendar.date(byAdding: .day, value: days, to: now)
    } else {
      calendar.date(byAdding: plan.period == .year ? .year : .month, value: 1, to: now)
    }
    self.init(trial: plan.trialDays != nil, renews: true, fromApple: true, day: day)
  }
}

/// Selling through the App Store. A test or a screenshot brings its own.
@MainActor
protocol Shop: AnyObject {
  /// The id of someone who hasn't signed in, once selling has started.
  var customerID: String? { get }
  /// Nothing is sent to RevenueCat before this. An account takes over what this iPhone bought before
  /// it signed in, and nobody's purchase goes to an account that has signed out.
  func start(as account: String?) async throws
  func plans() async throws -> [Plan]
  func buy(_ plan: Plan) async throws -> Bool
  func restore() async throws
  func forget() async
}

enum ShopError: LocalizedError {
  case notReady, noPlans, pending, offline, failing
  var errorDescription: String? {
    switch self {
    case .notReady: "Subscriptions aren’t ready in this version of the app."
    case .noPlans: "The App Store didn’t send the plans. Please try again."
    case .offline: "Couldn’t reach your account. Check your connection and try again."
    case .failing: "Your last payment didn’t go through. Fix that one first."
    case .pending: "Your purchase is waiting for approval. The map opens once it’s approved."
    }
  }
}

@MainActor
final class RevenueCatShop: Shop {
  /// RevenueCat's public key for this app. It is meant to ship in the app and opens nothing by itself.
  private let key: String
  private var packages: [String: Package] = [:]

  init(key: String = AppConfig.revenueCatKey) { self.key = key }

  var customerID: String? { Purchases.isConfigured && Purchases.shared.isAnonymous ? Purchases.shared.appUserID : nil }

  func start(as account: String?) async throws {
    try configure()
    if let account {
      if Purchases.shared.appUserID != account { _ = try await Purchases.shared.logIn(account) }
    } else if !Purchases.shared.isAnonymous {
      _ = try await Purchases.shared.logOut()
    }
  }

  /// Always as whoever it was last time. Naming the account here would drop the ID that this iPhone
  /// bought under, where `logIn` joins the two.
  private func configure() throws {
    guard !key.isEmpty else { throw ShopError.notReady }
    guard !Purchases.isConfigured else { return }
    Purchases.logLevel = .error
    // By default it sends an ID of this iPhone with every request, which nothing here needs.
    Purchases.configure(with: Configuration.Builder(withAPIKey: key).with(deviceIdentifierCollectionMode: .manualOnly))
  }

  func plans() async throws -> [Plan] {
    guard let offering = try await Purchases.shared.offerings().current else { throw ShopError.noPlans }
    let sold = [offering.annual, offering.monthly].compactMap(\.self)
    guard !sold.isEmpty else { throw ShopError.noPlans }
    let trials = await Purchases.shared.checkTrialOrIntroDiscountEligibility(productIdentifiers: sold.map(\.storeProduct.productIdentifier))
    packages = Dictionary(sold.map { ($0.storeProduct.productIdentifier, $0) }, uniquingKeysWith: { first, _ in first })
    return sold.map { package in
      let product = package.storeProduct
      let eligible = trials[product.productIdentifier]?.status == .eligible
      return Plan(id: product.productIdentifier, period: package.packageType == .annual ? .year : .month,
                  price: product.localizedPriceString, trialDays: eligible ? Self.freeDays(product.introductoryDiscount) : nil)
    }
  }

  private static func freeDays(_ offer: StoreProductDiscount?) -> Int? {
    guard let offer, offer.paymentMode == .freeTrial else { return nil }
    let period = offer.subscriptionPeriod
    switch period.unit {
    case .day: return period.value
    case .week: return period.value * 7
    // Not what we sell, and its length in days would be a guess.
    default: return nil
    }
  }

  func buy(_ plan: Plan) async throws -> Bool {
    guard let package = packages[plan.id] else { throw ShopError.noPlans }
    do {
      return try await !Purchases.shared.purchase(package: package).userCancelled
    } catch ErrorCode.purchaseCancelledError {
      return false
    } catch ErrorCode.paymentPendingError {
      throw ShopError.pending
    }
  }

  func restore() async throws { _ = try await Purchases.shared.restorePurchases() }

  /// If this fails, the next `start` without an account does it.
  func forget() async { try? await start(as: nil) }
}

/// Plans to look at, for simulator screenshots.
@MainActor
final class SampleShop: Shop {
  let customerID: String? = "$RCAnonymousID:0f1e2d3c4b5a69788796a5b4c3d2e1f0"
  func start(as account: String?) async throws {}
  func plans() async throws -> [Plan] {
    [Plan(id: "tinytransit_yearly", period: .year, price: "$19.99", trialDays: 14), Plan(id: "tinytransit_monthly", period: .month, price: "$1.99", trialDays: 14)]
  }
  func buy(_ plan: Plan) async throws -> Bool { false }
  func restore() async throws {}
  func forget() async {}
}
