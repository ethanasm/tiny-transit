import StoreKit
import SwiftUI

/// The account's pages in the home's sheet, and the offer and its like over everything. What they do is in `PhoneDesk`.
struct PhoneAccount: View {
  let desk: PhoneDesk
  let layout: PhoneLayout
  let safe: EdgeInsets
  let clearRecents: () -> Void
  /// The map's menu.
  let menu: () -> Void
  let notices: () -> Void
  let credits: () -> Void
  /// Whether this phone has a ride link open, which ends when the account leaves it.
  let sharing: () -> Bool
  /// Connecting a display, on a sheet of the map's: this view goes when a phone is turned on its side.
  @Binding var pairing: Bool
  /// The last page was closed, and VoiceOver goes back to the button that opened the first.
  let left: () -> Void

  @State private var expanded = false
  @State private var managing = false
  /// The row that was pressed last on each page, which VoiceOver goes back to.
  @State private var pressed: [PhoneDesk.Page: String] = [:]
  @AccessibilityFocusState private var focus: String?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var access: Access { desk.access }
  private var form: PhoneLayout.Form { layout.form }
  private var subscriptions: [AccountAPI.Account.Subscription] { access.account?.subscriptions ?? [] }

  var body: some View {
    ZStack(alignment: .bottomLeading) {
      if let page = desk.page {
        sheet(page)
          .frame(width: form == .side ? layout.page : layout.screen.width, height: layout.screen.height, alignment: .bottom)
          .accessibilityElement(children: .contain)
          .accessibilityIdentifier("phone-account")
          .accessibilityAction(.escape) { desk.back() }
          .accessibilityHidden(desk.pop != nil)
          .transition(reduceMotion ? .identity : .opacity)
      }
      if let pop = desk.pop {
        PhoneDialog(desk: desk, pop: pop, screen: layout.screen, safe: safe, sharing: sharing, manage: { managing = true })
          .transition(reduceMotion ? .identity : .opacity)
      }
    }
    .foregroundStyle(PhoneTheme.ink)
    .animation(reduceMotion ? nil : .easeOut(duration: 0.14), value: desk.pages)
    .animation(reduceMotion ? nil : .easeOut(duration: 0.14), value: desk.pop)
    .animation(reduceMotion ? nil : .spring(response: 0.34, dampingFraction: 0.9), value: expanded)
    .manageSubscriptionsSheet(isPresented: $managing)
    .onChange(of: pairing) { _, open in
      // Once the sheet is out of the way.
      if !open, let page = desk.page { point(at: page, back: true, after: .milliseconds(700)) }
    }
    .onChange(of: managing) { _, open in
      // They may have cancelled it, or fixed a payment.
      if !open { Task { await access.recheck(); await access.loadAccount() } }
    }
    // Also when it appears: behind the paywall they may have signed in or paid.
    .onChange(of: [access.locked, access.signedIn, access.joining], initial: true) { desk.settle() }
    // The account's rows are other ones now.
    .onChange(of: access.signedIn) { _, _ in pressed[.account] = nil }
    .onChange(of: desk.pages) { old, pages in
      if pages.isEmpty { expanded = false }
      point(at: pages.last, back: pages.count < old.count)
    }
    .onChange(of: desk.pop) { _, pop in
      if pop == nil, let page = desk.page { point(at: page, back: true) }
    }
  }

  /// A moment later, when it is on screen.
  private func point(at page: PhoneDesk.Page?, back: Bool, after wait: Duration = .milliseconds(200)) {
    Task {
      try? await Task.sleep(for: wait)
      guard desk.page == page, desk.pop == nil else { return }
      if let page { focus = back ? pressed[page] ?? "title" : "title" } else if !desk.closedForMap { left() }
    }
  }

  private func line(_ label: String, _ symbol: String, _ sub: String = "", last: Bool = false, press: @escaping () -> Void) -> some View {
    PhoneLine(label, symbol, sub, last: last) {
      if let page = desk.page { pressed[page] = label }
      press()
    }
    .accessibilityFocused($focus, equals: label)
  }

  // MARK: - Pages

