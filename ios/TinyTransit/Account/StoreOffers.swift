import StoreKit

/// What the subscriptions cost, straight from the App Store. The first screen shows it before anyone
/// has chosen to look at the plans, so RevenueCat must not hear of it.
enum StoreOffers {
  static let ids = ["tinytransit_monthly", "tinytransit_yearly"]

  static func load() async -> [Plan] {
    guard let products = try? await Product.products(for: ids) else { return [] }
    var plans: [Plan] = []
    for product in products {
      guard let subscription = product.subscription else { continue }
      let eligible = await subscription.isEligibleForIntroOffer
      plans.append(Plan(id: product.id, period: subscription.subscriptionPeriod.unit == .year ? .year : .month,
                        price: product.displayPrice, trialDays: eligible ? freeDays(subscription.introductoryOffer) : nil))
    }
    return plans
  }

  private static func freeDays(_ offer: Product.SubscriptionOffer?) -> Int? {
    guard let offer, offer.paymentMode == .freeTrial else { return nil }
    switch offer.period.unit {
    case .day: return offer.period.value * offer.periodCount
    case .week: return offer.period.value * offer.periodCount * 7
    default: return nil
    }
  }
}
