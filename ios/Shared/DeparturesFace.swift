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
  /// How old that is, or that there is something wrong with it.
  let age: String?
  let spoken: String

  init(_ stop: WidgetStop, _ moment: StopMoment?) {
    title = stop.title
    guard let moment, moment.age != .expired else {
      badge = Self.badge(stop, nil)
      time = "—"
      detail = "Live times unavailable"
      age = moment.map { "Updated " + Self.clock($0.updated) }
      spoken = [title, detail, age].compactMap { $0 }.joined(separator: ", ")
      return
    }
    let seconds = moment.date.timeIntervalSince(moment.updated)
    let since = moment.age == .old ? "Updated " + Self.clock(moment.updated) : seconds < 60 ? "Just now" : "\(Int(seconds / 60)) min ago"
    guard let line = moment.lines.first, let first = line.departures.first else {
      badge = Self.badge(stop, nil)
      time = "—"
      // The app may still have a bus from the timetable, which the widget doesn't.
      detail = "No live departures"
      age = since
      spoken = [title, detail, since].joined(separator: ", ")
      return
    }
    badge = Self.badge(stop, line.line)
    time = Self.text(first)
    // The next one the same way, also when it is signed for somewhere else.
    let rest = moment.lines.enumerated().flatMap { i, line in line.departures.dropFirst(i == 0 ? 1 : 0).map { (line: line, departure: $0) } }
    let next = rest.min { $0.departure.at < $1.departure.at }
    let other = next.flatMap { next -> String? in
      if next.line.line != line.line { return "\(next.line.line) to \(next.line.destination)" }
      return next.line.destination == line.destination ? nil : "to \(next.line.destination)"
    }
    let then = next.map { next in
      ["Then", Self.text(next.departure).replacingOccurrences(of: "Now", with: "now"), next.departure.scheduled && !first.scheduled ? "scheduled" : nil, other]
        .compactMap { $0 }.joined(separator: " ")
    }
    // Its agency had stopped reporting, however new the answer is.
    let late = moment.age == .current && first.minutes == nil && !first.scheduled ? "Reports are behind" : nil
    detail = [line.destination, first.scheduled ? "Scheduled" : then].compactMap { $0 }.joined(separator: " · ")
    age = late ?? since
    let after = next.map { ", then " + [Self.spoken($0.departure), other].compactMap { $0 }.joined(separator: " ") } ?? ""
    spoken = "\(title), \(line.line) to \(line.destination), \(Self.spoken(first))\(after), \(late ?? since)"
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
  /// Whether iOS should treat what it says as the rider's own.
  var sensitive = false

  static let paper = Color(red: 0x0d / 255, green: 0x18 / 255, blue: 0x2d / 255)
  private static let second = Color(red: 0xbf / 255, green: 0xcc / 255, blue: 0xdb / 255)

  var body: some View {
    Group {
      if hidden {
        words("Unlock to view this trip")
      } else {
        switch content {
        case .noStop: words("Choose a favorite")
        case .locked: words("Open Tiny Transit to see departures")
        case .unreachable(let stop): departures(DepartureWords(stop, nil)).privacySensitive(sensitive)
        case .moment(let stop, let moment): departures(DepartureWords(stop, moment)).privacySensitive(sensitive)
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
    Group {
      if small {
        // A long name or large words leave out lines, but never how old the times are.
        ViewThatFits(in: .vertical) {
          card(words, title: 2, apart: true)
          card(words, title: 1, apart: true)
          card(words, title: 1, apart: false)
        }
      } else {
        wide(words)
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(words.spoken)
  }

  private func card(_ words: DepartureWords, title lines: Int, apart: Bool) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      HStack(spacing: 6) {
        if let badge = words.badge { FaceBadge(badge: badge, small: true) }
        Spacer(minLength: 0)
        time(words)
      }
      title(words, .subheadline.bold()).lineLimit(lines).padding(.top, 2)
      // Where it goes and the one after it each have a line, if there is room.
      let details = apart ? words.detail.components(separatedBy: " · ") : [words.detail]
      ForEach(details + [words.age].compactMap { $0 }, id: \.self) {
        Text($0).font(.footnote).foregroundStyle(Self.second).lineLimit(1).minimumScaleFactor(0.8)
      }
    }
  }

  private func wide(_ words: DepartureWords) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack(spacing: 10) {
        badge(words)
        title(words).lineLimit(2).frame(maxWidth: .infinity, alignment: .leading)
        time(words).fixedSize().layoutPriority(1)
      }
      Text([words.detail, words.age].compactMap { $0 }.joined(separator: " · ")).font(.subheadline).foregroundStyle(Self.second).lineLimit(3)
        .minimumScaleFactor(0.8)
    }
  }

  @ViewBuilder private func badge(_ words: DepartureWords) -> some View {
    if let badge = words.badge { FaceBadge(badge: badge) }
  }

  private func title(_ words: DepartureWords, _ font: Font = .headline) -> some View { Text(words.title).font(font).minimumScaleFactor(0.8) }

  private func time(_ words: DepartureWords) -> some View {
    Text(words.time).font(.title2.bold()).monospacedDigit().lineLimit(1).minimumScaleFactor(0.6)
  }
}

/// A line's badge, from what was saved with the stop.
struct FaceBadge: View {
  let badge: StopBadge
  var small = false
  @Environment(\.widgetRenderingMode) private var mode
  @ScaledMetric(relativeTo: .headline) private var full: CGFloat = 36
  private var height: CGFloat { small ? full * 0.89 : full }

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
