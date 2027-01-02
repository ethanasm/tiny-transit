// The departures widget's look, which the app's preview has too. The design is Codex's release v1, approved 2027-01-02.
import SwiftUI
import WidgetKit

/// What the widget is about at one moment.
enum DeparturesContent: Sendable, Equatable {
  /// Nothing is chosen, or it was removed in the app.
  case noStop
  /// Nobody is signed in or subscribed here.
  case locked
  /// Never reached the server for this one.
  case unreachable(WidgetStop)
  case moment(WidgetStop, StopMoment)
}

/// The words on a stop's face.
struct DepartureWords: Sendable, Equatable {
  let badge: StopBadge?
  let title: String
  /// "~7 min", "10:07 AM", or a dash when nothing can be said.
  let time: String
  let detail: String
  let spoken: String

  init(_ stop: WidgetStop, _ moment: StopMoment?) {
    title = stop.title
    guard let moment, moment.age != .expired else {
      badge = Self.badge(stop, nil)
      time = "—"
      detail = ["Live times unavailable", moment.map { "Updated " + Self.clock($0.updated) }].compactMap { $0 }.joined(separator: " · ")
      spoken = [title, detail].joined(separator: ", ")
      return
    }
    let seconds = moment.date.timeIntervalSince(moment.updated)
    let age = moment.age == .old ? "Updated " + Self.clock(moment.updated) : seconds < 60 ? "Just now" : "\(Int(seconds / 60)) min ago"
    guard let line = moment.lines.first, let first = line.departures.first else {
      badge = Self.badge(stop, nil)
      time = "—"
      detail = "No departures listed · " + age
      spoken = [title, detail].joined(separator: ", ")
      return
    }
    badge = Self.badge(stop, line.line)
    time = Self.text(first)
    let next = line.departures.dropFirst().first
    let then = first.scheduled ? "Scheduled" : next.map { "Then " + Self.text($0).replacingOccurrences(of: "Now", with: "now") }
    // Its agency had stopped reporting, however new the answer is.
    let late = moment.age == .current && first.minutes == nil && !first.scheduled ? "Reports are behind" : nil
    detail = [line.destination, then, late ?? age].compactMap { $0 }.joined(separator: " · ")
    let after = next.map { ", then " + Self.spoken($0) } ?? ""
    spoken = "\(title), \(line.line) to \(line.destination), \(Self.spoken(first))\(after), \(late ?? age)"
  }

  private static func badge(_ stop: WidgetStop, _ line: String?) -> StopBadge? { (line ?? stop.lines?.first).flatMap { stop.badges?[$0] } }

  private static func text(_ d: StopMoment.Departure) -> String {
    let about = d.live || d.scheduled ? "" : "~"
    // The timetable's are clock times on every screen.
    guard let minutes = d.minutes, !d.scheduled else { return clock(d.at) }
    return minutes == 0 ? "Now" : "\(about)\(minutes) min"
  }

  private static func spoken(_ d: StopMoment.Departure) -> String {
    guard let minutes = d.minutes, !d.scheduled else { return (d.scheduled ? "scheduled at " : "expected at ") + clock(d.at) }
    return minutes == 0 ? "now" : "\(d.live ? "" : "about ")\(minutes) \(minutes == 1 ? "minute" : "minutes")"
  }

  /// In San Francisco, wherever the phone is.
  static func clock(_ date: Date) -> String {
    let format = DateFormatter()
    format.locale = Locale(identifier: "en_US_POSIX")
    format.timeZone = TimeZone(identifier: "America/Los_Angeles")
    format.dateFormat = "h:mm a"
    return format.string(from: date)
  }
}

struct DeparturesFace: View {
  let content: DeparturesContent
  let small: Bool
  /// The iPhone is locked, and the rider wants nothing of theirs on it.
  let hidden: Bool

  static let paper = Color(red: 0x0d / 255, green: 0x18 / 255, blue: 0x2d / 255)
  private static let second = Color(red: 0xbf / 255, green: 0xcc / 255, blue: 0xdb / 255)

  var body: some View {
    Group {
      if hidden {
        words("Unlock to view this trip")
      } else {
        switch content {
        case .noStop: words("Choose a favorite")
        case .locked: words("Sign in to see departures")
        case .unreachable(let stop): departures(DepartureWords(stop, nil))
        case .moment(let stop, let moment): departures(DepartureWords(stop, moment))
        }
      }
    }
    .foregroundStyle(.white)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    // Larger words don't fit a widget, which can't scroll.
    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
  }

  private func words(_ text: String) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text("Tiny Transit").font(.title2.bold())
      Text(text).font(.subheadline).foregroundStyle(Self.second)
    }
    .accessibilityElement(children: .combine)
  }

  private func departures(_ words: DepartureWords) -> some View {
    VStack(alignment: .leading, spacing: small ? 8 : 12) {
      if small {
        HStack(spacing: 6) {
          badge(words)
          Spacer(minLength: 0)
          time(words)
        }
        title(words).lineLimit(2)
      } else {
        HStack(spacing: 10) {
          badge(words)
          title(words).lineLimit(2).frame(maxWidth: .infinity, alignment: .leading)
          time(words).fixedSize().layoutPriority(1)
        }
      }
      Text(words.detail).font(.subheadline).foregroundStyle(Self.second).lineLimit(3).minimumScaleFactor(0.8)
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(words.spoken)
  }

  @ViewBuilder private func badge(_ words: DepartureWords) -> some View {
    if let badge = words.badge { FaceBadge(badge: badge) }
  }

  private func title(_ words: DepartureWords) -> some View { Text(words.title).font(.headline).minimumScaleFactor(0.8) }

  private func time(_ words: DepartureWords) -> some View {
    Text(words.time).font(.title2.bold()).monospacedDigit().lineLimit(1).minimumScaleFactor(0.6)
  }
}

/// A line's badge, from what was saved with the stop.
struct FaceBadge: View {
  let badge: StopBadge
  @Environment(\.widgetRenderingMode) private var mode
  @ScaledMetric(relativeTo: .headline) private var height: CGFloat = 36

  var body: some View {
    let kind = BadgeShape(badge.text), shape = BadgeOutline(badge.text, wide: height * 0.28)
    let text = Text(badge.text).font(.system(size: height * (badge.text.count > 2 ? 0.42 : 0.5), weight: .heavy))
      .lineLimit(1).minimumScaleFactor(0.6)
      .padding(.horizontal, 4)
      .frame(width: kind.long ? height * 1.2 : height, height: height)
    // A tinted Home Screen turns every color into one, which would hide the letter in its badge.
    if mode == .fullColor {
      text.foregroundStyle((RGB(hex: badge.textColor) ?? .white).color).background((RGB(hex: badge.color) ?? .neutral).color, in: shape)
    } else {
      text.overlay(shape.strokeBorder(.white, lineWidth: 2))
    }
  }
}
