import ActivityKit
import SwiftUI
import WidgetKit

/// The trip Live Activity: line badge, headsign, vehicle, and a countdown to the vehicle reaching the
/// boarding stop. The countdown runs on the phone; the app refreshes the prediction while it runs.
struct TripLiveActivity: Widget {
  // Match the transit clock in the app when the device uses another time zone.
  private static let transitZone = TimeZone(identifier: "America/Los_Angeles") ?? .current

  var body: some WidgetConfiguration {
    ActivityConfiguration(for: TripActivityAttributes.self) { context in
      LockScreenView(attributes: context.attributes, state: context.state, stale: context.isStale)
        .environment(\.timeZone, Self.transitZone)
        .activityBackgroundTint(Color(red: 0.97, green: 0.97, blue: 0.98))
        .activitySystemActionForegroundColor(.black)
    } dynamicIsland: { context in
      let a = context.attributes
      let s = context.state
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          VStack(alignment: .leading, spacing: 4) {
            ActivityBadge(attributes: a, step: s.cityStep, size: 15)
            if !s.vehicleText.isEmpty {
              Text(s.vehicleText).font(.caption2.weight(.semibold)).foregroundStyle(.secondary)
            }
          }
          .padding(.leading, 4)
        }
        DynamicIslandExpandedRegion(.trailing, priority: 1) {
          Countdown(to: s.countdown)
            .font(.title2.weight(.bold).monospacedDigit())
            .multilineTextAlignment(.trailing)
            .frame(width: 76, alignment: .trailing)
            .padding(.trailing, 4)
        }
        DynamicIslandExpandedRegion(.center) {
          VStack(spacing: 2) {
            Text(s.cityStep?.title ?? "to \(a.headsign)").font(.headline).lineLimit(1)
            Text(s.cityStep?.detail ?? "Board at \(a.originName)").font(.caption).foregroundStyle(.secondary).lineLimit(1)
          }
        }
        DynamicIslandExpandedRegion(.bottom) {
          HStack {
            if let step = s.cityStep {
              Text("Step \(step.number) of \(step.count)")
              Spacer()
              if context.isStale { Text("Estimate ended") }
              else { Text("Est. arrival \(s.arriveAt, style: .time)") }
            } else {
              Text(s.whereText).lineLimit(1)
              Spacer()
              Text("\(a.destinationName) by \(s.arriveAt, style: .time)").lineLimit(1)
            }
          }
          .font(.caption)
          .foregroundStyle(.secondary)
          .environment(\.timeZone, Self.transitZone)
          .padding(.horizontal, 12)
        }
      } compactLeading: {
        ActivityBadge(attributes: a, step: s.cityStep, size: 11)
      } compactTrailing: {
        Countdown(to: s.countdown)
          .font(.caption.weight(.semibold).monospacedDigit())
          .frame(maxWidth: 44)
      } minimal: {
        ActivityBadge(attributes: a, step: s.cityStep, size: 9)
      }
      .keylineTint((s.cityStep?.background ?? a.badgeColor).color)
    }
  }
}

private struct ActivityBadge: View {
  let attributes: TripActivityAttributes
  let step: TripActivityAttributes.CityStep?
  let size: CGFloat

  var body: some View {
    if let step, step.badge.isEmpty {
      Image(systemName: "figure.walk").font(.system(size: size, weight: .bold)).accessibilityLabel("Walk")
    } else {
      LineBadge(text: step?.badge ?? attributes.displayedBadge, name: step?.title ?? attributes.lineName,
                background: step?.background ?? attributes.badgeColor, foreground: step?.foreground ?? attributes.badgeTextColor, size: size)
    }
  }
}

/// Counts down to `date` on the phone's clock, and holds at zero once it has passed.
struct Countdown: View {
  let to: Date

  var body: some View {
    let now = Date.now
    Text(timerInterval: now...max(now, to), countsDown: true, showsHours: false)
      .lineLimit(1)
      .minimumScaleFactor(0.65)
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
    if let step = state.cityStep {
      HStack(spacing: 12) {
        ActivityBadge(attributes: a, step: step, size: 19)
        VStack(alignment: .leading, spacing: 3) {
          Text("Step \(step.number) of \(step.count)").font(.caption.bold()).foregroundStyle(Self.muted)
          Text(step.title).font(.subheadline.bold()).lineLimit(2)
          Text(step.detail).font(.caption).foregroundStyle(Self.muted).lineLimit(2)
        }
        Spacer(minLength: 0)
        VStack(alignment: .trailing, spacing: 2) {
          if stale { Text("Estimate ended").font(.caption) }
          else {
            Countdown(to: state.arriveAt).font(.title2.bold().monospacedDigit())
              .multilineTextAlignment(.trailing).frame(maxWidth: 104)
            Text("Est. arrival").font(.caption2).foregroundStyle(Self.muted)
            Text(state.arriveAt, style: .time).font(.caption.bold())
          }
        }
      }
      .foregroundStyle(.black)
      .padding(16)
    } else {
      HStack(alignment: .center, spacing: 12) {
        ActivityBadge(attributes: a, step: state.cityStep, size: 17)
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
