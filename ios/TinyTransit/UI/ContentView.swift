import SwiftUI

struct ContentView: View {
  @Bindable var model: AppModel
  @State private var picking: PlacePicker.Step?
  @State private var showSettings = false
  @State private var showCredits = false
  @State private var topInset = 0.0
  @State private var sheetTop = 0.0
  @State private var screenHeight = 0.0
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    ZStack {
      if let scene = model.scene {
        MapView(scene: scene)
          .ignoresSafeArea()
      } else {
        Color(red: 0x3b / 255, green: 0x3f / 255, blue: 0x47 / 255).ignoresSafeArea()
        if let error = model.setupError {
          Text(error).foregroundStyle(.white)
        } else {
          ProgressView().tint(.white)
        }
      }
    }
    // Laid out inside the top bar and sheet insets, so it rides just above whichever panel is open.
    .overlay(alignment: .bottomLeading) {
      if model.scene != nil {
        CreditsLine { showCredits = true }
          .padding(.leading, 14)
          .padding(.bottom, 8)
      }
    }
    .onGeometryChange(for: Double.self) { $0.frame(in: .global).height + $0.safeAreaInsets.top + $0.safeAreaInsets.bottom } action: {
      screenHeight = $0
    }
    .safeAreaInset(edge: .top) {
      TopBar(model: model, choose: { picking = $0 }, settings: { showSettings = true })
        .padding(.horizontal, 14)
        .padding(.top, 4)
        .onGeometryChange(for: Double.self) { $0.frame(in: .global).maxY } action: { topInset = $0 }
    }
    .safeAreaInset(edge: .bottom, spacing: 0) {
      // A tapped vehicle's card takes the sheet's place while it is open.
      Group {
        if let card = model.card {
          VehicleCard(
            card: card, close: { model.closeCard() }, follow: { model.toggleFollow() }, rideTo: { model.rideTo($0) },
            yours: { model.showYours($0) }
          )
          .id(card.vehicleId)
          .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
        } else {
          OptionsSheet(model: model, choose: { picking = $0 })
            // While a card slides in, the outgoing sheet must not take taps meant for the card.
            .allowsHitTesting(model.card == nil)
            .transition(.opacity)
        }
      }
      .animation(reduceMotion ? .easeOut(duration: 0.15) : .spring(response: 0.36, dampingFraction: 0.82), value: model.card?.vehicleId)
      .onGeometryChange(for: Double.self) { $0.frame(in: .global).minY } action: { sheetTop = $0 }
    }
    .onChange(of: [topInset, sheetTop, screenHeight], initial: true) { _, _ in pushInsets() }
    .onChange(of: model.scene == nil) { _, _ in pushInsets() }
    // Work out the options as soon as a snapshot lands, not at the next refresh tick.
    .onChange(of: model.store.revision) { _, _ in model.refresh() }
    .sheet(item: $picking) { step in
      PlacePicker(model: model, step: step)
    }
    .sheet(isPresented: $showSettings) {
      SettingsView { model.reconfigure() }
    }
    .sheet(isPresented: $showCredits) {
      CreditsSheet()
    }
  }

  /// The top bar and the sheet cover the map: it may slide under them, and "the middle" means the
  /// middle of what they leave open.
  private func pushInsets() {
    guard screenHeight > 0, sheetTop > 0 else { return }
    model.scene?.setInsets(top: topInset, bottom: max(0, screenHeight - sheetTop))
  }
}

struct TopBar: View {
  let model: AppModel
  let choose: (PlacePicker.Step) -> Void
  let settings: () -> Void

  var body: some View {
    VStack(alignment: .trailing, spacing: 8) {
      HStack(spacing: 8) {
        Button { choose(.from) } label: {
          Text(model.origin?.name ?? "Choose start")
            .foregroundStyle(model.origin == nil ? Theme.muted : Theme.text)
            .lineLimit(1)
        }
        .accessibilityIdentifier("from")
        Image(systemName: "arrow.right").foregroundStyle(Theme.blue).font(.subheadline.weight(.bold))
        Button { choose(.to) } label: {
          Text(model.dest?.name ?? "Where to?")
            .foregroundStyle(model.dest == nil ? Theme.muted : Theme.text)
            .lineLimit(1)
        }
        .accessibilityIdentifier("to")
        Spacer(minLength: 4)
        Button(action: settings) {
          Image(systemName: "gearshape").foregroundStyle(Theme.muted)
        }
        .accessibilityLabel("Settings")
      }
      .font(.system(size: 15, weight: .semibold))
      .padding(.horizontal, 14)
      .padding(.vertical, 11)
      .background(Theme.surface.opacity(0.96), in: RoundedRectangle(cornerRadius: 16))
      .shadow(color: .black.opacity(0.25), radius: 7, y: 4)

      if let note = statusNote {
        Text(note)
          .font(.system(size: 11, weight: .semibold))
          .foregroundStyle(.white)
          .padding(.horizontal, 10)
          .padding(.vertical, 4)
          .background(.black.opacity(0.78), in: Capsule())
      }
    }
  }

  private var statusNote: String? {
    let store = model.store
    if store.status == .reconnecting { return "Reconnecting…" }
    let s = store.snapshot.stale
    if s.muni && s.bart { return "Muni and BART data are behind" }
    if s.muni { return "Muni data is behind" }
    if s.bart { return "BART data is behind" }
    if let f = model.fixture { return f == .recorded ? "Recorded data" : "Sample data" }
    return nil
  }
}