  private func sheet(_ page: PhoneDesk.Page) -> some View {
    PhoneSheet(form: form, onTop: desk.pop == nil, top: safe.top, height: expanded ? layout.tallest : layout.home, range: layout.home...layout.tallest,
               dragged: { up in if up || expanded { expanded = up } else { desk.close() } }) {
      header(page).modifier(Column(form: form))
    } content: {
      VStack(alignment: .leading, spacing: 0) {
        if desk.pop == nil, let said = desk.said { PhoneSaid(said: said).padding(.bottom, 10) }
        switch page {
        case .account: account
        case .login: login
        case .link: link
        case .manage: manage
        case .settings: settings
        case .help: help
        }
      }
      .padding(.bottom, 12)
      .environment(\.phoneLine, form == .phone ? 58 : 64)
      .modifier(Column(form: form))
    } footer: {
      VStack(spacing: 0) {
        PhoneTheme.rule.frame(height: 1)
        PhoneCredits(all: credits)
      }
      .padding(.bottom, max(8, form == .phone ? safe.bottom : safe.bottom - 10))
    }
    // A page starts at its top.
    .id(page)
  }

  private func header(_ page: PhoneDesk.Page) -> some View {
    let (title, sub) = words(page), first = desk.pages.count < 2
    return HStack(spacing: 11) {
      if !first { PhoneRound(symbol: "chevron.left", label: "Back", action: desk.back) }
      VStack(alignment: .leading, spacing: 4) {
        Text(title).phoneType(form == .phone ? 24 : 23.7, .bold, tight: 0.03, as: .title2).fixedSize(horizontal: false, vertical: true)
          .accessibilityAddTraits(.isHeader)
          .accessibilityFocused($focus, equals: "title")
          .accessibilityIdentifier("phone-account-title")
        if !sub.isEmpty { Text(sub).phoneType(14).foregroundStyle(PhoneTheme.sub).fixedSize(horizontal: false, vertical: true) }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      if first { PhoneRound(symbol: "xmark", label: "Close", action: desk.close) }
    }
    .frame(minHeight: PhoneSheetMetrics.stopHeader)
  }

  private func words(_ page: PhoneDesk.Page) -> (String, String) {
    switch page {
    case .account: ("Account & settings", access.unread ? "Signed in" : access.billing ? PhoneDesk.who(access.account) : "")
    case .login: ("Sign in", "Keep the same subscription on web and iOS.")
    case .link: ("Link web and iOS", "Use the same Tiny Transit account on both.")
    case .manage: ("Commuter Pro", access.failing != nil ? "Payment didn’t go through" : access.locked ? "Your free map is still available." : desk.paysApple ? "Paid through Apple" : "")
    case .settings: ("Privacy & settings", "On this iPhone or iPad")
    case .help: ("Help & support", "Tiny Transit · San Francisco")
    }
  }

  @ViewBuilder private var account: some View {
    if access.unread {
      // Signed in here, which mustn't look like signed out.
      if access.unreached {
        VStack(alignment: .leading, spacing: 14) {
          PhoneSaid(said: .init(text: "Couldn’t reach your account. Check your connection and try again."))
          Button(desk.busy ? "Checking…" : "Try again") { Task { await desk.reload() } }.buttonStyle(AccountAction()).disabled(desk.busy)
        }
        .padding(.bottom, 10)
      } else {
        AccountWords("Loading your account…").padding(.vertical, 14)
      }
    } else if access.billing {
      if access.signedIn {
        line("Link web and iOS", "iphone") { desk.open(.link) }
      } else {
        line("Sign in", "person", "Link purchases across devices") { desk.open(.login) }
      }
      if let standing = desk.standing {
        line("Commuter Pro", access.locked ? "info.circle" : "checkmark.circle", standing) { desk.open(.manage) }
      } else {
        line("Commuter Pro", "clock", "See plans or restore") { desk.openOffer() }
      }
      if access.signedIn, access.account?.board == true {
        line("Pair a display", "display") { pairing = true }
      }
    }
    line("Privacy & settings", "square.3.layers.3d") { desk.open(.settings) }
    line("Help & support", "info.circle") { desk.open(.help) }
    line("Credits", "info.circle", last: !access.signedIn, press: credits)
    if access.signedIn {
      line("Switch rider", "arrow.left.arrow.right") { desk.show(.change) }
      line("Sign out", "person") { desk.show(.out) }
      line("Delete account", "minus", last: true) { desk.show(.delete) }
    }
  }

  private var login: some View {
    VStack(alignment: .leading, spacing: 14) {
      AccountWords("Commutes stay on this device.")
      SignInButtons(access: access)
      AccountWords("Use the same one on the website. If you hide your email with Apple, sign in with Apple there too.")
    }
  }

  private var link: some View {
    VStack(alignment: .leading, spacing: 14) {
      AccountWords(PhoneDesk.link(access.account))
      AccountWords("Commutes are saved separately on each device.")
      Button("Done", action: desk.back).buttonStyle(AccountAction())
    }
  }

  private var manage: some View {
    VStack(alignment: .leading, spacing: 0) {
      VStack(alignment: .leading, spacing: 14) {
        if access.account?.free == true { AccountWords("This account is free. You don’t need a subscription.") }
        ForEach(subscriptions, id: \.store) { s in
          AccountWords("\(AccountView.title(s)). \(AccountView.status(s))")
        }
        if access.locked, access.failing == nil {
          AccountWords("Renew to use live departures and trip planning.")
          Button("See plans") { desk.openOffer() }.buttonStyle(AccountAction())
        } else if desk.paysApple {
          Button(desk.managed) { managing = true }.buttonStyle(AccountAction(access.failing == .apple ? .main : .soft))
        }
        // No link: outside the US, Apple allows none to a page that takes payments.
        if desk.paysWebsite {
          AccountWords(access.failing == .website ? "You pay on the website. Fix the payment there, under Account." : "You pay on the website. Manage it there, under Account.")
        }
      }
      .padding(.bottom, 10)
      if access.locked { line("Public notices", "info.circle", press: notices) }
      line(desk.busy ? "Checking…" : "Restore purchases", "arrow.clockwise") { Task { await desk.restore() } }
      if desk.paysApple || subscriptions.contains(where: \.fromApple) { PhoneLink("Ask Apple for a refund", "creditcard", URL(string: "https://reportaproblem.apple.com/")!) }
      if access.signedIn { line("Link another device", "iphone", last: true) { desk.open(.link) } }
      else { line("Sign in", "person", "Link purchases across devices", last: true) { desk.open(.login) } }
    }
  }

  @ViewBuilder private var settings: some View {
    line("Clear recent searches", "minus") {
      clearRecents()
      desk.say("Recent searches cleared. Saved commutes are unchanged.")
    }
    PhoneLink("Privacy policy", "info.circle", AppConfig.defaultBaseURL.appending(path: "privacy"))
    PhoneLink("Subscription terms", "info.circle", AppConfig.defaultBaseURL.appending(path: "terms"))
    line("Map appearance", "square.3.layers.3d", last: true, press: menu)
  }

  @ViewBuilder private var help: some View {
    AccountWords("Check the update age first. If an estimate disappears, use the station display or the agency timetable. For an account issue, include your device type and app version. Never send a password.")
      .padding(.bottom, 6)
    PhoneLink("Contact support", "envelope", AppConfig.defaultBaseURL.appending(path: "support"))
    line("Sources & licenses", "info.circle", press: credits)
    AccountWords("Version \(AccountView.version)").padding(.vertical, 14)
    if let id = access.supportID {
      AccountWords("Support ID \(id). It names your purchase if you email us, and isn’t tied to your name or email address.").textSelection(.enabled).padding(.bottom, 14)
    }
    Button("Open the map", action: desk.close).buttonStyle(AccountAction())
  }
}

// MARK: - Dialogs

/// A card over everything, for what must not move the map. It closes with a press beside it.
private struct PhoneDialog: View {
  let desk: PhoneDesk
  let pop: PhoneDesk.Pop
  let screen: CGSize
  let safe: EdgeInsets
  let sharing: () -> Bool
  let manage: () -> Void
  @State private var height = 0.0
  @AccessibilityFocusState private var onTitle: Bool

