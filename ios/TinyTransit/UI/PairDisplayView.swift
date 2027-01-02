import SwiftUI

/// Connects a screen that shows a six-digit code, and lists the connected ones with a way to revoke each.
struct PairDisplayView: View {
  let access: Access
  /// On its own sheet, where nothing leads back.
  let closes: Bool
  @Environment(\.dismiss) private var dismiss
  @State private var desk: DisplayDesk
  @FocusState private var typing: Bool
  private enum Spot { case code, asked, note }
  @AccessibilityFocusState private var spot: Spot?

  init(access: Access, closes: Bool = false) {
    (self.access, self.closes) = (access, closes)
    _desk = State(initialValue: DisplayDesk(access: access))
  }

  var body: some View {
    Form {
      Group {
        if !access.signedIn {
          signIn
        } else if let waiting = desk.waiting {
          confirm(waiting)
        } else {
          entry
          if desk.unlisted { Text("Couldn’t load your displays. Pull down to try again.") } else if !desk.displays.isEmpty { connected }
        }
      }
      .listRowBackground(Theme.sunken)
    }
    .tint(Theme.ink)
    .foregroundStyle(Theme.ink)
    .scrollContentBackground(.hidden)
    .background(Theme.surface)
    .navigationTitle(desk.waiting == nil ? "Pair a display" : "Connect this display?")
    .navigationBarTitleDisplayMode(.inline)
    // Leaving now would hide whether it was connected.
    .navigationBarBackButtonHidden(desk.busy)
    .interactiveDismissDisabled(desk.busy)
    .toolbar {
      if closes { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() }.disabled(desk.busy) } }
    }
    .task(id: access.signedIn ? access.account?.id ?? "" : nil) { await desk.follow(access.signedIn ? access.account?.id ?? "" : nil) }
    // A new display is listed once it has fetched its key, which takes it up to 15 seconds.
    .task(id: desk.note) {
      guard desk.note?.failed == false else { return }
      try? await Task.sleep(for: .seconds(20))
      if !Task.isCancelled { await desk.load() }
    }
    .onChange(of: desk.waiting?.id) { _, id in
      // A moment later, when it is on screen.
      Task {
        try? await Task.sleep(for: .milliseconds(200))
        spot = id != nil ? .asked : desk.note == nil ? .code : .note
      }
    }
    .refreshable { await desk.load() }
  }

  private var signIn: some View {
    Section {
      note
      SignInButtons(access: access).listRowSeparator(.hidden)
    } header: {
      Text("Sign in")
    } footer: {
      Text("Your account connects the display.")
    }
  }

  @ViewBuilder private var note: some View {
    if let note = desk.note {
      if note.failed {
        ProblemNote(note.text).accessibilityElement(children: .combine).accessibilityFocused($spot, equals: .note).listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
      } else {
        Text(note.text).accessibilityFocused($spot, equals: .note)
          .onChange(of: note, initial: true) { AccessibilityNotification.Announcement(note.text).post() }
      }
    }
  }

  @ViewBuilder private var entry: some View {
    Section {
      TextField("Six-digit code", text: $desk.code, prompt: Text("000000"))
        .font(.system(.title, design: .rounded, weight: .bold).monospacedDigit())
        .keyboardType(.asciiCapableNumberPad)
        .focused($typing)
        .frame(minHeight: 44)
        .accessibilityFocused($spot, equals: .code)
        .accessibilityIdentifier("display-code")
      note
    } header: {
      Text("Six-digit code")
    }
    Section {
      Button(desk.work == .check ? "Checking…" : "Check code") {
        typing = false
        Task { await desk.check() }
      }
      .buttonStyle(.action)
      .modifier(ButtonRow())
      .disabled(desk.busy)
    } footer: {
      Text("On the display, open tiny-transit.ethanasm.me/?board and choose Show pairing code. Only approve a code you can see on your display.")
    }
  }

  @ViewBuilder private func confirm(_ waiting: WaitingDisplay) -> some View {
    Section {
      VStack(alignment: .leading, spacing: 4) {
        Text(Display.name(waiting.kind)).font(.rowTitle)
        TimelineView(.periodic(from: .now, by: 5)) { tick in
          Text("Code shown \(Display.ago(tick.date.timeIntervalSince1970 - waiting.startedAt))").font(.subheadline).foregroundStyle(.secondary)
        }
      }
      .accessibilityElement(children: .combine)
      .accessibilityFocused($spot, equals: .asked)
      note
    }
    Section {
      Button(desk.work == .confirm ? "Connecting…" : "Confirm pairing") { Task { await desk.confirm() } }.buttonStyle(.action).modifier(ButtonRow()).disabled(desk.busy)
      Button("Decline", role: .cancel) { desk.decline() }.buttonStyle(.quiet).modifier(ButtonRow()).disabled(desk.busy)
    } footer: {
      Text("Share departure times and optional weather only. The display cannot access your account, location or billing.")
    }
  }

  private var connected: some View {
    Section("Your displays") {
      ForEach(desk.displays) { display in
        TimelineView(.periodic(from: .now, by: 5)) { tick in row(display, lastOn: display.lastOn(now: tick.date.timeIntervalSince1970)) }
      }
    }
  }

  private func row(_ display: Display, lastOn: String) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(display.name).font(.rowTitle)
      Text(lastOn).font(.subheadline).foregroundStyle(.secondary)
      Button(desk.work == .revoke(display.id) ? "Revoking…" : "Revoke display", role: .destructive) { Task { await desk.revoke(display) } }
        .buttonStyle(.borderless)
        .foregroundStyle(Theme.danger)
        .frame(minHeight: 44)
        .disabled(desk.busy)
        .accessibilityLabel("Revoke display, \(display.name), \(lastOn)")
    }
  }
}

/// A full-width button under the rows of a form, off their background.
private struct ButtonRow: ViewModifier {
  func body(content: Content) -> some View {
    content.listRowInsets(EdgeInsets(top: 10, leading: 0, bottom: 0, trailing: 0)).listRowBackground(Color.clear).listRowSeparator(.hidden)
  }
}
