import StoreKit
import SwiftUI

/// What someone without a subscription sees: what the app is for over the night map, moving. The
/// demo behind it is a tap away, with the offer under it.
struct PaywallView: View {
  let access: Access
  let screen: CGSize
  let safe: EdgeInsets
  let night: Bool
  @State private var demo = false
  @State private var barHeight = 150.0
  @State private var plans: [Plan] = []
  @State private var sheet: Page?
  @State private var managing = false
  @Environment(\.dynamicTypeSize) private var typeSize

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

  /// A window lower than it is wide has the words beside the map.
  private var beside: Bool { screen.width > screen.height }

  var body: some View {
    ZStack {
      DemoMap(night: demo ? night : true, screen: screen, safe: mapSafe)
        .allowsHitTesting(demo)
        .accessibilityHidden(!demo)
      if demo { demoChrome } else { welcome }
    }
    .frame(width: screen.width, height: screen.height)
    .animation(.easeOut(duration: 0.25), value: demo)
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
      guard let sample = AppConfig.samplePaywall else {
        await access.loadAccount()
        if failing == nil { plans = await StoreOffers.load() }
        return
      }
      plans = (try? await access.plans()) ?? []
      demo = sample == "map"
      sheet = Page(rawValue: sample)
    }
  }

  private var mapSafe: EdgeInsets {
    demo ? EdgeInsets(top: safe.top + 44, leading: safe.leading, bottom: barHeight + safe.bottom + 16, trailing: safe.trailing)
      : EdgeInsets(top: 0, leading: beside ? screen.width * 0.5 : 0, bottom: beside ? 0 : screen.height * 0.5, trailing: 0)
  }

  // MARK: - The first screen

  private var welcome: some View {
    ZStack(alignment: beside ? .leading : .bottom) {
      LinearGradient(stops: [.init(color: Theme.navy.opacity(0), location: 0.12), .init(color: Theme.navy, location: 0.5)],
                     startPoint: beside ? .trailing : .top, endPoint: beside ? .leading : .bottom)
      // The largest text reaches up over the map, and is read from its top.
      if typeSize.isAccessibilitySize { Theme.navy.opacity(0.85) }
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          Text(failing == nil ? "Know when to leave for your train" : "Payment didn’t go through")
            .font(.system(.largeTitle, weight: .bold).width(.expanded)).foregroundStyle(.white)
            .accessibilityAddTraits(.isHeader)
          Text(failing == nil ? "Every Muni, BART and Caltrain vehicle, live on one map of San Francisco." : message)
            .font(.system(.body)).foregroundStyle(Theme.onNavy)
          mainButton.padding(.top, 6)
          if failing == nil, !plans.isEmpty {
            Text(Self.prices(plans)).font(.subheadline).foregroundStyle(Theme.onNavy).frame(maxWidth: .infinity)
              .multilineTextAlignment(.center)
          }
          SideBySide(spacing: 0, stackedSpacing: 0) {
            link("See the demo") { demo = true }
            link(access.signedIn ? "Account" : "Sign in") { sheet = .account }
          }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 24)
        .padding(.top, safe.top + 12)
        .padding(.bottom, max(safe.bottom, 20))
        .frame(maxWidth: 480)
        .padding(.leading, safe.leading)
      }
      .defaultScrollAnchor(.bottom)
      .defaultScrollAnchor(typeSize.isAccessibilitySize ? .top : .bottom, for: .initialOffset)
      .scrollBounceBehavior(.basedOnSize)
      .frame(maxWidth: beside ? max(380, screen.width * 0.5) : .infinity)
    }
    .environment(\.colorScheme, .dark)
    .transition(.opacity)
  }

  private func link(_ title: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(title).font(.action).foregroundStyle(.white).frame(maxWidth: .infinity, minHeight: 48).contentShape(.rect)
    }
    .buttonStyle(PressScale())
  }

  /// "Then $1.99 a month or $19.99 a year", with "Then" only for someone who has a free trial coming.
  nonisolated static func prices(_ plans: [Plan]) -> String {
    let costs = plans.sorted { $0.period == .month && $1.period != .month }.map(\.cost).joined(separator: " or ")
    return plans.contains { $0.trialDays != nil } ? "Then \(costs)" : costs
  }

  nonisolated static func offer(_ plans: [Plan]) -> String {
    plans.compactMap(\.trialDays).max().map { "Try it free for \($0) days" } ?? "See plans"
  }

  @ViewBuilder private var mainButton: some View {
    switch failing {
    case nil: Button(Self.offer(plans)) { sheet = .plans }.buttonStyle(.action)
    case .apple: Button("Fix payment") { managing = true }.buttonStyle(.action)
    case .website: Button("Check again") { Task { await access.recheck() } }.buttonStyle(.action)
    }
  }

  /// No link to the website: outside the US, Apple allows none to a page that takes payments.
  private var message: String {
    switch failing {
    case nil: "Free to look around. Subscribe to see it live."
    case .apple: "The live map opens again once your payment goes through."
    case .website: "You pay on the website. Fix the payment there, under Account, and the live map opens again."
    }
  }

  // MARK: - The demo

  private var demoChrome: some View {
    VStack(spacing: 0) {
      Text("Recorded demo, not live")
        .font(.system(.footnote, weight: .bold))
        .foregroundStyle(.white)
        .padding(.horizontal, 14).padding(.vertical, 8)
        .background(Color(red: 0xb3 / 255, green: 0x26 / 255, blue: 0x1e / 255), in: Capsule())
      Spacer(minLength: 0)
      VStack(alignment: .leading, spacing: 12) {
        SheetHeader(title: "This is a recording", closeLabel: "Close the demo", close: { demo = false }) {
          Text(message).font(.rowDetail).foregroundStyle(Theme.muted)
        }
        mainButton
      }
      .padding(18)
      .frame(maxWidth: 480)
      .background(Theme.surface, in: RoundedRectangle(cornerRadius: 30))
      .shadow(color: .black.opacity(0.26), radius: 14, y: -2)
      .onGeometryChange(for: Double.self) { $0.size.height } action: { barHeight = $0 }
    }
    .padding(.top, max(safe.top, 14))
    .padding(.bottom, max(safe.bottom, 12))
    .padding(.leading, safe.leading + 12)
    .padding(.trailing, safe.trailing + 12)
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
            .font(.sheetTitle).foregroundStyle(Theme.ink)
            .accessibilityAddTraits(.isHeader)
          if loading {
            ProgressView().frame(maxWidth: .infinity, minHeight: 120)
          } else if plans.isEmpty {
            Button("Try again") { Task { await load() } }.buttonStyle(.quiet)
          } else {
            VStack(spacing: 0) { ForEach(plans) { row($0) } }
            if let plan {
              Text(Self.terms(plan)).font(.footnote).foregroundStyle(Theme.muted)
              Button(Self.button(plan)) { Task { await buy(plan) } }
                .buttonStyle(.action)
                .disabled(busy)
            }
          }
          if let problem { ProblemNote(problem) }
          FlowRow(spacing: 20) {
            Button("Restore purchases") { Task { await restore() } }.disabled(busy).frame(minHeight: 44)
            Link("Terms", destination: AppConfig.defaultBaseURL.appending(path: "terms")).frame(minHeight: 44)
            Link("Privacy policy", destination: AppConfig.defaultBaseURL.appending(path: "privacy")).frame(minHeight: 44)
          }
          .font(.system(.subheadline, weight: .semibold)).tint(Theme.muted)
        }
        .padding(20)
        .frame(maxWidth: 520)
        .frame(maxWidth: .infinity)
      }
      .background(Theme.surface)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() }.tint(Theme.ink) }
      }
    }
    .task { await load() }
  }

  private func row(_ plan: Plan) -> some View {
    let on = plan.id == chosen
    return Button { chosen = plan.id } label: {
      VStack(spacing: 0) {
        HStack(spacing: 14) {
          Image(systemName: on ? "largecircle.fill.circle" : "circle").font(.system(size: 22)).foregroundStyle(on ? Theme.ink : Theme.handle)
          SideBySide(spacing: 18, from: .xxxLarge) {
            VStack(alignment: .leading, spacing: 1) {
              Text(plan.name).font(.rowTitle)
              Text(plan.period == .year ? "Billed every year" : "Billed every month").font(.rowDetail).foregroundStyle(Theme.muted)
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            Text(plan.cost).font(.rowTitle)
          }
        }
        .foregroundStyle(Theme.ink)
        .padding(.vertical, 10)
        .frame(minHeight: 66)
        Hairline()
      }
      .contentShape(.rect)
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
      guard try await access.buy(plan) else {
        // Apple also answers "cancelled" when it stops a purchase itself, and iOS 18 did so for some that went through.
        problem = "The purchase didn’t finish. You can try again. If you were charged, use Restore purchases."
        return
      }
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
