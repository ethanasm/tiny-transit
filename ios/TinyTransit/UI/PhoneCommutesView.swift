import SwiftUI

/// The saved commute that matters now, over the nearby stops.
struct PhoneCommuteRow: View {
  let line: PhoneCommutes.Line
  let open: () -> Void
  /// Nil while nothing can be started.
  let start: (() -> Void)?

  var body: some View {
    VStack(spacing: 0) {
      SideBySide(spacing: 10, stackedSpacing: 4) {
        Button(action: open) {
          HStack(spacing: 13) {
            Image(systemName: "bookmark").phoneType(19, .semibold).foregroundStyle(PhoneTheme.action).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
              Text(line.title).phoneType(17, .bold, tight: 0.019).foregroundStyle(PhoneTheme.ink)
              Text(line.text).phoneType(14.5).foregroundStyle(PhoneTheme.sub)
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
          }
          .padding(.vertical, 10)
          .frame(maxWidth: .infinity, minHeight: 64, alignment: .leading)
          .contentShape(.rect)
        }
        .buttonStyle(PressScale())
        .disabled(line.press == .none)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(line.spoken)
        .accessibilityAddTraits(line.press == .none ? [] : .isButton)
        .accessibilityIdentifier("phone-commute")
        if let start {
          Button(action: start) {
            Text("Start").phoneType(16, .bold, tight: 0.018).foregroundStyle(PhoneTheme.onAction)
              .padding(.horizontal, 18).frame(minWidth: 74, minHeight: 46).background(PhoneTheme.action, in: Capsule())
          }
          .buttonStyle(PressScale())
          .accessibilityLabel("Start \(line.title)")
          .accessibilityIdentifier("phone-commute-start")
        }
      }
      PhoneTheme.rule.frame(height: 1).padding(.top, 4)
    }
    .padding(.bottom, 8)
  }
}

/// Every saved commute, and the form that saves or changes one. A sheet of its own on the phone, and in place of the home's on an iPad.
struct PhoneCommutesView: View {
  let commutes: PhoneCommutes
  @Bindable var page: PhoneCommutesPage
  let layout: PhoneLayout
  let safe: EdgeInsets
  let use: (Commute) -> Void
  let plan: () -> Void
  let credits: () -> Void
  let close: () -> Void

  @AccessibilityFocusState private var focus: String?

  var body: some View {
    Group {
      if layout.form == .phone { own } else { over }
    }
    // A feed that hasn't answered yet, or an open stop, hasn't read them.
    .task { await commutes.load() }
    .onChange(of: commutes.cleared) { _, _ in close() }
    .onChange(of: page.draft == nil, initial: true) { _, _ in point() }
  }

  /// A moment later, when it is on screen.
  private func point() {
    let target = page.draft == nil ? page.last.flatMap { last in commutes.list.contains { $0.id == last } ? last : nil } ?? "title" : "title"
    Task {
      try? await Task.sleep(for: .milliseconds(200))
      focus = target
    }
  }

  private func back() {
    if !page.back() { close() }
  }

  private var own: some View {
    ScrollView { words.padding(.horizontal, 20).padding(.vertical, 18) }
      .scrollBounceBehavior(.basedOnSize)
      .background(PhoneTheme.paper)
      .foregroundStyle(PhoneTheme.ink)
      .presentationDragIndicator(.visible)
      .presentationCornerRadius(30)
  }

  private var over: some View {
    let side = layout.form == .side
    return PhoneSheet(form: layout.form, onTop: true, top: safe.top, height: layout.commutes, range: nil, dragged: { if !$0 { close() } }, pulls: page.draft == nil) {
      EmptyView()
    } content: {
      words.padding(.top, side ? 4 : 10).padding(.bottom, 14)
    } footer: {
      VStack(spacing: 0) {
        PhoneTheme.rule.frame(height: 1)
        PhoneCredits(all: credits)
      }
      .padding(.bottom, max(8, safe.bottom - 10))
    }
    // The list and the form each start at their top.
    .id(page.draft?.commute.id)
    .frame(width: side ? layout.page : layout.screen.width, height: layout.screen.height, alignment: .bottom)
    .foregroundStyle(PhoneTheme.ink)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("phone-commutes")
    .accessibilityAction(.escape) { back() }
  }

  /// No wider than it reads well.
  private var words: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let draft = page.draft {
        title(draft.was == nil ? "Save commute" : "Edit commute", "Kept on this device until you sign out.", label: "Back", symbol: "chevron.left", press: back)
        PhoneCommuteForm(commutes: commutes, page: page, draft: draft)
      } else {
        title("Saved commutes", "On this device", label: "Close", symbol: "xmark", press: close)
        every
      }
    }
    .frame(maxWidth: 620, alignment: .leading)
    .frame(maxWidth: .infinity)
  }

  private func title(_ title: String, _ under: String, label: String, symbol: String, press: @escaping () -> Void) -> some View {
    HStack(alignment: .top, spacing: 11) {
      VStack(alignment: .leading, spacing: 5) {
        Text(title).phoneType(26.4, .bold, tight: 0.035, as: .title2).accessibilityAddTraits(.isHeader)
          .accessibilityFocused($focus, equals: "title")
        Text(under).phoneType(14.5).foregroundStyle(PhoneTheme.sub)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      PhoneRound(symbol: symbol, label: label, action: press)
    }
    .padding(.bottom, 10)
  }

  @ViewBuilder private var every: some View {
    if commutes.list.isEmpty { Text("Save a trip to see it on Home.").phoneType(16.5).foregroundStyle(PhoneTheme.sub).padding(.vertical, 12) }
    ForEach(commutes.list) { commute in
      PhoneMoreRow(symbol: "bookmark", title: commute.name, under: "\(commute.from.name) → \(commute.to.name)",
                   spoken: "\(commute.name), \(commute.from.name) to \(commute.to.name)") { use(commute) }
      PhoneMoreRow(symbol: "pencil", title: "Edit \(commute.name)") { page.edit(commute) }
        .accessibilityFocused($focus, equals: commute.id)
    }
    PhonePrimary(title: "Plan a trip", action: plan).padding(.top, 10)
  }
}

