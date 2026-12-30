import StoreKit

/// Apple's signed record of the subscription this iPhone has now. It also covers the days in which
/// Apple tries a failed payment again.
enum AppStoreRecord {
  @Sendable static func current() async -> PurchaseRecord? {
    for await entitlement in StoreKit.Transaction.currentEntitlements {
      guard case .verified(let bought) = entitlement, bought.productType == .autoRenewable else { continue }
      var renewal: String?
      if let group = bought.subscriptionGroupID,
         let statuses = try? await StoreKit.Product.SubscriptionInfo.status(for: group) {
        renewal = statuses.first { status in
          guard case .verified(let latest) = status.transaction else { return false }
          return latest.originalID == bought.originalID
        }?.renewalInfo.jwsRepresentation
      }
      return PurchaseRecord(transaction: entitlement.jwsRepresentation, renewal: renewal)
    }
    return nil
  }
}