  private var access: Access { desk.access }
  private var room: Double { screen.height - safe.top - safe.bottom - 32 }

  var body: some View {
    ZStack {
      Color(red: 16 / 255, green: 30 / 255, blue: 48 / 255).opacity(0.45).contentShape(.rect).onTapGesture(perform: desk.dismiss).accessibilityHidden(true)
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          HStack(spacing: 10) {
            if pop == .offer { Image(.proMark).resizable().frame(width: 32, height: 32).clipShape(.rect(cornerRadius: 8)).accessibilityHidden(true) }
            Text(title).phoneType(22.5, .bold, tight: 0.03, as: .title2).fixedSize(horizontal: false, vertical: true)
              .accessibilityAddTraits(.isHeader)
              .accessibilityFocused($onTitle)
              .frame(maxWidth: .infinity, alignment: .leading)
            PhoneRound(symbol: "xmark", label: "Close", action: desk.dismiss)
          }
          if let said = desk.said { PhoneSaid(said: said) }
          inside
        }
        .padding(20)
        .onGeometryChange(for: Double.self) { $0.size.height } action: { height = $0 }
      }
      .scrollBounceBehavior(.basedOnSize)
      .frame(width: min(428, screen.width - 36))
      .frame(height: min(room, max(height, 120)))
      .background(PhoneTheme.paper, in: .rect(cornerRadius: 24))
      .clipShape(.rect(cornerRadius: 24))
      .shadow(color: .black.opacity(0.25), radius: 18, y: 6)
      .padding(.top, safe.top).padding(.bottom, safe.bottom)
      .accessibilityElement(children: .contain)
      .accessibilityAddTraits(.isModal)
      .accessibilityAction(.escape, desk.dismiss)
      .accessibilityIdentifier("phone-dialog")
      .id(pop)
    }
    .frame(width: screen.width, height: screen.height)
    .task(id: pop) {
      try? await Task.sleep(for: .milliseconds(200))
      onTitle = true
    }
  }

  private var title: String {
    switch pop {
    case .offer: "Commuter Pro"
    case .signIn: "Sign in"
    case .none: "Restore purchases"
    case .pending: "Purchase pending"
    case .cancelled: "Checkout canceled"
    case .failed: "Payment failed"
    case .out: "Sign out?"
    case .change: "Change rider?"
    case .delete: "Delete account?"
    }
  }

  private var toMap: some View { Button("Back to map", action: desk.dismiss).buttonStyle(AccountAction(.soft)) }

  @ViewBuilder private var inside: some View {
    switch pop {
    case .offer: offer
    case .signIn:
      AccountWords("Keep the same subscription on web and iOS. Commutes stay on this device.")
      SignInButtons(access: access)
    case .none:
      AccountWords("No purchase found for this Apple Account." + (access.signedIn ? "" : " If you paid on the website, sign in with the same account as there."))
      if !access.signedIn { Button("Check another account") { desk.show(.signIn) }.buttonStyle(AccountAction()) }
      toMap
    case .pending:
      AccountWords("Waiting for approval. Your plan hasn’t changed.")
      Button(desk.busy ? "Checking…" : "Check purchase") { Task { await desk.check() } }.buttonStyle(AccountAction()).disabled(desk.busy)
      toMap
    case .cancelled:
      // Apple also answers "cancelled" when it stops a purchase itself, and iOS 18 did so for some that went through.
      AccountWords("The purchase didn’t finish. Your selection is still here. If you were charged, use Restore purchases.")
      Button("Try again", action: desk.tryAgain).buttonStyle(AccountAction())
      toMap
    case .failed:
      AccountWords("Your selection is still here. If you were charged, use Restore purchases.")
      Button("Try again", action: desk.tryAgain).buttonStyle(AccountAction())
      toMap
    case .out, .change: leaving("Continue", .main)
    case .delete:
      AccountWords("This permanently deletes the account.")
      if desk.paysWebsite {
        PhoneSaid(said: .init(text: "Your web subscription is canceled at once, and you lose the time you have left."))
      }
      if desk.appleCharges {
        PhoneSaid(said: .init(text: "Apple keeps charging for your subscription until you cancel it with Apple. Do that first."))
        Button("Cancel with Apple", action: manage).buttonStyle(AccountAction(.soft))
      }
      leaving("Delete permanently", .danger)
    }
  }

  @ViewBuilder private func leaving(_ label: String, _ look: AccountAction.Look) -> some View {
    AccountWords("Clears this device’s recent places, saved commutes and trip." + (sharing() ? " Active ride links will end." : ""))
    Button(label) { Task { await desk.leave(pop) } }.buttonStyle(AccountAction(look)).disabled(desk.busy)
    Button("Keep account", action: desk.dismiss).buttonStyle(AccountAction(.soft))
  }

  @ViewBuilder private var offer: some View {
    if access.failing != nil {
      // Its store is still trying to get paid, so there is a payment to fix and nothing to buy.
      AccountWords(access.failing == .apple ? "Live departures open again once your payment goes through." : "You pay on the website. Fix the payment there, under Account, and live departures open again.")
      if access.failing == .apple { Button("Fix payment", action: manage).buttonStyle(AccountAction()) }
    } else if let plan = desk.plan {
      // The price is as large as the trial, which App Review looks for.
      Text(whole(PhoneDesk.title(plan))).phoneType(21, .bold, tight: 0.03, as: .title3).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
      AccountWords("Live departures, transfer guidance and Metro Board.")
      VStack(spacing: 8) { ForEach(desk.plans) { pick($0) } }
      AccountWords(PhoneDesk.terms(plan))
      Button(whole(PhoneDesk.button(plan))) { Task { await desk.buy() } }.buttonStyle(AccountAction()).disabled(desk.busy)
    } else if desk.loading {
      ProgressView().frame(maxWidth: .infinity, minHeight: 120)
    } else {
      Button("Try again", action: desk.tryAgain).buttonStyle(AccountAction())
    }
    Button("Restore purchases") { Task { await desk.restore() } }.buttonStyle(AccountAction(.soft)).disabled(desk.busy)
    // Side by side, or under each other where large text needs the width.
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 8) { links }
      VStack(spacing: 4) { links }
    }
    .phoneType(14.5, .semibold)
    .foregroundStyle(PhoneTheme.action)
  }

  @ViewBuilder private var links: some View {
    if !access.signedIn { Button { desk.show(.signIn) } label: { link("Sign in") }.buttonStyle(PressScale()) }
    Link(destination: AppConfig.defaultBaseURL.appending(path: "terms")) { link("Terms") }
    Link(destination: AppConfig.defaultBaseURL.appending(path: "privacy")) { link("Privacy") }
  }

  private func link(_ label: String) -> some View {
    Text(label).lineLimit(1).fixedSize().frame(maxWidth: .infinity, minHeight: 44).contentShape(.rect)
  }

  private func pick(_ plan: Plan) -> some View {
    let on = plan.id == desk.chosen
    return Button { desk.choose(plan) } label: {
      SideBySide(spacing: 8, stackedSpacing: 2) {
        Text(plan.name).phoneType(15.5, .bold).frame(maxWidth: .infinity, alignment: .leading)
        Text(whole(PhoneDesk.rate(plan))).phoneType(15.5)
      }
      .foregroundStyle(PhoneTheme.ink)
      .padding(.horizontal, 14).padding(.vertical, 10)
      .frame(minHeight: 50)
      .background(on ? PhoneTheme.well : .clear, in: .rect(cornerRadius: 14))
      .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(on ? PhoneTheme.ink : PhoneTheme.rule, lineWidth: on ? 2 : 1) }
      .contentShape(.rect)
    }
    .buttonStyle(PressScale())
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(on ? .isSelected : [])
  }
}

