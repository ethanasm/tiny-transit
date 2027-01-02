import AuthenticationServices
import StoreKit
import SwiftUI

/// Signing in, the subscription, signing out and deleting the account, with help and credits. While
/// payment is switched off on the server, only the latter.
struct AccountView: View {
  let access: Access
  /// Nil on the first screen, where there is no map to set up yet.
  var model: AppModel?
  var closes = false
  #if DEBUG
  @AppStorage(AppConfig.baseURLKey) private var baseURL = ""
  @AppStorage(AppConfig.fixtureKey) private var fixture = ""
  @State private var dataChanged = false
  #endif
  @Environment(\.dismiss) private var dismiss
  @State private var managing = false
  @State private var deleting = false
  @State private var pairing = false
  @State private var busy = false
  /// The outcome of the last button, and whether it went wrong.
  @State private var note: (text: String, failed: Bool)?

  private var subscriptions: [AccountAPI.Account.Subscription] { access.account?.subscriptions ?? [] }
  private var paysApple: Bool { !access.signedIn && (!access.locked || access.failing == .apple) || subscriptions.contains(where: \.fromApple) }

  /// The first screen is only there with payment switched on.
  private var billing: Bool { access.billing || model == nil }

  static var version: String {
    let info = Bundle.main.infoDictionary
    return "\(info?["CFBundleShortVersionString"] as? String ?? "?") (\(info?["CFBundleVersion"] as? String ?? "?"))"
  }