private struct PhoneCommuteForm: View {
  let commutes: PhoneCommutes
  @Bindable var page: PhoneCommutesPage
  let draft: PhoneCommutesPage.Draft
  @State private var deleting = false

  private var ends: (from: String, to: String) { (draft.commute.from.name, draft.commute.to.name) }

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text("Name").phoneType(14.5, .semibold).foregroundStyle(PhoneTheme.sub).accessibilityHidden(true)
      TextField("Name", text: $page.name)
        .phoneType(16.6).submitLabel(.done).autocorrectionDisabled()
        .padding(.horizontal, 15).frame(minHeight: 52).background(PhoneTheme.card, in: RoundedRectangle(cornerRadius: 15))
        .accessibilityIdentifier("commute-name")
    }
    .padding(.top, 8)
    Text("\(ends.from) → \(ends.to)").phoneType(16.5).foregroundStyle(PhoneTheme.sub).padding(.vertical, 12)
      .accessibilityLabel("\(ends.from) to \(ends.to)")
    if draft.commute.reversed != nil {
      PhoneMoreRow(symbol: "arrow.up.arrow.down", title: "Reverse direction", action: page.reverse)
    }
    PhoneTheme.rule.frame(height: 1)
    Toggle("Prefer no transfers", isOn: $page.direct).modifier(PhoneSwitch())
    PhoneTheme.rule.frame(height: 1)
    Toggle("Leave after \(clockAndHalf(draft.time.timeIntervalSince1970))", isOn: $page.later).modifier(PhoneSwitch())
    if draft.later {
      DatePicker("Time", selection: $page.time, displayedComponents: .hourAndMinute).phoneType(16.5)
        .environment(\.timeZone, PhoneCommutesPage.calendar.timeZone)
        .padding(.bottom, 10)
    }
    if let problem = page.problem {
      Text(words(for: problem)).phoneType(14.5, .semibold).foregroundStyle(PhoneTheme.danger).padding(.vertical, 10)
        .accessibilityIdentifier("commute-problem")
    }
    buttons
  }

  @ViewBuilder private var buttons: some View {
    PhonePrimary(title: "Save commute") { settle { await page.save(in: commutes) } }.disabled(page.saving).padding(.top, 10)
    if let was = draft.was {
      Button { deleting = true } label: {
        Text("Delete commute").phoneType(16.5, .bold, tight: 0.015).foregroundStyle(PhoneTheme.danger)
          .frame(maxWidth: .infinity, minHeight: 52).background(PhoneTheme.card, in: RoundedRectangle(cornerRadius: 16))
      }
      .buttonStyle(PressScale())
      .disabled(page.saving)
      .padding(.top, 12)
      .alert("Delete commute?", isPresented: $deleting) {
        Button("Delete commute", role: .destructive) { settle { await page.delete(in: commutes) } }
        Button("Cancel", role: .cancel) {}
      } message: {
        Text("Remove \(was.name) from this device?")
      }
    }
  }

  private func settle(_ work: @escaping @MainActor () async -> Void) {
    Task {
      await work()
      if let problem = page.problem { AccessibilityNotification.Announcement(words(for: problem)).post() }
    }
  }

  private func words(for problem: Commute.Problem) -> String {
    switch problem {
    case .name: "Give it a name of up to \(Commute.longestName) letters."
    case .place: "These places can’t be saved. Choose them again in Plan a trip."
    case .same: "It starts and ends at the same place."
    case .full: "You have \(Commute.most) saved commutes. Delete one to save another."
    case .changed: "This commute has changed since you opened it. Go back and open it again."
    case .storage: "This device didn’t keep it. Try again."
    }
  }
}

// MARK: - Parts

struct PhoneMoreRow: View {
  let symbol, title: String
  var under: String?
  var spoken: String?
  let action: () -> Void

  var body: some View {
    VStack(spacing: 0) {
      PhoneTheme.rule.frame(height: 1)
      Button(action: action) {
        HStack(spacing: 12) {
          Image(systemName: symbol).phoneType(18, .semibold).foregroundStyle(PhoneTheme.action).frame(width: 24)
          VStack(alignment: .leading, spacing: 3) {
            Text(title).phoneType(16.5, .bold, tight: 0.02)
            if let under { Text(under).phoneType(14.5).foregroundStyle(PhoneTheme.sub) }
          }
          .multilineTextAlignment(.leading)
          .frame(maxWidth: .infinity, alignment: .leading)
          Image(systemName: "chevron.right").font(.system(size: 13, weight: .bold)).foregroundStyle(PhoneTheme.chevron)
        }
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, minHeight: 58)
        .contentShape(.rect)
      }
      .buttonStyle(PressScale())
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(spoken ?? title)
      .accessibilityAddTraits(.isButton)
    }
  }
}

private struct PhonePrimary: View {
  let title: String
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Text(title).phoneType(17, .bold, tight: 0.015).foregroundStyle(PhoneTheme.onAction)
        .frame(maxWidth: .infinity, minHeight: 54).background(PhoneTheme.action, in: RoundedRectangle(cornerRadius: 16))
    }
    .buttonStyle(PressScale())
  }
}

private struct PhoneSwitch: ViewModifier {
  func body(content: Content) -> some View { content.phoneType(16.5, .bold, tight: 0.02).tint(PhoneTheme.live).frame(minHeight: 58) }
}
