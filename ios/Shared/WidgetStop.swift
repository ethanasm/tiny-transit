// What the departures widget knows and when it says what. It is only in Debug builds until it has been tried on a phone.
import Foundation

/// A stop that the rider put on a widget, or the one where a saved commute sets out (shared/src/commute-stop.ts).
/// `x` and `y` are on the All SF map that the app was built with, so the app has to save its stops again after an update.
struct WidgetStop: Codable, Sendable, Hashable, Identifiable {
  let id: String
  /// What the widget calls it.
  let title: String
  let name: String
  var x, y: Double
  /// Only these lines, and only this way out of the stop.
  var lines: [String]? = nil
  var toward: String? = nil
  /// The same way as the app's boards count it, whichever services are hidden there.
  var way: Int? = nil
  /// Minutes on foot from where the commute starts.
  var walk: Int? = nil
  /// "Yellow Line · Antioch", where the rider chooses between their stops.
  var detail: String? = nil
  /// How the app draws its lines. The widget has none of the app's data about them.
  var badges: [String: StopBadge]? = nil

  /// Map units. A place of the same name further away is another stop.
  static let near = 30.0

  /// Whether it is the same way out of the same stop, though the map may have moved a little. The poles on both sides of
  /// a street can be this near, and a pole for one way has no name for it.
  func isSame(as other: WidgetStop) -> Bool {
    name == other.name && lines == other.lines && toward == other.toward && way == other.way && hypot(x - other.x, y - other.y) < Self.near
  }

  /// Opens the stop in the app. iOS hands a widget's address to its own app, so the scheme isn't registered and no
  /// other app can send one.
  var url: URL { URL(string: "tinytransit://stop")!.appending(path: id) }

  /// Opens the screen that chooses one.
  static let setup = URL(string: "tinytransit://widget")!

  static func id(in url: URL) -> String? {
    url.scheme == "tinytransit" && url.host() == "stop" && url.pathComponents.count == 2 ? url.lastPathComponent : nil
  }
}

struct StopBadge: Codable, Sendable, Hashable {
  let text, color, textColor: String
}

/// A stop's lines as `stopDepartures` in shared/src/stop-departures.ts has them.
struct StopLine: Codable, Sendable, Equatable {
  struct Time: Codable, Sendable, Equatable {
    /// Unix seconds.
    var at: Double
    /// Muni's own prediction. Any other is an estimate, or from the timetable.
    let live: Bool
    var scheduled: Bool? = nil
  }
  let line, mode, destination: String
  var toward: String? = nil
  var service: String? = nil
  /// The agency's data was already behind.
  let behind: Bool
  var times: [Time]
}

/// One answer for a stop. Its times are on this iPhone's clock.
struct StopBoard: Codable, Sendable, Equatable {
  let stop: WidgetStop
  let updated: Date
  let lines: [StopLine]
}

/// What the widget says from `date` until the next one.
struct StopMoment: Sendable, Equatable {
  enum Age: Sendable, Equatable {
    /// Minutes may be counted down.
    case current
    /// Only clock times, with when they are from.
    case old
    /// Nothing that was predicted can be trusted any more.
    case expired
  }
  struct Departure: Sendable, Equatable {
    let at: Date
    /// Whole minutes left when this moment starts. Nil when it may not be counted down.
    let minutes: Int?
    let live, scheduled: Bool
  }
  struct Line: Sendable, Equatable {
    let line, mode, destination: String
    let toward, service: String?
    let departures: [Departure]
  }
  let date: Date
  let updated: Date
  let age: Age
  /// The soonest first, without the ones that have left.
  let lines: [Line]
}

extension StopBoard {
  /// The same as the design's limit for a countdown.
  static let fresh = 300.0
  /// Longer than the widget waits to ask again, so that only one that couldn't ask runs out.
  static let lasts = 45 * 60.0
  private static let step = 60.0
  private static func life(_ reached: Bool) -> Double { reached ? lasts : fresh }

  /// `reached` is false when the server couldn't be asked since. Then nothing is left once it is no longer fresh.
  func moment(at date: Date, reached: Bool = true) -> StopMoment {
    let seconds = date.timeIntervalSince(updated)
    // A clock that was set back says nothing about how old this is.
    let age: StopMoment.Age = seconds < -Self.step || seconds >= Self.life(reached) ? .expired : seconds >= Self.fresh ? .old : .current
    let shown = age == .expired ? [] : lines.compactMap { line -> StopMoment.Line? in
      let left = line.times.filter { $0.at >= date.timeIntervalSince1970 }
      guard !left.isEmpty else { return nil }
      return StopMoment.Line(line: line.line, mode: line.mode, destination: line.destination, toward: line.toward, service: line.service, departures: left.map {
        // As on the app's boards, where only an estimate is rounded to the nearest minute.
        let left = ($0.at - date.timeIntervalSince1970) / 60
        let minutes = age == .current && !line.behind ? Int($0.live || $0.scheduled == true ? left : left.rounded()) : nil
        return .init(at: Date(timeIntervalSince1970: $0.at), minutes: minutes, live: $0.live && minutes != nil, scheduled: $0.scheduled == true)
      })
    }
    return StopMoment(date: date, updated: updated, age: age, lines: shown.sorted { $0.departures[0].at < $1.departures[0].at })
  }

  /// A moment for each minute while it is fresh, then one whenever something leaves, then the end.
  func moments(from now: Date, reached: Bool = true) -> [StopMoment] {
    var dates = [now]
    let old = updated.addingTimeInterval(Self.fresh), end = updated.addingTimeInterval(Self.life(reached))
    while let next = dates.last?.addingTimeInterval(Self.step), next < old { dates.append(next) }
    if old > now, old < end { dates.append(old) }
    // Just after each has left. Two within a minute of each other go together, when the second has.
    for gone in lines.flatMap(\.times).map({ Date(timeIntervalSince1970: $0.at + 1) }).sorted() where gone > dates.last! {
      let date = max(gone, dates.last!.addingTimeInterval(Self.step))
      if date < end { dates.append(date) }
    }
    if end > now { dates.append(end) }
    return dates.map { moment(at: $0, reached: reached) }
  }
}

/// When the widget asks again. Every request counts toward the server's 100,000 a day: a widget takes about 60 of
/// them with its passes, or 100 when nobody else is using the app and it has to ask twice for Muni's predictions.
enum WidgetPace {
  static let usual = 30 * 60.0
  /// After a failure, and when the last departure has left sooner.
  static let soonest = 15 * 60.0
  /// Hours in San Francisco between which it doesn't ask.
  static let night = 1..<5
  /// Widgets that all wait for the morning don't ask in the same second.
  static let spread = 15 * 60.0

  static func next(after board: StopBoard?, reached: Bool, now: Date, random: Double = .random(in: 0..<1)) -> Date {
    var wait = reached ? usual : soonest
    if reached, let last = board?.lines.flatMap(\.times).map(\.at).max() {
      wait = min(usual, max(soonest, last - now.timeIntervalSince1970))
    }
    let date = now.addingTimeInterval(wait)
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "America/Los_Angeles")!
    guard night.contains(calendar.component(.hour, from: date)),
          let morning = calendar.nextDate(after: date, matching: DateComponents(hour: night.upperBound, minute: 0), matchingPolicy: .nextTime) else { return date }
    return morning.addingTimeInterval(random * spread)
  }
}