  var body: some View {
    Form {
      Group {
        if let note {
          if note.failed { ProblemNote(note.text).listRowInsets(EdgeInsets()).listRowBackground(Color.clear) } else { Text(note.text) }
        }
        if billing {
          subscription
          if access.signedIn { account } else { signIn }
          if access.account?.board == true { displays }
          restore
        }
        about
        #if DEBUG
        if model != nil { debug }
        #endif
      }
      .listRowBackground(Theme.sunken)
    }
    .tint(Theme.ink)
    .foregroundStyle(Theme.ink)
    .scrollContentBackground(.hidden)
    .background(Theme.surface)
    .disabled(busy)
    .navigationTitle(billing ? "Account" : "Settings")
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      if closes { ToolbarItem(placement: .confirmationAction) { Button("Done") { done() } } }
    }
    .navigationDestination(isPresented: $pairing) { PairDisplayView(access: access) }
    .manageSubscriptionsSheet(isPresented: $managing)
    .confirmationDialog("Delete your account?", isPresented: $deleting, titleVisibility: .visible) {
      Button("Delete account", role: .destructive) { run { try await access.deleteAccount() } }
    } message: {
      Text(subscriptions.contains(where: \.fromApple)
        ? "Apple keeps charging for your subscription until you cancel it with Apple. Do that first. Your sign-in and email address are removed from Tiny Transit."
        : "Your sign-in and email address are removed. A subscription bought on the website is cancelled and ends now.")
    }
    .task { if billing { await access.openAccount() } else { await access.loadAccount() } }
    .onChange(of: access.locked) { _, locked in if model == nil && !locked { dismiss() } }
  }

  private func done() {
    dismiss()
    #if DEBUG
    if dataChanged { model?.reconfigure() }
    #endif
  }

  private var restore: some View {
    Section {
      Button("Restore purchases") {
        run { let active = try await access.restore()
          note = active ? ("Your subscription is active.", false) : ("This Apple account has no Tiny Transit subscription.", true) }
      }
      if let id = access.supportID {
        LabeledContent("Support ID", value: id).textSelection(.enabled)
      }
    } footer: {
      if access.supportID != nil {
        Text("The support ID names your purchase if you email us. It isn’t tied to your name or email address. If you reinstalled the app, restore your purchases first.")
      } else if !access.signedIn {
        Text("Restoring also shows a support ID, which names your purchase if you email us.")
      }
    }
  }

  private var about: some View {
    Section {
      // While the app is locked, this page is the only way to it.
      Link("Help and support", destination: AppConfig.defaultBaseURL.appending(path: "support"))
      Link("Privacy policy", destination: AppConfig.defaultBaseURL.appending(path: "privacy"))
      Link("Terms", destination: AppConfig.defaultBaseURL.appending(path: "terms"))
      NavigationLink("Map and data credits") { CreditsView() }
      LabeledContent("Version", value: Self.version)
    }
  }

  #if DEBUG
  @ViewBuilder private var debug: some View {
    Section {
      Picker("Data", selection: $fixture) {
        Text("Live, from the server").tag("")
        Text("Recorded snapshot").tag(FixtureKind.recorded.rawValue)
        Text("Hand-placed sample").tag(FixtureKind.sample.rawValue)
      }
      TextField("Server", text: $baseURL, prompt: Text(AppConfig.defaultBaseURL.absoluteString))
        .keyboardType(.URL)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
    } header: {
      Text("Data and server")
    } footer: {
      Text("Recorded and sample data replay a bundled snapshot. Leave the server blank for the live one. For npm run dev:worker, enter http://localhost:8787 in the simulator or the Mac's address on a phone.")
    }
    .onChange(of: fixture) { _, _ in dataChanged = true }
    .onChange(of: baseURL) { _, _ in dataChanged = true }
  }
  #endif

  // MARK: - The subscription

  @ViewBuilder private var subscription: some View {
    Section("Subscription") {
      if access.account?.free == true {
        Text("This account is free.")
      } else if access.signedIn {
        if subscriptions.isEmpty { Text("This account has no subscription.") }
        ForEach(subscriptions, id: \.store) { s in
          VStack(alignment: .leading, spacing: 4) {
            Text(Self.title(s))
            Text(Self.status(s)).font(.subheadline).foregroundStyle(.secondary)
          }
        }
      } else {
        Text(access.failing == .apple ? "Payment didn’t go through." : access.locked ? "No subscription on this iPhone." : "Paid through Apple.")
      }
      if paysApple {
        Button(access.failing == .apple ? "Fix payment with Apple" : "Manage subscription") { managing = true }
        Link("Ask Apple for a refund or withdraw", destination: URL(string: "https://reportaproblem.apple.com/")!)
      }
      // Not for one that has ended: that page would sell a new one.
      if subscriptions.contains(where: { !$0.fromApple && ($0.paymentProblem || $0.expiresAt > Date.now.timeIntervalSince1970) }) {
        // No link: outside the US, Apple allows none to a page that takes payments.
        Text(access.failing == .website ? "You pay on the website. Fix the payment there, under Account." : "You pay on the website. Manage it there, under Account.")
      }
    }
  }

  nonisolated static func title(_ s: AccountAPI.Account.Subscription) -> String {
    let plan = s.trial ? "Free trial" : s.plan == "yearly" ? "Yearly" : s.plan == "monthly" ? "Monthly" : "Subscription"
    return "\(plan), \(s.fromApple ? "through Apple" : "from the website")"
  }

  nonisolated static func status(_ s: AccountAPI.Account.Subscription, now: Date = .now) -> String {
    let end = Date(timeIntervalSince1970: s.expiresAt)
    let day = end.formatted(date: .long, time: .omitted)
    if s.paymentProblem {
      return end > now ? "Payment didn’t go through. Fix it by \(day) to keep access." : "Payment didn’t go through. The live map opens again as soon as it does."
    }
    if end < now { return "Ended on \(day)." }
    if s.willRenew, s.trial {
      return "The first payment is on \(day).\(s.fromApple ? " To avoid it, cancel at least 24 hours earlier." : "")"
    }
    if s.willRenew { return "Renews on \(day)." }
    return "Ends on \(day)."
  }

  // MARK: - The account

  private var account: some View {
    Section("Signed in") {
      ForEach(Self.signedInWith(access.account?.identities ?? []), id: \.ways) { line in
        VStack(alignment: .leading, spacing: 4) {
          if let email = line.email { Text(email) }
          Text(line.ways).font(.subheadline).foregroundStyle(.secondary)
        }
      }
      Button("Sign out") { run { try await access.signOut() } }
      Button("Delete account", role: .destructive) { deleting = true }
    }
  }

  private var displays: some View {
    Section {
      // Not a link: its page stays when the session ends under it and this row goes.
      Button("Pair a display") { pairing = true }
    } header: {
      Text("Metro Board")
    } footer: {
      Text("Show nearby departures on a TV, a tablet or a computer.")
    }
  }

  /// One line for each address, however many ways lead to it.
  nonisolated static func signedInWith(_ identities: [AccountAPI.Account.Identity]) -> [(email: String?, ways: String)] {
    var lines: [(email: String?, names: [String])] = []
    for identity in identities {
      let name = SignInProvider(rawValue: identity.provider)?.name ?? identity.provider
      if let email = identity.email, let same = lines.firstIndex(where: { $0.email?.lowercased() == email.lowercased() }) {
        lines[same].names.append(name)
      } else {
        lines.append((identity.email, [name]))
      }
    }
    return lines.map { ($0.email, "Signed in with \($0.names.joined(separator: " and "))") }
  }

  private var signIn: some View {
    Section {
      SignInButtons(access: access)
        .listRowSeparator(.hidden)
    } header: {
      Text("Sign in")
    } footer: {
      Text("To use one subscription on iPhone and the website. Use the same one on both. If you hide your email with Apple, sign in with Apple on the website too.")
    }
  }

  private func run(_ work: @escaping @MainActor () async throws -> Void) {
    Task {
      busy = true
      note = nil
      defer { busy = false }
      do { try await work() } catch { note = ("That didn’t work. Check your connection and try again.", true) }
    }
  }
}

/// What went wrong and what to do next: a red mark beside plain words, spoken as it appears.
struct ProblemNote: View {
  let text: String
  init(_ text: String) { self.text = text }

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 10) {
      Image(systemName: "exclamationmark.circle.fill").foregroundStyle(Theme.danger).accessibilityHidden(true)
      Text(text).foregroundStyle(Theme.text).fixedSize(horizontal: false, vertical: true)
    }
    .font(.subheadline)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(12)
    .background(Theme.danger.opacity(0.08), in: .rect(cornerRadius: 13))
    .overlay { RoundedRectangle(cornerRadius: 13).strokeBorder(Theme.danger.opacity(0.35)) }
    .onChange(of: text, initial: true) { AccessibilityNotification.Announcement(text).post() }
  }
}

