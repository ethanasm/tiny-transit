import SwiftUI

struct CityTripBar: View {
  let journey: CityJourney
  let hiddenAgencies: HiddenAgencies
  let search: () -> Void
  let settings: () -> Void
  let swap: (CityJourney.Pair) -> Void
  /// From the preview, to the other options.
  let back: () -> Void
  let end: () -> Void

  var body: some View {
    if let pair = journey.pair {
      HStack(spacing: 6) {
        if journey.phase == .preview {
          Button(action: back) {
            Image(systemName: "chevron.left").frame(width: 44, height: 44)
          }.accessibilityLabel("Back")
        }
        VStack(spacing: 0) {
          endpoint(pair.from.name, side: .from)
          Divider()
          endpoint(pair.to.name, side: .to)
        }
        // One tap leaves the trip from any of its screens, always in this corner.
        if journey.phase == .active {
          Button(action: end) {
            Text("End").font(.headline).foregroundStyle(.white).lineLimit(1)
              .padding(.horizontal, 16).frame(minHeight: 44)
              .background(Theme.end, in: Capsule())
          }
          .buttonStyle(PressScale())
          .accessibilityLabel("End trip")
          .accessibilityIdentifier("city-end")
        } else {
          Button { swap(.init(from: pair.to, to: pair.from)) } label: {
            Image(systemName: "arrow.up.arrow.down").frame(width: 44, height: 44)
          }.accessibilityLabel("Swap starting point and destination")
          Button(action: end) {
            Image(systemName: "xmark").font(.headline).frame(width: 44, height: 44)
          }
          .accessibilityLabel("Close trip")
          .accessibilityIdentifier("city-end")
        }
      }
      .foregroundStyle(Theme.ink)
      .padding(.leading, journey.phase == .preview ? 8 : 16)
      .padding(.trailing, 8)
      .chromeGlass(.rect(cornerRadius: 26))
    } else {
      HStack(spacing: 10) {
        Button(action: search) {
          HStack(spacing: 12) {
            Circle().fill(Theme.blue).frame(width: 30, height: 30)
              .overlay(Circle().fill(Theme.onBlue).frame(width: 11, height: 11))
            VStack(alignment: .leading, spacing: 0) {
              Text("Where to?").font(.system(size: 19, weight: .bold)).foregroundStyle(Theme.ink)
              Text(journey.location.message == nil ? "from My location" : "Choose starting point")
                .font(.system(size: 13.5, weight: .semibold)).foregroundStyle(Theme.subtle)
            }.lineLimit(1).minimumScaleFactor(0.75)
            Spacer(minLength: 0)
            Image(systemName: "magnifyingglass").font(.headline).foregroundStyle(Theme.subtle)
          }
          .padding(.leading, 12).padding(.trailing, 16)
          .frame(minHeight: 60).contentShape(.rect)
        }
        .buttonStyle(PressScale())
        .chromeGlass(.capsule, interactive: true)
        .accessibilityIdentifier("city-where")
        MapSettingsButton(hidden: hiddenAgencies, action: settings)
      }
    }
  }

  private func endpoint(_ name: String, side: PickerStep) -> some View {
    Button { journey.picker = side } label: {
      HStack {
        Image(systemName: side == .from ? "location" : "mappin.and.ellipse")
          .foregroundStyle(side == .from ? Theme.blue : Color.red)
        Text(name).font(.subheadline.bold()).lineLimit(1)
        Spacer(minLength: 0)
      }
      .frame(minHeight: 44).contentShape(.rect)
    }
    .accessibilityLabel((side == .from ? "Starting point, " : "Destination, ") + name)
  }
}