// MARK: - Parts

extension EnvironmentValues {
  /// How tall a row is at least.
  @Entry fileprivate var phoneLine = 58.0
}

/// An upright iPad's sheet is as wide as its screen, and its text isn't.
private struct Column: ViewModifier {
  let form: PhoneLayout.Form
  func body(content: Content) -> some View {
    content.frame(maxWidth: form == .tall ? 620 : .infinity).frame(maxWidth: .infinity)
  }
}

private struct AccountWords: View {
  let text: String
  init(_ text: String) { self.text = text }
  var body: some View {
    Text(text).phoneType(15).lineSpacing(2).foregroundStyle(PhoneTheme.sub).fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// How something went, spoken as it appears.
private struct PhoneSaid: View {
  let said: PhoneDesk.Said

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 10) {
      Image(systemName: said.wrong ? "info.circle" : "checkmark.circle").foregroundStyle(said.wrong ? PhoneTheme.danger : PhoneTheme.live).accessibilityHidden(true)
      Text(said.text).fixedSize(horizontal: false, vertical: true)
    }
    .phoneType(14.5)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(12)
    .background(said.wrong ? PhoneTheme.danger.opacity(0.1) : PhoneTheme.well, in: .rect(cornerRadius: 14))
    .onChange(of: said, initial: true) { AccessibilityNotification.Announcement(said.text).post() }
  }
}