/// Continue with Apple or Google.
struct SignInButtons: View {
  let access: Access
  @Environment(\.webAuthenticationSession) private var web
  @Environment(\.colorScheme) private var scheme
  @State private var apple = SignInAttempt()
  @State private var busy = false
  @State private var problem: String?

  private func offers(_ provider: SignInProvider) -> Bool { access.account?.providers.contains(provider.rawValue) ?? true }

  var body: some View {
    VStack(spacing: 10) {
      if offers(.apple) {
        SignInWithAppleButton(.continue) { request in
          apple = SignInAttempt()
          request.requestedScopes = [.email]
          request.nonce = apple.challenge
        } onCompletion: { result in
          run(.apple) { (try Self.code(result), apple.verifier) }
        }
        .signInWithAppleButtonStyle(scheme == .dark ? .white : .black)
        .id(scheme)
        .frame(height: 54)
        .clipShape(RoundedRectangle(cornerRadius: 27))
      }
      if offers(.google) {
        Button { google() } label: {
          HStack(spacing: 8) {
            Image(.googleLogo).resizable().frame(width: 18, height: 18)
            Text("Continue with Google").font(.action).lineLimit(1).minimumScaleFactor(0.4)
          }
          .foregroundStyle(Theme.text)
          .padding(.horizontal, 12)
          .frame(maxWidth: .infinity).frame(height: 54)
          .contentShape(.rect)
          .overlay { RoundedRectangle(cornerRadius: 27).strokeBorder(Theme.divider, lineWidth: 1.5) }
        }
        .buttonStyle(.plain)
      }
      if busy { ProgressView() }
      if let problem { ProblemNote(problem) }
    }
    .disabled(busy)
  }

  private static func code(_ result: Result<ASAuthorization, any Error>) throws -> String {
    guard let credential = try result.get().credential as? ASAuthorizationAppleIDCredential,
          let data = credential.authorizationCode, let code = String(data: data, encoding: .utf8)
    else { throw SignInError.failed }
    return code
  }

  private func google() {
    let attempt = SignInAttempt()
    let api = access.api
    run(.google) {
      guard let host = api.baseURL.host() else { throw SignInError.failed }
      let end = try await web.authenticate(using: api.googlePage(challenge: attempt.challenge), callback: .https(host: host, path: "/signed-in"),
                                           additionalHeaderFields: [:])
      return (try SignInAttempt.code(from: end), attempt.verifier)
    }
  }

  private func run(_ provider: SignInProvider, _ code: @escaping @MainActor () async throws -> (code: String, verifier: String)) {
    Task {
      busy = true
      problem = nil
      defer { busy = false }
      do {
        let got = try await code()
        await access.finishSignIn(token: try await access.api.signIn(provider, code: got.code, verifier: got.verifier))
        if access.locked { problem = "This account has no subscription." }
      } catch let error as ASAuthorizationError where error.code == .canceled {
      } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
      } catch SignInError.cancelled {
      } catch let error as HTTPError where error.status == 401 {
        problem = SignInError.expired.localizedDescription
      } catch let error as HTTPError where error.status == 403 {
        problem = SignInError.uninvited.localizedDescription
      } catch let error as SignInError {
        problem = error.localizedDescription
      } catch {
        problem = SignInError.failed.localizedDescription
      }
    }
  }
}

/// Thanks someone who has just subscribed, and offers sign-in to those without an account.
struct ThanksView: View {
  let access: Access
  let offersSignIn: Bool
  let thanks: Thanks
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    ScrollView {
      VStack(spacing: 16) {
        Text("Thank you for subscribing").font(.sheetTitle).multilineTextAlignment(.center).accessibilityAddTraits(.isHeader)
        Text(thanks.text).multilineTextAlignment(.center)
        if !offersSignIn {
          Text("One subscription covers the iPhone app and the website. You can see or cancel it any time under Account.")
            .multilineTextAlignment(.center).foregroundStyle(.secondary)
          Button("Done") { dismiss() }.buttonStyle(.action)
        } else {
          Text("Sign in to use it on the website and on a new phone too. If you hide your email with Apple, sign in with Apple on the website too.")
            .multilineTextAlignment(.center).foregroundStyle(.secondary)
          SignInButtons(access: access)
          Button("Not now") { dismiss() }.frame(minHeight: 44)
          Text("You can sign in, or see and cancel your subscription, any time under Account.")
            .font(.footnote).multilineTextAlignment(.center).foregroundStyle(.secondary)
        }
      }
      .padding(24)
      .frame(maxWidth: 480)
      .frame(maxWidth: .infinity)
    }
    .presentationDetents([.medium, .large])
  }
}
