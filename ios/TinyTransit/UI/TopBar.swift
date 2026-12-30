import SwiftUI

/// The bar over the top of the map, in Liquid Glass. Before a trip it asks "Where to?" from the
/// place in view, with up to three recent places a tap away; with a trip it shows back, the route
/// and swap; while following, a way back to all options and one
/// straight out of the ride. Port of the top bar in web/src/main.ts.
struct TopBar: View {
  let model: AppModel
  let choose: (PickerStep) -> Void
  /// Goes from the place in view to a recent one.
  let go: (SearchPlace) -> Void
  let settings: () -> Void
  @Namespace private var glass

  var body: some View {
    GlassEffectContainer(spacing: 10) {
      switch model.mode {
      case .ask: ask
      case .trip: trip
      case .follow: followBar
      }
    }
    .animation(.spring(response: 0.38, dampingFraction: 0.86), value: model.mode)
  }

  // MARK: - Where to?

  private var ask: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 10) {
        Button { choose(model.here == nil ? .from : .to) } label: {
          HStack(spacing: 12) {
            ZStack {
              Circle().fill(Theme.blue).frame(width: 30, height: 30)
              Circle().fill(Theme.onBlue).frame(width: 11, height: 11)
            }
            VStack(alignment: .leading, spacing: 0) {
              Text("Where to?").font(.system(size: 19, weight: .bold)).foregroundStyle(Theme.ink)
              if let here = model.here {
                Text("from \(here.name)").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(Theme.subtle)
                  .contentTransition(.opacity)
              }
            }
            .lineLimit(1)
            Spacer(minLength: 0)
            Image(systemName: "magnifyingglass").font(.system(size: 16, weight: .semibold)).foregroundStyle(Theme.muted)
          }
          .padding(.leading, 12)
          .padding(.trailing, 16)
          .frame(minHeight: 60)
          .contentShape(.rect)
        }
        .buttonStyle(PressScale())
        .chromeGlass(.rect(cornerRadius: 30), interactive: true)
        .glassEffectID("main", in: glass)
        .accessibilityLabel(model.here.map { "Where to? Leaving from \($0.name)" } ?? "Where to?")
        .accessibilityIdentifier("where")

        MapSettingsButton(hidden: model.hiddenAgencies, size: 48, tint: Theme.subtle, action: settings)
          .glassEffectID("side", in: glass)
      }

      let recents = model.recents.filter { $0.corridor == nil || $0.corridor != model.here?.id }.prefix(3)
      if !recents.isEmpty {
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 8) {
            ForEach(recents) { place in
              Button { go(place) } label: {
                Label(place.name, systemImage: "clock.arrow.circlepath")
                  .font(.system(size: 13.5, weight: .semibold))
                  .foregroundStyle(Theme.text)
                  .labelStyle(RecentLabel())
                  .padding(.horizontal, 14)
                  .frame(height: 36)
                  .contentShape(.capsule)
              }
              .buttonStyle(PressScale())
              .chromeGlass(.capsule, interactive: true)
              .accessibilityLabel("Go to \(place.name)")
            }
          }
          .padding(.vertical, 2)
        }
        .scrollClipDisabled()
        .transition(.opacity.combined(with: .move(edge: .top)))
      }
    }
  }

  // MARK: - A trip

  private var trip: some View {
    HStack(spacing: 10) {
      GlassIconButton(
        systemImage: "chevron.left", label: model.origin.map { "Back to departures from \($0.name)" } ?? "Back", action: model.backToDepartures
      )
      .glassEffectID("side", in: glass)

      Button { choose(.to) } label: {
        HStack(spacing: 8) {
          Text(model.origin?.name ?? "").foregroundStyle(Theme.ink)
          Image(systemName: "arrow.right").font(.system(size: 14, weight: .heavy)).foregroundStyle(Theme.blue)
          Text(model.dest?.name ?? "").foregroundStyle(Theme.ink)
          Spacer(minLength: 0)
        }
        .font(.system(size: 17, weight: .bold))
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .padding(.horizontal, 18)
        .frame(minHeight: 52)
        .contentShape(.rect)
      }
      .buttonStyle(PressScale())
      .chromeGlass(.capsule, interactive: true)
      .glassEffectID("main", in: glass)
      .accessibilityLabel("Change trip, \(model.origin?.name ?? "") to \(model.dest?.name ?? "")")
      .accessibilityIdentifier("route")

      GlassIconButton(systemImage: "arrow.up.arrow.down", tint: Theme.blue, label: "Swap from and to", action: model.swap)
        .glassEffectID("swap", in: glass)
    }
  }

  // MARK: - Following

  private var followBar: some View {
    HStack {
      Button(action: model.leaveFollow) {
        Label("All options", systemImage: "chevron.left")
          .font(.system(size: 16, weight: .bold))
          .foregroundStyle(Theme.ink)
          .padding(.horizontal, 18)
          .frame(minHeight: 48)
          .contentShape(.capsule)
      }
      .buttonStyle(PressScale())
      .chromeGlass(.capsule, interactive: true)
      .glassEffectID("main", in: glass)
      .accessibilityIdentifier("all-options")
      Spacer()
      GlassIconButton(systemImage: "xmark", label: "End ride", action: model.endRide)
        .glassEffectID("side", in: glass)
        .accessibilityIdentifier("end-ride")
    }
  }
}

private struct RecentLabel: LabelStyle {
  func makeBody(configuration: Configuration) -> some View {
    HStack(spacing: 6) {
      configuration.icon.font(.system(size: 12, weight: .bold)).foregroundStyle(Theme.muted)
      configuration.title
    }
  }
}

/// "Recorded data", "Reconnecting…": a small glass pill under the top bar.
struct StatusPill: View {
  let text: String

  var body: some View {
    Text(text)
      .font(.system(size: 12, weight: .bold))
      .foregroundStyle(Theme.text)
      .padding(.horizontal, 12)
      .padding(.vertical, 6)
      .chromeGlass(.capsule)
      .accessibilityAddTraits(.updatesFrequently)
  }

  @MainActor
  static func text(_ model: AppModel) -> String? {
    let store = model.store
    if store.status == .reconnecting { return "Reconnecting…" }
    let s = store.snapshot.stale
    let muni = s.muni && !model.hiddenAgencies.contains(.muni)
    let bart = s.bart && !model.hiddenAgencies.contains(.bart)
    if muni && bart { return "Muni and BART data are behind" }
    if muni { return "Muni data is behind" }
    if bart { return "BART data is behind" }
    if let f = model.fixture { return f == .recorded ? "Recorded data" : "Sample data" }
    return nil
  }
}
