import ActivityKit
import SwiftUI
import WidgetKit

/// The trip Live Activity: what to do next and a countdown to it, first of all to being at the
/// station. The countdown runs on the phone; the app refreshes the prediction while it is open,
/// and the Worker can while the phone is locked (ActivityPush.swift).
struct TripLiveActivity: Widget {
  // Match the transit clock in the app when the device uses another time zone.
  private static let transitZone = TimeZone(identifier: "America/Los_Angeles") ?? .current

  var body: some WidgetConfiguration {
    ActivityConfiguration(for: TripActivityAttributes.self) { context in
      LockScreenView(attributes: context.attributes, state: context.state.ending(at: context.attributes.destinationName), stale: context.isStale)
        .environment(\.timeZone, Self.transitZone)
        .activityBackgroundTint(Color(red: 0.97, green: 0.97, blue: 0.98))
        .activitySystemActionForegroundColor(.black)
    } dynamicIsland: { context in
      let a = context.attributes
      let s = context.state.ending(at: a.destinationName)
      let stage = s.stage(stale: context.isStale)
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          VStack(alignment: .leading, spacing: 4) {
            ActivityBadge(attributes: a, stage: stage, size: 15)
            if !s.vehicleText.isEmpty {
              Text(s.vehicleText).font(.caption2.weight(.semibold)).foregroundStyle(.secondary)
            }
          }
          .padding(.leading, 4)
        }
        DynamicIslandExpandedRegion(.trailing, priority: 1) {
          VStack(alignment: .trailing, spacing: 0) {
            Countdown(to: stage?.until ?? s.rideUntil(stale: context.isStale))
              .font(.title2.weight(.bold).monospacedDigit())
              .multilineTextAlignment(.trailing)
            if let stage { Text(stage.unit).font(.caption2).foregroundStyle(.secondary).lineLimit(1) }
          }
          .frame(width: 76, alignment: .trailing)
          .padding(.trailing, 4)
        }
        DynamicIslandExpandedRegion(.center) {
          VStack(spacing: 2) {
            Text(stage?.title ?? "to \(a.headsign)").font(.headline).lineLimit(1).minimumScaleFactor(0.75)
            Text(stage.map { "\($0.kicker) · \($0.detail)" } ?? (s.aboard(stale: context.isStale) ? "Get off at \(a.destinationName)" : "Board at \(a.originName)"))
              .font(.caption).foregroundStyle(.secondary).lineLimit(1)
          }
        }
        DynamicIslandExpandedRegion(.bottom) {
          HStack {
            if let city = s.city {
              Text(context.isStale ? "" : city.later)
              Spacer()
              Text("\(city.arrival) \(s.arriveAt, style: .time)").lineLimit(1)
            } else {
              Text(s.aboard(stale: context.isStale) ? "" : s.whereText).lineLimit(1)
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
        ActivityBadge(attributes: a, stage: stage, size: 11)
      } compactTrailing: {
        Countdown(to: stage?.until ?? s.rideUntil(stale: context.isStale))
          .font(.caption.weight(.semibold).monospacedDigit())
          .frame(maxWidth: 44)
      } minimal: {
        ActivityBadge(attributes: a, stage: stage, size: 9)
      }
      .keylineTint((stage?.background ?? a.badgeColor).color)
    }
  }
}

private extension TripActivityAttributes.ContentState {
  /// It first turns stale as the train leaves.
  func aboard(stale: Bool) -> Bool { stale || boarded() }

  /// What a Market Street ride counts down to: its boarding, then where to get off.
  func rideUntil(stale: Bool) -> Date { aboard(stale: stale) ? arriveAt : boardAt }
}

private extension TripActivityAttributes.CityTrip {
  var arrival: String { destination.isEmpty ? "Arrive" : destination }
}

private struct ActivityBadge: View {
  let attributes: TripActivityAttributes
  let stage: TripActivityAttributes.CityStage?
  let size: CGFloat

