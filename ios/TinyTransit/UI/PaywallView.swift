import StoreKit
import SwiftUI

/// What someone without a subscription sees: the recorded demo of All SF, moving, and the offer.
struct PaywallView: View {
  let access: Access
  let screen: CGSize
  let safe: EdgeInsets
  let night: Bool
  @State private var barHeight = 150.0
  @State private var sheet: Page?
  @State private var managing = false

  private var failing: Access.Payer? {
    switch AppConfig.samplePaywall {
    case "failed": .apple
    case "failed-web": .website
    default: access.failing
    }
  }

  private enum Page: String, Identifiable {
    case plans, account
    /// Only for `-paywall paid` and `-paywall thanks`: the app shows it over the live map.
    case paid, thanks
    var id: String { rawValue }
  }

  var body: some View {
    ZStack {
      DemoMap(night: night, screen: screen, safe: .init(top: safe.top + 44, leading: safe.leading, bottom: barHeight + safe.bottom + 16, trailing: safe.trailing))
      VStack(spacing: 0) {
        Text("Recorded demo, not live")
          .font(.footnote.bold())
          .foregroundStyle(Theme.text)
          .padding(.horizontal, 14).padding(.vertical, 8)
          .chromeGlass(.capsule)
        Spacer(minLength: 0)
        offer
          .onGeometryChange(for: Double.self) { $0.size.height } action: { barHeight = $0 }
      }
      .padding(.top, safe.top + 6)
      .padding(.bottom, max(safe.bottom, 12))
      .padding(.leading, safe.leading + 12)
      .padding(.trailing, safe.trailing + 12)
    }
    .frame(width: screen.width, height: screen.height)
    .sheet(item: $sheet) { page in
      switch page {
      case .plans: PlansView(access: access)
      case .account: NavigationStack { AccountView(access: access, closes: true) }
      case .paid, .thanks: ThanksView(access: access, offersSignIn: page == .paid, thanks: Thanks(trial: true, renews: true, fromApple: true, day: Date.now.addingTimeInterval(14 * 86_400)))
      }
    }
    .manageSubscriptionsSheet(isPresented: $managing)
    .onChange(of: managing) { _, open in if !open { Task { await access.recheck() } } }
    .task {
      guard let sample = AppConfig.samplePaywall else { return await access.loadAccount() }
      _ = try? await access.plans()
      sheet = Page(rawValue: sample)
    }
  }

  /// No link to the website: outside the US, Apple allows none to a page that takes payments.
  private var message: String {
    switch failing {
    case nil: "Tiny Transit needs a subscription. One works on iPhone and the website."
    case .apple: "The live map opens again as soon as it does."
    case .website: "You pay on the website. Fix the payment there, under Account, and the live map opens again."
    }
  }

  private var offer: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text(failing == nil ? "See every train and bus, live" : "Payment didn’t go through").font(.title3.bold()).foregroundStyle(Theme.ink)
        .accessibilityAddTraits(.isHeader)
      Text(message)
        .font(.subheadline).foregroundStyle(Theme.subtle)
        .fixedSize(horizontal: false, vertical: true)
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 10) { buttons }
        VStack(spacing: 10) { buttons }
      }
    }
    .padding(16)
    .frame(maxWidth: 520, alignment: .leading)
    .background(Theme.sheetWash, in: .rect(cornerRadius: 28))
    .glassEffect(.regular, in: .rect(cornerRadius: 28))
  }

  @ViewBuilder private var buttons: some View {
    switch failing {
    case nil:
      Button { sheet = .plans } label: { Text("See plans").frame(maxWidth: .infinity, minHeight: 32) }
        .buttonStyle(.borderedProminent)
    case .apple:
      Button { managing = true } label: { Text("Fix payment").frame(maxWidth: .infinity, minHeight: 32) }
        .buttonStyle(.borderedProminent)
    case .website:
      Button { Task { await access.recheck() } } label: { Text("Check again").frame(maxWidth: .infinity, minHeight: 32) }
        .buttonStyle(.borderedProminent)
    }
    Button { sheet = .account } label: {
      Text(access.signedIn ? "Account" : "Sign in").frame(maxWidth: .infinity, minHeight: 32)
    }
    .buttonStyle(.bordered)
  }
}

