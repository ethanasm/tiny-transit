import ActivityKit
import SwiftUI
import WidgetKit

/// The trip Live Activity: line badge, headsign, vehicle, and a countdown to the vehicle reaching the
/// boarding stop. The countdown runs on the phone; the app refreshes the prediction while it runs.
struct TripLiveActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: TripActivityAttributes.self) { context in
      LockScreenView(attributes: context.attributes, state: context.state, stale: context.isStale)
        .activityBackgroundTint(Color(red: 0.97, green: 0.97, blue: 0.98))
        .activitySystemActionForegroundColor(.black)
    } dynamicIsland: { context in
      let a = context.attributes
      let s = context.state
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          VStack(alignment: .leading, spacing: 4) {
            LineBadge(text: a.displayedBadge, name: a.lineName, background: a.badgeColor, foreground: a.badgeTextColor, size: 15)
            if !s.vehicleText.isEmpty {
              Text(s.vehicleText).font(.caption2.weight(.semibold)).foregroundStyle(.secondary)
            }
          }
          .padding(.leading, 4)
        }
        DynamicIslandExpandedRegion(.trailing) {
          Countdown(to: s.boardAt)
            .font(.title2.weight(.bold).monospacedDigit())
            .multilineTextAlignment(.trailing)
            .frame(maxWidth: 96, alignment: .trailing)
            .padding(.trailing, 4)
        }
        DynamicIslandExpandedRegion(.center) {
          VStack(spacing: 2) {
            Text("to \(a.headsign)").font(.headline).lineLimit(1)
            Text("Board at \(a.originName)").font(.caption).foregroundStyle(.secondary).lineLimit(1)
          }
        }
        DynamicIslandExpandedRegion(.bottom) {
          HStack {
            Text(s.whereText).lineLimit(1)
            Spacer()
            Text("\(a.destinationName) by \(s.arriveAt, style: .time)").lineLimit(1)
          }
          .font(.caption)
          .foregroundStyle(.secondary)
          .padding(.horizontal, 12)
        }
      } compactLeading: {
        LineBadge(text: a.displayedBadge, name: a.lineName, background: a.badgeColor, foreground: a.badgeTextColor, size: 11)
      } compactTrailing: {
        Countdown(to: s.boardAt)
          .font(.caption.weight(.semibold).monospacedDigit())
          .frame(maxWidth: 44)
      } minimal: {
        LineBadge(text: a.displayedBadge, name: a.lineName, background: a.badgeColor, foreground: a.badgeTextColor, size: 9)
      }
      .keylineTint(a.badgeColor.color)
    }
  }
}

/// Counts down to `date` on the phone's clock, and holds at zero once it has passed.
struct Countdown: View {
  let to: Date

  var body: some View {
    let now = Date.now
    Text(timerInterval: now...max(now, to), countsDown: true, showsHours: false)
  }
}

struct LockScreenView: View {
  let attributes: TripActivityAttributes
  let state: TripActivityAttributes.ContentState
  let stale: Bool
  /// Dark enough to read on the Lock Screen's glass, where .secondary washes out.
  static let muted = Color(red: 0.24, green: 0.26, blue: 0.31)

  var body: some View {
    let a = attributes
    HStack(alignment: .center, spacing: 12) {
      LineBadge(text: a.displayedBadge, name: a.lineName, background: a.badgeColor, foreground: a.badgeTextColor, size: 17)
      VStack(alignment: .leading, spacing: 2) {
        Text("\(a.lineName) to \(a.headsign)")
          .font(.subheadline.weight(.semibold))
          .lineLimit(1)
        Text(vehicleLine).font(.caption).foregroundStyle(Self.muted).lineLimit(1)
        Text(stale ? "Not updated recently" : state.whereText)
          .font(.caption)
          .foregroundStyle(stale ? Color.orange : Self.muted)
          .lineLimit(1)
      }
      Spacer(minLength: 4)
      VStack(alignment: .trailing, spacing: 0) {
        Countdown(to: state.boardAt)
          .font(.title.weight(.bold).monospacedDigit())
          .multilineTextAlignment(.trailing)
          .frame(maxWidth: 110, alignment: .trailing)
        Text("at \(a.originName)").font(.caption2).foregroundStyle(Self.muted).lineLimit(1)
        Text("\(a.destinationName) \(state.arriveAt, style: .time)").font(.caption2).foregroundStyle(Self.muted).lineLimit(1)
      }
    }
    .foregroundStyle(.black)
    .padding(16)
  }

  private var vehicleLine: String {
    let kind = attributes.vehicleKind
    let vehicle = state.vehicleLabel.isEmpty ? kind.capitalized : "\(kind.capitalized) \(state.vehicleLabel)"
    return "\(vehicle) · \(state.statusLabel)"
  }
}

#Preview("Lock Screen", as: .content, using: TripActivityAttributes.preview) {
  TripLiveActivity()
} contentStates: {
  TripActivityAttributes.ContentState.preview
}

extension TripActivityAttributes {
  static let preview = TripActivityAttributes(
    tripId: "t1", badge: "N", lineName: "N Judah", badgeColor: RGB(hex: "#1f5fb8")!, badgeTextColor: .white,
    headsign: "Ocean Beach", originId: "powell", originName: "Powell", destinationId: "embarcadero", destinationName: "Embarcadero",
    vehicleKind: "train")
}

extension TripActivityAttributes.ContentState {
  static let preview = TripActivityAttributes.ContentState(
    boardAt: .now.addingTimeInterval(130), arriveAt: .now.addingTimeInterval(520), vehicleLabel: "2112", status: "live",
    whereText: "In the tunnel, 120 m away")
}