private struct AccountAction: ButtonStyle {
  enum Look { case main, soft, danger }
  let look: Look
  init(_ look: Look = .main) { self.look = look }
  @Environment(\.isEnabled) private var enabled

  func makeBody(configuration: Configuration) -> some View {
    let (fill, ink) = switch look {
    case .main: (PhoneTheme.action, PhoneTheme.onAction)
    case .soft: (PhoneTheme.well, PhoneTheme.action)
    case .danger: (PhoneTheme.danger, PhoneTheme.onAction)
    }
    configuration.label
      .phoneType(15.5, .semibold)
      .multilineTextAlignment(.center)
      .foregroundStyle(ink)
      .padding(.horizontal, 14).padding(.vertical, 10)
      .frame(maxWidth: .infinity, minHeight: 50)
      .background(fill, in: .rect(cornerRadius: 16))
      .contentShape(.rect)
      .opacity(!enabled ? 0.55 : configuration.isPressed ? 0.85 : 1)
  }
}

/// A row that opens something, over a rule.
private struct PhoneLine: View {
  let label, symbol, sub: String
  let last: Bool
  let press: () -> Void
  init(_ label: String, _ symbol: String, _ sub: String = "", last: Bool = false, press: @escaping () -> Void) {
    (self.label, self.symbol, self.sub, self.last, self.press) = (label, symbol, sub, last, press)
  }