/// The plans, with everything the App Store wants said before someone pays.
struct PlansView: View {
  let access: Access
  @Environment(\.dismiss) private var dismiss
  @State private var plans: [Plan] = []
  @State private var chosen: String?
  @State private var loading = true
  @State private var busy = false
  @State private var problem: String?

  private var plan: Plan? { plans.first { $0.id == chosen } }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          Text(plan.map(Self.title) ?? "Subscribe to see it live")
            .font(.title.bold())
            .accessibilityAddTraits(.isHeader)
          if loading {
            ProgressView().frame(maxWidth: .infinity, minHeight: 120)
          } else if plans.isEmpty {
            Button("Try again") { Task { await load() } }.buttonStyle(.bordered)
          } else {
            ForEach(plans) { row($0) }
            if let plan {
              Text(Self.terms(plan)).font(.footnote).foregroundStyle(.secondary)
              Button { Task { await buy(plan) } } label: {
                Text(Self.button(plan)).bold().frame(maxWidth: .infinity, minHeight: 36)
              }
              .buttonStyle(.borderedProminent)
              .disabled(busy)
            }
          }
          if let problem { Text(problem).font(.callout).foregroundStyle(Theme.end) }
          Button("Restore purchases") { Task { await restore() } }
            .disabled(busy)
          HStack(spacing: 16) {
            Link("Terms", destination: AppConfig.defaultBaseURL.appending(path: "terms"))
            Link("Privacy policy", destination: AppConfig.defaultBaseURL.appending(path: "privacy"))
          }
          .font(.footnote)
        }
        .padding(20)
        .frame(maxWidth: 520)
        .frame(maxWidth: .infinity)
      }
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
      }
    }
    .task { await load() }
  }

  private func row(_ plan: Plan) -> some View {
    let on = plan.id == chosen
    return Button { chosen = plan.id } label: {
      HStack {
        Image(systemName: on ? "checkmark.circle.fill" : "circle").foregroundStyle(on ? Theme.blue : Theme.muted)
        Text(plan.name).bold()
        Spacer()
        Text(plan.cost)
      }
      .foregroundStyle(Theme.text)
      .padding(14)
      .contentShape(.rect)
      .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(on ? Theme.blue : Theme.grabber, lineWidth: on ? 2 : 1) }
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(on ? .isSelected : [])
  }

  /// The price is as large as the trial, which App Review looks for.
  nonisolated static func title(_ plan: Plan) -> String {
    plan.trialDays.map { "\($0) days free, then \(plan.cost)" } ?? plan.cost
  }

  nonisolated static func button(_ plan: Plan) -> String {
    plan.trialDays == nil ? "Subscribe and pay \(plan.cost)" : "Start free trial, then \(plan.cost)"
  }

  nonisolated static func terms(_ plan: Plan, now: Date = .now) -> String {
    let renews = "It renews every \(plan.period.rawValue) for the same price until you cancel. To cancel, open your Apple account’s subscriptions at least 24 hours before the next payment."
    guard let days = plan.trialDays else { return "You pay \(plan.price) today with your Apple account. \(renews)" }
    let first = now.addingTimeInterval(Double(days) * 86_400).formatted(date: .long, time: .omitted)
    return "Free until \(first). Then you pay \(plan.price) with your Apple account. \(renews)"
  }

  private func load() async {
    loading = true
    problem = nil
    defer { loading = false }
    do {
      plans = try await access.plans()
      chosen = chosen ?? plans.first?.id
    } catch { problem = error.localizedDescription }
  }

  private func buy(_ plan: Plan) async {
    busy = true
    problem = nil
    defer { busy = false }
    do {
      guard try await access.buy(plan) else { return }
      if access.locked { problem = "You’ve paid, but the map hasn’t opened yet. Try Restore purchases in a minute." } else { dismiss() }
    } catch { problem = error.localizedDescription }
  }

  private func restore() async {
    busy = true
    problem = nil
    defer { busy = false }
    do {
      if try await access.restore() { dismiss() } else { problem = "This Apple account has no Tiny Transit subscription." }
    } catch { problem = error.localizedDescription }
  }
}
