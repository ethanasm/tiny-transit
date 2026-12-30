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

/// Selling through the App Store. A test or a screenshot brings its own.
@MainActor
protocol Shop: AnyObject {
  /// The id of someone who hasn't signed in, once selling has started.
  var customerID: String? { get }
  /// Nothing is sent to RevenueCat before this.
  func start(as account: String?) async throws
  func plans() async throws -> [Plan]
  func buy(_ plan: Plan) async throws -> Bool
  func restore() async throws
  func identify(_ account: String) async throws
  func forget() async
}

enum ShopError: LocalizedError {
  case notReady, noPlans, pending
  var errorDescription: String? {
    switch self {
    case .notReady: "Subscriptions aren’t ready in this version of the app."
    case .noPlans: "The App Store didn’t send the plans. Please try again."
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
    guard !key.isEmpty else { throw ShopError.notReady }
    if !Purchases.isConfigured {
      Purchases.logLevel = .error
      Purchases.configure(withAPIKey: key, appUserID: account)
    } else if let account, Purchases.shared.appUserID != account {
      _ = try await Purchases.shared.logIn(account)
    }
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

  func identify(_ account: String) async throws { try await start(as: account) }

  func forget() async {
    guard Purchases.isConfigured, !Purchases.shared.isAnonymous else { return }
    _ = try? await Purchases.shared.logOut()
  }
}

/// Plans to look at, for simulator screenshots.
@MainActor
final class SampleShop: Shop {
  let customerID: String? = nil
  func start(as account: String?) async throws {}
  func plans() async throws -> [Plan] {
    [Plan(id: "tinytransit_yearly", period: .year, price: "$19.99", trialDays: 14), Plan(id: "tinytransit_monthly", period: .month, price: "$1.99", trialDays: 14)]
  }
  func buy(_ plan: Plan) async throws -> Bool { false }
  func restore() async throws {}
  func identify(_ account: String) async throws {}
  func forget() async {}
}
