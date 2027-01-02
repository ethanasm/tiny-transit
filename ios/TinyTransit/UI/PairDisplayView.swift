import SwiftUI

/// Connects a screen that shows a six-digit code, and lists the connected ones with a way to revoke each.
struct PairDisplayView: View {
  let access: Access
  @State private var desk: DisplayDesk
  @FocusState private var typing: Bool
  @AccessibilityFocusState private var asked: Bool

  init(access: Access) {
    self.access = access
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
          if !desk.displays.isEmpty { connected }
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
    .task(id: access.signedIn) { if access.signedIn { await desk.load() } }
    .refreshable { await desk.load() }
  }

  private var signIn: some View {
    Section {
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
        ProblemNote(note.text).listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
      } else {
        Text(note.text).onChange(of: note, initial: true) { AccessibilityNotification.Announcement(note.text).post() }
      }
    }
  }

  private var entry: some View {
    Section {
      TextField("Six-digit code", text: $desk.code, prompt: Text("000000"))
        .font(.system(.title, design: .rounded, weight: .bold).monospacedDigit())
        .keyboardType(.numberPad)
        .textContentType(.oneTimeCode)
        .focused($typing)
        .frame(minHeight: 44)
        .accessibilityIdentifier("display-code")
      note
      Button("Check code") {
        typing = false
        Task {
          await desk.check()
          asked = desk.waiting != nil
        }
      }
      .disabled(desk.busy)
    } header: {
      Text("Six-digit code")
    } footer: {
      Text("On the display, open tiny-transit.ethanasm.me/?board and choose Show pairing code. Only approve a code you can see on your display.")
    }
  }

  private func confirm(_ waiting: WaitingDisplay) -> some View {
    Section {
      VStack(alignment: .leading, spacing: 4) {
        Text(Display.name(waiting.kind)).font(.rowTitle)
        Text("Code shown \(Display.ago(Date.now.timeIntervalSince1970 - waiting.startedAt))").font(.subheadline).foregroundStyle(.secondary)
      }
      .accessibilityElement(children: .combine)
      .accessibilityFocused($asked)
      note
      Button("Confirm pairing") { Task { await desk.confirm() } }.disabled(desk.busy)
      Button("Decline", role: .cancel) { desk.decline() }.disabled(desk.busy)
    } footer: {
      Text("Share departure times and optional weather only. The display cannot access your account, location or billing.")
    }
  }

  private var connected: some View {
    Section("Your displays") {
      ForEach(desk.displays) { display in
        let lastOn = display.lastOn(now: Date.now.timeIntervalSince1970)
        VStack(alignment: .leading, spacing: 4) {
          Text(display.name).font(.rowTitle)
          Text(lastOn).font(.subheadline).foregroundStyle(.secondary)
          Button("Revoke display", role: .destructive) { Task { await desk.revoke(display) } }
            .buttonStyle(.borderless)
            .foregroundStyle(Theme.danger)
            .frame(minHeight: 44)
            .disabled(desk.busy)
            .accessibilityLabel("Revoke display, \(display.name), \(lastOn)")
        }
      }
    }
  }
}