  var body: some View {
    if let stage, stage.badge.isEmpty {
      Image(systemName: "figure.walk").font(.system(size: size, weight: .bold)).accessibilityLabel("Walk")
    } else {
      LineBadge(text: stage?.badge ?? attributes.displayedBadge, name: stage?.title ?? attributes.lineName,
                background: stage?.background ?? attributes.badgeColor, foreground: stage?.foreground ?? attributes.badgeTextColor, size: size)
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

/// The trip's legs to scale: those behind the rider filled, the one they are on in its line's colour.
struct LegBar: View {
  let legs: [Int]
  let leg: Int
  let tint: Color

  var body: some View {
    GeometryReader { geo in
      let room = geo.size.width - CGFloat(max(0, legs.count - 1)) * 3
      let total = CGFloat(max(1, legs.reduce(0, +)))
      HStack(spacing: 3) {
        ForEach(legs.indices, id: \.self) { i in
          Capsule()
            .fill(i < leg ? LockScreenView.muted : i == leg ? tint : Color.black.opacity(0.14))
            .frame(width: max(0, room * CGFloat(legs[i]) / total))
        }
      }
    }
    .frame(height: 5)
    .accessibilityHidden(true)
  }
}

struct LockScreenView: View {
  let attributes: TripActivityAttributes
  let state: TripActivityAttributes.ContentState
  let stale: Bool
  @Environment(\.dynamicTypeSize) private var typeSize
  /// Dark enough to read on the Lock Screen's glass, where .secondary washes out.
  static let muted = Color(red: 0.24, green: 0.26, blue: 0.31)

  var body: some View {
    let a = attributes
    if let city = state.city, let stage = state.stage(stale: stale) {
      VStack(spacing: 7) {
        HStack(spacing: 12) {
          ActivityBadge(attributes: a, stage: stage, size: 19)
          VStack(alignment: .leading, spacing: 2) {
            Text(stage.kicker).font(.caption.bold()).foregroundStyle(Self.muted).lineLimit(1)
            Text(stage.title).font(.headline).lineLimit(typeSize > .large ? 1 : 2).minimumScaleFactor(0.65)
            Text(stage.detail).font(.caption).foregroundStyle(Self.muted).lineLimit(1)
          }
          Spacer(minLength: 0)
          VStack(alignment: .trailing, spacing: 0) {
            Countdown(to: stage.until).font(.title.bold().monospacedDigit()).multilineTextAlignment(.trailing)
            Text(stage.unit).font(.caption2).foregroundStyle(Self.muted)
          }
          .frame(maxWidth: 104, alignment: .trailing)
        }
        LegBar(legs: city.legs, leg: stage.leg, tint: stage.background.color)
        // Said from the start, since the system may be slow to redraw this at the next stage.
        if !stale, let next = city.next, !next.badge.isEmpty {
          Text("\(next.title) at \(next.until, style: .time)")
            .font(.caption.bold()).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
        }
        HStack {
          Text(stale ? "" : city.later)
          Spacer()
          Text("\(city.arrival) \(state.arriveAt, style: .time)")
        }
        .font(.caption).foregroundStyle(Self.muted).lineLimit(1)
      }
      .foregroundStyle(.black)
      .padding(.horizontal, 16)
      // iOS cuts the view off at 160 points, which larger text or a second title line would pass.
      .padding(.vertical, 12)
      .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    } else {
      HStack(alignment: .center, spacing: 12) {
        ActivityBadge(attributes: a, stage: nil, size: 17)
        VStack(alignment: .leading, spacing: 2) {
          Text("\(a.lineName) to \(a.headsign)")
            .font(.subheadline.weight(.semibold))
            .lineLimit(1)
          Text(vehicleLine).font(.caption).foregroundStyle(Self.muted).lineLimit(1)
          let old = stale && state.arriveAt <= .now
          Text(old ? "Not updated recently" : state.aboard(stale: stale) ? "Get off at \(a.destinationName)" : state.whereText)
            .font(.caption)
            .foregroundStyle(old ? Color.orange : Self.muted)
            .lineLimit(1)
        }
        Spacer(minLength: 4)
        VStack(alignment: .trailing, spacing: 0) {
          Countdown(to: state.rideUntil(stale: stale))
            .font(.title.weight(.bold).monospacedDigit())
            .multilineTextAlignment(.trailing)
            .frame(maxWidth: 110, alignment: .trailing)
          Text(state.aboard(stale: stale) ? "to \(a.destinationName)" : "at \(a.originName)").font(.caption2).foregroundStyle(Self.muted).lineLimit(1)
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
