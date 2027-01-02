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
        .accessibilityElement(children: .combine)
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

/// Opens the list of saved commutes, or the form with a new one.
struct PhoneCommutesPage: Identifiable {
  let id = UUID()
  var first: Commute?
}

/// Every saved commute, and the form that saves or changes one. A sheet of its own on the phone, and in place of the home's on an iPad.
struct PhoneCommutesView: View {
  let commutes: PhoneCommutes
  /// A new one to save, to begin with.
  let first: Commute?
  let use: (Commute) -> Void
  let plan: () -> Void
  let layout: PhoneLayout
  let safe: EdgeInsets
  let credits: () -> Void
  let close: () -> Void

  @State private var editing: Commute?

  init(commutes: PhoneCommutes, first: Commute? = nil, layout: PhoneLayout, safe: EdgeInsets, use: @escaping (Commute) -> Void,
       plan: @escaping () -> Void, credits: @escaping () -> Void, close: @escaping () -> Void) {
    (self.commutes, self.first, self.layout, self.safe) = (commutes, first, layout, safe)
    (self.use, self.plan, self.credits, self.close) = (use, plan, credits, close)
    _editing = State(initialValue: first)
  }

  var body: some View {
    if layout.form == .phone { own } else { page }
  }

  private var own: some View {
    ScrollView { words.padding(.horizontal, 20).padding(.vertical, 18) }
      .scrollBounceBehavior(.basedOnSize)
      .background(PhoneTheme.paper)
      .foregroundStyle(PhoneTheme.ink)
      .presentationDragIndicator(.visible)
      .presentationCornerRadius(30)
  }

  private var page: some View {
    let side = layout.form == .side
    return PhoneSheet(form: layout.form, onTop: true, top: safe.top, height: layout.commutes, range: nil, dragged: { if !$0 { close() } }) {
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
    .id(editing?.id)
    .frame(width: side ? layout.page : layout.screen.width, height: layout.screen.height, alignment: .bottom)
    .foregroundStyle(PhoneTheme.ink)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("phone-commutes")
    .accessibilityAction(.escape) { if editing == nil { close() } else { leave() } }
  }

  /// No wider than it reads well.
  private var words: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let editing {
        PhoneCommuteForm(commutes: commutes, commute: editing, isNew: !commutes.list.contains { $0.id == editing.id }, leave: leave) { self.editing = nil }
          .id(editing.id)
      } else {
        every
      }
    }
    .frame(maxWidth: 620, alignment: .leading)
    .frame(maxWidth: .infinity)
  }

  /// From a trip's own "Save commute" there is no list to go back to.
  private func leave() {
    if editing?.id == first?.id { close() } else { editing = nil }
  }

  @ViewBuilder private var every: some View {
    PhonePageTitle(title: "Saved commutes", under: "On this device", label: "Close", symbol: "xmark", leave: close)
    if commutes.list.isEmpty { Text("Save a trip to see it on Home.").phoneType(16.5).foregroundStyle(PhoneTheme.sub).padding(.vertical, 12) }
    ForEach(commutes.list) { commute in
      PhoneMoreRow(symbol: "bookmark", title: commute.name, under: "\(commute.from.name) → \(commute.to.name)",
                   spoken: "\(commute.name), \(commute.from.name) to \(commute.to.name)") { use(commute) }
      PhoneMoreRow(symbol: "pencil", title: "Edit \(commute.name)") { editing = commute }
    }
    PhonePrimary(title: "Plan a trip", action: plan).padding(.top, 10)
  }
}

private struct PhoneCommuteForm: View {
  let commutes: PhoneCommutes
  let leave: () -> Void
  let done: () -> Void
  @State private var commute: Commute
  /// As it was opened. Nil for a new one.
  @State private var was: Commute?
  @State private var later: Bool
  @State private var time: Date
  @State private var problem: Commute.Problem?
  @State private var deleting = false
  @FocusState private var naming: Bool

