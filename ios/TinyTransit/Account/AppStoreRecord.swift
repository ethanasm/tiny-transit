import StoreKit

enum AppStoreRecord {
  /// Apple's signed record of the subscription this iPhone has now.
  @Sendable static func current() async -> PurchaseRecord? {
    for await entitlement in StoreKit.Transaction.currentEntitlements {
      guard case .verified(let bought) = entitlement, bought.productType == .autoRenewable else { continue }
      return PurchaseRecord(transaction: entitlement.jwsRepresentation)
    }
    return nil
  }

  /// Whether a payment failed and Apple is still trying to take it.
  @Sendable static func isFailing() async -> Bool {
    for await (_, statuses) in StoreKit.Product.SubscriptionInfo.Status.all where statuses.contains(where: { $0.state == .inBillingRetryPeriod }) {
      return true
    }
    return false
  }
}
