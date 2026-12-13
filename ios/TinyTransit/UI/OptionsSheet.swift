import SwiftUI

/// The bottom sheet: up to four trip options, each a button that selects its vehicle.
struct OptionsSheet: View {
  let model: AppModel
  let choose: (PlacePicker.Step) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Capsule().fill(Color(red: 0.81, green: 0.83, blue: 0.86)).frame(width: 38, height: 5)
        .frame(maxWidth: .infinity)
        .padding(.bottom, 8)
      Text(title).font(.system(size: 16, weight: .bold)).foregroundStyle(Theme.text)
      if let subtitle {
        Text(subtitle).font(.system(size: 12)).foregroundStyle(Theme.muted).padding(.top, 1)
      }
      content.padding(.top, 6)
    }
    .padding(.horizontal, 14)
    .padding(.top, 8)
    .padding(.bottom, 6)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background {
      UnevenRoundedRectangle(topLeadingRadius: 22, topTrailingRadius: 22)
        .fill(.white)
        .shadow(color: .black.opacity(0.28), radius: 11, y: -6)
        .ignoresSafeArea(edges: .bottom)
    }
  }

  private var title: String {
    guard let o = model.origin else { return "Where are you going?" }
    guard let d = model.dest else { return "From \(o.name)" }
    return "\(o.name) to \(d.name)"
  }

  private var subtitle: String? {
    guard model.origin != nil, model.dest != nil, model.optionsReady else { return nil }
    let n = model.options.count
    return n == 1 ? "1 way right now" : "\(n) ways right now"
  }

  @ViewBuilder private var content: some View {
    if model.origin == nil || model.dest == nil {
      empty(
        "Pick two places on Market Street to see which vehicle to board.",
        action: model.origin == nil ? "Choose places" : "Choose where you are going"
      ) { choose(model.origin == nil ? .from : .to) }
    } else if !model.optionsReady {
      empty(model.store.status == .reconnecting ? "Live data is not reaching the app. It will keep trying." : "Getting live vehicles…")
    } else if model.rows.isEmpty {
      empty("No direct trips from \(model.origin!.name) to \(model.dest!.name) right now.")
    } else {
      VStack(spacing: 2) {
        ForEach(model.rows) { row in
          OptionRowView(
            row: row, selected: row.id == model.selectedTripId, following: model.following && row.option.vehicleId == model.selectedVehicleId,
            tracking: row.id == model.trackingTripId, pick: { model.pick(row.id) },
            track: { row.id == model.trackingTripId ? model.stopTracking() : model.track(row) })
        }
      }
    }
  }

  private func empty(_ text: String, action: String? = nil, perform: @escaping () -> Void = {}) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(text).font(.system(size: 13)).foregroundStyle(Theme.muted)
      if let action {
        Button(action: perform) {
          Text(action).font(.system(size: 14, weight: .semibold)).foregroundStyle(.white)
            .padding(.horizontal, 16).padding(.vertical, 10)
            .background(Theme.blue, in: RoundedRectangle(cornerRadius: 12))
        }
      }
    }
    .padding(.vertical, 6)
  }
}

struct OptionRowView: View {
  let row: OptionRow
  let selected: Bool
  let following: Bool
  let tracking: Bool
  let pick: () -> Void
  let track: () -> Void

  var body: some View {
    let o = row.option
    VStack(spacing: 6) {
      Button(action: pick) {
        HStack(spacing: 10) {
          LineBadge(
            text: badgeLabel(agency: o.agency, line: o.line), background: row.line.flatMap { RGB(hex: $0.color) } ?? .neutral,
            foreground: row.line.flatMap { RGB(hex: $0.textColor) } ?? .white, size: 13)
          VStack(alignment: .leading, spacing: 1) {
            Text(rowTitle(o, row.line)).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(Theme.text)
            Text(whereText).font(.system(size: 11.5)).foregroundStyle(Theme.muted)
          }
          .lineLimit(1)
          Spacer(minLength: 4)
          VStack(alignment: .trailing, spacing: 2) {
            Text("\(row.minutes)").font(.system(size: 17, weight: .heavy)).foregroundStyle(Theme.text)
            Text("min · \(statusText(o.status))").font(.system(size: 10, weight: .semibold)).foregroundStyle(Theme.status(o.status))
          }
          .frame(minWidth: 52, alignment: .trailing)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityIdentifier("option-\(o.tripId)")

      if selected {
        Button(action: track) {
          Label(tracking ? "Stop tracking on Lock Screen" : "Track on Lock Screen", systemImage: tracking ? "xmark.circle" : "lock.iphone")
            .font(.system(size: 13, weight: .semibold))
            .frame(maxWidth: .infinity)
            .padding(.vertical, 7)
            .foregroundStyle(tracking ? Theme.muted : .white)
            .background(tracking ? Color.white : Theme.blue, in: RoundedRectangle(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("track")
      }
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 7)
    .background(selected ? Theme.blueWash : .clear, in: RoundedRectangle(cornerRadius: 12))
    .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(selected ? Theme.blue : .clear, lineWidth: 1.5))
  }

  private var whereText: String {
    // "Following" only when it still fits on one line; the highlighted row already says it.
    selected && following && row.option.status != .assigned && row.whereText.count <= 28 ? "Following · \(row.whereText)" : row.whereText
  }
}