  private static let calendar = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "America/Los_Angeles") ?? .current
    return calendar
  }()

  init(commutes: PhoneCommutes, commute: Commute, isNew: Bool, leave: @escaping () -> Void, done: @escaping () -> Void) {
    (self.commutes, self.leave, self.done) = (commutes, leave, done)
    _commute = State(initialValue: commute)
    _was = State(initialValue: isNew ? nil : commute)
    _later = State(initialValue: commute.after != nil)
    // Without a time of its own, one to begin from: the next full hour.
    let calendar = Self.calendar, minutes = commute.after ?? (calendar.component(.hour, from: .now) + 1) % 24 * 60
    _time = State(initialValue: calendar.date(bySettingHour: minutes / 60, minute: minutes % 60, second: 0, of: .now) ?? .now)
  }

  var body: some View {
    PhonePageTitle(title: was == nil ? "Save commute" : "Edit commute", under: "Kept on this device until you sign out.", label: "Back", symbol: "chevron.left", leave: leave)
    VStack(alignment: .leading, spacing: 6) {
      Text("Name").phoneType(14.5, .semibold).foregroundStyle(PhoneTheme.sub).accessibilityHidden(true)
      TextField("Name", text: $commute.name)
        .phoneType(16.6).focused($naming).submitLabel(.done).autocorrectionDisabled()
        .padding(.horizontal, 15).frame(minHeight: 52).background(PhoneTheme.card, in: RoundedRectangle(cornerRadius: 15))
        .accessibilityIdentifier("commute-name")
    }
    .padding(.top, 8)
    Text("\(commute.from.name) → \(commute.to.name)").phoneType(16.5).foregroundStyle(PhoneTheme.sub).padding(.vertical, 12)
      .accessibilityLabel("\(commute.from.name) to \(commute.to.name)")
    if let back = commute.reversed {
      PhoneMoreRow(symbol: "arrow.up.arrow.down", title: "Reverse direction") {
        commute = back
        problem = nil
      }
    }
    PhoneTheme.rule.frame(height: 1)
    Toggle("Prefer no transfers", isOn: Binding(get: { commute.direct == true }, set: { commute.direct = $0 ? true : nil })).modifier(PhoneSwitch())
    PhoneTheme.rule.frame(height: 1)
    Toggle("Leave after \(clockAndHalf(time.timeIntervalSince1970))", isOn: $later).modifier(PhoneSwitch())
    if later {
      DatePicker("Time", selection: $time, displayedComponents: .hourAndMinute).phoneType(16.5)
        .environment(\.timeZone, Self.calendar.timeZone)
        .padding(.bottom, 10)
    }
    if let problem {
      Text(words(for: problem)).phoneType(14.5, .semibold).foregroundStyle(PhoneTheme.danger).padding(.vertical, 10)
        .accessibilityIdentifier("commute-problem")
    }
    PhonePrimary(title: "Save commute", action: save).padding(.top, 10)
    if was != nil {
      Button { deleting = true } label: {
        Text("Delete commute").phoneType(16.5, .bold, tight: 0.015).foregroundStyle(PhoneTheme.danger)
          .frame(maxWidth: .infinity, minHeight: 52).background(PhoneTheme.card, in: RoundedRectangle(cornerRadius: 16))
      }
      .buttonStyle(PressScale())
      .padding(.top, 12)
      .alert("Delete commute?", isPresented: $deleting) {
        Button("Delete commute", role: .destructive, action: delete)
        Button("Cancel", role: .cancel) {}
      } message: {
        Text("Remove \(commute.name.isEmpty ? "this journey" : commute.name) from this device?")
      }
    }
  }

  private func save() {
    var next = commute
    if next.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { next.name = "My trip" }
    let at = Self.calendar.dateComponents([.hour, .minute], from: time)
    next.after = later ? (at.hour ?? 0) * 60 + (at.minute ?? 0) : nil
    Task {
      problem = await commutes.save(next, was: was)
      say(problem)
      if problem == nil { done() }
    }
  }

  private func delete() {
    guard let was else { return }
    Task {
      problem = await commutes.delete(was)
      say(problem)
      if problem == nil { done() }
    }
  }

  private func say(_ problem: Commute.Problem?) {
    if let problem { AccessibilityNotification.Announcement(words(for: problem)).post() }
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

private struct PhonePageTitle: View {
  let title, under, label, symbol: String
  let leave: () -> Void

  var body: some View {
    HStack(alignment: .top, spacing: 11) {
      VStack(alignment: .leading, spacing: 5) {
        Text(title).phoneType(26.4, .bold, tight: 0.035, as: .title2).accessibilityAddTraits(.isHeader)
        Text(under).phoneType(14.5).foregroundStyle(PhoneTheme.sub)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      PhoneRound(symbol: symbol, label: label, action: leave)
    }
    .padding(.bottom, 10)
  }
}

private struct PhoneMoreRow: View {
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