  var body: some View {
    Button(action: press) { PhoneLineLabel(label: label, symbol: symbol, sub: sub, last: last) }.buttonStyle(PressScale())
      .accessibilityElement(children: .combine)
  }
}

private struct PhoneLink: View {
  let label, symbol: String
  let url: URL
  init(_ label: String, _ symbol: String, _ url: URL) { (self.label, self.symbol, self.url) = (label, symbol, url) }

  var body: some View {
    Link(destination: url) { PhoneLineLabel(label: label, symbol: symbol, sub: "", last: false) }.accessibilityElement(children: .combine)
  }
}

private struct PhoneLineLabel: View {
  let label, symbol, sub: String
  let last: Bool
  @Environment(\.phoneLine) private var height

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 12) {
        Image(systemName: symbol).font(.system(size: 18, weight: .semibold)).foregroundStyle(PhoneTheme.action).frame(width: 24).accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 2) {
          Text(label).phoneType(16, .semibold, tight: 0.015).foregroundStyle(PhoneTheme.ink)
          if !sub.isEmpty { Text(sub).phoneType(13.8).foregroundStyle(PhoneTheme.sub) }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        Image(systemName: "chevron.right").font(.system(size: 13, weight: .bold)).foregroundStyle(PhoneTheme.chevron).accessibilityHidden(true)
      }
      .padding(.vertical, 8)
      .frame(minHeight: height)
      if !last { PhoneTheme.rule.frame(height: 1) }
    }
    .contentShape(.rect)
  }
}

/// Keeps a rate such as "$19.99/year" on one line, which could otherwise break after its slash.
private func whole(_ text: String) -> String { text.replacing("/", with: "/\u{2060}") }
